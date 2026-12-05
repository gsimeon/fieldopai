import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase/client';
import { localStore, setMetaValue } from '../storage/indexeddb';
import {
  computePhotoSyncState,
  deletePhotoFromStorage,
  estimateBase64DecodedBytes,
  MAX_INLINE_PHOTO_BASE64_CHARS,
  uploadInspectionPhotosToStorage,
  verifyPhotoStorageObjects,
} from '../storage/photo-storage';
import { clampString } from '../ai/ai-schemas';
import type {
  EquipmentRecord,
  InferenceLogEntry,
  InspectionPhoto,
  InspectionRecord,
  PhotoSyncSummaryState,
  PhotoUploadState,
  RemoteInspectionSnapshot,
  SyncedPhotoMetadata,
  SyncQueueItem,
  UserProfileRecord,
  UserRole,
  WorkOrderRecord,
} from '../../types/fieldops';

export interface SyncRunSummary {
  syncedCount: number;
  failedCount: number;
  conflictCount: number;
  photosUploaded: number;
  photosFailed: number;
  skippedReason?: string;
  lastSyncedAt?: string;
}

export class SyncConflictError extends Error {
  readonly entityType: string;
  readonly entityId: string;
  readonly localVersion: number;
  readonly remoteVersion: number;

  constructor(entityType: string, entityId: string, localVersion: number, remoteVersion: number) {
    super(
      `Sync conflict on ${entityType} ${entityId}: local base version (${localVersion}) does not match remote version (${remoteVersion}).`
    );
    this.name = 'SyncConflictError';
    this.entityType = entityType;
    this.entityId = entityId;
    this.localVersion = localVersion;
    this.remoteVersion = remoteVersion;
  }
}

export function assertVersionMatch(
  entityType: string,
  entityId: string,
  localVersion: number,
  remoteVersion: number
): void {
  if (remoteVersion !== localVersion) {
    throw new SyncConflictError(entityType, entityId, localVersion, remoteVersion);
  }
}

const ISO_UTC_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const NUMERIC_READING_REGEX = /^-?\d+(?:\.\d+)?$/;
const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export function isValidIsoUtcCalendarTimestamp(ts: string): boolean {
  if (!ISO_UTC_REGEX.test(ts)) return false;
  const parsedMs = Date.parse(ts);
  if (Number.isNaN(parsedMs)) return false;
  // Verify exact calendar date/time round-trip so impossible dates (e.g. 2026-02-30) do not silently roll over
  return new Date(parsedMs).toISOString().startsWith(ts.slice(0, 19));
}

function normalizeIsoUtc(raw: unknown, fallback?: string): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (isValidIsoUtcCalendarTimestamp(trimmed)) return trimmed;
    if (!ISO_UTC_REGEX.test(trimmed)) {
      const parsed = Date.parse(trimmed);
      if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
    }
  }
  return fallback ?? new Date().toISOString();
}

export function isScopedPhotoStoragePath(
  storagePath: string,
  orgId: string,
  inspectionId: string
): boolean {
  if (!storagePath || storagePath.length > 400) return false;
  const prefix = `organisations/${orgId}/inspections/${inspectionId}/`;
  if (!storagePath.startsWith(prefix)) return false;
  const filename = storagePath.slice(prefix.length);
  return /^[a-zA-Z0-9._-]+$/.test(filename);
}

function checkUnitPlausibility(num: number, unit: string, label: string): string | null {
  if (!Number.isFinite(num)) {
    return `Measurement "${label}" must be a finite numeric value.`;
  }
  const u = unit.trim().toLowerCase();
  if (u === '°c' || u === 'c') {
    if (num < -50 || num > 250) {
      return `Measurement "${label}" (${num} ${unit}) is outside plausible solar temperature bounds (-50 to 250 °C).`;
    }
  } else if (u === 'v') {
    if (num < -2000 || num > 2000) {
      return `Measurement "${label}" (${num} V) is outside plausible solar voltage bounds (-2000 to 2000 V).`;
    }
  } else if (u === 'a') {
    if (num < -2000 || num > 2000) {
      return `Measurement "${label}" (${num} A) is outside plausible solar current bounds (-2000 to 2000 A).`;
    }
  } else if (u === 'kw') {
    if (num < 0 || num > 10000) {
      return `Measurement "${label}" (${num} kW) is outside plausible power bounds (0 to 10,000 kW).`;
    }
  } else if (u === '%') {
    if (num < 0 || num > 100) {
      return `Measurement "${label}" (${num}%) must be between 0 and 100%.`;
    }
  } else if (u === 'ω' || u === 'ohm' || u === 'ohms') {
    if (num < 0 || num > 10_000_000) {
      return `Measurement "${label}" (${num} ${unit}) must be between 0 and 10,000,000 Ω.`;
    }
  } else if (Math.abs(num) > 100_000) {
    return `Measurement "${label}" (${num}) exceeds plausible field reading range.`;
  }
  return null;
}

export function validateStructuredMeasurements(
  items: InspectionRecord['structuredMeasurements']
): { valid: boolean; errors: string[]; fieldErrors: Record<string, string> } {
  const errors: string[] = [];
  const fieldErrors: Record<string, string> = {};
  if (!Array.isArray(items)) return { valid: true, errors, fieldErrors };
  if (items.length > 20) {
    errors.push('At most 20 structured electrical measurements may be recorded per inspection.');
  }
  const recordErr = (key: string, msg: string) => {
    errors.push(msg);
    if (!fieldErrors[key]) fieldErrors[key] = msg;
  };
  items.slice(0, 20).forEach((item, idx) => {
    const label = (item?.label || '').trim();
    const errKey = label || `#${idx + 1}`;
    const value = (item?.value || '').trim();
    const unit = (item?.unit || '').trim();
    const point = (item?.point || '').trim();
    const condition = (item?.condition || '').trim();
    const capturedAt = typeof item?.capturedAt === 'string' ? item.capturedAt.trim() : '';
    const capturedByUid = typeof item?.capturedByUid === 'string' ? item.capturedByUid.trim() : '';

    if (!label || label.length > 80) {
      recordErr(errKey, `Measurement #${idx + 1} requires a label between 1 and 80 characters.`);
    }
    if (!value || value.length > 40) {
      recordErr(errKey, `Measurement "${errKey}" requires a value between 1 and 40 characters.`);
    } else if (!NUMERIC_READING_REGEX.test(value)) {
      recordErr(errKey, `Measurement "${errKey}" must be a valid numeric reading (got "${value}").`);
    } else {
      const plausibilityErr = checkUnitPlausibility(Number(value), unit, errKey);
      if (plausibilityErr) {
        recordErr(errKey, plausibilityErr);
      }
    }
    if (unit.length > 24) {
      recordErr(errKey, `Measurement "${errKey}" unit exceeds 24 characters.`);
    }
    if (point.length > 80) {
      recordErr(errKey, `Measurement "${errKey}" measurement point exceeds 80 characters.`);
    }
    if (condition.length > 80) {
      recordErr(errKey, `Measurement "${errKey}" operating condition exceeds 80 characters.`);
    }
    if (capturedAt && !isValidIsoUtcCalendarTimestamp(capturedAt)) {
      recordErr(errKey, `Measurement "${errKey}" has an invalid ISO-8601 UTC capture timestamp.`);
    }
    if (capturedByUid && !SAFE_ID_REGEX.test(capturedByUid)) {
      recordErr(errKey, `Measurement "${errKey}" has an invalid technician identity.`);
    }
  });
  return { valid: errors.length === 0, errors, fieldErrors };
}

export function sanitizeStructuredMeasurements(
  items: InspectionRecord['structuredMeasurements'],
  options?: { strict?: boolean }
): Array<{
  label: string;
  value: string;
  unit: string;
  point: string;
  condition: string;
  capturedAt?: string;
  capturedByUid?: string;
}> {
  if (!Array.isArray(items)) return [];
  if (options?.strict) {
    const check = validateStructuredMeasurements(items);
    if (!check.valid) {
      throw new Error(`Invalid electrical measurement: ${check.errors[0]}`);
    }
  }
  return items
    .filter((item) => item && typeof item.label === 'string' && typeof item.value === 'string')
    .slice(0, 20)
    .map((item) => {
      const rawCapturedAt =
        typeof item.capturedAt === 'string' && item.capturedAt.trim().length > 0
          ? normalizeIsoUtc(item.capturedAt)
          : undefined;
      const rawCapturedByUid =
        typeof item.capturedByUid === 'string' && SAFE_ID_REGEX.test(item.capturedByUid.trim())
          ? item.capturedByUid.trim()
          : undefined;
      return {
        label: clampString(item.label, 80),
        value: clampString(item.value.trim(), 40),
        unit: clampString(item.unit || '', 24),
        point: clampString(item.point || '', 80),
        condition: clampString(item.condition || '', 80),
        ...(rawCapturedAt ? { capturedAt: rawCapturedAt } : {}),
        ...(rawCapturedByUid ? { capturedByUid: rawCapturedByUid } : {}),
      };
    });
}

export function buildApprovalEventId(
  version: number,
  decision: 'approved' | 'under_review'
): string {
  const safeVer = Math.max(1, Math.floor(version || 1));
  return `evt_v${safeVer}_${decision === 'approved' ? 'approved' : 'review'}`;
}

const VALID_PHOTO_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const VALID_UPLOAD_STATES = new Set<PhotoUploadState>([
  'local_only',
  'uploading',
  'uploaded',
  'failed',
]);

function normalizeFirestoreTimestamp(value: unknown, fallback = ''): string {
  if (typeof value === 'object' && value !== null && 'toDate' in value && typeof (value as { toDate?: unknown }).toDate === 'function') {
    try {
      return ((value as { toDate: () => Date }).toDate()).toISOString();
    } catch {
      return fallback;
    }
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return value;
  }
  return fallback;
}

function sanitizePhotoId(rawId: unknown, fallbackIndex: number): string {
  const cleaned =
    typeof rawId === 'string' ? rawId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) : '';
  return cleaned.length > 0 ? cleaned : `ph_${fallbackIndex}`;
}

export function serializePhotoMetadata(
  photos: InspectionPhoto[],
  scope?: { orgId: string; inspectionId: string }
): SyncedPhotoMetadata[] {
  if (!Array.isArray(photos)) return [];
  return photos.slice(0, 20).map((p, idx) => {
    const mimeType = (
      VALID_PHOTO_MIMES.has(p.mimeType) ? p.mimeType : 'image/jpeg'
    ) as SyncedPhotoMetadata['mimeType'];
    const rawStoragePath = clampString(p.storagePath || '', 400);
    const storagePath =
      scope && rawStoragePath && !isScopedPhotoStoragePath(rawStoragePath, scope.orgId, scope.inspectionId)
        ? ''
        : rawStoragePath;
    const rawDownloadUrl = clampString(p.downloadUrl || '', 1000);
    const downloadUrl = rawDownloadUrl.startsWith('https://') ? rawDownloadUrl : '';

    // Inline evidence: the Base64 payload travels in the /photos document because Firebase
    // Storage requires the Blaze plan. Only keep it when it still fits the document budget.
    const candidateInlineData = clampString(
      (p as InspectionPhoto & { photoData?: string }).photoData || '',
      MAX_INLINE_PHOTO_BASE64_CHARS + 1
    );
    const inlinePhotoData =
      candidateInlineData && candidateInlineData.length <= MAX_INLINE_PHOTO_BASE64_CHARS
        ? candidateInlineData
        : '';
    const inlinePhotoBytes = inlinePhotoData
      ? (p as InspectionPhoto & { photoBytes?: number }).photoBytes ||
        estimateBase64DecodedBytes(inlinePhotoData)
      : 0;

    const hasValidRemoteEvidence = Boolean(storagePath && (downloadUrl || inlinePhotoData));
    let uploadState: PhotoUploadState =
      p.uploadState && VALID_UPLOAD_STATES.has(p.uploadState)
        ? p.uploadState
        : hasValidRemoteEvidence
          ? 'uploaded'
          : 'local_only';

    // Relational integrity: never mark a photo as 'uploaded' unless it actually carries
    // recoverable evidence (a scoped storagePath plus either inline bytes or an https downloadUrl).
    if (uploadState === 'uploaded' && !hasValidRemoteEvidence) {
      uploadState = p.dataUrl ? 'local_only' : 'failed';
    }

    return {
      id: sanitizePhotoId(p.id, idx),
      caption: clampString(p.caption || 'Field photo', 180),
      mimeType,
      capturedAt: normalizeIsoUtc(p.capturedAt),
      storagePath,
      downloadUrl,
      uploadState,
      ...(inlinePhotoData ? { photoData: inlinePhotoData, photoBytes: inlinePhotoBytes } : {}),
    };
  });
}

/**
 * Builds a human-readable reason for failed photographs so the sync banner names the actual
 * cause (e.g. "ph_1: Original local image data is unavailable") instead of a bare count that
 * forces the operator to dig through device storage to find out what went wrong.
 */
export function describePhotoFailures(photos: InspectionPhoto[], maxEntries = 2): string {
  const failed = (photos || []).filter((p) => p.uploadState === 'failed');
  if (failed.length === 0) return 'unknown reason';
  const entries = failed.slice(0, maxEntries).map((p) => {
    const reason = (p.uploadError || 'no detail recorded').replace(/\s+/g, ' ').trim();
    return `${p.id}: ${reason}`;
  });
  const remaining = failed.length - entries.length;
  return remaining > 0 ? `${entries.join('; ')} (+${remaining} more)` : entries.join('; ');
}

export function mapRemotePhotos(data: Record<string, unknown>): InspectionPhoto[] {
  const fallbackCapturedAt =
    normalizeFirestoreTimestamp(data.updatedAt) ||
    normalizeFirestoreTimestamp(data.createdAt) ||
    new Date().toISOString();

  // Preferred canonical model: array of structured photoMetadata objects
  if (Array.isArray(data.photoMetadata) && data.photoMetadata.length > 0) {
    return (data.photoMetadata as Array<Record<string, unknown>>)
      .filter((item) => item && typeof item === 'object')
      .slice(0, 20)
      .map((item, idx) => {
        const downloadUrl = typeof item.downloadUrl === 'string' ? item.downloadUrl : '';
        const storagePath = typeof item.storagePath === 'string' ? item.storagePath : '';
        const rawState = item.uploadState as PhotoUploadState | undefined;
        const uploadState: PhotoUploadState =
          rawState && VALID_UPLOAD_STATES.has(rawState)
            ? rawState
            : downloadUrl
              ? 'uploaded'
              : 'local_only';
        const mimeType =
          typeof item.mimeType === 'string' && VALID_PHOTO_MIMES.has(item.mimeType)
            ? item.mimeType
            : 'image/jpeg';

        // Inline evidence travels in the /photos document; rebuild a renderable data URL from it so
        // the photograph is visible on any device, not just the one that captured it.
        const inlineData =
          typeof item.photoData === 'string' && item.photoData.length >= 32 ? item.photoData : '';
        const inlineDataUrl = inlineData ? `data:${mimeType};base64,${inlineData}` : '';

        return {
          id: sanitizePhotoId(item.id, idx),
          // Keep dataUrl empty for URL-only photos so UI can distinguish local copies from cloud URLs
          dataUrl: inlineDataUrl,
          downloadUrl: downloadUrl || undefined,
          storagePath: storagePath || undefined,
          mimeType,
          caption: typeof item.caption === 'string' && item.caption.trim() ? item.caption : 'Synced field photograph',
          capturedAt:
            typeof item.capturedAt === 'string' && item.capturedAt.trim()
              ? item.capturedAt
              : fallbackCapturedAt,
          uploadState,
        };
      });
  }

  // Legacy backwards-compatible fallback for older Firestore documents without photoMetadata
  const remoteUrls = Array.isArray(data.photoDownloadUrls)
    ? (data.photoDownloadUrls as string[])
    : [];
  const remotePaths = Array.isArray(data.photoStoragePaths)
    ? (data.photoStoragePaths as string[])
    : [];
  const remoteCaptions = Array.isArray(data.photoCaptions)
    ? (data.photoCaptions as string[])
    : [];
  const count = Math.min(20, Math.max(remoteUrls.length, remotePaths.length, remoteCaptions.length));

  const photos: InspectionPhoto[] = [];
  for (let idx = 0; idx < count; idx += 1) {
    const url = typeof remoteUrls[idx] === 'string' ? remoteUrls[idx] : '';
    const path = typeof remotePaths[idx] === 'string' ? remotePaths[idx] : '';
    const caption =
      typeof remoteCaptions[idx] === 'string' && remoteCaptions[idx].trim()
        ? remoteCaptions[idx]
        : 'Synced field photograph';
    if (!url && !path && !caption) continue;
    photos.push({
      id: `ph_legacy_${idx}`,
      dataUrl: '',
      downloadUrl: url || undefined,
      storagePath: path || undefined,
      mimeType: 'image/jpeg',
      caption,
      capturedAt: fallbackCapturedAt,
      uploadState: url ? 'uploaded' : 'local_only',
    });
  }
  return photos;
}

export function mapFirestoreInspectionData(
  data: Record<string, unknown>,
  inspectionId: string,
  orgId: string
): RemoteInspectionSnapshot {
  const photos = mapRemotePhotos(data);
  return {
    id: String(data.id || inspectionId),
    reference: String(data.reference || inspectionId),
    orgId: String(data.orgId || orgId),
    ownerId: String(data.ownerId || ''),
    orgName: String(data.orgName || 'Helios Grid Services Nigeria'),
    customerName: String(data.customerName || ''),
    siteName: String(data.siteName || ''),
    siteLocation: String(data.siteLocation || ''),
    inspectionDate: String(data.inspectionDate || ''),
    assignedTechnician: String(data.assignedTechnician || ''),
    equipmentId:
      typeof data.equipmentId === 'string' && SAFE_ID_REGEX.test(data.equipmentId.trim())
        ? data.equipmentId.trim()
        : '',
    equipmentCategory: (data.equipmentCategory as InspectionRecord['equipmentCategory']) || 'Inverter',
    manufacturer: String(data.manufacturer || ''),
    model: String(data.model || ''),
    serialNumber: String(data.serialNumber || ''),
    installationDate: String(data.installationDate || ''),
    problemDescription: String(data.problemDescription || ''),
    dateFirstObserved: String(data.dateFirstObserved || ''),
    operatingConditions: String(data.operatingConditions || ''),
    errorCodes: String(data.errorCodes || ''),
    observedSymptoms: String(data.observedSymptoms || ''),
    measurements: String(data.measurements || ''),
    structuredMeasurements: sanitizeStructuredMeasurements(
      data.structuredMeasurements as InspectionRecord['structuredMeasurements']
    ),
    isDemoData: Boolean(data.isDemoData),
    actionsPerformed: String(data.actionsPerformed || ''),
    additionalNotes: String(data.additionalNotes || ''),
    photos,
    photoSyncState:
      (data.photoSyncState as InspectionRecord['photoSyncState']) ||
      computePhotoSyncState(photos),
    status: (data.status as InspectionRecord['status']) || 'submitted',
    reviewNote: String(data.reviewNote || ''),
    approvedByUid: String(data.approvedByUid || ''),
    approvedAt: normalizeFirestoreTimestamp(data.approvedAt, ''),
    version: Number(data.version || 1),
    aiSummary: String(data.aiSummary || ''),
    lastInferenceSource:
      (data.lastInferenceSource as InspectionRecord['lastInferenceSource']) || 'NONE',
    createdAt: normalizeFirestoreTimestamp(data.createdAt, ''),
    updatedAt: normalizeFirestoreTimestamp(data.updatedAt, ''),
  };
}

export function buildMeasurementDocId(index: number): string {
  return `m_${String(Math.max(0, Math.floor(index))).padStart(2, '0')}`;
}

async function fetchInspectionSubcollections(
  orgId: string,
  inspectionId: string
): Promise<{
  measurements: NonNullable<InspectionRecord['structuredMeasurements']>;
  photos: InspectionPhoto[];
}> {
  if (!db || !orgId || !inspectionId) {
    return { measurements: [], photos: [] };
  }
  const [measSnap, photoSnap] = await Promise.all([
    getDocs(collection(db, 'organisations', orgId, 'inspections', inspectionId, 'measurements')),
    getDocs(collection(db, 'organisations', orgId, 'inspections', inspectionId, 'photos')),
  ]);
  const measurements = sanitizeStructuredMeasurements(
    measSnap.docs
      .slice()
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((d) => d.data() as NonNullable<InspectionRecord['structuredMeasurements']>[number])
  );
  const photos = mapRemotePhotos({
    photoMetadata: photoSnap.docs
      .slice()
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((d) => d.data()),
  });
  return { measurements, photos };
}

export async function fetchRemoteInspectionSnapshot(
  orgId: string,
  inspectionId: string
): Promise<RemoteInspectionSnapshot | null> {
  if (!db || !orgId || !inspectionId) return null;
  const snap = await getDoc(doc(db, 'organisations', orgId, 'inspections', inspectionId));
  if (!snap.exists()) return null;
  const base = mapFirestoreInspectionData(snap.data() as Record<string, unknown>, inspectionId, orgId);
  const sub = await fetchInspectionSubcollections(orgId, inspectionId);
  return {
    ...base,
    structuredMeasurements:
      sub.measurements.length > 0 ? sub.measurements : base.structuredMeasurements,
    photos: sub.photos.length > 0 ? sub.photos : base.photos,
  };
}

export function buildDeterministicOrgId(uid: string): string {
  const safeUid = uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'default';
  return `org_${safeUid}`;
}

export function buildSyncQueueKey(
  entityType: SyncQueueItem['entityType'],
  entityId: string
): string {
  return `q_${entityType}_${entityId}`;
}

/**
 * Ensures the signed-in user has:
 * 1) Private profile at users/{uid}
 * 2) An organisation at organisations/{orgId}
 * 3) Verified membership document at organisations/{orgId}/members/{uid}
 * On first sign-in, creates organisation + supervisor membership atomically via writeBatch so Firestore rules' getAfter check succeeds cleanly.
 */
export async function ensureUserProfileAndOrgInFirestore(
  preferredOrgName: string,
  userOverride?: { uid: string; displayName?: string | null; email?: string | null } | null
): Promise<UserProfileRecord | null> {
  const user = userOverride || auth.currentUser;
  if (!user) return null;

  const userRef = doc(db, 'users', user.uid);
  const displayName = clampString(user.displayName || 'Field Technician', 120) || 'Field Technician';
  const email = clampString(user.email || 'user@fieldops.local', 200);
  const cleanOrgName = clampString(preferredOrgName || 'Helios Grid Services Nigeria', 120);

  try {
    const userSnap = await getDoc(userRef);
    let orgId = buildDeterministicOrgId(user.uid);
    let orgName = cleanOrgName;

    if (userSnap.exists()) {
      const data = userSnap.data();
      orgId = String(data.defaultOrgId || orgId);
      orgName = String(data.orgName || cleanOrgName);
    }

    const orgRef = doc(db, 'organisations', orgId);
    const memberRef = doc(db, 'organisations', orgId, 'members', user.uid);

    let role: UserRole = 'technician';
    const memberSnap = await getDoc(memberRef).catch(() => null);

    if (memberSnap && memberSnap.exists()) {
      const mData = memberSnap.data();
      role = mData.role === 'supervisor' ? 'supervisor' : 'technician';
    } else {
      // Atomic bootstrap: create user's personal organisation + supervisor membership + user profile
      const batch = writeBatch(db);
      const nowTs = serverTimestamp();

      if (!userSnap.exists()) {
        batch.set(userRef, {
          uid: user.uid,
          displayName,
          email,
          defaultOrgId: orgId,
          orgName,
          createdAt: nowTs,
          updatedAt: nowTs,
        });
      }

      batch.set(orgRef, {
        id: orgId,
        name: orgName,
        createdByUid: user.uid,
        createdAt: nowTs,
        updatedAt: nowTs,
      });

      batch.set(memberRef, {
        uid: user.uid,
        orgId,
        displayName,
        role: 'supervisor',
        joinedAt: nowTs,
        updatedAt: nowTs,
      });

      await batch.commit();
      role = 'supervisor';
    }

    return {
      uid: user.uid,
      displayName,
      email,
      orgId,
      orgName,
      role,
      isAuthenticated: true,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${user.uid}|organisations`);
  }
}

export async function queueEntityForSync(
  entityType: SyncQueueItem['entityType'],
  entityId: string,
  reference: string,
  orgId: string,
  accountScope: string
): Promise<void> {
  const item: SyncQueueItem = {
    id: buildSyncQueueKey(entityType, entityId),
    orgId,
    accountScope,
    entityType,
    entityId,
    reference,
    operation: 'upsert',
    attempts: 0,
    queuedAt: new Date().toISOString(),
  };
  await localStore.enqueueSync(item);
}

export async function cleanupPrunedStoragePaths(
  paths: string[],
  orgId: string,
  accountScope: string,
  deleteFn: (storagePath: string) => Promise<void> = deletePhotoFromStorage,
  enqueueFn: (item: SyncQueueItem) => Promise<void> = (item) => localStore.enqueueSync(item)
): Promise<{ deletedCount: number; queuedForRetryCount: number }> {
  let deletedCount = 0;
  let queuedForRetryCount = 0;
  const uniquePaths = Array.from(new Set(paths.filter(Boolean)));
  for (const storagePath of uniquePaths) {
    try {
      await deleteFn(storagePath);
      deletedCount += 1;
    } catch (err) {
      queuedForRetryCount += 1;
      const reason = err instanceof Error ? err.message : 'Storage photo cleanup failed';
      await enqueueFn({
        id: buildSyncQueueKey('storage_photo', storagePath),
        orgId,
        accountScope,
        entityType: 'storage_photo',
        entityId: storagePath,
        reference: storagePath.split('/').pop() || 'photo',
        operation: 'delete',
        storagePath,
        attempts: 1,
        lastError: reason.slice(0, 240),
        queuedAt: new Date().toISOString(),
      });
    }
  }
  return { deletedCount, queuedForRetryCount };
}

const partialInspectionRecords = new WeakMap<object, InspectionRecord>();

export interface InspectionSyncLifecycleDeps {
  commitInspectionDoc: (params: {
    record: InspectionRecord;
    uid: string;
    orgId: string;
    validatedMeasurements: ReturnType<typeof sanitizeStructuredMeasurements>;
    initialPhotoMetadata: SyncedPhotoMetadata[];
    initialPhotoSyncState: InspectionRecord['photoSyncState'];
  }) => Promise<{ ownerId: string; version: number }>;
  uploadPhotos: (
    orgId: string,
    inspectionId: string,
    photos: InspectionPhoto[]
  ) => Promise<{
    photos: InspectionPhoto[];
    photoSyncState: PhotoSyncSummaryState;
    uploadedCount: number;
    failedCount: number;
    /** Optional so existing callers/mocks stay valid; treated as 0 when absent. */
    localOnlyCount?: number;
  }>;
  verifyPhotos?: typeof verifyPhotoStorageObjects;
  commitPhotoMetadata: (params: {
    record: InspectionRecord;
    orgId: string;
    expectedVersion: number;
    finalPhotoMetadata: SyncedPhotoMetadata[];
    photoSyncState: NonNullable<InspectionRecord['photoSyncState']>;
  }) => Promise<number>;
  saveLocalInspection: (record: InspectionRecord) => Promise<void>;
}

export async function executeInspectionSyncLifecycle(
  record: InspectionRecord,
  uid: string,
  orgId: string,
  lifecycleDeps: InspectionSyncLifecycleDeps
): Promise<{
  updatedRecord: InspectionRecord;
  photosUploaded: number;
  photosFailed: number;
}> {
  const cleanEquipmentId = (record.equipmentId || '').trim();
  if (!SAFE_ID_REGEX.test(cleanEquipmentId)) {
    throw new Error(
      'Cannot synchronise inspection without a valid registered equipmentId.'
    );
  }

  // Enforce strict measurement validation before any Firestore write — never silently discard invalid readings.
  const validatedMeasurements = sanitizeStructuredMeasurements(record.structuredMeasurements, {
    strict: true,
  });
  const photoScope = { orgId, inspectionId: record.id };

  // Compute initial photoSyncState directly from the canonical serialized photoMetadata
  // so photoMetadata and photoSyncState are always 100% consistent at the Firestore rules boundary.
  const initialPhotoMetadata = serializePhotoMetadata(record.photos, photoScope);
  const initialPhotoSyncState = computePhotoSyncState(initialPhotoMetadata);

  // Step 1: Commit the inspection record transactionally first so storage.rules can verify
  // firestore.exists(inspectionDocPath) and ownership before accepting photo uploads.
  const txResult = await lifecycleDeps.commitInspectionDoc({
    record,
    uid,
    orgId,
    validatedMeasurements,
    initialPhotoMetadata,
    initialPhotoSyncState,
  });

  // Supervisor review/approval updates only touch supervisor-permitted parent fields and must not
  // upload or rewrite technician-owned photo/measurement subcollections.
  const isSupervisorReviewUpdate = txResult.ownerId !== uid;
  if (isSupervisorReviewUpdate) {
    const updatedRecord: InspectionRecord = {
      ...record,
      orgId,
      ownerId: txResult.ownerId,
      version: txResult.version,
      syncState: 'synced',
      syncError: undefined,
    };
    await lifecycleDeps.saveLocalInspection(updatedRecord);
    return {
      updatedRecord,
      photosUploaded: 0,
      photosFailed: 0,
    };
  }

  // Step 2: Upload pending local photos to Firebase Storage now that the inspection doc exists
  const photoUploadOutcome = await lifecycleDeps.uploadPhotos(orgId, record.id, record.photos);
  let updatedPhotos = photoUploadOutcome.photos;
  let downgradedCount = 0;
  if (lifecycleDeps.verifyPhotos && updatedPhotos.some((p) => p.uploadState === 'uploaded')) {
    const verified = await lifecycleDeps.verifyPhotos(updatedPhotos);
    updatedPhotos = verified.photos;
    downgradedCount = verified.downgradedCount;
  }
  const finalPhotoMetadata = serializePhotoMetadata(updatedPhotos, photoScope);
  const photoSyncState = computePhotoSyncState(finalPhotoMetadata);
  // Step 1 may have bumped the remote version (a second write to an existing document).
  // The metadata commit must therefore compare against the record's *current* base version,
  // not the version it carried when it was read from local storage.
  const postCommitBaseVersion = txResult.version;
  let finalVersion = postCommitBaseVersion;

  // Step 3: Commit updated photo metadata if Step 2 changed any photo upload state or produced failures
  const needsMetadataCommit =
    photoUploadOutcome.uploadedCount > 0 || photoUploadOutcome.failedCount > 0 || downgradedCount > 0;

  if (needsMetadataCommit) {
    try {
      finalVersion = await lifecycleDeps.commitPhotoMetadata({
        record,
        orgId,
        expectedVersion: postCommitBaseVersion,
        finalPhotoMetadata,
        photoSyncState,
      });
    } catch (metadataError) {
      const isConflict = metadataError instanceof SyncConflictError;
      const pendingPhotoState =
        photoUploadOutcome.failedCount > 0 ? 'failed' : 'metadata_pending';
      const errObj =
        metadataError instanceof Error
          ? metadataError
          : new Error('Photos uploaded, but metadata commit failed.');
      const partialRecord: InspectionRecord = {
        ...record,
        orgId,
        ownerId: txResult.ownerId,
        photos: updatedPhotos,
        photoSyncState: pendingPhotoState,
        version: postCommitBaseVersion,
        syncState: isConflict ? 'conflict' : 'sync_failed',
        syncError: `Photos uploaded, but metadata commit failed: ${errObj.message}`,
      };
      partialInspectionRecords.set(errObj, partialRecord);
      await lifecycleDeps.saveLocalInspection(partialRecord);
      throw errObj;
    }
  }

  if (photoUploadOutcome.failedCount > 0 || downgradedCount > 0 || (photoSyncState !== 'none' && photoSyncState !== 'synced')) {
    // Persist uploaded/failed photo states locally, then fail the queue item so remaining photos retry.
    // Photos that are deliberately local-only (bundled samples, or evidence too large to embed) are
    // NOT retryable failures: retrying would loop forever, so they must not block the record.
    const failedTotal = photoUploadOutcome.failedCount + downgradedCount;
    const localOnlyTotal = photoUploadOutcome.localOnlyCount ?? 0;
    const blockingFailures = failedTotal;

    if (blockingFailures === 0 && localOnlyTotal > 0) {
      // Everything that could sync has synced; the remainder stays on this device by design.
      return {
        updatedRecord: {
          ...record,
          orgId,
          ownerId: txResult.ownerId,
          photos: updatedPhotos,
          photoSyncState: photoSyncState === 'pending' ? 'synced' : photoSyncState,
          version: finalVersion,
          syncState: 'synced',
          syncError: undefined,
        },
        photosUploaded: photoUploadOutcome.uploadedCount,
        photosFailed: 0,
      };
    }

    const errMsg =
      blockingFailures > 0
        ? `${blockingFailures} photograph(s) failed to upload or verify: ${describePhotoFailures(updatedPhotos)}`
        : 'Photographs are still pending cloud upload confirmation.';
    const partialErr = new Error(errMsg);
    const partialRecord: InspectionRecord = {
      ...record,
      orgId,
      ownerId: txResult.ownerId,
      photos: updatedPhotos,
      photoSyncState,
      version: finalVersion,
      syncState: 'sync_failed',
      syncError: `${errMsg} Retry queued.`,
    };
    partialInspectionRecords.set(partialErr, partialRecord);
    await lifecycleDeps.saveLocalInspection(partialRecord);
    throw partialErr;
  }

  return {
    updatedRecord: {
      ...record,
      orgId,
      ownerId: txResult.ownerId,
      photos: updatedPhotos,
      photoSyncState,
      version: finalVersion,
      syncState: 'synced',
      syncError: undefined,
    },
    photosUploaded: photoUploadOutcome.uploadedCount,
    photosFailed: photoUploadOutcome.failedCount,
  };
}

async function syncInspectionToFirestore(
  record: InspectionRecord,
  uid: string,
  orgId: string
): Promise<{
  updatedRecord: InspectionRecord;
  photosUploaded: number;
  photosFailed: number;
}> {
  const docRef = doc(db, 'organisations', orgId, 'inspections', record.id);

  return executeInspectionSyncLifecycle(record, uid, orgId, {
    commitInspectionDoc: async ({
      record: rec,
      uid: actorUid,
      orgId: targetOrgId,
      validatedMeasurements,
      initialPhotoMetadata,
      initialPhotoSyncState,
    }) => {
      const initialCaptions = initialPhotoMetadata.map((p) => p.caption);
      const initialPaths = initialPhotoMetadata.map((p) => p.storagePath);
      const initialUrls = initialPhotoMetadata.map((p) => p.downloadUrl);
      const [existingMeasSnap, existingPhotoSnap] = await Promise.all([
        getDocs(collection(db, 'organisations', targetOrgId, 'inspections', rec.id, 'measurements')),
        getDocs(collection(db, 'organisations', targetOrgId, 'inspections', rec.id, 'photos')),
      ]);
      const currentMeasIds = new Set(validatedMeasurements.map((_, idx) => buildMeasurementDocId(idx)));
      const currentPhotoIds = new Set(initialPhotoMetadata.map((p) => p.id));

      const txOutcome = await runTransaction(db, async (tx) => {
        const attemptPrunedPaths: string[] = [];
        const existingSnap = await tx.get(docRef);
        const localVersion = Math.max(rec.version || 1, 1);

        if (existingSnap.exists()) {
          const existingData = existingSnap.data();
          const remoteVersion = Number(existingData.version || 1);
          assertVersionMatch('inspection', rec.id, localVersion, remoteVersion);
          const nextVersion = remoteVersion + 1;
          const existingOwnerId = String(existingData.ownerId || actorUid);
          const isNewlyApproved = rec.status === 'approved' && existingData.status !== 'approved';
          const nextApprovedByUid = isNewlyApproved
            ? actorUid
            : clampString(existingData.approvedByUid || '', 128);
          const nextApprovedAt = isNewlyApproved
            ? serverTimestamp()
            : (existingData.approvedAt ?? null);

          if (existingOwnerId !== actorUid) {
            // Supervisor review/approval path: update ONLY supervisor-permitted parent fields
            // and never rewrite technician-owned /measurements or /photos subcollections.
            tx.update(docRef, {
              equipmentId: (rec.equipmentId || '').trim(),
              status: rec.status,
              approvedByUid: nextApprovedByUid,
              approvedAt: nextApprovedAt,
              reviewNote: clampString(rec.reviewNote || existingData.reviewNote || '', 1000),
              version: nextVersion,
              updatedAt: serverTimestamp(),
            });
          } else {
            tx.set(docRef, {
              id: rec.id,
              reference: clampString(rec.reference, 32) || 'INS-000',
              orgId: existingData.orgId || targetOrgId,
              ownerId: existingOwnerId,
              orgName: clampString(rec.orgName || 'Helios Grid Services Nigeria', 120),
              customerName: clampString(rec.customerName || 'Unknown Customer', 120),
              siteName: clampString(rec.siteName || 'Unnamed Site', 120),
              siteLocation: clampString(rec.siteLocation, 200),
              inspectionDate: clampString(rec.inspectionDate, 32),
              assignedTechnician: clampString(rec.assignedTechnician, 120),
              equipmentId: (rec.equipmentId || '').trim(),
              equipmentCategory: rec.equipmentCategory,
              manufacturer: clampString(rec.manufacturer, 100),
              model: clampString(rec.model, 100),
              serialNumber: clampString(rec.serialNumber, 100),
              installationDate: clampString(rec.installationDate, 32),
              problemDescription: clampString(rec.problemDescription || 'No description provided', 2000),
              dateFirstObserved: clampString(rec.dateFirstObserved, 32),
              operatingConditions: clampString(rec.operatingConditions, 500),
              errorCodes: clampString(rec.errorCodes, 200),
              observedSymptoms: clampString(rec.observedSymptoms, 2000),
              measurements: clampString(rec.measurements, 1000),
              structuredMeasurements: [],
              isDemoData: Boolean(existingData.isDemoData ?? rec.isDemoData),
              actionsPerformed: clampString(rec.actionsPerformed, 2000),
              additionalNotes: clampString(rec.additionalNotes, 2000),
              photoCount: initialPhotoMetadata.length,
              photoMetadata: [],
              photoCaptions: initialCaptions,
              photoStoragePaths: initialPaths,
              photoDownloadUrls: initialUrls,
              photoSyncState: initialPhotoSyncState,
              status: rec.status,
              approvedByUid: nextApprovedByUid,
              approvedAt: nextApprovedAt,
              reviewNote: clampString(rec.reviewNote || existingData.reviewNote || '', 1000),
              version: nextVersion,
              aiSummary: clampString(rec.aiSummary, 4000),
              lastInferenceSource: rec.lastInferenceSource,
              createdAt: existingData.createdAt,
              updatedAt: serverTimestamp(),
            });
            validatedMeasurements.forEach((m, idx) => {
              const measRef = doc(db, 'organisations', targetOrgId, 'inspections', rec.id, 'measurements', buildMeasurementDocId(idx));
              tx.set(measRef, m);
            });
            existingMeasSnap.docs.forEach((d) => {
              if (!currentMeasIds.has(d.id)) {
                tx.delete(d.ref);
              }
            });
            initialPhotoMetadata.forEach((p) => {
              const photoRef = doc(db, 'organisations', targetOrgId, 'inspections', rec.id, 'photos', p.id);
              tx.set(photoRef, p);
            });
            existingPhotoSnap.docs.forEach((d) => {
              if (!currentPhotoIds.has(d.id)) {
                const stalePath = String((d.data() as Record<string, unknown>)?.storagePath || '');
                if (stalePath) attemptPrunedPaths.push(stalePath);
                tx.delete(d.ref);
              }
            });
          }
          if (isNewlyApproved || (rec.status === 'under_review' && existingData.status !== 'under_review')) {
            const decision = isNewlyApproved ? 'approved' : 'under_review';
            const eventId = buildApprovalEventId(nextVersion, decision);
            const eventRef = doc(db, 'organisations', targetOrgId, 'inspections', rec.id, 'approvalEvents', eventId);
            tx.set(eventRef, {
              id: eventId,
              inspectionId: rec.id,
              orgId: targetOrgId,
              decision,
              actorUid,
              note: clampString(rec.reviewNote || '', 1000),
              createdAt: serverTimestamp(),
            });
          }
          return {
            ownerId: String(existingData.ownerId || actorUid),
            version: nextVersion,
            prunedStoragePaths: attemptPrunedPaths,
          };
        }

        tx.set(docRef, {
          id: rec.id,
          reference: clampString(rec.reference, 32) || 'INS-000',
          orgId: targetOrgId,
          ownerId: actorUid,
          orgName: clampString(rec.orgName || 'Helios Grid Services Nigeria', 120),
          customerName: clampString(rec.customerName || 'Unknown Customer', 120),
          siteName: clampString(rec.siteName || 'Unnamed Site', 120),
          siteLocation: clampString(rec.siteLocation, 200),
          inspectionDate: clampString(rec.inspectionDate, 32),
          assignedTechnician: clampString(rec.assignedTechnician, 120),
          equipmentId: (rec.equipmentId || '').trim(),
          equipmentCategory: rec.equipmentCategory,
          manufacturer: clampString(rec.manufacturer, 100),
          model: clampString(rec.model, 100),
          serialNumber: clampString(rec.serialNumber, 100),
          installationDate: clampString(rec.installationDate, 32),
          problemDescription: clampString(rec.problemDescription || 'No description provided', 2000),
          dateFirstObserved: clampString(rec.dateFirstObserved, 32),
          operatingConditions: clampString(rec.operatingConditions, 500),
          errorCodes: clampString(rec.errorCodes, 200),
          observedSymptoms: clampString(rec.observedSymptoms, 2000),
          measurements: clampString(rec.measurements, 1000),
          structuredMeasurements: [],
          isDemoData: Boolean(rec.isDemoData),
          actionsPerformed: clampString(rec.actionsPerformed, 2000),
          additionalNotes: clampString(rec.additionalNotes, 2000),
          photoCount: initialPhotoMetadata.length,
          photoMetadata: [],
          photoCaptions: initialCaptions,
          photoStoragePaths: initialPaths,
          photoDownloadUrls: initialUrls,
          photoSyncState: initialPhotoSyncState,
          status: rec.status === 'draft' ? 'draft' : 'submitted',
          approvedByUid: '',
          approvedAt: null,
          reviewNote: '',
          version: 1,
          aiSummary: clampString(rec.aiSummary, 4000),
          lastInferenceSource: rec.lastInferenceSource,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        validatedMeasurements.forEach((m, idx) => {
          const measRef = doc(db, 'organisations', targetOrgId, 'inspections', rec.id, 'measurements', buildMeasurementDocId(idx));
          tx.set(measRef, m);
        });
        initialPhotoMetadata.forEach((p) => {
          const photoRef = doc(db, 'organisations', targetOrgId, 'inspections', rec.id, 'photos', p.id);
          tx.set(photoRef, p);
        });
        return { ownerId: actorUid, version: 1, prunedStoragePaths: attemptPrunedPaths };
      });
      await cleanupPrunedStoragePaths(txOutcome.prunedStoragePaths, targetOrgId, rec.accountScope || actorUid);
      return { ownerId: txOutcome.ownerId, version: txOutcome.version };
    },
    uploadPhotos: uploadInspectionPhotosToStorage,
    verifyPhotos: verifyPhotoStorageObjects,
    commitPhotoMetadata: async ({
      record: rec,
      expectedVersion,
      finalPhotoMetadata,
      photoSyncState,
    }) => {
      const photoCaptions = finalPhotoMetadata.map((p) => p.caption);
      const photoStoragePaths = finalPhotoMetadata.map((p) => p.storagePath);
      const photoDownloadUrls = finalPhotoMetadata.map((p) => p.downloadUrl);
      const existingPhotoSnap = await getDocs(
        collection(db, 'organisations', orgId, 'inspections', rec.id, 'photos')
      );
      const currentPhotoIds = new Set(finalPhotoMetadata.map((p) => p.id));

      const txMetaOutcome = await runTransaction(db, async (tx) => {
        const attemptPrunedPaths: string[] = [];
        const snap = await tx.get(docRef);
        if (!snap.exists()) {
          throw new Error('Remote inspection document disappeared before photo metadata could be saved.');
        }
        const remoteVer = Number(snap.data().version || expectedVersion);
        assertVersionMatch('inspection', rec.id, expectedVersion, remoteVer);
        const nextVer = remoteVer + 1;
        tx.update(docRef, {
          photoCount: finalPhotoMetadata.length,
          photoMetadata: [],
          photoCaptions,
          photoStoragePaths,
          photoDownloadUrls,
          photoSyncState,
          version: nextVer,
          updatedAt: serverTimestamp(),
        });
        finalPhotoMetadata.forEach((p) => {
          const photoRef = doc(db, 'organisations', orgId, 'inspections', rec.id, 'photos', p.id);
          tx.set(photoRef, p);
        });
        existingPhotoSnap.docs.forEach((d) => {
          if (!currentPhotoIds.has(d.id)) {
            const stalePath = String((d.data() as Record<string, unknown>)?.storagePath || '');
            if (stalePath) attemptPrunedPaths.push(stalePath);
            tx.delete(d.ref);
          }
        });
        return { nextVer, prunedStoragePaths: attemptPrunedPaths };
      });
      await cleanupPrunedStoragePaths(
        txMetaOutcome.prunedStoragePaths,
        orgId,
        rec.accountScope || rec.ownerId || ''
      );
      return txMetaOutcome.nextVer;
    },
    saveLocalInspection: (updated) => localStore.saveInspection(updated),
  });
}


async function syncWorkOrderToFirestore(
  record: WorkOrderRecord,
  uid: string,
  orgId: string
): Promise<WorkOrderRecord> {
  const docRef = doc(db, 'organisations', orgId, 'workOrders', record.id);
  const txResult = await runTransaction(db, async (tx) => {
    const existingSnap = await tx.get(docRef);
    const localVersion = Math.max(record.version || 1, 1);

    if (existingSnap.exists()) {
      const existingData = existingSnap.data();
      const remoteVersion = Number(existingData.version || 1);
      assertVersionMatch('work_order', record.id, localVersion, remoteVersion);
      const nextVersion = remoteVersion + 1;
      tx.set(docRef, {
        id: record.id,
        reference: clampString(record.reference, 32) || 'WO-000',
        inspectionId: existingData.inspectionId || record.inspectionId || 'standalone',
        equipmentId: SAFE_ID_REGEX.test((record.equipmentId || '').trim())
          ? (record.equipmentId || '').trim()
          : '',
        orgId: existingData.orgId || orgId,
        ownerId: existingData.ownerId || uid,
        orgName: clampString(record.orgName || 'Helios Grid Services Nigeria', 120),
        equipmentSummary: clampString(record.equipmentSummary || 'Solar Equipment', 200),
        reportedFault: clampString(record.reportedFault || 'Reported field fault', 1000),
        assignedTechnician: clampString(record.assignedTechnician, 120),
        priority: record.priority,
        status: record.status,
        recommendedSteps: clampString(record.recommendedSteps, 3000),
        requiredParts: clampString(record.requiredParts, 1000),
        supervisorNote: clampString(record.supervisorNote, 1000),
        reviewedBy: clampString(record.reviewedBy, 120),
        reviewedByUid: clampString(record.reviewedByUid || existingData.reviewedByUid || '', 128),
        version: nextVersion,
        createdAt: existingData.createdAt,
        updatedAt: serverTimestamp(),
      });
      return {
        ownerId: String(existingData.ownerId || uid),
        version: nextVersion,
      };
    }

    tx.set(docRef, {
      id: record.id,
      reference: clampString(record.reference, 32) || 'WO-000',
      inspectionId: record.inspectionId || 'standalone',
      equipmentId: SAFE_ID_REGEX.test((record.equipmentId || '').trim())
        ? (record.equipmentId || '').trim()
        : '',
      orgId,
      ownerId: uid,
      orgName: clampString(record.orgName || 'Helios Grid Services Nigeria', 120),
      equipmentSummary: clampString(record.equipmentSummary || 'Solar Equipment', 200),
      reportedFault: clampString(record.reportedFault || 'Reported field fault', 1000),
      assignedTechnician: clampString(record.assignedTechnician, 120),
      priority: record.priority,
      status: record.status === 'Draft' ? 'Draft' : 'Submitted',
      recommendedSteps: clampString(record.recommendedSteps, 3000),
      requiredParts: clampString(record.requiredParts, 1000),
      supervisorNote: '',
      reviewedBy: '',
      version: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { ownerId: uid, version: 1 };
  });

  return {
    ...record,
    orgId,
    ownerId: txResult.ownerId,
    version: txResult.version,
    syncState: 'synced',
    syncError: undefined,
  };
}

async function syncEquipmentToFirestore(
  record: EquipmentRecord,
  uid: string,
  orgId: string
): Promise<EquipmentRecord> {
  const docRef = doc(db, 'organisations', orgId, 'equipment', record.id);
  const txResult = await runTransaction(db, async (tx) => {
    const existingSnap = await tx.get(docRef);
    const localVersion = Math.max(record.version || 1, 1);

    if (existingSnap.exists()) {
      const existingData = existingSnap.data();
      const remoteVersion = Number(existingData.version || 1);
      assertVersionMatch('equipment', record.id, localVersion, remoteVersion);
      const nextVersion = remoteVersion + 1;
      tx.set(docRef, {
        id: record.id,
        orgId: existingData.orgId || orgId,
        ownerId: existingData.ownerId || uid,
        orgName: clampString(record.orgName || 'Helios Grid Services Nigeria', 120),
        category: record.category,
        manufacturer: clampString(record.manufacturer, 100),
        model: clampString(record.model, 100),
        serialNumber: clampString(record.serialNumber, 100),
        siteName: clampString(record.siteName, 120),
        siteLocation: clampString(record.siteLocation, 200),
        customerName: clampString(record.customerName, 120),
        installationDate: clampString(record.installationDate, 32),
        status: record.status,
        version: nextVersion,
        createdAt: existingData.createdAt,
        updatedAt: serverTimestamp(),
      });
      return {
        ownerId: String(existingData.ownerId || uid),
        version: nextVersion,
      };
    }

    tx.set(docRef, {
      id: record.id,
      orgId,
      ownerId: uid,
      orgName: clampString(record.orgName || 'Helios Grid Services Nigeria', 120),
      category: record.category,
      manufacturer: clampString(record.manufacturer, 100),
      model: clampString(record.model, 100),
      serialNumber: clampString(record.serialNumber, 100),
      siteName: clampString(record.siteName, 120),
      siteLocation: clampString(record.siteLocation, 200),
      customerName: clampString(record.customerName, 120),
      installationDate: clampString(record.installationDate, 32),
      status: record.status,
      version: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { ownerId: uid, version: 1 };
  });

  return {
    ...record,
    orgId,
    ownerId: txResult.ownerId,
    version: txResult.version,
    syncState: 'synced',
  };
}

async function syncInferenceLogToFirestore(
  entry: InferenceLogEntry,
  uid: string,
  orgId: string
): Promise<void> {
  const docRef = doc(db, 'organisations', orgId, 'inferenceLogs', entry.id);
  const existingSnap = await getDoc(docRef);
  if (existingSnap.exists()) return;

  await setDoc(docRef, {
    id: entry.id,
    orgId,
    ownerId: uid,
    inspectionId: clampString(entry.inspectionId, 64),
    task: clampString(entry.taskLabel, 120),
    configuredMode: entry.configuredMode,
    actualSource: entry.actualSource,
    engine: entry.engine || 'FIREBASE_AI_LOGIC',
    status: entry.status,
    durationMs: Math.min(600000, Math.max(0, Math.round(entry.durationMs))),
    errorMessage: clampString(entry.errorMessage, 500),
    createdAt: serverTimestamp(),
  });
}

export interface SyncQueueExecutionDeps {
  getCurrentUser: () => { uid: string } | null;
  store: Pick<
    typeof localStore,
    | 'getSyncQueue'
    | 'getInspections'
    | 'getWorkOrders'
    | 'getEquipment'
    | 'getInferenceLogs'
    | 'saveInspection'
    | 'saveWorkOrder'
    | 'saveEquipment'
    | 'saveInferenceLog'
    | 'enqueueSync'
    | 'removeSyncItem'
  >;
  setLastSyncedAt: (key: string, value: string) => Promise<void>;
  syncInspection: typeof syncInspectionToFirestore;
  syncWorkOrder: typeof syncWorkOrderToFirestore;
  syncEquipment: typeof syncEquipmentToFirestore;
  syncInferenceLog: typeof syncInferenceLogToFirestore;
  deleteStoragePhoto?: typeof deletePhotoFromStorage;
}

const DEFAULT_SYNC_QUEUE_DEPS: SyncQueueExecutionDeps = {
  getCurrentUser: () => auth.currentUser,
  store: localStore,
  setLastSyncedAt: (key, value) => setMetaValue(key, value),
  syncInspection: syncInspectionToFirestore,
  syncWorkOrder: syncWorkOrderToFirestore,
  syncEquipment: syncEquipmentToFirestore,
  syncInferenceLog: syncInferenceLogToFirestore,
  deleteStoragePhoto: deletePhotoFromStorage,
};

/**
 * Ensures the equipment asset referenced by an inspection exists in Firestore before the
 * inspection is written. Firestore rules require
 * exists(organisations/{orgId}/equipment/{inspection.equipmentId}); without this dependency
 * pass an inspection that was captured before its equipment syncs is rejected with
 * permission-denied and stays queued forever.
 *
 * Never throws: equipment sync failures surface through the equipment queue item instead.
 */
async function ensureInspectionEquipmentDependencies(
  record: InspectionRecord,
  uid: string,
  orgId: string,
  deps: SyncQueueExecutionDeps
): Promise<void> {
  const equipmentId = (record.equipmentId || '').trim();
  if (!equipmentId) return;
  try {
    const localEquipment = await deps.store.getEquipment(uid);
    const match = localEquipment.find((item) => item.id === equipmentId);
    if (!match) return;
    if (match.syncState === 'synced') return;
    const syncedEquipment = await deps.syncEquipment(match, uid, orgId);
    await deps.store.saveEquipment(syncedEquipment);
    await deps.store.removeSyncItem(buildSyncQueueKey('equipment', match.id));
  } catch (err) {
    console.warn(
      '[Sync] Equipment dependency sync failed for inspection:',
      record.id,
      err instanceof Error ? err.message : err
    );
  }
}

/**
 * Serialises sync runs. Two concurrent passes would both read a record at the same base
 * version, both commit the parent document, and the second photo-metadata commit would then
 * fail its optimistic-lock check ("local base version (1) does not match remote version (2)").
 * The second pass simply joins the run already in flight.
 */
let activeSyncRun: Promise<SyncRunSummary> | null = null;

export function processOfflineSyncQueue(
  effectiveOnline: boolean,
  orgId: string,
  depsOverride?: Partial<SyncQueueExecutionDeps>
): Promise<SyncRunSummary> {
  if (activeSyncRun) return activeSyncRun;
  const run = executeOfflineSyncQueue(effectiveOnline, orgId, depsOverride).finally(() => {
    activeSyncRun = null;
  });
  activeSyncRun = run;
  return run;
}

async function executeOfflineSyncQueue(
  effectiveOnline: boolean,
  orgId: string,
  depsOverride?: Partial<SyncQueueExecutionDeps>
): Promise<SyncRunSummary> {
  const deps: SyncQueueExecutionDeps = {
    ...DEFAULT_SYNC_QUEUE_DEPS,
    ...depsOverride,
  };

  if (!effectiveOnline) {
    return {
      syncedCount: 0,
      failedCount: 0,
      conflictCount: 0,
      photosUploaded: 0,
      photosFailed: 0,
      skippedReason: 'Device is offline. Local records remain preserved in IndexedDB.',
    };
  }

  const user = deps.getCurrentUser();
  if (!user) {
    return {
      syncedCount: 0,
      failedCount: 0,
      conflictCount: 0,
      photosUploaded: 0,
      photosFailed: 0,
      skippedReason: 'Sign in with Google to synchronise queued offline records to Cloud Firestore.',
    };
  }

  const accountScope = user.uid;
  const [queue, inspections, workOrders, equipment, logs] = await Promise.all([
    deps.store.getSyncQueue(accountScope),
    deps.store.getInspections(accountScope),
    deps.store.getWorkOrders(accountScope),
    deps.store.getEquipment(accountScope),
    deps.store.getInferenceLogs(accountScope),
  ]);

  let syncedCount = 0;
  let failedCount = 0;
  let conflictCount = 0;
  let photosUploaded = 0;
  let photosFailed = 0;

  const entitySyncPriority: Record<SyncQueueItem['entityType'], number> = {
    equipment: 0,
    inspection: 1,
    work_order: 2,
    inference_log: 3,
    storage_photo: 4,
  };
  const orderedQueue = [...queue].sort((a, b) => {
    const pDiff = entitySyncPriority[a.entityType] - entitySyncPriority[b.entityType];
    return pDiff !== 0 ? pDiff : a.queuedAt.localeCompare(b.queuedAt);
  });

  for (const item of orderedQueue) {
    try {
      if (item.entityType === 'inspection') {
        const rec = inspections.find((i) => i.id === item.entityId);
        if (!rec) {
          throw new Error(`Queued inspection (${item.entityId}) was not found in local storage.`);
        }
        await ensureInspectionEquipmentDependencies(rec, user.uid, orgId, deps);
        const res = await deps.syncInspection(rec, user.uid, orgId);
        photosUploaded += res.photosUploaded;
        photosFailed += res.photosFailed;
        await deps.store.saveInspection(res.updatedRecord);
      } else if (item.entityType === 'work_order') {
        const rec = workOrders.find((w) => w.id === item.entityId);
        if (!rec) {
          throw new Error(`Queued work_order (${item.entityId}) was not found in local storage.`);
        }
        const updated = await deps.syncWorkOrder(rec, user.uid, orgId);
        await deps.store.saveWorkOrder(updated);
      } else if (item.entityType === 'equipment') {
        const rec = equipment.find((e) => e.id === item.entityId);
        if (!rec) {
          throw new Error(`Queued equipment (${item.entityId}) was not found in local storage.`);
        }
        const updated = await deps.syncEquipment(rec, user.uid, orgId);
        await deps.store.saveEquipment(updated);
      } else if (item.entityType === 'inference_log') {
        const rec = logs.find((l) => l.id === item.entityId);
        if (!rec) {
          throw new Error(`Queued inference_log (${item.entityId}) was not found in local storage.`);
        }
        await deps.syncInferenceLog(rec, user.uid, orgId);
        await deps.store.saveInferenceLog({
          ...rec,
          orgId,
          ownerId: user.uid,
          syncedToCloud: true,
        });
      } else if (item.entityType === 'storage_photo' && item.operation === 'delete') {
        const deleteFn = deps.deleteStoragePhoto ?? deletePhotoFromStorage;
        await deleteFn(item.storagePath || item.entityId);
      }

      await deps.store.removeSyncItem(item.id);
      syncedCount += 1;
    } catch (err) {
      const isConflict = err instanceof SyncConflictError;
      if (isConflict) {
        conflictCount += 1;
      } else {
        failedCount += 1;
      }
      const nextSyncState = isConflict ? ('conflict' as const) : ('sync_failed' as const);
      const reason = err instanceof Error ? err.message : 'Synchronisation failed';
      await deps.store.enqueueSync({
        ...item,
        attempts: item.attempts + 1,
        lastError: reason.slice(0, 300),
      });

      if (item.entityType === 'inspection') {
        const partialRec =
          err && typeof err === 'object' ? partialInspectionRecords.get(err) : undefined;
        const rec = partialRec ?? inspections.find((i) => i.id === item.entityId);
        if (rec) {
          await deps.store.saveInspection({
            ...rec,
            syncState: nextSyncState,
            syncError: (partialRec?.syncError || reason).slice(0, 300),
          });
        }
      } else if (item.entityType === 'work_order') {
        const rec = workOrders.find((w) => w.id === item.entityId);
        if (rec) {
          await deps.store.saveWorkOrder({
            ...rec,
            syncState: nextSyncState,
            syncError: reason.slice(0, 300),
          });
        }
      }
    }
  }

  let lastSyncedAt: string | undefined;
  if (syncedCount > 0) {
    lastSyncedAt = new Date().toISOString();
    await deps.setLastSyncedAt(`last_synced_at_${accountScope}`, lastSyncedAt);
  }

  return { syncedCount, failedCount, conflictCount, photosUploaded, photosFailed, lastSyncedAt };
}

export async function pullRemoteRecordsForOrganisation(
  orgId: string,
  role: UserRole
): Promise<{
  inspectionsPulled: number;
  workOrdersPulled: number;
}> {
  const user = auth.currentUser;
  if (!user) return { inspectionsPulled: 0, workOrdersPulled: 0 };

  const accountScope = user.uid;
  let inspectionsPulled = 0;
  let workOrdersPulled = 0;

  try {
    const localInspections = await localStore.getInspections(accountScope);
    const localMap = new Map(localInspections.map((i) => [i.id, i]));

    const insCol = collection(db, 'organisations', orgId, 'inspections');
    const insQuery =
      role === 'supervisor'
        ? query(insCol, where('orgId', '==', orgId))
        : query(insCol, where('orgId', '==', orgId), where('ownerId', '==', user.uid));

    const insSnap = await getDocs(insQuery);
    for (const d of insSnap.docs) {
      const data = d.data() as Record<string, unknown>;
      const existing = localMap.get(d.id);
      if (
        existing &&
        (existing.syncState === 'pending_sync' ||
          existing.syncState === 'conflict' ||
          existing.syncState === 'sync_failed')
      ) {
        // Preserve unsynchronised, failed-retry, or conflicted local edits/photos over remote snapshot
        continue;
      }

      const remoteSnapshot = mapFirestoreInspectionData(data, d.id, orgId);
      const sub = await fetchInspectionSubcollections(orgId, d.id);
      const resolvedMeasurements =
        sub.measurements.length > 0 ? sub.measurements : remoteSnapshot.structuredMeasurements;
      const resolvedPhotos = sub.photos.length > 0 ? sub.photos : remoteSnapshot.photos;
      // Match remote photos back onto local ones by ID, then by storage path. ID matching alone
      // misses photos whose local id was sanitised or re-indexed, and a miss would wipe the
      // on-device preview of a photo that was never successfully backed up to Storage.
      const localPhotos = existing?.photos ?? [];
      const localPhotoById = new Map(localPhotos.map((p) => [p.id, p]));
      const localPhotoByPath = new Map(
        localPhotos
          .filter((p) => Boolean(p.storagePath))
          .map((p) => [String(p.storagePath), p] as const)
      );
      const photos =
        resolvedPhotos.length > 0
          ? resolvedPhotos.map((rp) => {
              const localMatch =
                localPhotoById.get(rp.id) ||
                (rp.storagePath ? localPhotoByPath.get(rp.storagePath) : undefined);
              return {
                ...rp,
                dataUrl: localMatch?.dataUrl || '',
                // uploadError is a local-only diagnostic; nothing in Firestore carries it, so
                // dropping it here would silently hide why a retry keeps failing.
                uploadError: rp.uploadError || localMatch?.uploadError,
              };
            })
          : localPhotos;

      const merged: InspectionRecord = {
        id: remoteSnapshot.id,
        reference: remoteSnapshot.reference,
        orgId,
        accountScope,
        createdByUid: remoteSnapshot.ownerId || user.uid,
        ownerId: remoteSnapshot.ownerId || user.uid,
        orgName: remoteSnapshot.orgName,
        customerName: remoteSnapshot.customerName,
        siteName: remoteSnapshot.siteName,
        siteLocation: remoteSnapshot.siteLocation,
        inspectionDate: remoteSnapshot.inspectionDate,
        assignedTechnician: remoteSnapshot.assignedTechnician,
        equipmentId: remoteSnapshot.equipmentId,
        equipmentCategory: remoteSnapshot.equipmentCategory,
        manufacturer: remoteSnapshot.manufacturer,
        model: remoteSnapshot.model,
        serialNumber: remoteSnapshot.serialNumber,
        installationDate: remoteSnapshot.installationDate,
        problemDescription: remoteSnapshot.problemDescription,
        dateFirstObserved: remoteSnapshot.dateFirstObserved,
        operatingConditions: remoteSnapshot.operatingConditions,
        errorCodes: remoteSnapshot.errorCodes,
        observedSymptoms: remoteSnapshot.observedSymptoms,
        measurements: remoteSnapshot.measurements,
        structuredMeasurements: resolvedMeasurements,
        isDemoData: remoteSnapshot.isDemoData,
        actionsPerformed: remoteSnapshot.actionsPerformed,
        additionalNotes: remoteSnapshot.additionalNotes,
        photos,
        photoSyncState: remoteSnapshot.photoSyncState || computePhotoSyncState(photos),
        status: remoteSnapshot.status,
        approvedByUid: remoteSnapshot.approvedByUid,
        approvedAt: remoteSnapshot.approvedAt,
        reviewNote: remoteSnapshot.reviewNote,
        syncState: 'synced',
        version: remoteSnapshot.version,
        aiResults: existing?.aiResults || [],
        aiSummary: remoteSnapshot.aiSummary || existing?.aiSummary || '',
        lastInferenceSource: remoteSnapshot.lastInferenceSource || existing?.lastInferenceSource || 'NONE',
        createdAt: remoteSnapshot.createdAt || existing?.createdAt || new Date().toISOString(),
        updatedAt: remoteSnapshot.updatedAt || new Date().toISOString(),
      };
      await localStore.saveInspection(merged);
      inspectionsPulled += 1;
    }

    const localWorkOrders = await localStore.getWorkOrders(accountScope);
    const woMap = new Map(localWorkOrders.map((w) => [w.id, w]));
    const woCol = collection(db, 'organisations', orgId, 'workOrders');
    const woQuery =
      role === 'supervisor'
        ? query(woCol, where('orgId', '==', orgId))
        : query(woCol, where('orgId', '==', orgId), where('ownerId', '==', user.uid));

    const woSnap = await getDocs(woQuery);
    for (const d of woSnap.docs) {
      const data = d.data();
      const existing = woMap.get(d.id);
      if (existing && existing.syncState === 'pending_sync') continue;
      const merged: WorkOrderRecord = {
        id: d.id,
        reference: String(data.reference || d.id),
        inspectionId: String(data.inspectionId || ''),
        equipmentId:
          typeof data.equipmentId === 'string' && SAFE_ID_REGEX.test(data.equipmentId.trim())
            ? data.equipmentId.trim()
            : undefined,
        orgId,
        accountScope,
        createdByUid: String(data.ownerId || user.uid),
        ownerId: String(data.ownerId || user.uid),
        orgName: String(data.orgName || 'Helios Grid Services Nigeria'),
        equipmentSummary: String(data.equipmentSummary || ''),
        reportedFault: String(data.reportedFault || ''),
        assignedTechnician: String(data.assignedTechnician || ''),
        priority: data.priority || 'Medium',
        status: data.status || 'Submitted',
        recommendedSteps: String(data.recommendedSteps || ''),
        requiredParts: String(data.requiredParts || ''),
        supervisorNote: String(data.supervisorNote || ''),
        reviewedBy: String(data.reviewedBy || ''),
        syncState: 'synced',
        version: Number(data.version || 1),
        createdAt: existing?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await localStore.saveWorkOrder(merged);
      workOrdersPulled += 1;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, `organisations/${orgId}/inspections|workOrders`);
  }

  return { inspectionsPulled, workOrdersPulled };
}

function generateSecureInviteCode(): string {
  const bytes = new Uint8Array(12);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    throw new Error('Cryptographic random generator is unavailable in this environment.');
  }
  const token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  return `INV_${token}`;
}

export async function createOrganisationInvite(
  orgId: string,
  orgName: string,
  role: UserRole = 'technician',
  ttlHours = 24,
  maxUses = 1
): Promise<{ inviteCode: string; joinToken: string; expiresAt: string }> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Sign in with Google to generate an organisation invite code.');
  }
  const inviteCode = generateSecureInviteCode();
  const expiresAtDate = new Date(Date.now() + Math.max(1, ttlHours) * 60 * 60 * 1000);
  const inviteRef = doc(db, 'organisations', orgId, 'invites', inviteCode);
  await setDoc(inviteRef, {
    code: inviteCode,
    orgId,
    orgName: clampString(orgName, 120),
    role,
    createdByUid: user.uid,
    active: true,
    maxUses: Math.min(25, Math.max(1, Math.floor(maxUses))),
    useCount: 0,
    expiresAt: Timestamp.fromDate(expiresAtDate),
    createdAt: serverTimestamp(),
  });
  return {
    inviteCode,
    joinToken: `${orgId}:${inviteCode}`,
    expiresAt: expiresAtDate.toISOString(),
  };
}

export async function joinOrganisationWithInvite(
  rawJoinToken: string
): Promise<{ orgId: string; orgName: string; role: UserRole }> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Sign in with Google before joining an organisation.');
  }
  const parts = rawJoinToken.trim().split(':');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error('Invalid join code format. Expected "<orgId>:<inviteCode>".');
  }
  const [orgId, inviteCode] = parts;
  const inviteRef = doc(db, 'organisations', orgId, 'invites', inviteCode);
  const memberRef = doc(db, 'organisations', orgId, 'members', user.uid);
  const userRef = doc(db, 'users', user.uid);
  const displayName = clampString(user.displayName || 'Field Technician', 120) || 'Field Technician';

  return runTransaction(db, async (tx) => {
    const inviteSnap = await tx.get(inviteRef);
    if (!inviteSnap.exists()) {
      throw new Error('Organisation invite code was not found.');
    }
    const inviteData = inviteSnap.data();
    if (inviteData.active !== true) {
      throw new Error('Organisation invite code has been revoked or already used.');
    }
    const expiresAtMs =
      inviteData.expiresAt && typeof inviteData.expiresAt.toMillis === 'function'
        ? inviteData.expiresAt.toMillis()
        : 0;
    if (expiresAtMs <= Date.now()) {
      throw new Error('Organisation invite code has expired.');
    }
    const maxUses = Number(inviteData.maxUses || 1);
    const useCount = Number(inviteData.useCount || 0);
    if (useCount >= maxUses) {
      throw new Error('Organisation invite code has reached its maximum number of uses.');
    }

    const nextUseCount = useCount + 1;
    const role: UserRole = inviteData.role === 'supervisor' ? 'supervisor' : 'technician';
    const orgName = clampString(String(inviteData.orgName || 'FieldOps Organisation'), 120);
    const nowTs = serverTimestamp();

    tx.update(inviteRef, {
      useCount: nextUseCount,
      active: nextUseCount < maxUses,
    });
    tx.set(memberRef, {
      uid: user.uid,
      orgId,
      displayName,
      role,
      inviteCode,
      joinedAt: nowTs,
      updatedAt: nowTs,
    });
    tx.set(
      userRef,
      {
        defaultOrgId: orgId,
        orgName,
        updatedAt: nowTs,
      },
      { merge: true }
    );

    return { orgId, orgName, role };
  });
}
