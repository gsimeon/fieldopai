import { z } from 'zod';
import type { StructuredAIOutput, WorkOrderPriority } from '../../types/fieldops';

const PrioritySchema = z.enum(['Low', 'Medium', 'High', 'Critical', 'Unclassified']);

export const StructuredAIOutputSchema = z.object({
  summary: z.string().min(1).max(3000),
  equipmentClassification: z.string().min(1).max(200),
  priorityAssessment: PrioritySchema,
  potentialFaultCategories: z.array(z.string().max(240)).max(12),
  missingInformation: z.array(z.string().max(300)).max(15),
  inspectionChecklist: z.array(z.string().max(320)).max(15),
  requiredToolsAndParts: z.array(z.string().max(240)).max(15),
  safetyPrecautions: z.array(z.string().max(320)).max(12),
  escalationRecommendation: z.string().min(1).max(1000),
  confidenceLimitations: z.string().min(1).max(1000),
  photoFindings: z.string().max(1500).optional().default(''),
});

function normalizePriority(value: unknown): StructuredAIOutput['priorityAssessment'] {
  if (typeof value === 'string') {
    const lower = value.toLowerCase();
    if (lower.includes('unclass')) return 'Unclassified';
    if (lower.includes('crit')) return 'Critical';
    if (lower.includes('high')) return 'High';
    if (lower.includes('low')) return 'Low';
  }
  return 'Medium';
}

function toStringArray(value: unknown, fallback: string[] = []): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item.trim() : String(item ?? '').trim()))
      .filter(Boolean)
      .slice(0, 12);
  }
  if (typeof value === 'string' && value.trim()) {
    return value
      .split(/\n|;/)
      .map((s) => s.replace(/^[-*•\d.)\s]+/, '').trim())
      .filter(Boolean)
      .slice(0, 12);
  }
  return fallback;
}

export function validateAndNormalizeAIOutput(raw: unknown): StructuredAIOutput {
  const candidate = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const normalized: StructuredAIOutput = {
    summary:
      typeof candidate.summary === 'string' && candidate.summary.trim()
        ? candidate.summary.trim().slice(0, 3000)
        : 'Preliminary structured summary generated from recorded technician observations.',
    equipmentClassification:
      typeof candidate.equipmentClassification === 'string' && candidate.equipmentClassification.trim()
        ? candidate.equipmentClassification.trim().slice(0, 200)
        : 'Solar Power Equipment',
    priorityAssessment: normalizePriority(candidate.priorityAssessment),
    potentialFaultCategories: toStringArray(candidate.potentialFaultCategories, [
      'Unverified electrical or thermal fault — field measurement required',
    ]),
    missingInformation: toStringArray(candidate.missingInformation, [
      'Confirm DC bus and battery terminal voltages under no-load and load conditions.',
    ]),
    inspectionChecklist: toStringArray(candidate.inspectionChecklist, [
      'Isolate AC and DC disconnects following LOTO procedures before visual enclosure inspection.',
    ]),
    requiredToolsAndParts: toStringArray(candidate.requiredToolsAndParts, [
      'CAT III 1000V True-RMS digital multimeter',
      'Insulated electrical PPE gloves and safety glasses',
    ]),
    safetyPrecautions: toStringArray(candidate.safetyPrecautions, [
      'Do not touch or service live AC or high-voltage DC conductors. Escalate arc-flash or thermal hazards to a licensed supervisor.',
    ]),
    escalationRecommendation:
      typeof candidate.escalationRecommendation === 'string' && candidate.escalationRecommendation.trim()
        ? candidate.escalationRecommendation.trim().slice(0, 1000)
        : 'Submit structured record for engineering supervisor review before replacing major power electronics.',
    confidenceLimitations:
      typeof candidate.confidenceLimitations === 'string' && candidate.confidenceLimitations.trim()
        ? candidate.confidenceLimitations.trim().slice(0, 1000)
        : 'Preliminary AI output based strictly on submitted notes; not a certified electrical diagnosis.',
    photoFindings:
      typeof candidate.photoFindings === 'string' ? candidate.photoFindings.trim().slice(0, 1500) : '',
  };

  return StructuredAIOutputSchema.parse(normalized);
}

export function clampString(value: string, maxLength: number): string {
  return (value ?? '').trim().slice(0, maxLength);
}
