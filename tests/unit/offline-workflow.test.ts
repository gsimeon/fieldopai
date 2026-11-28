import { describe, expect, it, vi } from 'vitest';
import { canTransitionWorkOrder } from '../../src/services/governance/work-order-rules';
import { executeHybridInference } from '../../src/services/ai/inference-router';
import { buildSyncQueueKey } from '../../src/services/sync/sync-engine';
import type { StructuredAIOutput } from '../../src/types/fieldops';

const MOCK_OUTPUT: StructuredAIOutput = {
  summary: 'Battery voltage drop observed under commercial load.',
  equipmentClassification: 'Hybrid Inverter',
  priorityAssessment: 'High',
  potentialFaultCategories: ['DC terminal resistance', 'Battery cell imbalance'],
  missingInformation: ['Loaded battery terminal voltage'],
  inspectionChecklist: ['Verify zero energy before inspecting DC lugs'],
  requiredToolsAndParts: ['CAT III Multimeter', 'Insulated PPE'],
  safetyPrecautions: ['Follow LOTO before touching DC busbars'],
  escalationRecommendation: 'Escalate to supervisor if DC bus drop exceeds 4V.',
  confidenceLimitations: 'Requires physical measurement confirmation.',
  photoFindings: '',
};

describe('Work-Order Role Governance Rules', () => {
  it('blocks technicians from resolving, closing, or putting work orders under supervisor review', () => {
    expect(canTransitionWorkOrder('technician', 'In Progress', 'Resolved').allowed).toBe(false);
    expect(canTransitionWorkOrder('technician', 'In Progress', 'Closed').allowed).toBe(false);
    expect(canTransitionWorkOrder('technician', 'Submitted', 'Under Review').allowed).toBe(false);
  });

  it('allows technicians to submit drafts and start work in progress', () => {
    expect(canTransitionWorkOrder('technician', 'Draft', 'Submitted').allowed).toBe(true);
    expect(canTransitionWorkOrder('technician', 'Submitted', 'In Progress').allowed).toBe(true);
  });

  it('allows supervisors to review, resolve, and close active work orders', () => {
    expect(canTransitionWorkOrder('supervisor', 'Submitted', 'Under Review').allowed).toBe(true);
    expect(canTransitionWorkOrder('supervisor', 'In Progress', 'Resolved').allowed).toBe(true);
    expect(canTransitionWorkOrder('supervisor', 'Resolved', 'Closed').allowed).toBe(true);
  });

  it('locks closed work orders against edits for every role including supervisors', () => {
    expect(canTransitionWorkOrder('supervisor', 'Closed', 'In Progress').allowed).toBe(false);
    expect(canTransitionWorkOrder('technician', 'Closed', 'In Progress').allowed).toBe(false);
  });
});

describe('Hybrid Inference Fallback Telemetry', () => {
  const baseParams = {
    task: 'structure_notes' as const,
    inspectionContext: 'Inverter trips with F13 after 20 minutes under 5.8kW load.',
    inspectionId: 'ins_test_01',
    inspectionReference: 'INS-2026-099',
    ownerId: 'uid_tech_1',
    orgId: 'org_uid_tech_1',
    accountScope: 'uid_tech_1',
  };

  it('records fallbackOccurred=false on direct on-device Firebase AI Logic success', async () => {
    const outcome = await executeHybridInference(
      { ...baseParams, mode: 'PREFER_ON_DEVICE', effectiveOnline: true },
      {
        runFirebaseAI: vi.fn().mockResolvedValue({
          output: MOCK_OUTPUT,
          actualSource: 'ON_DEVICE',
          modelLabel: 'Gemini Nano (On-Device)',
          durationMs: 140,
        }),
        runChromeLocal: vi.fn(),
        probeLocal: vi.fn(),
        runServerCloud: vi.fn(),
      }
    );

    expect(outcome.logEntry.actualSource).toBe('ON_DEVICE');
    expect(outcome.logEntry.fallbackOccurred).toBe(false);
    expect(outcome.logEntry.fallbackReason).toBe('');
  });

  it('records fallbackOccurred=true and reason when PREFER_ON_DEVICE falls back to Cloud', async () => {
    const outcome = await executeHybridInference(
      { ...baseParams, mode: 'PREFER_ON_DEVICE', effectiveOnline: true },
      {
        runFirebaseAI: vi.fn().mockResolvedValue({
          output: MOCK_OUTPUT,
          actualSource: 'IN_CLOUD',
          modelLabel: 'Gemini 2.5 Flash (Firebase AI Logic)',
          durationMs: 620,
        }),
        runChromeLocal: vi.fn(),
        probeLocal: vi.fn(),
        runServerCloud: vi.fn(),
      }
    );

    expect(outcome.logEntry.actualSource).toBe('IN_CLOUD');
    expect(outcome.logEntry.fallbackOccurred).toBe(true);
    expect(outcome.logEntry.fallbackReason).toContain('IN_CLOUD');
  });

  it('produces identical deterministic sync queue keys across repeated offline saves', () => {
    const firstKey = buildSyncQueueKey('inspection', 'ins_17600001_abc');
    const secondKey = buildSyncQueueKey('inspection', 'ins_17600001_abc');
    const otherEntityKey = buildSyncQueueKey('work_order', 'ins_17600001_abc');

    expect(firstKey).toBe(secondKey);
    expect(firstKey).not.toBe(otherEntityKey);
  });
});
