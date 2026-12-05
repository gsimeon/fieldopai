import { describe, expect, it, vi } from 'vitest';
import { InferenceSource } from 'firebase/ai';
import {
  executeHybridInference,
  type InferenceDependencies,
} from '../../src/services/ai/inference-router';
import { classifyFirebaseInferenceSource } from '../../src/services/ai/firebase-ai-logic';
import { normalizeImageMime, sniffImageMime } from '../../src/services/ai/cloud-inference';
import type { StructuredAIOutput } from '../../src/types/fieldops';

const MOCK_OUTPUT: StructuredAIOutput = {
  summary: 'Inverter trips after 20 minutes under refrigeration load with low DC voltage alarm.',
  equipmentClassification: 'Hybrid Inverter',
  priorityAssessment: 'High',
  potentialFaultCategories: ['Battery terminal voltage sag under load'],
  missingInformation: ['Loaded battery bank DC terminal voltage'],
  inspectionChecklist: ['Verify AC/DC isolation per LOTO before inspecting battery cable lugs.'],
  requiredToolsAndParts: ['CAT III True-RMS multimeter', 'Insulated PPE'],
  safetyPrecautions: ['Do not probe live DC busbars without formal LOTO and arc-flash PPE.'],
  escalationRecommendation: 'Escalate to supervisor if cell imbalance or lug overheating is confirmed.',
  confidenceLimitations: 'Preliminary AI guidance; field verification required.',
  photoFindings: '',
};

const BASE_PARAMS = {
  task: 'structure_notes' as const,
  inspectionContext: 'Inverter trips after 20 minutes under load with F04-DC-LOW alarm.',
  inspectionId: 'ins_test_1',
  inspectionReference: 'INS-2026-0099',
  ownerId: 'user_tech_1',
  orgId: 'org_user_tech_1',
  accountScope: 'user_tech_1',
  effectiveOnline: true,
};

describe('Cloud inference image payload normalisation', () => {
  it('accepts the three supported MIME types and normalises image/jpg', () => {
    expect(normalizeImageMime('image/jpeg')).toBe('image/jpeg');
    expect(normalizeImageMime('image/png')).toBe('image/png');
    expect(normalizeImageMime('image/webp')).toBe('image/webp');
    expect(normalizeImageMime('image/jpg')).toBe('image/jpeg');
    expect(normalizeImageMime('IMAGE/PNG; charset=binary')).toBe('image/png');
  });

  it('rejects MIME types outside the /api/ai/infer contract instead of forwarding them', () => {
    // An SVG sample asset previously reached the server and failed Zod enum validation,
    // surfacing as "Invalid option: expected one of image/jpeg|image/png|image/webp".
    expect(normalizeImageMime('image/svg+xml')).toBeNull();
    expect(normalizeImageMime('image/gif')).toBeNull();
    expect(normalizeImageMime('application/octet-stream')).toBeNull();
    expect(normalizeImageMime(undefined)).toBeNull();
    expect(normalizeImageMime('')).toBeNull();
  });
});

describe('Image payload magic-byte verification', () => {
  const bytes = (...values: number[]) => new Uint8Array(values);

  it('detects JPEG, PNG and WEBP from their real container signatures', () => {
    expect(sniffImageMime(bytes(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01))).toBe(
      'image/jpeg'
    );
    expect(
      sniffImageMime(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d))
    ).toBe('image/png');
    const webp = bytes(0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50);
    expect(sniffImageMime(webp)).toBe('image/webp');
  });

  it('returns null for an HTML fallback page, so the bytes are never sent as image/jpeg', () => {
    // A root-relative sample path answered by the SPA fallback used to be forwarded as
    // image/jpeg, which Gemini rejected with "Unable to process input image".
    const html = new TextEncoder().encode('<!DOCTYPE html><html><head><title>FieldOps AI</title>');
    expect(sniffImageMime(html)).toBeNull();
  });

  it('returns null for truncated payloads instead of guessing a format', () => {
    expect(sniffImageMime(bytes())).toBeNull();
    expect(sniffImageMime(bytes(0xff, 0xd8, 0xff))).toBeNull();
  });
});

describe('Firebase AI Logic source classification', () => {
  it('maps ONLY_ON_DEVICE and ONLY_IN_CLOUD using authoritative SDK source', () => {
    expect(classifyFirebaseInferenceSource('ONLY_ON_DEVICE', InferenceSource.ON_DEVICE)).toBe(
      'FORCED_ON_DEVICE'
    );
    expect(classifyFirebaseInferenceSource('ONLY_IN_CLOUD', InferenceSource.IN_CLOUD)).toBe(
      'FORCED_IN_CLOUD'
    );
    expect(classifyFirebaseInferenceSource('ONLY_ON_DEVICE', undefined)).toBe('UNVERIFIED');
    expect(classifyFirebaseInferenceSource('ONLY_IN_CLOUD', undefined)).toBe('UNVERIFIED');
  });

  it('honestly reports real SDK inferenceSource in PREFER_ON_DEVICE mode', () => {
    expect(classifyFirebaseInferenceSource('PREFER_ON_DEVICE', InferenceSource.ON_DEVICE)).toBe(
      'ON_DEVICE'
    );
    expect(classifyFirebaseInferenceSource('PREFER_ON_DEVICE', InferenceSource.IN_CLOUD)).toBe(
      'IN_CLOUD'
    );
    expect(classifyFirebaseInferenceSource('PREFER_ON_DEVICE', undefined)).toBe('UNVERIFIED');
  });
});

describe('Hybrid inference router guarantees', () => {
  it('rejects observations shorter than 5 characters without calling any model', async () => {
    const deps: InferenceDependencies = {
      runFirebaseAI: vi.fn(),
      runChromeLocal: vi.fn(),
      probeLocal: vi.fn(),
      runServerCloud: vi.fn(),
    };

    await expect(
      executeHybridInference({ ...BASE_PARAMS, mode: 'PREFER_ON_DEVICE', inspectionContext: 'bad' }, deps)
    ).rejects.toThrow(/at least 5 characters/i);

    expect(deps.runFirebaseAI).not.toHaveBeenCalled();
    expect(deps.runServerCloud).not.toHaveBeenCalled();
  });

  it('NEVER falls back to cloud in ONLY_ON_DEVICE mode when local inference is unavailable', async () => {
    const deps: InferenceDependencies = {
      runFirebaseAI: vi.fn().mockRejectedValue(new Error('Device model not downloaded')),
      runChromeLocal: vi.fn(),
      probeLocal: vi.fn().mockResolvedValue({
        availability: 'unavailable',
        detail: 'Model unavailable',
      }),
      runServerCloud: vi.fn(),
    };

    await expect(
      executeHybridInference({ ...BASE_PARAMS, mode: 'ONLY_ON_DEVICE' }, deps)
    ).rejects.toThrow(/Strict on-device inference unavailable/i);

    expect(deps.runServerCloud).not.toHaveBeenCalled();
  });

  it('executes ONLY_ON_DEVICE via Firebase AI Logic and labels engine & source accurately', async () => {
    const deps: InferenceDependencies = {
      runFirebaseAI: vi.fn().mockResolvedValue({
        output: MOCK_OUTPUT,
        actualSource: 'FORCED_ON_DEVICE',
        sdkInferenceSource: InferenceSource.ON_DEVICE,
        durationMs: 240,
        modelLabel: 'Firebase AI Logic (On-Device Gemini Nano)',
      }),
      runChromeLocal: vi.fn(),
      probeLocal: vi.fn(),
      runServerCloud: vi.fn(),
    };

    const outcome = await executeHybridInference(
      { ...BASE_PARAMS, mode: 'ONLY_ON_DEVICE', effectiveOnline: false },
      deps
    );

    expect(outcome.result.actualSource).toBe('FORCED_ON_DEVICE');
    expect(outcome.result.engine).toBe('FIREBASE_AI_LOGIC');
    expect(outcome.logEntry.orgId).toBe(BASE_PARAMS.orgId);
    expect(deps.runServerCloud).not.toHaveBeenCalled();
  });

  it('records ON_DEVICE when Firebase AI Logic hybrid mode runs locally', async () => {
    const deps: InferenceDependencies = {
      runFirebaseAI: vi.fn().mockResolvedValue({
        output: MOCK_OUTPUT,
        actualSource: 'ON_DEVICE',
        sdkInferenceSource: InferenceSource.ON_DEVICE,
        durationMs: 185,
        modelLabel: 'Firebase AI Logic (On-Device Gemini Nano)',
      }),
      runChromeLocal: vi.fn(),
      probeLocal: vi.fn(),
      runServerCloud: vi.fn(),
    };

    const outcome = await executeHybridInference(
      { ...BASE_PARAMS, mode: 'PREFER_ON_DEVICE', effectiveOnline: true },
      deps
    );

    expect(outcome.result.actualSource).toBe('ON_DEVICE');
    expect(outcome.result.engine).toBe('FIREBASE_AI_LOGIC');
    expect(outcome.fallbackNotice).toBeUndefined();
    expect(deps.runServerCloud).not.toHaveBeenCalled();
  });

  it('discloses cloud fallback transparently when Firebase AI Logic routes to cloud', async () => {
    const deps: InferenceDependencies = {
      runFirebaseAI: vi.fn().mockResolvedValue({
        output: MOCK_OUTPUT,
        actualSource: 'IN_CLOUD',
        sdkInferenceSource: InferenceSource.IN_CLOUD,
        durationMs: 910,
        modelLabel: 'Firebase AI Logic (gemini-2.5-flash)',
      }),
      runChromeLocal: vi.fn(),
      probeLocal: vi.fn(),
      runServerCloud: vi.fn(),
    };

    const outcome = await executeHybridInference(
      { ...BASE_PARAMS, mode: 'PREFER_ON_DEVICE', effectiveOnline: true },
      deps
    );

    expect(outcome.result.actualSource).toBe('IN_CLOUD');
    expect(outcome.result.engine).toBe('FIREBASE_AI_LOGIC');
    expect(outcome.fallbackNotice).toMatch(/IN_CLOUD/);
  });

  it('records UNVERIFIED and preserves rawSdkSource when SDK omits inferenceSource', async () => {
    const deps: InferenceDependencies = {
      runFirebaseAI: vi.fn().mockResolvedValue({
        output: MOCK_OUTPUT,
        actualSource: 'UNVERIFIED',
        sdkInferenceSource: undefined,
        durationMs: 420,
        modelLabel: 'Firebase AI Logic (Unverified Source · gemini-2.5-flash)',
      }),
      runChromeLocal: vi.fn(),
      probeLocal: vi.fn(),
      runServerCloud: vi.fn(),
    };

    const outcome = await executeHybridInference(
      { ...BASE_PARAMS, mode: 'PREFER_ON_DEVICE', effectiveOnline: true },
      deps
    );

    expect(outcome.result.actualSource).toBe('UNVERIFIED');
    expect(outcome.result.rawSdkSource).toBe('undefined');
    expect(outcome.fallbackNotice).toMatch(/UNVERIFIED/i);
  });

  it('attributes CHROME_PROMPT_API fallback distinctly from FIREBASE_AI_LOGIC', async () => {
    const deps: InferenceDependencies = {
      runFirebaseAI: vi.fn().mockRejectedValue(new Error('Firebase AI adapter unavailable')),
      runChromeLocal: vi.fn().mockResolvedValue({
        output: MOCK_OUTPUT,
        durationMs: 310,
        modelLabel: 'Chrome Prompt API (Gemini Nano)',
      }),
      probeLocal: vi.fn().mockResolvedValue({
        availability: 'available',
        detail: 'Ready',
      }),
      runServerCloud: vi.fn(),
    };

    const outcome = await executeHybridInference(
      { ...BASE_PARAMS, mode: 'PREFER_ON_DEVICE', effectiveOnline: true },
      deps
    );

    expect(outcome.result.engine).toBe('CHROME_PROMPT_API');
    expect(outcome.result.actualSource).toBe('ON_DEVICE');
    expect(outcome.fallbackNotice).toMatch(/Chrome Prompt API/i);
    expect(outcome.fallbackNotice).toMatch(/not Firebase AI Logic/i);
  });

  it('notifies technician when photographs are omitted in ONLY_ON_DEVICE mode', async () => {
    const deps: InferenceDependencies = {
      runFirebaseAI: vi.fn().mockResolvedValue({
        output: MOCK_OUTPUT,
        actualSource: 'FORCED_ON_DEVICE',
        sdkInferenceSource: InferenceSource.ON_DEVICE,
        durationMs: 210,
        modelLabel: 'Firebase AI Logic (On-Device Gemini Nano)',
      }),
      runChromeLocal: vi.fn(),
      probeLocal: vi.fn(),
      runServerCloud: vi.fn(),
    };

    const outcome = await executeHybridInference(
      {
        ...BASE_PARAMS,
        mode: 'ONLY_ON_DEVICE',
        effectiveOnline: false,
        photos: [
          {
            id: 'photo_1',
            dataUrl: 'data:image/jpeg;base64,AAAA',
            mimeType: 'image/jpeg',
            caption: 'Inverter LCD',
            capturedAt: new Date().toISOString(),
          },
        ],
      },
      deps
    );

    expect(outcome.result.actualSource).toBe('FORCED_ON_DEVICE');
    expect(outcome.fallbackNotice).toMatch(/photographs were not analysed/i);
  });

  it('blocks ONLY_IN_CLOUD requests when offline', async () => {
    const deps: InferenceDependencies = {
      runFirebaseAI: vi.fn(),
      runChromeLocal: vi.fn(),
      probeLocal: vi.fn(),
      runServerCloud: vi.fn(),
    };

    await expect(
      executeHybridInference(
        { ...BASE_PARAMS, mode: 'ONLY_IN_CLOUD', effectiveOnline: false },
        deps
      )
    ).rejects.toThrow(/offline/i);

    expect(deps.runFirebaseAI).not.toHaveBeenCalled();
    expect(deps.runServerCloud).not.toHaveBeenCalled();
  });

  it('preserves UNVERIFIED in offline PREFER_ON_DEVICE mode when Firebase SDK omits inferenceSource', async () => {
    const deps: InferenceDependencies = {
      runFirebaseAI: vi.fn().mockResolvedValue({
        output: MOCK_OUTPUT,
        actualSource: 'UNVERIFIED',
        sdkInferenceSource: undefined,
        durationMs: 260,
        modelLabel: 'Firebase AI Logic (Unverified Source · On-Device)',
      }),
      runChromeLocal: vi.fn(),
      probeLocal: vi.fn().mockResolvedValue({
        availability: 'available',
        detail: 'Ready',
      }),
      runServerCloud: vi.fn(),
    };

    const outcome = await executeHybridInference(
      { ...BASE_PARAMS, mode: 'PREFER_ON_DEVICE', effectiveOnline: false },
      deps
    );

    expect(outcome.result.actualSource).toBe('UNVERIFIED');
    expect(outcome.result.rawSdkSource).toBe('undefined');
    expect(outcome.fallbackNotice).toMatch(/UNVERIFIED/i);
    expect(deps.runServerCloud).not.toHaveBeenCalled();
  });

  it('tags SERVER_GEMINI_API fallback with explicit rawSdkSource when Firebase AI Logic hybrid fails', async () => {
    const deps: InferenceDependencies = {
      runFirebaseAI: vi.fn().mockRejectedValue(new Error('Firebase AI Logic API disabled')),
      runChromeLocal: vi.fn(),
      probeLocal: vi.fn().mockResolvedValue({
        availability: 'unavailable',
        detail: 'Unavailable',
      }),
      runServerCloud: vi.fn().mockResolvedValue({
        output: MOCK_OUTPUT,
        durationMs: 740,
        modelLabel: 'gemini-2.5-flash',
      }),
    };

    const outcome = await executeHybridInference(
      { ...BASE_PARAMS, mode: 'PREFER_ON_DEVICE', effectiveOnline: true },
      deps
    );

    expect(outcome.result.engine).toBe('SERVER_GEMINI_API');
    expect(outcome.result.actualSource).toBe('IN_CLOUD');
    expect(outcome.result.rawSdkSource).toBe('server_gemini_api_fallback');
  });
});
