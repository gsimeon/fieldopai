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

  it('computes photo sync states accurately and requires both storagePath and https downloadUrl for synced', () => {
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
          downloadUrl: 'https://firebasestorage.googleapis.com/v0/b/test/o/p1.jpg',
        },
      ])
    ).toBe('synced');
    // Uploaded photo missing downloadUrl must NOT report synced (matches Firestore rule)
    expect(
      computePhotoSyncState([
        {
          id: 'p_no_url',
          dataUrl: 'data:image/jpeg;base64,abc',
          mimeType: 'image/jpeg',
          caption: 'Inverter without URL',
          capturedAt: '2026-11-28T00:00:00Z',
          uploadState: 'uploaded',
          storagePath: 'organisations/org_1/inspections/insp_1/p_no_url.jpg',
        },
      ])
    ).toBe('pending');
    // Uploaded photo missing storagePath must NOT report synced
    expect(
      computePhotoSyncState([
        {
          id: 'p_no_path',
          dataUrl: 'data:image/jpeg;base64,abc',
          mimeType: 'image/jpeg',
          caption: 'Inverter without path',
          capturedAt: '2026-11-28T00:00:00Z',
          uploadState: 'uploaded',
          downloadUrl: 'https://firebasestorage.googleapis.com/v0/b/test/o/p_no_path.jpg',
        },
      ])
    ).toBe('pending');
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

  it('validates every structured measurement (with technician UID attribution) and canonical photoMetadata element via subcollection rules in firestore.rules', () => {
    const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
    expect(rules).toContain('function isIsoUtcTimestamp(ts)');
    expect(rules).toContain('function isValidPhotoStoragePath(path, orgId, inspectionId)');
    expect(rules).toContain('function isValidStructuredMeasurement(m, expectedUid)');
    expect(rules).toContain("m.value.matches('^-?[0-9]+(\\\\.[0-9]+)?$')");
    expect(rules).toContain('m.capturedByUid == expectedUid');
    expect(rules).toContain('function isValidPhotoMetadataItem(p, orgId, inspectionId)');
    expect(rules).toContain('match /measurements/{measurementId}');
    expect(rules).toContain('match /photos/{photoId}');
    expect(rules).toContain('data.structuredMeasurements is list && data.structuredMeasurements.size() == 0');
    expect(rules).toContain("(!('photoMetadata' in data) || (data.photoMetadata is list && data.photoMetadata.size() == 0))");
  });

  it('aligns server.ts Express JSON body limit with worst-case 3-image Base64 payload budget', () => {
    const serverSrc = readFileSync(resolve(process.cwd(), 'server.ts'), 'utf8');
    expect(serverSrc).toContain('const MAX_IMAGES_PER_REQUEST = 3;');
    expect(serverSrc).toContain('const MAX_DECODED_IMAGE_BYTES = 2.5 * 1024 * 1024;');
    expect(serverSrc).toContain("const EXPRESS_JSON_BODY_LIMIT = '12mb';");
    expect(serverSrc).toContain('app.use(express.json({ limit: EXPRESS_JSON_BODY_LIMIT }));');

    // Mathematical verification: 3 * 2.5 MB * 1.37 Base64 + 64 KB JSON/text overhead < 12 MB
    const worstCaseBytes = Math.ceil(2.5 * 1024 * 1024 * 1.37) * 3 + 64 * 1024;
    const parserLimitBytes = 12 * 1024 * 1024;
    expect(worstCaseBytes).toBeLessThan(parserLimitBytes);
  });

  it('never displays green Synchronised when inspection doc synced but photos are pending, metadata_pending, or failed', async () => {
    const { resolveCompositeSyncStatus } = await import('../../src/components/common/StatusIndicators');

    const pendingPhotos = resolveCompositeSyncStatus('synced', 'pending', true, false);
    expect(pendingPhotos.kind).toBe('partially_uploaded');
    expect(pendingPhotos.color).not.toContain('emerald');

    const metaPending = resolveCompositeSyncStatus('synced', 'metadata_pending', true, false);
    expect(metaPending.kind).toBe('partially_uploaded');
    expect(metaPending.color).not.toContain('emerald');

    const failedPhoto = resolveCompositeSyncStatus('synced', 'failed', true, false);
    expect(failedPhoto.kind).toBe('partially_uploaded');
    expect(failedPhoto.color).toContain('red');

    const allDone = resolveCompositeSyncStatus('synced', 'synced', true, false);
    expect(allDone.kind).toBe('synced');
    expect(allDone.color).toContain('emerald');

    const uploading = resolveCompositeSyncStatus('pending_sync', 'pending', true, true);
    expect(uploading.kind).toBe('uploading');
  });

  it('keeps storage.rules Firestore database ID aligned with firebase-applet-config.json', () => {
    const config = JSON.parse(
      readFileSync(resolve(process.cwd(), 'firebase-applet-config.json'), 'utf8')
    ) as { firestoreDatabaseId?: string };
    const storageRules = readFileSync(resolve(process.cwd(), 'storage.rules'), 'utf8');
    expect(config.firestoreDatabaseId).toBeTruthy();
    expect(storageRules).toContain(`/databases/${config.firestoreDatabaseId}/documents/organisations/`);
  });

  it('enforces mandatory stable equipmentId on inspections and validates optional equipmentId on work orders in firestore.rules', () => {
    const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
    const inspectionSection = rules.slice(
      rules.indexOf('function isValidInspection('),
      rules.indexOf('function isValidWorkOrder(')
    );
    expect(inspectionSection).toContain("'assignedTechnician', 'equipmentId', 'equipmentCategory'");
    expect(inspectionSection).toContain('&& isValidId(data.equipmentId)');
    expect(inspectionSection).not.toContain("data.equipmentId == ''");

    const workOrderSection = rules.slice(
      rules.indexOf('function isValidWorkOrder('),
      rules.indexOf('function isValidEquipment(')
    );
    expect(workOrderSection).toContain(
      "(!('equipmentId' in data) || data.equipmentId == '' || isValidId(data.equipmentId))"
    );
    expect(workOrderSection).toContain("'inspectionId', 'equipmentId', 'orgId'");
  });

  it('maintains a complete cross-platform package-lock.json with zero missing required or optional dependencies', () => {
    const lock = JSON.parse(
      readFileSync(resolve(process.cwd(), 'package-lock.json'), 'utf8')
    ) as {
      packages?: Record<
        string,
        {
          version?: string;
          dependencies?: Record<string, string>;
          optionalDependencies?: Record<string, string>;
        }
      >;
    };
    const pkgs = lock.packages || {};
    const missing: string[] = [];

    for (const [pkgPath, meta] of Object.entries(pkgs)) {
      const checkDep = (dep: string) => {
        let cur = pkgPath;
        while (true) {
          const candidate = cur ? `${cur}/node_modules/${dep}` : `node_modules/${dep}`;
          if (pkgs[candidate]) return true;
          if (!cur) return false;
          const idx = cur.lastIndexOf('/node_modules/');
          cur = idx >= 0 ? cur.slice(0, idx) : '';
        }
      };
      for (const dep of Object.keys(meta.dependencies || {})) {
        if (!checkDep(dep)) missing.push(`${pkgPath} -> ${dep}`);
      }
      for (const dep of Object.keys(meta.optionalDependencies || {})) {
        if (!checkDep(dep)) missing.push(`${pkgPath} -> (opt) ${dep}`);
      }
    }

    expect(missing).toEqual([]);
  });

  it('skips photo uploads and metadata rewrites during supervisor approval lifecycle', async () => {
    const { executeInspectionSyncLifecycle } = await import('../../src/services/sync/sync-engine');
    let uploadCalled = false;
    let commitMetaCalled = false;
    let savedRecord: Record<string, unknown> | null = null;

    const result = await executeInspectionSyncLifecycle(
      {
        id: 'ins_sup_approve_1',
        reference: 'INS-2026-0099',
        orgId: 'org_alpha',
        accountScope: 'uid_sup_alpha',
        createdByUid: 'uid_tech_alpha_1',
        ownerId: 'uid_tech_alpha_1',
        orgName: 'Alpha Solar Services',
        customerName: 'Lekki Hub',
        siteName: 'Block B',
        siteLocation: 'Lagos',
        inspectionDate: '2026-11-29',
        assignedTechnician: 'Chinedu',
        equipmentId: 'eq_inv_001',
        equipmentCategory: 'Inverter',
        manufacturer: 'SolarEdge',
        model: 'SE10K',
        serialNumber: 'SE-123',
        installationDate: '2024-01-01',
        problemDescription: 'Undervoltage trip',
        dateFirstObserved: '2026-11-28',
        operatingConditions: 'Load',
        errorCodes: 'F04',
        observedSymptoms: 'Click',
        measurements: '',
        structuredMeasurements: [
          {
            label: 'Battery Voltage',
            value: '49.4',
            unit: 'V',
            point: 'DC bus',
            condition: 'Load',
            capturedAt: '2026-11-28T10:15:00Z',
            capturedByUid: 'uid_tech_alpha_1',
          },
        ],
        actionsPerformed: '',
        additionalNotes: '',
        photos: [
          {
            id: 'ph_1',
            dataUrl: '',
            mimeType: 'image/jpeg',
            caption: 'Panel',
            capturedAt: '2026-11-28T10:15:00Z',
            uploadState: 'uploaded',
            storagePath: 'organisations/org_alpha/inspections/ins_sup_approve_1/ph_1.jpg',
            downloadUrl: 'https://firebasestorage.googleapis.com/v0/b/test/o/ph_1.jpg',
          },
        ],
        photoSyncState: 'synced',
        status: 'approved',
        aiResults: [],
        aiSummary: '',
        lastInferenceSource: 'NONE',
        reviewNote: 'Approved',
        version: 1,
        syncState: 'pending_sync',
        createdAt: '2026-11-28T10:00:00Z',
        updatedAt: '2026-11-29T10:00:00Z',
      },
      'uid_sup_alpha',
      'org_alpha',
      {
        commitInspectionDoc: async () => ({ ownerId: 'uid_tech_alpha_1', version: 2 }),
        uploadPhotos: async () => {
          uploadCalled = true;
          return { photos: [], photoSyncState: 'none', uploadedCount: 0, failedCount: 0 };
        },
        commitPhotoMetadata: async () => {
          commitMetaCalled = true;
          return 3;
        },
        saveLocalInspection: async (rec) => {
          savedRecord = rec as unknown as Record<string, unknown>;
        },
      }
    );

    expect(uploadCalled).toBe(false);
    expect(commitMetaCalled).toBe(false);
    expect(result.updatedRecord.version).toBe(2);
    expect(result.updatedRecord.ownerId).toBe('uid_tech_alpha_1');
    expect(result.updatedRecord.syncState).toBe('synced');
    expect(savedRecord).not.toBeNull();
  });

  it('downgrades photo uploadState to failed when Storage object verification fails', async () => {
    const { verifyPhotoStorageObjects, computePhotoSyncState } = await import(
      '../../src/services/storage/photo-storage'
    );
    const verified = await verifyPhotoStorageObjects(
      [
        {
          id: 'ph_ok',
          caption: 'OK photo',
          mimeType: 'image/jpeg' as const,
          capturedAt: '2026-11-28T10:15:00Z',
          storagePath: 'organisations/org_alpha/inspections/ins_1/ph_ok.jpg',
          downloadUrl: 'https://firebasestorage.googleapis.com/v0/b/test/o/ph_ok.jpg',
          uploadState: 'uploaded' as const,
        },
        {
          id: 'ph_missing',
          caption: 'Missing photo',
          mimeType: 'image/jpeg' as const,
          capturedAt: '2026-11-28T10:15:00Z',
          storagePath: 'organisations/org_alpha/inspections/ins_1/ph_missing.jpg',
          downloadUrl: 'https://firebasestorage.googleapis.com/v0/b/test/o/ph_missing.jpg',
          uploadState: 'uploaded' as const,
        },
      ],
      async (path) => path.endsWith('ph_ok.jpg')
    );

    expect(verified.downgradedCount).toBe(1);
    expect(verified.photos[0].uploadState).toBe('uploaded');
    expect(verified.photos[1].uploadState).toBe('failed');
    expect(computePhotoSyncState(verified.photos)).toBe('failed');
  });

  it('enqueues failed Storage photo deletions for durable retry and drains them in processOfflineSyncQueue', async () => {
    const { cleanupPrunedStoragePaths, processOfflineSyncQueue } = await import(
      '../../src/services/sync/sync-engine'
    );
    const queue: Array<import('../../src/types/fieldops').SyncQueueItem> = [];
    const stalePath = 'organisations/org_alpha/inspections/ins_1/ph_stale.jpg';

    const cleanupRes = await cleanupPrunedStoragePaths(
      [stalePath],
      'org_alpha',
      'uid_tech_alpha_1',
      async () => {
        throw new Error('Network timeout deleting Storage object');
      },
      async (item) => {
        queue.push(item);
      }
    );

    expect(cleanupRes.deletedCount).toBe(0);
    expect(cleanupRes.queuedForRetryCount).toBe(1);
    expect(queue).toHaveLength(1);
    expect(queue[0].entityType).toBe('storage_photo');
    expect(queue[0].operation).toBe('delete');
    expect(queue[0].storagePath).toBe(stalePath);

    const deletedPaths: string[] = [];
    const summary = await processOfflineSyncQueue(true, 'org_alpha', {
      getCurrentUser: () => ({ uid: 'uid_tech_alpha_1' }),
      store: {
        getSyncQueue: async () => [...queue],
        getInspections: async () => [],
        getWorkOrders: async () => [],
        getEquipment: async () => [],
        getInferenceLogs: async () => [],
        saveInspection: async () => {},
        saveWorkOrder: async () => {},
        saveEquipment: async () => {},
        saveInferenceLog: async () => {},
        enqueueSync: async () => {},
        removeSyncItem: async (id) => {
          const idx = queue.findIndex((q) => q.id === id);
          if (idx >= 0) queue.splice(idx, 1);
        },
      },
      setLastSyncedAt: async () => {},
      deleteStoragePhoto: async (path) => {
        deletedPaths.push(path);
      },
    });

    expect(summary.syncedCount).toBe(1);
    expect(deletedPaths).toEqual([stalePath]);
    expect(queue).toHaveLength(0);
  });

  it('preserves Unclassified priority in validateAndNormalizeAIOutput without manufacturing Medium', async () => {
    const { validateAndNormalizeAIOutput } = await import('../../src/services/ai/ai-schemas');
    const normalized = validateAndNormalizeAIOutput({
      summary: '[Unstructured On-Device Output] Check DC isolator.',
      equipmentClassification: 'Unstructured On-Device Note (Structured Output Unavailable)',
      priorityAssessment: 'Unclassified',
      potentialFaultCategories: [],
      missingInformation: [],
    });
    expect(normalized.priorityAssessment).toBe('Unclassified');
  });
});


