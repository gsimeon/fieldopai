import { describe, expect, it, vi } from 'vitest';
import { InferenceSource } from 'firebase/ai';
import {
  executeHybridInference,
  type InferenceDependencies,
} from '../../src/services/ai/inference-router';
import { classifyFirebaseInferenceSource } from '../../src/services/ai/firebase-ai-logic';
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

describe('Firebase AI Logic source classification', () => {
  it('maps ONLY_ON_DEVICE and ONLY_IN_CLOUD deterministically', () => {
    expect(classifyFirebaseInferenceSource('ONLY_ON_DEVICE', InferenceSource.ON_DEVICE)).toBe(
      'FORCED_ON_DEVICE'
    );
    expect(classifyFirebaseInferenceSource('ONLY_IN_CLOUD', InferenceSource.IN_CLOUD)).toBe(
      'FORCED_IN_CLOUD'
    );
  });

  it('honestly reports real SDK inferenceSource in PREFER_ON_DEVICE mode', () => {
    expect(classifyFirebaseInferenceSource('PREFER_ON_DEVICE', InferenceSource.ON_DEVICE)).toBe(
      'ON_DEVICE'
    );
    expect(classifyFirebaseInferenceSource('PREFER_ON_DEVICE', InferenceSource.IN_CLOUD)).toBe(
      'IN_CLOUD'
    );
    expect(classifyFirebaseInferenceSource('PREFER_ON_DEVICE', undefined)).toBe('IN_CLOUD');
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
});
