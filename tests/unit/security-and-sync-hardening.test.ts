import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertVersionMatch,
  mapFirestoreInspectionData,
  sanitizeStructuredMeasurements,
  SyncConflictError,
} from '../../src/services/sync/sync-engine';
import { computePhotoSyncState } from '../../src/services/storage/photo-storage';

describe('Security & Sync Hardening Invariants', () => {
  it('enforces atomic invite useCount increment via getAfter in firestore.rules', () => {
    const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
    expect(rules).toContain(
      'getAfter(/databases/$(database)/documents/organisations/$(orgId)/invites/$(incoming().inviteCode)).data.useCount == get(/databases/$(database)/documents/organisations/$(orgId)/invites/$(incoming().inviteCode)).data.useCount + 1'
    );
  });

  it('enforces server-authoritative approvedAt == request.time and append-only approvalEvents in firestore.rules', () => {
    const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
    expect(rules).toContain(
      '(incoming().status == \'approved\' && incoming().approvedByUid == request.auth.uid && incoming().approvedAt == request.time)'
    );
    expect(rules).toContain('match /approvalEvents/{eventId}');
    expect(rules).toContain('allow update, delete: if false;');
  });

  it('includes metadata_pending in allowed photoSyncState values in firestore.rules', () => {
    const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
    expect(rules).toContain("['none', 'pending', 'metadata_pending', 'synced', 'failed']");
  });

  it('throws SyncConflictError when local and remote versions diverge', () => {
    expect(() => assertVersionMatch('inspection', 'insp_1', 2, 2)).not.toThrow();
    expect(() => assertVersionMatch('inspection', 'insp_1', 2, 3)).toThrow(SyncConflictError);
  });

  it('computes photo sync states accurately for local, uploaded, and failed photos', () => {
    expect(computePhotoSyncState([])).toBe('none');
    expect(
      computePhotoSyncState([
        {
          id: 'p1',
          dataUrl: 'data:image/jpeg;base64,abc',
          mimeType: 'image/jpeg',
          caption: 'Inverter',
          capturedAt: '2026-11-28T00:00:00Z',
          uploadState: 'uploaded',
          storagePath: 'organisations/org_1/inspections/insp_1/p1.jpg',
        },
      ])
    ).toBe('synced');
    expect(
      computePhotoSyncState([
        {
          id: 'p1',
          dataUrl: 'data:image/jpeg;base64,abc',
          mimeType: 'image/jpeg',
          caption: 'Inverter',
          capturedAt: '2026-11-28T00:00:00Z',
          uploadState: 'failed',
        },
      ])
    ).toBe('failed');
  });

  it('defaults APPCHECK_ENFORCED and REQUIRE_VERIFIED_EMAIL to fail-closed in production in server.ts', () => {
    const serverSrc = readFileSync(resolve(process.cwd(), 'server.ts'), 'utf8');
    expect(serverSrc).toContain("const IS_PRODUCTION = process.env.NODE_ENV === 'production';");
    expect(serverSrc).toContain("process.env.APPCHECK_ENFORCED !== 'false'");
    expect(serverSrc).toContain("process.env.REQUIRE_VERIFIED_EMAIL !== 'false'");
  });

  it('preserves structuredMeasurements and isDemoData through Firestore mapping and rules', () => {
    const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
    expect(rules).toContain("'structuredMeasurements'");
    expect(rules).toContain("'isDemoData'");
    expect(rules).toContain('incoming().isDemoData == existing().isDemoData');

    const sanitized = sanitizeStructuredMeasurements([
      {
        label: 'Battery Voltage',
        value: '49.4',
        unit: 'V',
        point: 'DC bus terminals',
        condition: 'Under 5.8 kW load',
      },
    ]);
    expect(sanitized).toEqual([
      {
        label: 'Battery Voltage',
        value: '49.4',
        unit: 'V',
        point: 'DC bus terminals',
        condition: 'Under 5.8 kW load',
      },
    ]);

    const mapped = mapFirestoreInspectionData(
      {
        id: 'insp_1',
        customerName: 'Test Site',
        isDemoData: true,
        structuredMeasurements: sanitized,
        photoDownloadUrls: ['https://example.com/p1.jpg'],
        photoStoragePaths: ['organisations/org_1/inspections/insp_1/p1.jpg'],
        photoCaptions: ['Terminal view'],
        version: 2,
      },
      'insp_1',
      'org_1'
    );
    expect(mapped.isDemoData).toBe(true);
    expect(mapped.structuredMeasurements).toEqual(sanitized);
    expect(mapped.customerName).toBe('Test Site');
    expect(mapped.photos).toHaveLength(1);
    expect(mapped.photos?.[0]?.caption).toBe('Terminal view');
  });

  it('does not require nonexistent isDemoData on workOrders or equipment update rules', () => {
    const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
    const workOrdersSection = rules.slice(
      rules.indexOf('match /workOrders/{workOrderId}'),
      rules.indexOf('match /equipment/{equipmentId}')
    );
    const equipmentSection = rules.slice(
      rules.indexOf('match /equipment/{equipmentId}'),
      rules.indexOf('match /inferenceLogs/{logId}')
    );
    expect(workOrdersSection).not.toContain('isDemoData');
    expect(equipmentSection).not.toContain('isDemoData');
  });

  it('validates every structured measurement and canonical photoMetadata element in firestore.rules', () => {
    const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
    expect(rules).toContain('function isValidStructuredMeasurement(m)');
    expect(rules).toContain('function areValidStructuredMeasurements(items)');
    expect(rules).toContain('function isValidPhotoMetadataItem(p)');
    expect(rules).toContain('function areValidPhotoMetadataList(items)');
    expect(rules).toContain('areValidStructuredMeasurements(data.structuredMeasurements)');
    expect(rules).toContain("(!('photoMetadata' in data) || areValidPhotoMetadataList(data.photoMetadata))");
  });
});
