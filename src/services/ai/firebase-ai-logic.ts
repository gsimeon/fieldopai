import {
  getAI,
  getGenerativeModel,
  GoogleAIBackend,
  InferenceMode,
  InferenceSource,
  Schema,
  type GenerativeModel,
  type Part,
} from 'firebase/ai';
import { firebaseApp } from '../firebase/client';
import type {
  AITaskType,
  ConfiguredInferenceMode,
  InspectionPhoto,
  StructuredAIOutput,
  VerifiedInferenceSource,
} from '../../types/fieldops';
import { validateAndNormalizeAIOutput } from './ai-schemas';

const FIREBASE_CLOUD_MODEL = 'gemini-2.5-flash';

const SYSTEM_SAFETY_INSTRUCTION = `You are FieldOps AI, a disciplined solar and electrical field service engineering assistant.
Operational & Safety Rules:
1. Never claim a confirmed or certified electrical fault diagnosis from incomplete field observations.
2. Never instruct a technician to touch, probe, or service energized/live electrical conductors without formal lock-out/tag-out (LOTO) and PPE by a licensed engineer.
3. Explicitly separate technician-recorded observations from AI-generated hypotheses and recommendations.
4. Be concise, technical, and structured for commercial and residential solar PV, hybrid inverter, and LiFePO4/lead-acid battery systems.
5. Always flag high-voltage DC arc-flash, battery thermal runaway, or insulation breakdown hazards for immediate supervisor escalation.
Return strictly valid JSON with keys: summary, equipmentClassification, priorityAssessment ("Low"|"Medium"|"High"|"Critical"), potentialFaultCategories (string[]), missingInformation (string[]), inspectionChecklist (string[]), requiredToolsAndParts (string[]), safetyPrecautions (string[]), escalationRecommendation, confidenceLimitations, photoFindings.`;

const FIREBASE_RESPONSE_SCHEMA = Schema.object({
  properties: {
    summary: Schema.string(),
    equipmentClassification: Schema.string(),
    priorityAssessment: Schema.enumString({ enum: ['Low', 'Medium', 'High', 'Critical'] }),
    potentialFaultCategories: Schema.array({ items: Schema.string() }),
    missingInformation: Schema.array({ items: Schema.string() }),
    inspectionChecklist: Schema.array({ items: Schema.string() }),
    requiredToolsAndParts: Schema.array({ items: Schema.string() }),
    safetyPrecautions: Schema.array({ items: Schema.string() }),
    escalationRecommendation: Schema.string(),
    confidenceLimitations: Schema.string(),
    photoFindings: Schema.string(),
  },
});

let aiInstance: ReturnType<typeof getAI> | null = null;
const modelCache = new Map<ConfiguredInferenceMode, GenerativeModel>();

function getFirebaseAI() {
  if (!aiInstance) {
    aiInstance = getAI(firebaseApp, { backend: new GoogleAIBackend() });
  }
  return aiInstance;
}

function mapModeToFirebaseInferenceMode(mode: ConfiguredInferenceMode): InferenceMode {
  switch (mode) {
    case 'ONLY_ON_DEVICE':
      return InferenceMode.ONLY_ON_DEVICE;
    case 'ONLY_IN_CLOUD':
      return InferenceMode.ONLY_IN_CLOUD;
    case 'PREFER_ON_DEVICE':
    default:
      return InferenceMode.PREFER_ON_DEVICE;
  }
}

export function getFirebaseHybridModel(mode: ConfiguredInferenceMode): GenerativeModel {
  const existing = modelCache.get(mode);
  if (existing) return existing;

  const ai = getFirebaseAI();
  const sdkMode = mapModeToFirebaseInferenceMode(mode);

  const model = getGenerativeModel(ai, {
    mode: sdkMode,
    onDeviceParams: {
      createOptions: {
        initialPrompts: [
          {
            role: 'system',
            content: [{ type: 'text', value: SYSTEM_SAFETY_INSTRUCTION }],
          },
        ],
      },
    },
    inCloudParams: {
      model: FIREBASE_CLOUD_MODEL,
      systemInstruction: SYSTEM_SAFETY_INSTRUCTION,
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: FIREBASE_RESPONSE_SCHEMA,
      },
    },
  });

  modelCache.set(mode, model);
  return model;
}

export function getFirebaseAILogicDiagnostics(): {
  ready: boolean;
  detail: string;
} {
  try {
    getFirebaseAI();
    return {
      ready: true,
      detail: `Firebase AI Logic Hybrid SDK initialized (GoogleAIBackend · ${FIREBASE_CLOUD_MODEL} + Chrome on-device adapter).`,
    };
  } catch (err) {
    return {
      ready: false,
      detail:
        err instanceof Error
          ? `Firebase AI Logic SDK initialization failed: ${err.message}`
          : 'Firebase AI Logic SDK unavailable.',
    };
  }
}

export async function prepareFirebaseDeviceModel(
  onProgress?: (percent: number) => void
): Promise<void> {
  const model = getFirebaseHybridModel('PREFER_ON_DEVICE');
  await model.initializeDeviceModel((progressValue: number) => {
    const normalized = progressValue <= 1 ? Math.round(progressValue * 100) : Math.round(progressValue);
    onProgress?.(Math.min(100, Math.max(0, normalized)));
  });
  onProgress?.(100);
}

function buildFirebaseTaskPrompt(
  task: AITaskType,
  inspectionContext: string,
  hasPhotos: boolean
): string {
  const taskDirectives: Record<AITaskType, string> = {
    structure_notes:
      'Structure the raw technician field notes into a clean engineering inspection summary and candidate work-order fields.',
    identify_missing:
      'Audit the recorded inspection data and identify every missing electrical measurement, error code, or nameplate detail required before safe troubleshooting.',
    generate_checklist:
      'Generate a safe, ordered, non-live preliminary site inspection checklist and required PPE/tools.',
    cloud_analysis:
      'Perform deep engineering enrichment correlating symptoms, error codes, operating conditions, and any attached photos into candidate fault hypotheses and escalation recommendations.',
    maintenance_report:
      'Prepare a supervisor- and client-ready maintenance report synthesis covering observed conditions, corrective actions, parts, risks, and verification steps.',
    poc_workbench:
      'Analyze the field observation and return a structured JSON summary, missing measurements, preliminary checklist, and mandatory electrical safety precautions.',
  };

  const photoHint = hasPhotos
    ? 'Photographs are attached; include visual observations in photoFindings without inventing unreadable digits.'
    : 'No photographs are attached; set photoFindings to an empty string.';

  return `Task: ${taskDirectives[task]}\n${photoHint}\nReturn ONLY valid JSON.\n\n--- TECHNICIAN FIELD RECORD ---\n${inspectionContext.slice(0, 6000)}`;
}

async function photoToFirebasePart(photo: InspectionPhoto): Promise<Part | null> {
  try {
    if (photo.dataUrl && photo.dataUrl.startsWith('data:')) {
      const match = photo.dataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
      if (!match) return null;
      return {
        type: 'inlineData',
        inlineData: {
          mimeType: match[1],
          data: match[2],
        },
      };
    }
    const sourceUrl = photo.dataUrl || photo.downloadUrl;
    if (!sourceUrl) return null;
    const res = await fetch(sourceUrl);
    if (!res.ok) return null;
    const blob = await res.blob();
    const mimeType = blob.type || photo.mimeType || 'image/jpeg';
    const base64Data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const str = String(reader.result || '');
        const idx = str.indexOf(',');
        resolve(idx >= 0 ? str.slice(idx + 1) : '');
      };
      reader.onerror = () => reject(new Error('Failed to encode photo'));
      reader.readAsDataURL(blob);
    });
    if (!base64Data) return null;
    return { type: 'inlineData', inlineData: { mimeType, data: base64Data } };
  } catch {
    return null;
  }
}

function parseJsonOrStructureProse(text: string, ranOnDevice: boolean): Record<string, unknown> {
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
      try {
        const parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
        if (typeof parsed === 'object' && parsed !== null) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        // Fall through to structured prose wrapper
      }
    }
  }

  return {
    summary: cleaned.slice(0, 2000),
    equipmentClassification: ranOnDevice
      ? 'Solar Power Equipment (Firebase AI Logic On-Device)'
      : 'Solar Power Equipment (Firebase AI Logic Cloud)',
    priorityAssessment: 'Medium',
    potentialFaultCategories: ['Preliminary triage — verify with calibrated instruments'],
    missingInformation: ['Confirm loaded battery terminal voltage, error codes, and ambient temperature'],
    inspectionChecklist: cleaned
      .split('\n')
      .map((line) => line.replace(/^[-*•\d.)\s]+/, '').trim())
      .filter((line) => line.length > 10)
      .slice(0, 6),
    requiredToolsAndParts: ['CAT III True-RMS multimeter', 'Insulated PPE'],
    safetyPrecautions: [
      'Isolate AC/DC disconnects and follow formal LOTO procedures before inspecting conductors. Do not treat AI suggestions as a certified electrical diagnosis.',
    ],
    escalationRecommendation: 'Escalate to supervisor review for work-order sign-off.',
    confidenceLimitations: ranOnDevice
      ? 'Generated locally via Firebase AI Logic on-device model. Sync for deeper cloud analysis when online.'
      : 'Generated via Firebase AI Logic cloud model from submitted field evidence.',
    photoFindings: '',
  };
}

export function classifyFirebaseInferenceSource(
  mode: ConfiguredInferenceMode,
  sdkSource: InferenceSource | undefined
): Exclude<VerifiedInferenceSource, 'NONE' | 'FAILED'> {
  if (sdkSource === InferenceSource.ON_DEVICE) {
    return mode === 'ONLY_ON_DEVICE' ? 'FORCED_ON_DEVICE' : 'ON_DEVICE';
  }
  if (sdkSource === InferenceSource.IN_CLOUD) {
    return mode === 'ONLY_IN_CLOUD' ? 'FORCED_IN_CLOUD' : 'IN_CLOUD';
  }
  return 'UNVERIFIED';
}

export async function runFirebaseAILogicInference(
  mode: ConfiguredInferenceMode,
  task: AITaskType,
  inspectionContext: string,
  photos: InspectionPhoto[] = []
): Promise<{
  output: StructuredAIOutput;
  actualSource: Exclude<VerifiedInferenceSource, 'NONE' | 'FAILED'>;
  sdkInferenceSource: InferenceSource | undefined;
  durationMs: number;
  modelLabel: string;
}> {
  const started = performance.now();
  const model = getFirebaseHybridModel(mode);
  const includePhotos = mode !== 'ONLY_ON_DEVICE' && photos.length > 0;
  const promptText = buildFirebaseTaskPrompt(task, inspectionContext, includePhotos);

  const parts: Part[] = [];
  if (includePhotos) {
    const resolved = await Promise.all(photos.slice(0, 3).map((p) => photoToFirebasePart(p)));
    for (const part of resolved) {
      if (part) parts.push(part);
    }
  }
  parts.push({ type: 'text', text: promptText });

  const result = await model.generateContent(parts);
  const rawText = result.response.text().trim();
  if (!rawText) {
    throw new Error('Firebase AI Logic returned an empty response.');
  }

  const sdkSource = result.response.inferenceSource;
  const actualSource = classifyFirebaseInferenceSource(mode, sdkSource);
  const ranOnDevice = actualSource === 'ON_DEVICE' || actualSource === 'FORCED_ON_DEVICE';
  const parsed = parseJsonOrStructureProse(rawText, ranOnDevice);
  const output = validateAndNormalizeAIOutput(parsed);

  return {
    output,
    actualSource,
    sdkInferenceSource: sdkSource,
    durationMs: Math.round(performance.now() - started),
    modelLabel: ranOnDevice
      ? 'Firebase AI Logic (On-Device Gemini Nano)'
      : actualSource === 'UNVERIFIED'
        ? `Firebase AI Logic (Unverified Source · ${FIREBASE_CLOUD_MODEL})`
        : `Firebase AI Logic (${FIREBASE_CLOUD_MODEL})`,
  };
}
