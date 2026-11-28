import { describe, expect, it, vi } from 'vitest';
import {
  mapFirestoreInspectionData,
  mapRemotePhotos,
  processOfflineSyncQueue,
  serializePhotoMetadata,
  SyncConflictError,
  type SyncQueueExecutionDeps,
} from '../../src/services/sync/sync-engine';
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
  queue?: SyncQueueItem[];
  inspections?: InspectionRecord[];
}): {
  deps: SyncQueueExecutionDeps;
  queueMap: Map<string, SyncQueueItem>;
  inspectionMap: Map<string, InspectionRecord>;
  removeSyncItem: ReturnType<typeof vi.fn>;
  enqueueSync: ReturnType<typeof vi.fn>;
  saveInspection: ReturnType<typeof vi.fn>;
} {
  const queueMap = new Map((initial.queue ?? []).map((q) => [q.id, { ...q }]));
  const inspectionMap = new Map((initial.inspections ?? []).map((i) => [i.id, { ...i }]));

  const removeSyncItem = vi.fn(async (id: string) => {
    queueMap.delete(id);
  });
  const enqueueSync = vi.fn(async (item: SyncQueueItem) => {
    queueMap.set(item.id, { ...item });
  });
  const saveInspection = vi.fn(async (rec: InspectionRecord) => {
    inspectionMap.set(rec.id, { ...rec });
  });

  const deps: SyncQueueExecutionDeps = {
    getCurrentUser: () => ({ uid: 'uid_tech_1' }),
    store: {
      getSyncQueue: async () => Array.from(queueMap.values()),
      getInspections: async () => Array.from(inspectionMap.values()),
      getWorkOrders: async () => [],
      getEquipment: async () => [],
      getInferenceLogs: async () => [],
      saveInspection,
      saveWorkOrder: vi.fn(async () => {}),
      saveEquipment: vi.fn(async () => {}),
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
  it('keeps queue item intact and records failure when a queued inspection is missing locally', async () => {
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

  it('removes queue item and persists synced record on successful inspection sync', async () => {
    const localInspection = makeInspection({ id: 'ins_ok_1', version: 1 });
    const queueItem: SyncQueueItem = {
      id: 'q_inspection_ins_ok_1',
      orgId: 'org_1',
      accountScope: 'uid_tech_1',
      entityType: 'inspection',
      entityId: 'ins_ok_1',
      reference: localInspection.reference,
      operation: 'upsert',
      attempts: 0,
      queuedAt: '2026-11-28T08:30:00.000Z',
    };

    const { deps, queueMap, inspectionMap, removeSyncItem } = makeInMemoryDeps({
      queue: [queueItem],
      inspections: [localInspection],
    });
    deps.syncInspection = vi.fn().mockResolvedValue({
      updatedRecord: {
        ...localInspection,
        version: 2,
        syncState: 'synced',
        photoSyncState: 'synced',
      },
      photosUploaded: 1,
      photosFailed: 0,
    });

    const summary = await processOfflineSyncQueue(true, 'org_1', deps);

    expect(summary.syncedCount).toBe(1);
    expect(summary.failedCount).toBe(0);
    expect(summary.photosUploaded).toBe(1);
    expect(removeSyncItem).toHaveBeenCalledWith(queueItem.id);
    expect(queueMap.size).toBe(0);
    expect(inspectionMap.get('ins_ok_1')?.version).toBe(2);
    expect(inspectionMap.get('ins_ok_1')?.syncState).toBe('synced');
  });
});

describe('Canonical Photo Metadata Alignment & Round-Trip', () => {
  it('preserves exact id, capturedAt, mimeType, caption, and uploadState with mixed failed/uploaded photos', () => {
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

    const serialized = serializePhotoMetadata(photos);
    expect(serialized).toHaveLength(2);
    expect(serialized[0]).toEqual({
      id: 'ph_failed_first',
      caption: 'Battery rack lug (upload failed offline)',
      mimeType: 'image/webp',
      capturedAt: '2026-11-28T08:11:00.000Z',
      storagePath: '',
      downloadUrl: '',
      uploadState: 'failed',
    });
    expect(serialized[1]).toEqual({
      id: 'ph_uploaded_second',
      caption: 'Inverter error screen F13',
      mimeType: 'image/png',
      capturedAt: '2026-11-28T08:14:30.000Z',
      storagePath: 'organisations/org_1/inspections/ins_100/ph_uploaded_second.png',
      downloadUrl: 'https://storage.example.test/ph_uploaded_second.png',
      uploadState: 'uploaded',
    });

    const restored = mapRemotePhotos({
      photoMetadata: serialized,
      // Even if legacy arrays exist, canonical photoMetadata is authoritative
      photoCaptions: serialized.map((p) => p.caption),
      photoStoragePaths: serialized.map((p) => p.storagePath),
      photoDownloadUrls: serialized.map((p) => p.downloadUrl),
    });

    expect(restored).toHaveLength(2);
    expect(restored[0].id).toBe('ph_failed_first');
    expect(restored[0].mimeType).toBe('image/webp');
    expect(restored[0].capturedAt).toBe('2026-11-28T08:11:00.000Z');
    expect(restored[0].uploadState).toBe('failed');
    expect(restored[0].downloadUrl).toBeUndefined();

    expect(restored[1].id).toBe('ph_uploaded_second');
    expect(restored[1].mimeType).toBe('image/png');
    expect(restored[1].capturedAt).toBe('2026-11-28T08:14:30.000Z');
    expect(restored[1].caption).toBe('Inverter error screen F13');
    expect(restored[1].storagePath).toBe(
      'organisations/org_1/inspections/ins_100/ph_uploaded_second.png'
    );
    expect(restored[1].downloadUrl).toBe('https://storage.example.test/ph_uploaded_second.png');
    expect(restored[1].uploadState).toBe('uploaded');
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
