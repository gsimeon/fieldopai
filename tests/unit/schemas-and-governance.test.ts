import { describe, expect, it } from 'vitest';
import { clampString, validateAndNormalizeAIOutput } from '../../src/services/ai/ai-schemas';
import { computePhotoSyncState } from '../../src/services/storage/photo-storage';
import type { InspectionPhoto } from '../../src/types/fieldops';

describe('Structured AI output validation and safety defaults', () => {
  it('fills safe engineering defaults when partial model output omits arrays', () => {
    const normalized = validateAndNormalizeAIOutput({
      summary: 'Inverter shutdown observed at 36C ambient temperature.',
      priorityAssessment: 'Critical',
    });

    expect(normalized.summary).toContain('Inverter shutdown');
    expect(normalized.priorityAssessment).toBe('Critical');
    expect(normalized.safetyPrecautions.length).toBeGreaterThan(0);
    expect(normalized.inspectionChecklist.length).toBeGreaterThan(0);
    expect(normalized.confidenceLimitations).toBeTruthy();
  });

  it('normalizes invalid priority levels to Medium safely', () => {
    const normalized = validateAndNormalizeAIOutput({
      summary: 'Minor enclosure vent dust noted.',
      priorityAssessment: 'EXTREME_URGENT',
    });
    expect(normalized.priorityAssessment).toBe('Medium');
  });

  it('clamps oversized field inputs deterministically', () => {
    expect(clampString('  hello world  ', 5)).toBe('hello');
    expect(clampString('   ', 10)).toBe('');
  });
});

describe('Photo storage sync state classification', () => {
  const basePhoto: InspectionPhoto = {
    id: 'ph_1',
    dataUrl: 'data:image/jpeg;base64,abc',
    mimeType: 'image/jpeg',
    caption: 'Inverter LCD',
    capturedAt: new Date().toISOString(),
  };

  it('returns none when no photos exist', () => {
    expect(computePhotoSyncState([])).toBe('none');
  });

  it('returns pending when local photos have not been uploaded yet', () => {
    expect(computePhotoSyncState([{ ...basePhoto, uploadState: 'local_only' }])).toBe('pending');
  });

  it('returns synced only when all photos confirm storagePath and uploaded state', () => {
    expect(
      computePhotoSyncState([
        {
          ...basePhoto,
          uploadState: 'uploaded',
          storagePath: 'organisations/org_1/inspections/ins_1/ph_1.jpg',
          downloadUrl: 'https://storage.googleapis.com/example/ph_1.jpg',
        },
      ])
    ).toBe('synced');
  });

  it('returns failed if any photo upload failed while preserving local copies', () => {
    expect(
      computePhotoSyncState([
        { ...basePhoto, uploadState: 'uploaded', storagePath: 'organisations/org_1/inspections/ins_1/ph_1.jpg' },
        { ...basePhoto, id: 'ph_2', uploadState: 'failed', uploadError: 'Network reset' },
      ])
    ).toBe('failed');
  });
});
