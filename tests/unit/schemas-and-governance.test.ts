import { describe, expect, it } from 'vitest';
import { clampString, validateAndNormalizeAIOutput } from '../../src/services/ai/ai-schemas';
import {
  computePhotoSyncState,
  estimateBase64DecodedBytes,
  extractInlinePhotoData,
  isBundledSamplePhotoSource,
  MAX_INLINE_PHOTO_BASE64_CHARS,
  uploadInspectionPhotosToStorage,
  verifyPhotoStorageObjects,
} from '../../src/services/storage/photo-storage';
import { describePhotoFailures, mapRemotePhotos, serializePhotoMetadata } from '../../src/services/sync/sync-engine';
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

  it('identifies bundled sample assets so demo placeholders are never pushed to Storage', () => {
    expect(isBundledSamplePhotoSource('/src/assets/images/solar_inverter_fault.jpg')).toBe(true);
    expect(isBundledSamplePhotoSource('/assets/images/rooftop_pv_array.jpg')).toBe(true);
    expect(isBundledSamplePhotoSource('data:image/jpeg;base64,abc')).toBe(false);
    expect(isBundledSamplePhotoSource('https://storage.googleapis.com/bucket/ph_1.jpg')).toBe(false);
    expect(isBundledSamplePhotoSource('')).toBe(false);
  });
});

describe('Inline Firestore photo evidence (no Blaze plan required)', () => {
  // A realistic ~1 KB JPEG header + payload, Base64-encoded as the browser canvas would produce.
  const INLINE_B64 = `data:image/jpeg;base64,${'A'.repeat(2000)}`;

  const photo: InspectionPhoto = {
    id: 'ph_inline_1',
    dataUrl: INLINE_B64,
    mimeType: 'image/jpeg',
    caption: 'Inverter nameplate',
    capturedAt: '2026-11-28T10:15:00.000Z',
  };

  it('extracts Base64 payloads from data URLs and raw Base64, rejecting asset paths', () => {
    expect(extractInlinePhotoData(INLINE_B64)).toBe('A'.repeat(2000));
    expect(extractInlinePhotoData('A'.repeat(64))).toBe('A'.repeat(64));
    expect(extractInlinePhotoData('/src/assets/images/sample.jpg')).toBeNull();
    expect(extractInlinePhotoData('')).toBeNull();
    expect(extractInlinePhotoData(undefined)).toBeNull();
  });

  it('estimates decoded size correctly for padded Base64', () => {
    // "AAAA" -> 3 bytes, "AAA=" -> 2 bytes, "AA==" -> 1 byte
    expect(estimateBase64DecodedBytes('AAAA')).toBe(3);
    expect(estimateBase64DecodedBytes('AAA=')).toBe(2);
    expect(estimateBase64DecodedBytes('AA==')).toBe(1);
    expect(estimateBase64DecodedBytes('')).toBe(0);
  });

  it('embeds the payload inline and marks the photo uploaded without any bucket', async () => {
    const outcome = await uploadInspectionPhotosToStorage('org_1', 'ins_1', [photo]);

    expect(outcome.uploadedCount).toBe(1);
    expect(outcome.failedCount).toBe(0);
    expect(outcome.localOnlyCount).toBe(0);

    const synced = outcome.photos[0];
    expect(synced.uploadState).toBe('uploaded');
    expect(synced.storagePath).toBe('organisations/org_1/inspections/ins_1/ph_inline_1.jpg');
    // No https downloadUrl is invented; the bytes themselves are the evidence.
    expect(synced.downloadUrl).toBe('');
    expect(synced.photoData).toBe('A'.repeat(2000));
    expect(synced.photoBytes).toBe(1500);
    expect(computePhotoSyncState(outcome.photos)).toBe('synced');
  });

  it('keeps bundled sample assets local-only instead of reporting a retryable failure', async () => {
    const outcome = await uploadInspectionPhotosToStorage('org_1', 'ins_1', [
      { ...photo, dataUrl: '/src/assets/images/solar_inverter_fault.jpg' },
    ]);

    expect(outcome.uploadedCount).toBe(0);
    expect(outcome.failedCount).toBe(0);
    expect(outcome.localOnlyCount).toBe(1);
    expect(outcome.photos[0].uploadState).toBe('local_only');
  });

  it('keeps oversize evidence local-only rather than failing the whole record forever', async () => {
    const oversized = `data:image/jpeg;base64,${'A'.repeat(MAX_INLINE_PHOTO_BASE64_CHARS + 100)}`;
    const outcome = await uploadInspectionPhotosToStorage('org_1', 'ins_1', [
      { ...photo, dataUrl: oversized },
    ]);

    expect(outcome.failedCount).toBe(0);
    expect(outcome.localOnlyCount).toBe(1);
    expect(outcome.photos[0].uploadState).toBe('local_only');
    expect(outcome.photos[0].uploadError).toContain('inline sync limit');
  });

  it('treats inline evidence as valid during verification and never downgrades it', async () => {
    const outcome = await uploadInspectionPhotosToStorage('org_1', 'ins_1', [photo]);
    const verified = await verifyPhotoStorageObjects(outcome.photos);

    expect(verified.downgradedCount).toBe(0);
    expect(verified.photos[0].uploadState).toBe('uploaded');
  });

  it('passes through photos already synced from the cloud that carry no local dataUrl', async () => {
    // Remote photos are mapped with `dataUrl: ''` by design. Failing them made every retry of a
    // previously-synced record report "1 photograph(s) failed to upload or verify in Storage."
    const legacyHttps = await uploadInspectionPhotosToStorage('org_1', 'ins_1', [
      {
        ...photo,
        id: 'ph_legacy_https',
        dataUrl: '',
        storagePath: 'organisations/org_1/inspections/ins_1/ph_legacy_https.jpg',
        downloadUrl: 'https://firebasestorage.googleapis.com/v0/b/test/o/ph_legacy_https.jpg',
        uploadState: 'uploaded',
      },
    ]);
    expect(legacyHttps.failedCount).toBe(0);
    expect(legacyHttps.photos[0].uploadState).toBe('uploaded');

    const legacyInline = await uploadInspectionPhotosToStorage('org_1', 'ins_1', [
      {
        ...photo,
        id: 'ph_legacy_inline',
        dataUrl: '',
        storagePath: 'organisations/org_1/inspections/ins_1/ph_legacy_inline.jpg',
        downloadUrl: '',
        photoData: 'A'.repeat(2000),
        photoBytes: 1500,
        uploadState: 'uploaded',
      },
    ]);
    expect(legacyInline.failedCount).toBe(0);
    expect(legacyInline.photos[0].uploadState).toBe('uploaded');
  });

  it('still reports a genuine failure when local evidence is missing and no cloud copy exists', async () => {
    const outcome = await uploadInspectionPhotosToStorage('org_1', 'ins_1', [
      { ...photo, id: 'ph_orphan', dataUrl: '', storagePath: '', downloadUrl: '' },
    ]);
    expect(outcome.failedCount).toBe(1);
    expect(outcome.photos[0].uploadState).toBe('failed');
    expect(outcome.photos[0].uploadError).toContain('unavailable');
  });

  it('names the failing photo and its reason so the sync banner is diagnosable', () => {
    const described = describePhotoFailures([
      { ...photo, id: 'ph_orphan', uploadState: 'failed', uploadError: 'Original local image data is unavailable on this device' },
      { ...photo, id: 'ph_ok', uploadState: 'uploaded' },
    ]);
    expect(described).toContain('ph_orphan');
    expect(described).toContain('Original local image data is unavailable');

    // Caps the number of entries so a large batch cannot flood the banner.
    const many = describePhotoFailures(
      ['a', 'b', 'c', 'd'].map((id) => ({
        ...photo,
        id: `ph_${id}`,
        uploadState: 'failed' as const,
        uploadError: 'boom',
      }))
    );
    expect(many).toContain('(+2 more)');

    expect(describePhotoFailures([{ ...photo, uploadState: 'uploaded' }])).toBe('unknown reason');
  });

  it('serializes inline evidence into Firestore metadata and rebuilds a renderable dataUrl', () => {
    const metadata = serializePhotoMetadata(
      [
        {
          ...photo,
          uploadState: 'uploaded',
          storagePath: 'organisations/org_1/inspections/ins_1/ph_inline_1.jpg',
          downloadUrl: '',
          photoData: 'A'.repeat(2000),
          photoBytes: 1500,
        },
      ],
      { orgId: 'org_1', inspectionId: 'ins_1' }
    );

    expect(metadata[0].uploadState).toBe('uploaded');
    expect(metadata[0].photoData).toBe('A'.repeat(2000));
    expect(metadata[0].photoBytes).toBe(1500);

    // Round-trip: what the reader reconstructs from the /photos document.
    const restored = mapRemotePhotos({ photoMetadata: metadata, updatedAt: '2026-11-28T10:20:00.000Z' });
    expect(restored[0].dataUrl).toBe(`data:image/jpeg;base64,${'A'.repeat(2000)}`);
    expect(restored[0].uploadState).toBe('uploaded');
  });

  it('drops inline evidence that would breach the Firestore 1 MiB document limit', () => {
    const metadata = serializePhotoMetadata(
      [
        {
          ...photo,
          uploadState: 'uploaded',
          storagePath: 'organisations/org_1/inspections/ins_1/ph_inline_1.jpg',
          downloadUrl: '',
          photoData: 'A'.repeat(MAX_INLINE_PHOTO_BASE64_CHARS + 1),
        },
      ],
      { orgId: 'org_1', inspectionId: 'ins_1' }
    );

    expect(metadata[0].photoData).toBeUndefined();
    // Evidence is unusable, so it must not claim to be uploaded.
    expect(metadata[0].uploadState).not.toBe('uploaded');
  });
});
