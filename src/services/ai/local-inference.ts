import type { AITaskType, LocalModelAvailability, StructuredAIOutput } from '../../types/fieldops';
import { validateAndNormalizeAIOutput } from './ai-schemas';

interface ChromeLanguageModelSession {
  prompt: (input: string) => Promise<string>;
  destroy?: () => void;
}

interface ChromeLanguageModelCreateOptions {
  systemPrompt?: string;
  monitor?: (monitor: EventTarget) => void;
  expectedInputLanguages?: string[];
  expectedOutputLanguages?: string[];
}

interface ChromeLanguageModelAPI {
  availability: () => Promise<string>;
  create: (options?: ChromeLanguageModelCreateOptions) => Promise<ChromeLanguageModelSession>;
}

interface LegacyWindowAI {
  languageModel?: {
    capabilities?: () => Promise<{ available: string }>;
    create?: (options?: ChromeLanguageModelCreateOptions) => Promise<ChromeLanguageModelSession>;
  };
}

function getGlobalLanguageModel(): ChromeLanguageModelAPI | null {
  const g = globalThis as unknown as {
    LanguageModel?: ChromeLanguageModelAPI;
    ai?: LegacyWindowAI;
  };
  if (g.LanguageModel && typeof g.LanguageModel.availability === 'function') {
    return g.LanguageModel;
  }
  if (g.ai?.languageModel && typeof g.ai.languageModel.create === 'function') {
    return {
      availability: async () => {
        const cap = await g.ai?.languageModel?.capabilities?.();
        if (!cap) return 'unavailable';
        if (cap.available === 'readily') return 'available';
        if (cap.available === 'after-download') return 'downloadable';
        return 'unavailable';
      },
      create: (opts) => g.ai!.languageModel!.create!(opts),
    };
  }
  return null;
}

export function detectBrowserEnvironment(): {
  browserName: string;
  chromeVersion: number | null;
  meetsChromeMinimum: boolean;
} {
  if (typeof navigator === 'undefined') {
    return { browserName: 'Unknown', chromeVersion: null, meetsChromeMinimum: false };
  }
  const ua = navigator.userAgent;
  const chromeMatch = ua.match(/Chrome\/(\d+)/);
  const isEdge = /Edg\//.test(ua);
  const isFirefox = /Firefox\//.test(ua);
  const isSafari = /Safari\//.test(ua) && !chromeMatch;

  if (isEdge) {
    return { browserName: 'Microsoft Edge', chromeVersion: null, meetsChromeMinimum: false };
  }
  if (isFirefox) {
    return { browserName: 'Firefox', chromeVersion: null, meetsChromeMinimum: false };
  }
  if (isSafari) {
    return { browserName: 'Safari', chromeVersion: null, meetsChromeMinimum: false };
  }
  if (chromeMatch) {
    const version = Number(chromeMatch[1]);
    return {
      browserName: `Google Chrome ${version}`,
      chromeVersion: version,
      meetsChromeMinimum: version >= 139,
    };
  }
  return { browserName: 'Chromium / Web Browser', chromeVersion: null, meetsChromeMinimum: false };
}

export async function probeLocalModelAvailability(): Promise<{
  availability: LocalModelAvailability;
  detail: string;
}> {
  const api = getGlobalLanguageModel();
  if (!api) {
    return {
      availability: 'unsupported_browser',
      detail:
        'Chrome Prompt API (LanguageModel) is not exposed in this browser session. Enable chrome://flags/#prompt-api-for-gemini-nano-multimodal-input in Chrome Desktop 139+.',
    };
  }

  try {
    const rawState = String(await api.availability()).toLowerCase();
    if (rawState === 'available' || rawState === 'readily') {
      return {
        availability: 'available',
        detail: 'Chrome Built-in Gemini Nano on-device model is ready for offline inference.',
      };
    }
    if (rawState === 'downloadable' || rawState === 'after-download') {
      return {
        availability: 'downloadable',
        detail: 'On-device model is supported and ready to download. Click "Prepare Local Model" to initialize.',
      };
    }
    if (rawState === 'downloading') {
      return {
        availability: 'downloading',
        detail: 'Chrome is currently downloading the on-device model weights.',
      };
    }
    return {
      availability: 'unavailable',
      detail:
        'Local AI model reported unavailable on this device (check disk space, GPU/hardware eligibility, and Chrome Prompt API flags).',
    };
  } catch (err) {
    return {
      availability: 'unavailable',
      detail: err instanceof Error ? err.message : 'Unable to query Chrome LanguageModel availability.',
    };
  }
}

export async function prepareChromeLocalModel(
  onProgress?: (percent: number) => void
): Promise<{ availability: LocalModelAvailability; detail: string }> {
  const api = getGlobalLanguageModel();
  if (!api) {
    throw new Error(
      'Chrome Built-in Prompt API (LanguageModel) is not available in this browser. Use Chrome Desktop 139+ with Prompt API enabled.'
    );
  }

  const state = String(await api.availability()).toLowerCase();
  if (state === 'unavailable' || state === 'no') {
    throw new Error(
      'Chrome reported the on-device model as unavailable on this hardware/profile. You can continue capturing inspections offline and enrich via Cloud AI once connected.'
    );
  }

  const session = await api.create({
    systemPrompt:
      'You are FieldOps AI, a solar maintenance field assistant running strictly on-device.',
    monitor(monitor: EventTarget) {
      monitor.addEventListener('downloadprogress', (event: Event) => {
        const progressEvent = event as Event & { loaded?: number; total?: number };
        if (typeof progressEvent.loaded === 'number') {
          const ratio =
            progressEvent.total && progressEvent.total > 0
              ? progressEvent.loaded / progressEvent.total
              : progressEvent.loaded;
          const pct = Math.min(100, Math.max(0, Math.round(ratio * 100)));
          onProgress?.(pct);
        }
      });
    },
  });

  session.destroy?.();
  onProgress?.(100);
  return probeLocalModelAvailability();
}

function extractJsonObject(text: string): Record<string, unknown> {
  const cleaned = text.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  try {
    const parsed = JSON.parse(cleaned);
    if (typeof parsed === 'object' && parsed !== null) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      const slice = cleaned.slice(firstBrace, lastBrace + 1);
      const parsed = JSON.parse(slice);
      if (typeof parsed === 'object' && parsed !== null) {
        return parsed as Record<string, unknown>;
      }
    }
  }
  // If local small model returned plain prose, surface it transparently without fabricating structured findings
  return {
    summary: `[Unstructured On-Device Output] ${cleaned.slice(0, 2000)}`,
    equipmentClassification: 'Unstructured On-Device Note (Structured Output Unavailable)',
    priorityAssessment: 'Unclassified',
    potentialFaultCategories: [],
    missingInformation: [],
    inspectionChecklist: [],
    requiredToolsAndParts: [],
    safetyPrecautions: [
      'De-energize AC/DC isolators and verify zero voltage before touching conductors. Do not treat local AI output as a certified diagnosis.',
    ],
    escalationRecommendation: 'Sync record for Cloud AI enrichment and supervisor review when online.',
    confidenceLimitations:
      'On-device model returned unstructured prose instead of JSON; structured priority and fault categories are unavailable.',
    photoFindings: '',
  };
}

export async function runChromeOnDeviceInference(
  task: AITaskType,
  inspectionContext: string
): Promise<{
  output: StructuredAIOutput;
  durationMs: number;
  modelLabel: string;
}> {
  const started = performance.now();
  const api = getGlobalLanguageModel();
  if (!api) {
    throw new Error(
      'On-device model unavailable: Chrome Prompt API (LanguageModel) is not supported or enabled in this browser.'
    );
  }

  const currentAvailability = String(await api.availability()).toLowerCase();
  if (currentAvailability !== 'available' && currentAvailability !== 'readily') {
    throw new Error(
      `On-device model is currently "${currentAvailability}". Prepare the local model in Chrome before running local-only inference.`
    );
  }

  const session = await api.create({
    systemPrompt: `You are FieldOps AI running strictly on-device for solar maintenance technicians.
Never claim a confirmed electrical diagnosis. Never advise working on live circuits.
Return ONLY valid JSON matching these keys:
summary (string), equipmentClassification (string), priorityAssessment ("Low"|"Medium"|"High"|"Critical"), potentialFaultCategories (string[]), missingInformation (string[]), inspectionChecklist (string[]), requiredToolsAndParts (string[]), safetyPrecautions (string[]), escalationRecommendation (string), confidenceLimitations (string).`,
  });

  try {
    const prompt = `Task: ${task}\nAnalyze this solar field inspection note and return ONLY valid JSON:\n${inspectionContext.slice(0, 3500)}`;
    const rawResponse = await session.prompt(prompt);
    const parsed = extractJsonObject(rawResponse);
    const output = validateAndNormalizeAIOutput(parsed);
    return {
      output,
      durationMs: Math.round(performance.now() - started),
      modelLabel: 'Chrome Built-in AI (Gemini Nano On-Device)',
    };
  } finally {
    session.destroy?.();
  }
}
