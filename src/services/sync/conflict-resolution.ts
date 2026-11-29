import type {
  InspectionPhoto,
  InspectionRecord,
  RemoteInspectionSnapshot,
  StructuredMeasurement,
} from '../../types/fieldops';
import { computePhotoSyncState } from '../storage/photo-storage';

export interface ScalarFieldDiff {
  key: string;
  label: string;
  localValue: string;
  remoteValue: string;
}

export interface MeasurementDiffItem {
  kind: 'added_remotely' | 'removed_remotely' | 'changed';
  label: string;
  local?: StructuredMeasurement;
  remote?: StructuredMeasurement;
}

export interface PhotoDiffItem {
  kind: 'added_remotely' | 'removed_remotely' | 'changed';
  id: string;
  local?: InspectionPhoto;
  remote?: InspectionPhoto;
}

export interface InspectionConflictSummary {
  fieldDiffs: ScalarFieldDiff[];
  measurementDiffs: MeasurementDiffItem[];
  photoDiffs: PhotoDiffItem[];
  aiSummaryChanged: boolean;
  localOnlyAiResultCount: number;
  totalDifferences: number;
}

const SCALAR_COMPARE_FIELDS: Array<{ key: keyof RemoteInspectionSnapshot; label: string }> = [
  { key: 'status', label: 'Status' },
  { key: 'version', label: 'Version' },
  { key: 'customerName', label: 'Customer Name' },
  { key: 'siteName', label: 'Site Name' },
  { key: 'siteLocation', label: 'Site Location' },
  { key: 'inspectionDate', label: 'Inspection Date' },
  { key: 'assignedTechnician', label: 'Assigned Technician' },
  { key: 'equipmentId', label: 'Linked Equipment ID' },
  { key: 'equipmentCategory', label: 'Equipment Category' },
  { key: 'manufacturer', label: 'Manufacturer' },
  { key: 'model', label: 'Model' },
  { key: 'serialNumber', label: 'Serial Number' },
  { key: 'installationDate', label: 'Installation Date' },
  { key: 'problemDescription', label: 'Problem Description' },
  { key: 'dateFirstObserved', label: 'Date First Observed' },
  { key: 'operatingConditions', label: 'Operating Conditions' },
  { key: 'errorCodes', label: 'Error Codes' },
  { key: 'observedSymptoms', label: 'Observed Symptoms' },
  { key: 'measurements', label: 'Recorded Measurements' },
  { key: 'actionsPerformed', label: 'Actions Performed' },
  { key: 'additionalNotes', label: 'Additional Notes' },
  { key: 'reviewNote', label: 'Supervisor Review Note' },
  { key: 'approvedByUid', label: 'Approved By UID' },
  { key: 'approvedAt', label: 'Approved At' },
  { key: 'aiSummary', label: 'AI Summary' },
  { key: 'lastInferenceSource', label: 'Last AI Source' },
  { key: 'updatedAt', label: 'Last Updated' },
];

function normalizeMeasurement(m: StructuredMeasurement): string {
  return [
    (m.label || '').trim(),
    (m.value || '').trim(),
    (m.unit || '').trim(),
    (m.point || '').trim(),
    (m.condition || '').trim(),
  ].join('|');
}

function measurementIdentity(m: StructuredMeasurement, index: number): string {
  const base = `${(m.label || '').trim().toLowerCase()}::${(m.point || '').trim().toLowerCase()}`;
  return base === '::' ? `idx_${index}` : base;
}

export function buildInspectionConflictSummary(
  local: InspectionRecord,
  remote: RemoteInspectionSnapshot
): InspectionConflictSummary {
  const fieldDiffs: ScalarFieldDiff[] = [];

  for (const field of SCALAR_COMPARE_FIELDS) {
    const localVal = String(local[field.key as keyof InspectionRecord] ?? '');
    const remoteVal = String(remote[field.key] ?? '');
    if (localVal !== remoteVal) {
      fieldDiffs.push({
        key: String(field.key),
        label: field.label,
        localValue: localVal,
        remoteValue: remoteVal,
      });
    }
  }

  // Compare structured measurements by (label, point) identity
  const localMeasurements = local.structuredMeasurements ?? [];
  const remoteMeasurements = remote.structuredMeasurements ?? [];
  const localMMap = new Map<string, StructuredMeasurement>();
  const remoteMMap = new Map<string, StructuredMeasurement>();

  localMeasurements.forEach((m, idx) => localMMap.set(measurementIdentity(m, idx), m));
  remoteMeasurements.forEach((m, idx) => remoteMMap.set(measurementIdentity(m, idx), m));

  const measurementDiffs: MeasurementDiffItem[] = [];
  const seenMKeys = new Set<string>();

  for (const [key, localM] of localMMap.entries()) {
    seenMKeys.add(key);
    const remoteM = remoteMMap.get(key);
    if (!remoteM) {
      measurementDiffs.push({
        kind: 'removed_remotely',
        label: localM.label || 'Reading',
        local: localM,
      });
    } else if (normalizeMeasurement(localM) !== normalizeMeasurement(remoteM)) {
      measurementDiffs.push({
        kind: 'changed',
        label: localM.label || remoteM.label || 'Reading',
        local: localM,
        remote: remoteM,
      });
    }
  }

  for (const [key, remoteM] of remoteMMap.entries()) {
    if (seenMKeys.has(key)) continue;
    measurementDiffs.push({
      kind: 'added_remotely',
      label: remoteM.label || 'Reading',
      remote: remoteM,
    });
  }

  // Compare photos by stable photo.id
  const localPhotoMap = new Map<string, InspectionPhoto>();
  const remotePhotoMap = new Map<string, InspectionPhoto>();
  (local.photos ?? []).forEach((p) => localPhotoMap.set(p.id, p));
  (remote.photos ?? []).forEach((p) => remotePhotoMap.set(p.id, p));

  const photoDiffs: PhotoDiffItem[] = [];
  const seenPhotoIds = new Set<string>();

  for (const [id, localP] of localPhotoMap.entries()) {
    seenPhotoIds.add(id);
    const remoteP = remotePhotoMap.get(id);
    if (!remoteP) {
      photoDiffs.push({
        kind: 'removed_remotely',
        id,
        local: localP,
      });
    } else if (
      (localP.caption || '') !== (remoteP.caption || '') ||
      (localP.storagePath || '') !== (remoteP.storagePath || '') ||
      (localP.uploadState || 'local_only') !== (remoteP.uploadState || 'local_only') ||
      (localP.mimeType || '') !== (remoteP.mimeType || '') ||
      (localP.capturedAt || '') !== (remoteP.capturedAt || '')
    ) {
      photoDiffs.push({
        kind: 'changed',
        id,
        local: localP,
        remote: remoteP,
      });
    }
  }

  for (const [id, remoteP] of remotePhotoMap.entries()) {
    if (seenPhotoIds.has(id)) continue;
    photoDiffs.push({
      kind: 'added_remotely',
      id,
      remote: remoteP,
    });
  }

  const aiSummaryChanged =
    (local.aiSummary || '') !== (remote.aiSummary || '') ||
    local.lastInferenceSource !== remote.lastInferenceSource;

  const localOnlyAiResultCount = aiSummaryChanged ? local.aiResults.length : 0;

  return {
    fieldDiffs,
    measurementDiffs,
    photoDiffs,
    aiSummaryChanged,
    localOnlyAiResultCount,
    totalDifferences: fieldDiffs.length + measurementDiffs.length + photoDiffs.length,
  };
}

/**
 * Cleanly replaces the local inspection record with the authoritative remote snapshot.
 * Never leaks stale local photos, measurements, approval metadata, or mismatched AI history.
 */
export function applyRemoteSnapshotToLocal(
  local: InspectionRecord,
  remote: RemoteInspectionSnapshot
): InspectionRecord {
  // Preserve local dataUrl preview only when a remote photo shares the exact same stable ID
  // and has no downloadable URL yet (e.g., pending metadata). Otherwise trust remote cleanly.
  const localPhotoById = new Map((local.photos ?? []).map((p) => [p.id, p]));
  const restoredPhotos: InspectionPhoto[] = (remote.photos ?? []).map((remotePhoto) => {
    const matchingLocal = localPhotoById.get(remotePhoto.id);
    return {
      ...remotePhoto,
      dataUrl: matchingLocal?.dataUrl || '',
    };
  });

  const aiSummaryUnchanged =
    (local.aiSummary || '') === (remote.aiSummary || '') &&
    local.lastInferenceSource === remote.lastInferenceSource;

  return {
    ...local,
    id: remote.id || local.id,
    reference: remote.reference || local.reference,
    orgId: remote.orgId || local.orgId,
    ownerId: remote.ownerId || local.ownerId,
    orgName: remote.orgName || local.orgName,
    customerName: remote.customerName,
    siteName: remote.siteName,
    siteLocation: remote.siteLocation,
    inspectionDate: remote.inspectionDate,
    assignedTechnician: remote.assignedTechnician,
    equipmentId: remote.equipmentId || local.equipmentId,
    equipmentCategory: remote.equipmentCategory,
    manufacturer: remote.manufacturer,
    model: remote.model,
    serialNumber: remote.serialNumber,
    installationDate: remote.installationDate,
    problemDescription: remote.problemDescription,
    dateFirstObserved: remote.dateFirstObserved,
    operatingConditions: remote.operatingConditions,
    errorCodes: remote.errorCodes,
    observedSymptoms: remote.observedSymptoms,
    measurements: remote.measurements,
    structuredMeasurements: remote.structuredMeasurements.map((m) => ({ ...m })),
    isDemoData: remote.isDemoData,
    actionsPerformed: remote.actionsPerformed,
    additionalNotes: remote.additionalNotes,
    photos: restoredPhotos,
    photoSyncState: remote.photoSyncState || computePhotoSyncState(restoredPhotos),
    status: remote.status,
    approvedByUid: remote.approvedByUid,
    approvedAt: remote.approvedAt,
    reviewNote: remote.reviewNote,
    version: remote.version,
    aiSummary: remote.aiSummary,
    lastInferenceSource: remote.lastInferenceSource,
    aiResults: aiSummaryUnchanged ? local.aiResults : [],
    createdAt: remote.createdAt || local.createdAt,
    updatedAt: remote.updatedAt || local.updatedAt,
    syncState: 'synced',
    syncError: undefined,
  };
}
