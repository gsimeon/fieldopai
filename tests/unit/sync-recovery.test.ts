import { describe, expect, it, vi } from 'vitest';
import {
  assertVersionMatch,
  buildApprovalEventId,
  executeInspectionSyncLifecycle,
  isScopedPhotoStoragePath,
  isValidIsoUtcCalendarTimestamp,
  mapFirestoreInspectionData,
  mapRemotePhotos,
  processOfflineSyncQueue,
  sanitizeStructuredMeasurements,
  serializePhotoMetadata,
  SyncConflictError,
  validateStructuredMeasurements,
  type SyncQueueExecutionDeps,
} from '../../src/services/sync/sync-engine';
import { computePhotoSyncState } from '../../src/services/storage/photo-storage';
import {
  applyRemoteSnapshotToLocal,
  buildInspectionConflictSummary,
} from '../../src/services/sync/conflict-resolution';
import type {
  InspectionPhoto,
  InspectionRecord,
  RemoteInspectionSnapshot,
  SyncQueueItem,
} from '../../src/types/fieldops';

function makeInspection(overrides: Partial<InspectionRecord> = {}): InspectionRecord {
  return {
    id: 'ins_100',
    reference: 'INS-2026-0100',
    orgId: 'org_1',
    accountScope: 'uid_tech_1',
    createdByUid: 'uid_tech_1',
    ownerId: 'uid_tech_1',
    orgName: 'Helios Grid Services Nigeria',
    customerName: 'Lekki Cold-Chain Hub',
    siteName: 'Block B Inverter Room',
    siteLocation: 'Lekki Phase 1, Lagos',
    inspectionDate: '2026-11-28',
    assignedTechnician: 'Chinedu Okafor',
    equipmentId: 'eq_inv_100',
    equipmentCategory: 'Inverter',
    manufacturer: 'Deye',
    model: 'SUN-12K-SG04LP3-EU',
    serialNumber: 'DY-2025-44109',
    installationDate: '2025-01-18',
    problemDescription: 'Inverter shuts down after 20 minutes under refrigeration load.',
    dateFirstObserved: '2026-11-27',
    operatingConditions: '37°C ambient, 5.8 kW load',
    errorCodes: 'F13',
    observedSymptoms: 'Battery icon flashes red prior to DC trip.',
    measurements: 'Battery Voltage: 49.4 V (DC busbar — Under load)',
    structuredMeasurements: [
      {
        label: 'Battery Voltage',
        value: '49.4',
        unit: 'V',
        point: 'DC busbar terminals',
        condition: 'Under 5.8 kW load',
        capturedAt: '2026-11-28T08:12:00.000Z',
      },
    ],
    isDemoData: false,
    actionsPerformed: 'Verified AC output breaker.',
    additionalNotes: 'Captured offline.',
    photos: [
      {
        id: 'ph_local_1',
        dataUrl: 'data:image/jpeg;base64,AAA',
        mimeType: 'image/jpeg',
        caption: 'Inverter LCD F13 fault',
        capturedAt: '2026-11-28T08:15:00.000Z',
        uploadState: 'local_only',
      },
    ],
    photoSyncState: 'pending',
    status: 'submitted',
    approvedByUid: '',
    approvedAt: '',
    reviewNote: '',
    syncState: 'pending_sync',
    version: 1,
    aiResults: [],
    aiSummary: 'Local summary hypothesis',
    lastInferenceSource: 'ON_DEVICE',
    createdAt: '2026-11-28T08:10:00.000Z',
    updatedAt: '2026-11-28T08:20:00.000Z',
    ...overrides,
  };
}

function makeInMemoryDeps(initial: {
  activeUid?: string;
  queue?: SyncQueueItem[];
  inspections?: InspectionRecord[];
  equipment?: import('../../src/types/fieldops').EquipmentRecord[];
}): {
  deps: SyncQueueExecutionDeps;
  queueMap: Map<string, SyncQueueItem>;
  inspectionMap: Map<string, InspectionRecord>;
  removeSyncItem: ReturnType<typeof vi.fn>;
  enqueueSync: ReturnType<typeof vi.fn>;
  saveInspection: ReturnType<typeof vi.fn>;
} {
  const activeUid = initial.activeUid ?? 'uid_tech_1';
  const queueMap = new Map((initial.queue ?? []).map((q) => [q.id, { ...q }]));
  const inspectionMap = new Map((initial.inspections ?? []).map((i) => [i.id, { ...i }]));
  const equipmentMap = new Map(
    (initial.equipment ?? []).map((e) => [e.id, { ...e }] as const)
  );

  const removeSyncItem = vi.fn(async (id: string) => {
    queueMap.delete(id);
  });
  const enqueueSync = vi.fn(async (item: SyncQueueItem) => {
    queueMap.set(item.id, { ...item });
  });
  const saveInspection = vi.fn(async (rec: InspectionRecord) => {
    inspectionMap.set(rec.id, { ...rec });
  });
  const saveEquipment = vi.fn(async (eq: import('../../src/types/fieldops').EquipmentRecord) => {
    equipmentMap.set(eq.id, { ...eq });
  });

  const deps: SyncQueueExecutionDeps = {
    getCurrentUser: () => ({ uid: activeUid }),
    store: {
      getSyncQueue: async (scope?: string) =>
        Array.from(queueMap.values()).filter((q) => !scope || q.accountScope === scope),
      getInspections: async (scope?: string) =>
        Array.from(inspectionMap.values()).filter((i) => !scope || i.accountScope === scope),
      getWorkOrders: async () => [],
      getEquipment: async (scope?: string) =>
        Array.from(equipmentMap.values()).filter((e) => !scope || e.accountScope === scope),
      getInferenceLogs: async () => [],
      saveInspection,
      saveWorkOrder: vi.fn(async () => {}),
      saveEquipment,
      saveInferenceLog: vi.fn(async () => {}),
      enqueueSync,
      removeSyncItem,
    },
    setLastSyncedAt: vi.fn(async () => {}),
    syncInspection: vi.fn(),
    syncWorkOrder: vi.fn(),
    syncEquipment: vi.fn(),
    syncInferenceLog: vi.fn(),
  };

  return { deps, queueMap, inspectionMap, removeSyncItem, enqueueSync, saveInspection };
}

describe('Offline Sync Queue Behavioural Recovery', () => {
  it('1) keeps queue item intact and records failure when a queued inspection is missing locally', async () => {
    const missingQueueItem: SyncQueueItem = {
      id: 'q_inspection_ins_missing',
      orgId: 'org_1',
      accountScope: 'uid_tech_1',
      entityType: 'inspection',
      entityId: 'ins_missing',
      reference: 'INS-2026-0404',
      operation: 'upsert',
      attempts: 0,
      queuedAt: '2026-11-28T08:00:00.000Z',
    };

    const { deps, queueMap, removeSyncItem, enqueueSync } = makeInMemoryDeps({
      queue: [missingQueueItem],
      inspections: [],
    });

    const summary = await processOfflineSyncQueue(true, 'org_1', deps);

    expect(summary.failedCount).toBe(1);
    expect(summary.syncedCount).toBe(0);
    expect(summary.conflictCount).toBe(0);
    expect(removeSyncItem).not.toHaveBeenCalled();
    expect(enqueueSync).toHaveBeenCalledTimes(1);

    const remaining = queueMap.get(missingQueueItem.id);
    expect(remaining).toBeDefined();
    expect(remaining?.attempts).toBe(1);
    expect(remaining?.lastError).toContain('Queued inspection (ins_missing) was not found in local storage.');
  });

  it('2 & 3) keeps failed Firestore/Storage upload retryable and removes queue item exactly once on retry success', async () => {
    const localInspection = makeInspection({ id: 'ins_retry_1', version: 1 });
    const queueItem: SyncQueueItem = {
      id: 'q_inspection_ins_retry_1',
      orgId: 'org_1',
      accountScope: 'uid_tech_1',
      entityType: 'inspection',
      entityId: 'ins_retry_1',
      reference: localInspection.reference,
      operation: 'upsert',
      attempts: 0,
      queuedAt: '2026-11-28T08:30:00.000Z',
    };

    const { deps, queueMap, inspectionMap, removeSyncItem } = makeInMemoryDeps({
      queue: [queueItem],
      inspections: [localInspection],
    });

    // Attempt 1: transient network / upload failure
    deps.syncInspection = vi
      .fn()
      .mockRejectedValueOnce(new Error('1 photograph(s) failed to upload to Storage.'))
      .mockResolvedValueOnce({
        updatedRecord: {
          ...localInspection,
          version: 2,
          syncState: 'synced',
          photoSyncState: 'synced',
          syncError: undefined,
        },
        photosUploaded: 1,
        photosFailed: 0,
      });

    const firstRun = await processOfflineSyncQueue(true, 'org_1', deps);
    expect(firstRun.failedCount).toBe(1);
    expect(firstRun.syncedCount).toBe(0);
    expect(removeSyncItem).not.toHaveBeenCalled();
    expect(queueMap.get(queueItem.id)?.attempts).toBe(1);
    expect(inspectionMap.get('ins_retry_1')?.syncState).toBe('sync_failed');

    // Attempt 2: network recovers -> succeeds and removes queue item exactly once
    const secondRun = await processOfflineSyncQueue(true, 'org_1', deps);
    expect(secondRun.syncedCount).toBe(1);
    expect(secondRun.failedCount).toBe(0);
    expect(secondRun.photosUploaded).toBe(1);
    expect(removeSyncItem).toHaveBeenCalledTimes(1);
    expect(removeSyncItem).toHaveBeenCalledWith(queueItem.id);
    expect(queueMap.size).toBe(0);
    expect(inspectionMap.get('ins_retry_1')?.version).toBe(2);
    expect(inspectionMap.get('ins_retry_1')?.syncState).toBe('synced');
  });

  it('never lets two concurrent sync runs interleave on the same queued record', async () => {
    const localInspection = makeInspection({ id: 'ins_concurrent_1', version: 1 });
    const queueItem: SyncQueueItem = {
      id: 'q_inspection_ins_concurrent_1',
      orgId: 'org_1',
      accountScope: 'uid_tech_1',
      entityType: 'inspection',
      entityId: 'ins_concurrent_1',
      reference: localInspection.reference,
      operation: 'upsert',
      attempts: 0,
      queuedAt: '2026-11-28T08:30:00.000Z',
    };

    const { deps } = makeInMemoryDeps({
      queue: [queueItem],
      inspections: [localInspection],
    });

    let resolveSync: ((value: unknown) => void) | undefined;
    const syncSpy = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveSync = resolve as (value: unknown) => void;
        })
    );
    deps.syncInspection = syncSpy as unknown as SyncQueueExecutionDeps['syncInspection'];

    // Fire two overlapping passes, exactly as the background flush + manual "Sync Now" do.
    const first = processOfflineSyncQueue(true, 'org_1', deps);
    const second = processOfflineSyncQueue(true, 'org_1', deps);

    // Let the single in-flight pass reach the inspection sync (after its initial reads).
    await vi.waitFor(() => expect(syncSpy).toHaveBeenCalledTimes(1));
    // The overlapping pass must have joined the same run, not started a second one.
    expect(syncSpy).toHaveBeenCalledTimes(1);

    resolveSync?.({
      updatedRecord: { ...localInspection, version: 2, syncState: 'synced' },
      photosUploaded: 1,
      photosFailed: 0,
    });

    const [firstSummary, secondSummary] = await Promise.all([first, second]);
    expect(firstSummary).toEqual(secondSummary);
    expect(firstSummary.syncedCount).toBe(1);
    expect(syncSpy).toHaveBeenCalledTimes(1);
  });

  it('marks local inspection as conflict and preserves queue item when remote version diverges', async () => {
    const localInspection = makeInspection({
      id: 'ins_conflict_1',
      version: 1,
      problemDescription: 'Edited offline on field tablet',
    });
    const queueItem: SyncQueueItem = {
      id: 'q_inspection_ins_conflict_1',
      orgId: 'org_1',
      accountScope: 'uid_tech_1',
      entityType: 'inspection',
      entityId: 'ins_conflict_1',
      reference: localInspection.reference,
      operation: 'upsert',
      attempts: 0,
      queuedAt: '2026-11-28T08:30:00.000Z',
    };

    const { deps, queueMap, inspectionMap, removeSyncItem } = makeInMemoryDeps({
      queue: [queueItem],
      inspections: [localInspection],
    });
    deps.syncInspection = vi
      .fn()
      .mockRejectedValue(new SyncConflictError('inspection', 'ins_conflict_1', 1, 3));

    const summary = await processOfflineSyncQueue(true, 'org_1', deps);

    expect(summary.conflictCount).toBe(1);
    expect(summary.failedCount).toBe(0);
    expect(summary.syncedCount).toBe(0);
    expect(removeSyncItem).not.toHaveBeenCalled();

    const saved = inspectionMap.get('ins_conflict_1');
    expect(saved?.syncState).toBe('conflict');
    expect(saved?.problemDescription).toBe('Edited offline on field tablet');
    expect(saved?.syncError).toContain('local base version (1) does not match remote version (3)');

    const queued = queueMap.get(queueItem.id);
    expect(queued?.attempts).toBe(1);
    expect(queued?.lastError).toContain('Sync conflict');
  });

  it('4) generates deterministic idempotent approval event IDs so retries never create duplicate audit events', () => {
    const first = buildApprovalEventId(4, 'approved');
    const retry = buildApprovalEventId(4, 'approved');
    expect(first).toBe('evt_v4_approved');
    expect(retry).toBe(first);
    expect(buildApprovalEventId(4, 'under_review')).toBe('evt_v4_review');
  });

  it('5) enforces account isolation so switching users on a shared device never syncs another user’s queued records', async () => {
    const userAInspection = makeInspection({
      id: 'ins_user_a',
      accountScope: 'uid_user_a',
      ownerId: 'uid_user_a',
      createdByUid: 'uid_user_a',
    });
    const userAQueueItem: SyncQueueItem = {
      id: 'q_inspection_ins_user_a',
      orgId: 'org_a',
      accountScope: 'uid_user_a',
      entityType: 'inspection',
      entityId: 'ins_user_a',
      reference: userAInspection.reference,
      operation: 'upsert',
      attempts: 0,
      queuedAt: '2026-11-28T08:00:00.000Z',
    };

    const { deps, queueMap, removeSyncItem } = makeInMemoryDeps({
      activeUid: 'uid_user_b',
      queue: [userAQueueItem],
      inspections: [userAInspection],
    });

    const summary = await processOfflineSyncQueue(true, 'org_b', deps);

    expect(summary.syncedCount).toBe(0);
    expect(summary.failedCount).toBe(0);
    expect(deps.syncInspection).not.toHaveBeenCalled();
    expect(removeSyncItem).not.toHaveBeenCalled();
    expect(queueMap.has(userAQueueItem.id)).toBe(true);
  });

  it('6) rejects syncing an inspection that lacks a valid mandatory equipmentId before touching Firestore', async () => {
    const missingEquipmentInspection = makeInspection({
      id: 'ins_no_eq',
      equipmentId: '',
    });
    const commitInspectionDoc = vi.fn();

    await expect(
      executeInspectionSyncLifecycle(missingEquipmentInspection, 'uid_tech_1', 'org_1', {
        commitInspectionDoc,
        uploadPhotos: vi.fn(),
        commitPhotoMetadata: vi.fn(),
        saveLocalInspection: vi.fn(),
      })
    ).rejects.toThrow(/valid registered equipmentId/i);

    expect(commitInspectionDoc).not.toHaveBeenCalled();
  });

  it('7) processes queued equipment registrations before dependent inspections so offline-created assets sync first', async () => {
    const callOrder: string[] = [];
    const localInspection = makeInspection({ id: 'ins_dep_1', equipmentId: 'eq_new_1' });
    const inspectionQueueItem: SyncQueueItem = {
      id: 'q_inspection_ins_dep_1',
      orgId: 'org_1',
      accountScope: 'uid_tech_1',
      entityType: 'inspection',
      entityId: 'ins_dep_1',
      reference: localInspection.reference,
      operation: 'upsert',
      attempts: 0,
      queuedAt: '2026-11-28T08:00:00.000Z',
    };
    const equipmentQueueItem: SyncQueueItem = {
      id: 'q_equipment_eq_new_1',
      orgId: 'org_1',
      accountScope: 'uid_tech_1',
      entityType: 'equipment',
      entityId: 'eq_new_1',
      reference: 'Deye SUN-12K',
      operation: 'upsert',
      attempts: 0,
      queuedAt: '2026-11-28T08:01:00.000Z',
    };

    const { deps } = makeInMemoryDeps({
      queue: [{ ...inspectionQueueItem }, { ...equipmentQueueItem }],
      inspections: [localInspection],
      equipment: [
        {
          id: 'eq_new_1',
          orgId: 'org_1',
          accountScope: 'uid_tech_1',
          createdByUid: 'uid_tech_1',
          ownerId: 'uid_tech_1',
          orgName: 'Helios Grid',
          category: 'Inverter',
          manufacturer: 'Deye',
          model: 'SUN-12K',
          serialNumber: 'DY-99',
          customerName: 'Lekki Hub',
          siteName: 'Block B',
          siteLocation: 'Lagos',
          installationDate: '2025-01-01',
          status: 'Needs Inspection',
          syncState: 'pending_sync',
          version: 1,
          createdAt: '2026-11-28T08:00:00.000Z',
          updatedAt: '2026-11-28T08:00:00.000Z',
        },
      ],
    });
    deps.syncEquipment = vi.fn(async (eq) => {
      callOrder.push(`equipment:${eq.id}`);
      return { ...eq, syncState: 'synced' as const };
    });
    deps.syncInspection = vi.fn(async (ins) => {
      callOrder.push(`inspection:${ins.id}`);
      return {
        updatedRecord: { ...ins, syncState: 'synced' as const },
        photosUploaded: 0,
        photosFailed: 0,
      };
    });

    const summary = await processOfflineSyncQueue(true, 'org_1', deps);
    expect(summary.syncedCount).toBe(2);
    expect(summary.failedCount).toBe(0);
    expect(callOrder).toEqual(['equipment:eq_new_1', 'inspection:ins_dep_1']);
  });
});

describe('Structured Measurement Application-Boundary Validation', () => {
  it('accepts valid numeric solar measurements with context, timestamp, and technician identity, and rejects malformed or impossible readings', () => {
    const ok = validateStructuredMeasurements([
      {
        label: 'Battery Voltage',
        value: '49.4',
        unit: 'V',
        point: 'DC busbar terminals',
        condition: 'Under 5.8 kW load',
        capturedAt: '2026-11-28T08:12:00.000Z',
        capturedByUid: 'uid_tech_1',
      },
    ]);
    expect(ok.valid).toBe(true);
    expect(ok.fieldErrors).toEqual({});

    const nonNumeric = validateStructuredMeasurements([
      {
        label: 'Battery Voltage',
        value: '49.4V approx',
        unit: 'V',
        point: 'DC busbar',
        condition: 'Under load',
      },
    ]);
    expect(nonNumeric.valid).toBe(false);
    expect(nonNumeric.errors[0]).toMatch(/valid numeric reading/i);
    expect(nonNumeric.fieldErrors['Battery Voltage']).toMatch(/valid numeric reading/i);

    const impossibleTemp = validateStructuredMeasurements([
      {
        label: 'Ambient Temperature',
        value: '950',
        unit: '°C',
        point: 'Inverter room',
        condition: 'Afternoon',
      },
    ]);
    expect(impossibleTemp.valid).toBe(false);
    expect(impossibleTemp.errors[0]).toMatch(/plausible solar temperature bounds/i);

    const badTimestamp = validateStructuredMeasurements([
      {
        label: 'PV Input Voltage',
        value: '320',
        unit: 'V',
        capturedAt: 'not-a-timestamp',
      },
    ]);
    expect(badTimestamp.valid).toBe(false);
    expect(badTimestamp.errors[0]).toMatch(/ISO-8601 UTC/i);

    // Impossible calendar dates matching regex syntax must also be rejected semantically
    expect(isValidIsoUtcCalendarTimestamp('2026-02-30T12:00:00.000Z')).toBe(false);
    expect(isValidIsoUtcCalendarTimestamp('2026-04-31T00:00:00.000Z')).toBe(false);
    expect(isValidIsoUtcCalendarTimestamp('2026-13-01T00:00:00.000Z')).toBe(false);
    expect(isValidIsoUtcCalendarTimestamp('2026-11-28T08:12:00.000Z')).toBe(true);

    // Leap years, fractional seconds, and malformed time bounds
    expect(isValidIsoUtcCalendarTimestamp('2024-02-29T12:00:00.000Z')).toBe(true);
    expect(isValidIsoUtcCalendarTimestamp('2028-02-29T23:59:59.999Z')).toBe(true);
    expect(isValidIsoUtcCalendarTimestamp('2025-02-29T12:00:00.000Z')).toBe(false);
    expect(isValidIsoUtcCalendarTimestamp('2100-02-29T00:00:00.000Z')).toBe(false);
    expect(isValidIsoUtcCalendarTimestamp('2026-11-28T08:12:00Z')).toBe(true);
    expect(isValidIsoUtcCalendarTimestamp('2026-11-28T08:12:00.5Z')).toBe(true);
    expect(isValidIsoUtcCalendarTimestamp('2026-11-28T08:12:00.12Z')).toBe(true);
    expect(isValidIsoUtcCalendarTimestamp('2026-11-28T08:12:00.123Z')).toBe(true);
    expect(isValidIsoUtcCalendarTimestamp('2026-11-28T08:12:00.1234Z')).toBe(false);
    expect(isValidIsoUtcCalendarTimestamp('2026-11-28T24:00:00.000Z')).toBe(false);
    expect(isValidIsoUtcCalendarTimestamp('2026-11-28T12:60:00.000Z')).toBe(false);
    expect(isValidIsoUtcCalendarTimestamp('2026-11-28T12:00:60.000Z')).toBe(false);
    expect(isValidIsoUtcCalendarTimestamp('2026-11-28T12:00:00+01:00')).toBe(false);

    const impossibleDate = validateStructuredMeasurements([
      {
        label: 'Battery Current',
        value: '0',
        unit: 'A',
        capturedAt: '2026-02-30T12:00:00.000Z',
      },
    ]);
    expect(impossibleDate.valid).toBe(false);

    // Actual zero reading is valid and preserved
    const validZero = validateStructuredMeasurements([
      {
        label: 'Battery Current',
        value: '0',
        unit: 'A',
        point: 'DC busbar',
        condition: 'No-load / at rest',
        capturedAt: '2026-11-28T08:12:00.000Z',
        capturedByUid: 'uid_tech_1',
      },
    ]);
    expect(validZero.valid).toBe(true);
  });

  it('strict sanitization throws a clear error instead of silently discarding invalid measurements', () => {
    expect(() =>
      sanitizeStructuredMeasurements(
        [
          {
            label: 'Battery Voltage',
            value: 'bad-reading',
            unit: 'V',
          },
        ],
        { strict: true }
      )
    ).toThrow(/Invalid electrical measurement/i);

    const clean = sanitizeStructuredMeasurements(
      [
        {
          label: 'Battery Voltage',
          value: '49.4',
          unit: 'V',
          point: 'DC busbar',
          condition: 'Under load',
          capturedAt: '2026-11-28T08:12:00.000Z',
          capturedByUid: 'uid_tech_1',
        },
      ],
      { strict: true }
    );
    expect(clean[0].capturedByUid).toBe('uid_tech_1');
    expect(clean[0].capturedAt).toBe('2026-11-28T08:12:00.000Z');
  });
});

describe('Canonical Photo Metadata Alignment & Relational Integrity', () => {
  it('enforces org/inspection storagePath scoping and requires path + https URL for uploaded state', () => {
    expect(
      isScopedPhotoStoragePath(
        'organisations/org_1/inspections/ins_100/ph_1.jpg',
        'org_1',
        'ins_100'
      )
    ).toBe(true);
    expect(
      isScopedPhotoStoragePath(
        'organisations/org_OTHER/inspections/ins_100/ph_1.jpg',
        'org_1',
        'ins_100'
      )
    ).toBe(false);
    expect(
      isScopedPhotoStoragePath(
        'organisations/org_1/inspections/ins_OTHER/ph_1.jpg',
        'org_1',
        'ins_100'
      )
    ).toBe(false);

    const serialized = serializePhotoMetadata(
      [
        {
          id: 'ph_spoofed_path',
          dataUrl: 'data:image/jpeg;base64,AAA',
          mimeType: 'image/jpeg',
          caption: 'Cross-inspection path must be stripped',
          capturedAt: '2026-11-28T08:15:00.000Z',
          storagePath: 'organisations/org_1/inspections/ins_OTHER/ph_spoofed.jpg',
          downloadUrl: 'https://storage.example.test/ph_spoofed.jpg',
          uploadState: 'uploaded',
        },
        {
          id: 'ph_missing_url',
          dataUrl: '',
          mimeType: 'image/jpeg',
          caption: 'Missing downloadUrl cannot stay uploaded',
          capturedAt: '2026-11-28T08:16:00.000Z',
          storagePath: 'organisations/org_1/inspections/ins_100/ph_missing_url.jpg',
          downloadUrl: '',
          uploadState: 'uploaded',
        },
      ],
      { orgId: 'org_1', inspectionId: 'ins_100' }
    );

    expect(serialized[0].storagePath).toBe('');
    expect(serialized[0].uploadState).toBe('local_only');
    expect(serialized[1].uploadState).toBe('failed');
    // Summary computed from canonical serialized photoMetadata never disagrees with Firestore rules
    expect(computePhotoSyncState([serialized[0]])).toBe('pending');
    expect(computePhotoSyncState([serialized[1]])).toBe('failed');
  });

  it('preserves exact id, capturedAt, mimeType, caption, uploadState, keeps downloadUrl distinct from local dataUrl, and leaves no stale metadata when photos are deleted or replaced', () => {
    const photos: InspectionPhoto[] = [
      {
        id: 'ph_failed_first',
        dataUrl: 'data:image/webp;base64,BBB',
        mimeType: 'image/webp',
        caption: 'Battery rack lug (upload failed offline)',
        capturedAt: '2026-11-28T08:11:00.000Z',
        uploadState: 'failed',
      },
      {
        id: 'ph_uploaded_second',
        dataUrl: 'data:image/png;base64,CCC',
        mimeType: 'image/png',
        caption: 'Inverter error screen F13',
        capturedAt: '2026-11-28T08:14:30.000Z',
        storagePath: 'organisations/org_1/inspections/ins_100/ph_uploaded_second.png',
        downloadUrl: 'https://storage.example.test/ph_uploaded_second.png',
        uploadState: 'uploaded',
      },
    ];

    const serialized = serializePhotoMetadata(photos, {
      orgId: 'org_1',
      inspectionId: 'ins_100',
    });
    expect(serialized).toHaveLength(2);

    const restored = mapRemotePhotos({
      photoMetadata: serialized,
      photoCaptions: serialized.map((p) => p.caption),
      photoStoragePaths: serialized.map((p) => p.storagePath),
      photoDownloadUrls: serialized.map((p) => p.downloadUrl),
    });

    expect(restored).toHaveLength(2);
    expect(restored[0].id).toBe('ph_failed_first');
    expect(restored[0].mimeType).toBe('image/webp');
    expect(restored[0].capturedAt).toBe('2026-11-28T08:11:00.000Z');
    expect(restored[0].uploadState).toBe('failed');
    expect(restored[0].dataUrl).toBe('');
    expect(restored[0].downloadUrl).toBeUndefined();

    expect(restored[1].id).toBe('ph_uploaded_second');
    expect(restored[1].mimeType).toBe('image/png');
    expect(restored[1].capturedAt).toBe('2026-11-28T08:14:30.000Z');
    expect(restored[1].caption).toBe('Inverter error screen F13');
    expect(restored[1].storagePath).toBe(
      'organisations/org_1/inspections/ins_100/ph_uploaded_second.png'
    );
    expect(restored[1].downloadUrl).toBe('https://storage.example.test/ph_uploaded_second.png');
    expect(restored[1].dataUrl).toBe(''); // Remote-only photo must NOT spoof local dataUrl
    expect(restored[1].uploadState).toBe('uploaded');

    // Deleting ph_failed_first and replacing with ph_replacement_3 leaves zero stale metadata
    const afterReplacement = serializePhotoMetadata(
      [
        photos[1],
        {
          id: 'ph_replacement_3',
          dataUrl: 'data:image/jpeg;base64,DDD',
          mimeType: 'image/jpeg',
          caption: 'Clean battery terminal after retorque',
          capturedAt: '2026-11-28T08:40:00.000Z',
          storagePath: 'organisations/org_1/inspections/ins_100/ph_replacement_3.jpg',
          downloadUrl: 'https://storage.example.test/ph_replacement_3.jpg',
          uploadState: 'uploaded',
        },
      ],
      { orgId: 'org_1', inspectionId: 'ins_100' }
    );
    expect(afterReplacement.map((p) => p.id)).toEqual(['ph_uploaded_second', 'ph_replacement_3']);
    expect(afterReplacement.some((p) => p.id === 'ph_failed_first')).toBe(false);
  });
});

describe('Complete Conflict Comparison & Remote Snapshot Replacement', () => {
  it('diffs measurements, photos by ID, approval metadata, and AI summary, and cleanly replaces local state', () => {
    const local = makeInspection({
      version: 1,
      status: 'submitted',
      aiSummary: 'Local on-device summary',
      lastInferenceSource: 'ON_DEVICE',
      aiResults: [
        {
          id: 'ai_local_1',
          task: 'structure_notes',
          taskLabel: 'Structure Inspection Notes',
          configuredMode: 'ONLY_ON_DEVICE',
          actualSource: 'FORCED_ON_DEVICE',
          engine: 'FIREBASE_AI_LOGIC',
          modelLabel: 'Gemini Nano',
          durationMs: 120,
          timestamp: '2026-11-28T08:19:00.000Z',
          output: {
            summary: 'Local on-device summary',
            equipmentClassification: 'Hybrid Inverter',
            priorityAssessment: 'High',
            potentialFaultCategories: ['DC sag'],
            missingInformation: [],
            inspectionChecklist: ['Isolate DC'],
            requiredToolsAndParts: ['Multimeter'],
            safetyPrecautions: ['LOTO'],
            escalationRecommendation: 'Escalate',
            confidenceLimitations: 'Draft',
            photoFindings: '',
          },
          savedToInspection: true,
          technicianEdited: false,
        },
      ],
    });

    const remote: RemoteInspectionSnapshot = mapFirestoreInspectionData(
      {
        ...local,
        version: 3,
        status: 'approved',
        approvedByUid: 'uid_sup_9',
        approvedAt: '2026-11-28T09:00:00.000Z',
        reviewNote: 'Supervisor verified thermal lug image.',
        aiSummary: 'Remote cloud multimodal summary',
        lastInferenceSource: 'IN_CLOUD',
        updatedAt: '2026-11-28T09:00:05.000Z',
        structuredMeasurements: [
          {
            label: 'Battery Voltage',
            value: '46.8',
            unit: 'V',
            point: 'DC busbar terminals',
            condition: 'Under 5.8 kW load',
          },
          {
            label: 'Enclosure Temp',
            value: '48',
            unit: '°C',
            point: 'Heat sink fin',
            condition: 'Under 5.8 kW load',
          },
        ],
        photoMetadata: [
          {
            id: 'ph_remote_thermal',
            caption: 'Supervisor thermal confirmation',
            mimeType: 'image/png',
            capturedAt: '2026-11-28T08:55:00.000Z',
            storagePath: 'organisations/org_1/inspections/ins_100/ph_remote_thermal.png',
            downloadUrl: 'https://storage.example.test/ph_remote_thermal.png',
            uploadState: 'uploaded',
          },
        ],
      },
      local.id,
      local.orgId
    );

    const diff = buildInspectionConflictSummary(local, remote);
    expect(diff.fieldDiffs.some((d) => d.key === 'status')).toBe(true);
    expect(diff.fieldDiffs.some((d) => d.key === 'approvedByUid')).toBe(true);
    expect(diff.fieldDiffs.some((d) => d.key === 'aiSummary')).toBe(true);
    expect(diff.measurementDiffs).toHaveLength(2); // 1 changed + 1 added_remotely
    expect(diff.photoDiffs).toHaveLength(2); // ph_local_1 removed_remotely + ph_remote_thermal added_remotely
    expect(diff.localOnlyAiResultCount).toBe(1);

    const replaced = applyRemoteSnapshotToLocal(local, remote);
    expect(replaced.version).toBe(3);
    expect(replaced.status).toBe('approved');
    expect(replaced.approvedByUid).toBe('uid_sup_9');
    expect(replaced.approvedAt).toBe('2026-11-28T09:00:00.000Z');
    expect(replaced.reviewNote).toBe('Supervisor verified thermal lug image.');
    expect(replaced.structuredMeasurements).toHaveLength(2);
    expect(replaced.structuredMeasurements?.[0].value).toBe('46.8');
    expect(replaced.photos).toHaveLength(1);
    expect(replaced.photos[0].id).toBe('ph_remote_thermal');
    expect(replaced.photos[0].mimeType).toBe('image/png');
    expect(replaced.aiSummary).toBe('Remote cloud multimodal summary');
    expect(replaced.aiResults).toEqual([]); // stale local AI history cleared cleanly
    expect(replaced.syncState).toBe('synced');
    expect(replaced.syncError).toBeUndefined();
  });
});

describe('Full Photo Synchronisation & Recovery Lifecycle', () => {
  it('preserves uploaded photo URLs and bumped version when Storage upload succeeds but Firestore metadata commit fails, then recovers cleanly after simulated browser restart without re-uploading', async () => {
    const localInspection = makeInspection({
      id: 'ins_meta_fail',
      version: 1,
      photos: [
        {
          id: 'ph_1',
          dataUrl: 'data:image/jpeg;base64,AAA',
          mimeType: 'image/jpeg',
          caption: 'Inverter fault screen F13',
          capturedAt: '2026-11-28T08:15:00.000Z',
          uploadState: 'local_only',
        },
      ],
      photoSyncState: 'pending',
    });

    const queueItem: SyncQueueItem = {
      id: 'q_inspection_ins_meta_fail',
      orgId: 'org_1',
      accountScope: 'uid_tech_1',
      entityType: 'inspection',
      entityId: 'ins_meta_fail',
      reference: localInspection.reference,
      operation: 'upsert',
      attempts: 0,
      queuedAt: '2026-11-28T08:16:00.000Z',
    };

    // Simulated persistent remote Firestore state & Storage upload tracker
    let remoteVersion = 0;
    let remotePhotoSyncState: string = 'none';
    let failNextMetadataCommit = true;
    const uploadedPhotoIds: string[] = [];

    const { deps, queueMap, inspectionMap, removeSyncItem } = makeInMemoryDeps({
      queue: [queueItem],
      inspections: [localInspection],
    });

    const wiredSyncInspection = (rec: InspectionRecord, uid: string, orgId: string) =>
      executeInspectionSyncLifecycle(rec, uid, orgId, {
        commitInspectionDoc: async ({ record, initialPhotoSyncState }) => {
          if (remoteVersion > 0 && record.version !== remoteVersion) {
            throw new SyncConflictError('inspection', record.id, record.version, remoteVersion);
          }
          remoteVersion = remoteVersion === 0 ? 1 : remoteVersion + 1;
          remotePhotoSyncState = initialPhotoSyncState || 'none';
          return { ownerId: uid, version: remoteVersion };
        },
        uploadPhotos: async (targetOrgId, inspectionId, photos) => {
          let uploadedCount = 0;
          const out = photos.map((p) => {
            if (p.uploadState === 'uploaded' && p.storagePath && p.downloadUrl) {
              return p; // Already uploaded -> do NOT re-upload
            }
            uploadedPhotoIds.push(p.id);
            uploadedCount += 1;
            return {
              ...p,
              storagePath: `organisations/${targetOrgId}/inspections/${inspectionId}/${p.id}.jpg`,
              downloadUrl: `https://storage.example.test/${p.id}.jpg`,
              uploadState: 'uploaded' as const,
              uploadError: undefined,
            };
          });
          return {
            photos: out,
            photoSyncState: computePhotoSyncState(out),
            uploadedCount,
            failedCount: 0,
          };
        },
        commitPhotoMetadata: async ({ expectedVersion, photoSyncState }) => {
          if (failNextMetadataCommit) {
            failNextMetadataCommit = false;
            throw new Error('Firestore metadata transaction timed out offline');
          }
          if (expectedVersion !== remoteVersion) {
            throw new SyncConflictError('inspection', 'ins_meta_fail', expectedVersion, remoteVersion);
          }
          remoteVersion += 1;
          remotePhotoSyncState = photoSyncState;
          return remoteVersion;
        },
        saveLocalInspection: async (updated) => {
          inspectionMap.set(updated.id, { ...updated });
        },
      });

    deps.syncInspection = wiredSyncInspection;

    // Attempt 1: Doc created (v1), photo uploaded to Storage, metadata commit fails
    const attempt1 = await processOfflineSyncQueue(true, 'org_1', deps);
    expect(attempt1.failedCount).toBe(1);
    expect(attempt1.syncedCount).toBe(0);
    expect(removeSyncItem).not.toHaveBeenCalled();
    expect(uploadedPhotoIds).toEqual(['ph_1']);

    // Crucial invariant: processOfflineSyncQueue MUST NOT clobber the uploaded photo metadata or bumped version!
    const persistedAfterCrash = inspectionMap.get('ins_meta_fail')!;
    expect(persistedAfterCrash.syncState).toBe('sync_failed');
    expect(persistedAfterCrash.photoSyncState).toBe('metadata_pending');
    expect(persistedAfterCrash.version).toBe(1);
    expect(persistedAfterCrash.photos[0].uploadState).toBe('uploaded');
    expect(persistedAfterCrash.photos[0].storagePath).toBe(
      'organisations/org_1/inspections/ins_meta_fail/ph_1.jpg'
    );
    expect(persistedAfterCrash.photos[0].downloadUrl).toBe('https://storage.example.test/ph_1.jpg');

    // Simulate closing and reopening the browser (fresh deps seeded strictly from persisted IndexedDB state)
    const restarted = makeInMemoryDeps({
      queue: Array.from(queueMap.values()),
      inspections: Array.from(inspectionMap.values()),
    });
    restarted.deps.syncInspection = (rec, uid, orgId) =>
      executeInspectionSyncLifecycle(rec, uid, orgId, {
        commitInspectionDoc: async ({ record, initialPhotoSyncState }) => {
          if (record.version !== remoteVersion) {
            throw new SyncConflictError('inspection', record.id, record.version, remoteVersion);
          }
          remoteVersion += 1;
          remotePhotoSyncState = initialPhotoSyncState || 'none';
          return { ownerId: uid, version: remoteVersion };
        },
        uploadPhotos: async (_o, _i, photos) => {
          let uploadedCount = 0;
          const out = photos.map((p) => {
            if (p.uploadState === 'uploaded' && p.storagePath && p.downloadUrl) {
              return p;
            }
            uploadedPhotoIds.push(p.id);
            uploadedCount += 1;
            return p;
          });
          return {
            photos: out,
            photoSyncState: computePhotoSyncState(out),
            uploadedCount,
            failedCount: 0,
          };
        },
        commitPhotoMetadata: async () => {
          throw new Error('Should not need redundant Step 3 transaction when Step 1 already synced metadata');
        },
        saveLocalInspection: async (updated) => {
          restarted.inspectionMap.set(updated.id, { ...updated });
        },
      });

    // Attempt 2 after reconnect: commits synced metadata in Step 1 without re-uploading ph_1
    const attempt2 = await processOfflineSyncQueue(true, 'org_1', restarted.deps);
    expect(attempt2.syncedCount).toBe(1);
    expect(attempt2.failedCount).toBe(0);
    expect(attempt2.conflictCount).toBe(0);
    expect(uploadedPhotoIds).toEqual(['ph_1']); // Never re-uploaded!
    expect(remotePhotoSyncState).toBe('synced');
    expect(restarted.queueMap.size).toBe(0);
    expect(restarted.inspectionMap.get('ins_meta_fail')?.syncState).toBe('synced');
    expect(restarted.inspectionMap.get('ins_meta_fail')?.photoSyncState).toBe('synced');
  });

  it('marks conflict and preserves uploaded photo URLs when a supervisor modifies the inspection while photo upload is in-flight', async () => {
    const localInspection = makeInspection({ id: 'ins_sup_race', version: 1 });
    const queueItem: SyncQueueItem = {
      id: 'q_inspection_ins_sup_race',
      orgId: 'org_1',
      accountScope: 'uid_tech_1',
      entityType: 'inspection',
      entityId: 'ins_sup_race',
      reference: localInspection.reference,
      operation: 'upsert',
      attempts: 0,
      queuedAt: '2026-11-28T08:16:00.000Z',
    };

    const { deps, queueMap, inspectionMap, removeSyncItem } = makeInMemoryDeps({
      queue: [queueItem],
      inspections: [localInspection],
    });

    deps.syncInspection = (rec, uid, orgId) =>
      executeInspectionSyncLifecycle(rec, uid, orgId, {
        commitInspectionDoc: async () => ({ ownerId: uid, version: 2 }),
        uploadPhotos: async (targetOrgId, inspectionId, photos) => {
          const out = photos.map((p) => ({
            ...p,
            storagePath: `organisations/${targetOrgId}/inspections/${inspectionId}/${p.id}.jpg`,
            downloadUrl: `https://storage.example.test/${p.id}.jpg`,
            uploadState: 'uploaded' as const,
          }));
          return {
            photos: out,
            photoSyncState: computePhotoSyncState(out),
            uploadedCount: out.length,
            failedCount: 0,
          };
        },
        // Supervisor concurrently edited the inspection to v3 while photo upload was in progress
        commitPhotoMetadata: async ({ expectedVersion }) => {
          throw new SyncConflictError('inspection', 'ins_sup_race', expectedVersion, 3);
        },
        saveLocalInspection: async (updated) => {
          inspectionMap.set(updated.id, { ...updated });
        },
      });

    const summary = await processOfflineSyncQueue(true, 'org_1', deps);
    expect(summary.conflictCount).toBe(1);
    expect(summary.syncedCount).toBe(0);
    expect(removeSyncItem).not.toHaveBeenCalled();
    expect(queueMap.has(queueItem.id)).toBe(true);

    const saved = inspectionMap.get('ins_sup_race')!;
    expect(saved.syncState).toBe('conflict');
    expect(saved.photoSyncState).toBe('metadata_pending');
    expect(saved.version).toBe(2);
    expect(saved.photos[0].uploadState).toBe('uploaded');
    expect(saved.photos[0].downloadUrl).toBe('https://storage.example.test/ph_local_1.jpg');
  });

  it('bases the photo metadata commit on the version just written, not the stale local record version', async () => {
    const localInspection = makeInspection({ id: 'ins_version_base', version: 1 });
    const receivedExpectedVersions: number[] = [];

    const result = await executeInspectionSyncLifecycle(
      localInspection,
      'uid_tech_1',
      'org_1',
      {
        // Remote already had v1 from a previous attempt, so this write lands as v2.
        commitInspectionDoc: async () => ({ ownerId: 'uid_tech_1', version: 2 }),
        uploadPhotos: async (targetOrgId, inspectionId, photos) => {
          const out = photos.map((p) => ({
            ...p,
            storagePath: `organisations/${targetOrgId}/inspections/${inspectionId}/${p.id}.jpg`,
            downloadUrl: `https://storage.example.test/${p.id}.jpg`,
            uploadState: 'uploaded' as const,
          }));
          return {
            photos: out,
            photoSyncState: computePhotoSyncState(out),
            uploadedCount: out.length,
            failedCount: 0,
          };
        },
        commitPhotoMetadata: async ({ expectedVersion }) => {
          receivedExpectedVersions.push(expectedVersion);
          // Firestore would reject a stale base: local v1 vs remote v2.
          expect(() => assertVersionMatch('inspection', 'ins_version_base', expectedVersion, 2)).not.toThrow();
          return expectedVersion + 1;
        },
        saveLocalInspection: vi.fn(),
      }
    );

    expect(receivedExpectedVersions).toEqual([2]);
    expect(result.updatedRecord.version).toBe(3);
    expect(result.updatedRecord.syncState).toBe('synced');
    expect(result.photosUploaded).toBeGreaterThan(0);
  });

  it('keeps inspection unsynced on partial photo failure and uploads only the failed photo on retry (or clean replacement after deletion)', async () => {
    const localInspection = makeInspection({
      id: 'ins_partial_photos',
      version: 1,
      photos: [
        {
          id: 'ph_ok',
          dataUrl: 'data:image/jpeg;base64,AAA',
          mimeType: 'image/jpeg',
          caption: 'Inverter nameplate',
          capturedAt: '2026-11-28T08:15:00.000Z',
          uploadState: 'local_only',
        },
        {
          id: 'ph_flaky',
          dataUrl: 'data:image/jpeg;base64,BBB',
          mimeType: 'image/jpeg',
          caption: 'Battery lug close-up',
          capturedAt: '2026-11-28T08:16:00.000Z',
          uploadState: 'local_only',
        },
      ],
      photoSyncState: 'pending',
    });

    const queueItem: SyncQueueItem = {
      id: 'q_inspection_ins_partial_photos',
      orgId: 'org_1',
      accountScope: 'uid_tech_1',
      entityType: 'inspection',
      entityId: 'ins_partial_photos',
      reference: localInspection.reference,
      operation: 'upsert',
      attempts: 0,
      queuedAt: '2026-11-28T08:17:00.000Z',
    };

    let remoteVersion = 0;
    let flakyShouldFail = true;
    const uploadAttempts: string[] = [];
    let lastCommittedPhotoIds: string[] = [];

    const { deps, queueMap, inspectionMap } = makeInMemoryDeps({
      queue: [queueItem],
      inspections: [localInspection],
    });

    deps.syncInspection = (rec, uid, orgId) =>
      executeInspectionSyncLifecycle(rec, uid, orgId, {
        commitInspectionDoc: async ({ record }) => {
          if (remoteVersion > 0 && record.version !== remoteVersion) {
            throw new SyncConflictError('inspection', record.id, record.version, remoteVersion);
          }
          remoteVersion = remoteVersion === 0 ? 1 : remoteVersion + 1;
          return { ownerId: uid, version: remoteVersion };
        },
        uploadPhotos: async (targetOrgId, inspectionId, photos) => {
          let uploadedCount = 0;
          let failedCount = 0;
          const out = photos.map((p) => {
            if (p.uploadState === 'uploaded' && p.storagePath && p.downloadUrl) {
              return p;
            }
            uploadAttempts.push(p.id);
            if (p.id === 'ph_flaky' && flakyShouldFail) {
              flakyShouldFail = false;
              failedCount += 1;
              return {
                ...p,
                uploadState: 'failed' as const,
                uploadError: 'Temporary Storage timeout',
              };
            }
            uploadedCount += 1;
            return {
              ...p,
              storagePath: `organisations/${targetOrgId}/inspections/${inspectionId}/${p.id}.jpg`,
              downloadUrl: `https://storage.example.test/${p.id}.jpg`,
              uploadState: 'uploaded' as const,
              uploadError: undefined,
            };
          });
          return {
            photos: out,
            photoSyncState: computePhotoSyncState(out),
            uploadedCount,
            failedCount,
          };
        },
        commitPhotoMetadata: async ({ expectedVersion, finalPhotoMetadata }) => {
          if (expectedVersion !== remoteVersion) {
            throw new SyncConflictError('inspection', 'ins_partial_photos', expectedVersion, remoteVersion);
          }
          remoteVersion += 1;
          lastCommittedPhotoIds = finalPhotoMetadata.map((m) => m.id);
          return remoteVersion;
        },
        saveLocalInspection: async (updated) => {
          inspectionMap.set(updated.id, { ...updated });
        },
      });

    // Run 1: ph_ok uploads, ph_flaky fails -> MUST NOT report synced
    const run1 = await processOfflineSyncQueue(true, 'org_1', deps);
    expect(run1.failedCount).toBe(1);
    expect(run1.syncedCount).toBe(0);
    expect(queueMap.size).toBe(1);

    const midState = inspectionMap.get('ins_partial_photos')!;
    expect(midState.syncState).toBe('sync_failed');
    expect(midState.photoSyncState).toBe('failed');
    expect(midState.photos[0].uploadState).toBe('uploaded');
    expect(midState.photos[1].uploadState).toBe('failed');

    // Technician deletes ph_flaky and replaces it with a clearer shot ph_replacement before retrying
    inspectionMap.set('ins_partial_photos', {
      ...midState,
      photos: [
        midState.photos[0],
        {
          id: 'ph_replacement',
          dataUrl: 'data:image/jpeg;base64,CCC',
          mimeType: 'image/jpeg',
          caption: 'Battery lug close-up (retaken)',
          capturedAt: '2026-11-28T08:22:00.000Z',
          uploadState: 'local_only',
        },
      ],
    });

    // Run 2: uploads ONLY ph_replacement (never re-uploads ph_ok), commits clean metadata with zero stale ph_flaky
    const run2 = await processOfflineSyncQueue(true, 'org_1', deps);
    expect(run2.syncedCount).toBe(1);
    expect(run2.failedCount).toBe(0);
    expect(run2.photosUploaded).toBe(1);
    expect(uploadAttempts).toEqual(['ph_ok', 'ph_flaky', 'ph_replacement']);
    expect(lastCommittedPhotoIds).toEqual(['ph_ok', 'ph_replacement']);
    expect(queueMap.size).toBe(0);
    expect(inspectionMap.get('ins_partial_photos')?.syncState).toBe('synced');
    expect(inspectionMap.get('ins_partial_photos')?.photoSyncState).toBe('synced');
  });
});

