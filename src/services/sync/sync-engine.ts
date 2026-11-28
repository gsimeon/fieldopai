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
import { computePhotoSyncState, uploadInspectionPhotosToStorage } from '../storage/photo-storage';
import { clampString } from '../ai/ai-schemas';
import type {
  EquipmentRecord,
  InferenceLogEntry,
  InspectionRecord,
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

export function sanitizeStructuredMeasurements(
  items: InspectionRecord['structuredMeasurements']
): Array<{ label: string; value: string; unit: string; point: string; condition: string }> {
  if (!Array.isArray(items)) return [];
  return items
    .filter((item) => item && typeof item.label === 'string' && typeof item.value === 'string')
    .slice(0, 20)
    .map((item) => ({
      label: clampString(item.label, 80),
      value: clampString(item.value, 40),
      unit: clampString(item.unit || '', 24),
      point: clampString(item.point || '', 80),
      condition: clampString(item.condition || '', 80),
    }));
}

export function mapRemotePhotos(data: Record<string, unknown>): InspectionRecord['photos'] {
  const remoteUrls = Array.isArray(data.photoDownloadUrls)
    ? (data.photoDownloadUrls as string[])
    : [];
  const remotePaths = Array.isArray(data.photoStoragePaths)
    ? (data.photoStoragePaths as string[])
    : [];
  const remoteCaptions = Array.isArray(data.photoCaptions)
    ? (data.photoCaptions as string[])
    : [];

  return remoteUrls.map((url, idx) => ({
    id: `ph_remote_${idx}`,
    dataUrl: url,
    downloadUrl: url,
    storagePath: remotePaths[idx],
    mimeType: 'image/jpeg',
    caption: remoteCaptions[idx] || 'Synced field photograph',
    capturedAt: new Date().toISOString(),
    uploadState: 'uploaded' as const,
  }));
}

export function mapFirestoreInspectionData(
  data: Record<string, unknown>,
  inspectionId: string,
  orgId: string
): Partial<InspectionRecord> {
  const approvedAtRaw = data.approvedAt as { toDate?: () => Date } | string | undefined;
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
    photos: mapRemotePhotos(data),
    photoSyncState: data.photoSyncState as InspectionRecord['photoSyncState'],
    status: (data.status as InspectionRecord['status']) || 'submitted',
    reviewNote: String(data.reviewNote || ''),
    approvedByUid: String(data.approvedByUid || ''),
    approvedAt:
      typeof approvedAtRaw === 'object' && approvedAtRaw !== null && typeof approvedAtRaw.toDate === 'function'
        ? approvedAtRaw.toDate().toISOString()
        : typeof approvedAtRaw === 'string'
          ? approvedAtRaw
          : '',
    version: Number(data.version || 1),
    aiSummary: String(data.aiSummary || ''),
    lastInferenceSource:
      (data.lastInferenceSource as InspectionRecord['lastInferenceSource']) || 'NONE',
  };
}

export async function fetchRemoteInspectionSnapshot(
  orgId: string,
  inspectionId: string
): Promise<Partial<InspectionRecord> | null> {
  if (!db || !orgId || !inspectionId) return null;
  const snap = await getDoc(doc(db, 'organisations', orgId, 'inspections', inspectionId));
  if (!snap.exists()) return null;
  return mapFirestoreInspectionData(snap.data() as Record<string, unknown>, inspectionId, orgId);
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
  preferredOrgName: string
): Promise<UserProfileRecord | null> {
  const user = auth.currentUser;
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

  const initialCaptions = record.photos
    .slice(0, 20)
    .map((p) => clampString(p.caption || 'Field photo', 180));
  const initialPaths = record.photos
    .slice(0, 20)
    .map((p) => p.storagePath || '')
    .filter((s) => s.length > 0);
  const initialUrls = record.photos
    .slice(0, 20)
    .map((p) => p.downloadUrl || '')
    .filter((s) => s.length > 0);
  const initialPhotoSyncState = computePhotoSyncState(record.photos);

  // Step 1: Commit the inspection record transactionally first so storage.rules can verify
  // firestore.exists(inspectionDocPath) and ownership before accepting photo uploads.
  const txResult = await runTransaction(db, async (tx) => {
    const existingSnap = await tx.get(docRef);
    const localVersion = Math.max(record.version || 1, 1);

    if (existingSnap.exists()) {
      const existingData = existingSnap.data();
      const remoteVersion = Number(existingData.version || 1);
      assertVersionMatch('inspection', record.id, localVersion, remoteVersion);
      const nextVersion = remoteVersion + 1;
      const isNewlyApproved = record.status === 'approved' && existingData.status !== 'approved';
      const nextApprovedByUid = isNewlyApproved
        ? uid
        : clampString(existingData.approvedByUid || '', 128);
      const nextApprovedAt = isNewlyApproved
        ? serverTimestamp()
        : (existingData.approvedAt ?? null);
      tx.set(docRef, {
        id: record.id,
        reference: clampString(record.reference, 32) || 'INS-000',
        orgId: existingData.orgId || orgId,
        ownerId: existingData.ownerId || uid,
        orgName: clampString(record.orgName || 'Helios Grid Services Nigeria', 120),
        customerName: clampString(record.customerName || 'Unknown Customer', 120),
        siteName: clampString(record.siteName || 'Unnamed Site', 120),
        siteLocation: clampString(record.siteLocation, 200),
        inspectionDate: clampString(record.inspectionDate, 32),
        assignedTechnician: clampString(record.assignedTechnician, 120),
        equipmentCategory: record.equipmentCategory,
        manufacturer: clampString(record.manufacturer, 100),
        model: clampString(record.model, 100),
        serialNumber: clampString(record.serialNumber, 100),
        installationDate: clampString(record.installationDate, 32),
        problemDescription: clampString(record.problemDescription || 'No description provided', 2000),
        dateFirstObserved: clampString(record.dateFirstObserved, 32),
        operatingConditions: clampString(record.operatingConditions, 500),
        errorCodes: clampString(record.errorCodes, 200),
        observedSymptoms: clampString(record.observedSymptoms, 2000),
        measurements: clampString(record.measurements, 1000),
        structuredMeasurements: sanitizeStructuredMeasurements(record.structuredMeasurements),
        isDemoData: Boolean(existingData.isDemoData ?? record.isDemoData),
        actionsPerformed: clampString(record.actionsPerformed, 2000),
        additionalNotes: clampString(record.additionalNotes, 2000),
        photoCount: Math.min(20, record.photos.length),
        photoCaptions: initialCaptions,
        photoStoragePaths: initialPaths,
        photoDownloadUrls: initialUrls,
        photoSyncState: initialPhotoSyncState,
        status: record.status,
        approvedByUid: nextApprovedByUid,
        approvedAt: nextApprovedAt,
        reviewNote: clampString(record.reviewNote || existingData.reviewNote || '', 1000),
        version: nextVersion,
        aiSummary: clampString(record.aiSummary, 4000),
        lastInferenceSource: record.lastInferenceSource,
        createdAt: existingData.createdAt,
        updatedAt: serverTimestamp(),
      });
      if (isNewlyApproved || (record.status === 'under_review' && existingData.status !== 'under_review')) {
        const eventId = `evt-${nextVersion}-${Date.now().toString(36)}`;
        const eventRef = doc(db, 'organisations', orgId, 'inspections', record.id, 'approvalEvents', eventId);
        tx.set(eventRef, {
          id: eventId,
          inspectionId: record.id,
          orgId,
          decision: isNewlyApproved ? 'approved' : 'under_review',
          actorUid: uid,
          note: clampString(record.reviewNote || '', 1000),
          createdAt: serverTimestamp(),
        });
      }
      return {
        ownerId: String(existingData.ownerId || uid),
        version: nextVersion,
      };
    }

    tx.set(docRef, {
      id: record.id,
      reference: clampString(record.reference, 32) || 'INS-000',
      orgId,
      ownerId: uid,
      orgName: clampString(record.orgName || 'Helios Grid Services Nigeria', 120),
      customerName: clampString(record.customerName || 'Unknown Customer', 120),
      siteName: clampString(record.siteName || 'Unnamed Site', 120),
      siteLocation: clampString(record.siteLocation, 200),
      inspectionDate: clampString(record.inspectionDate, 32),
      assignedTechnician: clampString(record.assignedTechnician, 120),
      equipmentCategory: record.equipmentCategory,
      manufacturer: clampString(record.manufacturer, 100),
      model: clampString(record.model, 100),
      serialNumber: clampString(record.serialNumber, 100),
      installationDate: clampString(record.installationDate, 32),
      problemDescription: clampString(record.problemDescription || 'No description provided', 2000),
      dateFirstObserved: clampString(record.dateFirstObserved, 32),
      operatingConditions: clampString(record.operatingConditions, 500),
      errorCodes: clampString(record.errorCodes, 200),
      observedSymptoms: clampString(record.observedSymptoms, 2000),
      measurements: clampString(record.measurements, 1000),
      structuredMeasurements: sanitizeStructuredMeasurements(record.structuredMeasurements),
      isDemoData: Boolean(record.isDemoData),
      actionsPerformed: clampString(record.actionsPerformed, 2000),
      additionalNotes: clampString(record.additionalNotes, 2000),
      photoCount: Math.min(20, record.photos.length),
      photoCaptions: initialCaptions,
      photoStoragePaths: initialPaths,
      photoDownloadUrls: initialUrls,
      photoSyncState: initialPhotoSyncState,
      status: record.status === 'draft' ? 'draft' : 'submitted',
      approvedByUid: '',
      approvedAt: null,
      reviewNote: '',
      version: 1,
      aiSummary: clampString(record.aiSummary, 4000),
      lastInferenceSource: record.lastInferenceSource,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { ownerId: uid, version: 1 };
  });

  // Step 2: Upload pending local photos to Firebase Storage now that the inspection doc exists
  const photoUploadOutcome = await uploadInspectionPhotosToStorage(orgId, record.id, record.photos);
  const updatedPhotos = photoUploadOutcome.photos;
  const photoSyncState = photoUploadOutcome.photoSyncState;
  let finalVersion = txResult.version;

  const needsMetadataCommit =
    photoUploadOutcome.uploadedCount > 0 ||
    photoUploadOutcome.failedCount > 0 ||
    (record.photoSyncState === 'metadata_pending' &&
      updatedPhotos.some((p) => p.uploadState === 'uploaded'));

  if (needsMetadataCommit) {
    const photoCaptions = updatedPhotos
      .slice(0, 20)
      .map((p) => clampString(p.caption || 'Field photo', 180));
    const photoStoragePaths = updatedPhotos
      .slice(0, 20)
      .map((p) => p.storagePath || '')
      .filter((s) => s.length > 0);
    const photoDownloadUrls = updatedPhotos
      .slice(0, 20)
      .map((p) => p.downloadUrl || '')
      .filter((s) => s.length > 0);

    try {
      finalVersion = await runTransaction(db, async (tx) => {
        const snap = await tx.get(docRef);
        if (!snap.exists()) {
          throw new Error('Remote inspection document disappeared before photo metadata could be saved.');
        }
        const remoteVer = Number(snap.data().version || txResult.version);
        assertVersionMatch('inspection', record.id, txResult.version, remoteVer);
        const nextVer = remoteVer + 1;
        tx.update(docRef, {
          photoCount: Math.min(20, updatedPhotos.length),
          photoCaptions,
          photoStoragePaths,
          photoDownloadUrls,
          photoSyncState,
          version: nextVer,
          updatedAt: serverTimestamp(),
        });
        return nextVer;
      });
    } catch (metadataError) {
      const isConflict = metadataError instanceof SyncConflictError;
      const pendingPhotoState =
        photoUploadOutcome.failedCount > 0 ? 'failed' : 'metadata_pending';
      await localStore.saveInspection({
        ...record,
        orgId,
        ownerId: txResult.ownerId,
        photos: updatedPhotos,
        photoSyncState: pendingPhotoState,
        version: txResult.version,
        syncState: isConflict ? 'conflict' : 'sync_failed',
        syncError:
          metadataError instanceof Error
            ? `Photos uploaded, but metadata commit failed: ${metadataError.message}`
            : 'Photos uploaded, but metadata commit failed.',
      });
      throw metadataError;
    }
  }

  if (photoUploadOutcome.failedCount > 0 || (photoSyncState !== 'none' && photoSyncState !== 'synced')) {
    // Persist uploaded/failed photo states locally, then fail the queue item so remaining photos retry
    await localStore.saveInspection({
      ...record,
      orgId,
      ownerId: txResult.ownerId,
      photos: updatedPhotos,
      photoSyncState,
      version: finalVersion,
      syncState: 'sync_failed',
      syncError: `${photoUploadOutcome.failedCount} photograph(s) failed to upload; retry queued.`,
    });
    throw new Error(`${photoUploadOutcome.failedCount} photograph(s) failed to upload to Storage.`);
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

export async function processOfflineSyncQueue(
  effectiveOnline: boolean,
  orgId: string
): Promise<SyncRunSummary> {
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

  const user = auth.currentUser;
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
    localStore.getSyncQueue(accountScope),
    localStore.getInspections(accountScope),
    localStore.getWorkOrders(accountScope),
    localStore.getEquipment(accountScope),
    localStore.getInferenceLogs(accountScope),
  ]);

  let syncedCount = 0;
  let failedCount = 0;
  let conflictCount = 0;
  let photosUploaded = 0;
  let photosFailed = 0;

  for (const item of queue) {
    try {
      if (item.entityType === 'inspection') {
        const rec = inspections.find((i) => i.id === item.entityId);
        if (!rec) {
          throw new Error(`Queued inspection (${item.entityId}) was not found in local storage.`);
        }
        const res = await syncInspectionToFirestore(rec, user.uid, orgId);
        photosUploaded += res.photosUploaded;
        photosFailed += res.photosFailed;
        await localStore.saveInspection(res.updatedRecord);
      } else if (item.entityType === 'work_order') {
        const rec = workOrders.find((w) => w.id === item.entityId);
        if (!rec) {
          throw new Error(`Queued work_order (${item.entityId}) was not found in local storage.`);
        }
        const updated = await syncWorkOrderToFirestore(rec, user.uid, orgId);
        await localStore.saveWorkOrder(updated);
      } else if (item.entityType === 'equipment') {
        const rec = equipment.find((e) => e.id === item.entityId);
        if (!rec) {
          throw new Error(`Queued equipment (${item.entityId}) was not found in local storage.`);
        }
        const updated = await syncEquipmentToFirestore(rec, user.uid, orgId);
        await localStore.saveEquipment(updated);
      } else if (item.entityType === 'inference_log') {
        const rec = logs.find((l) => l.id === item.entityId);
        if (!rec) {
          throw new Error(`Queued inference_log (${item.entityId}) was not found in local storage.`);
        }
        await syncInferenceLogToFirestore(rec, user.uid, orgId);
        await localStore.saveInferenceLog({
          ...rec,
          orgId,
          ownerId: user.uid,
          syncedToCloud: true,
        });
      }

      await localStore.removeSyncItem(item.id);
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
      await localStore.enqueueSync({
        ...item,
        attempts: item.attempts + 1,
        lastError: reason.slice(0, 300),
      });

      if (item.entityType === 'inspection') {
        const rec = inspections.find((i) => i.id === item.entityId);
        if (rec) {
          await localStore.saveInspection({
            ...rec,
            syncState: nextSyncState,
            syncError: reason.slice(0, 300),
          });
        }
      } else if (item.entityType === 'work_order') {
        const rec = workOrders.find((w) => w.id === item.entityId);
        if (rec) {
          await localStore.saveWorkOrder({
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
    await setMetaValue(`last_synced_at_${accountScope}`, lastSyncedAt);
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
      const data = d.data();
      const existing = localMap.get(d.id);
      if (existing && (existing.syncState === 'pending_sync' || existing.syncState === 'conflict')) {
        // Preserve unsynchronised or conflicted local edits over remote snapshot
        continue;
      }

      const remoteUrls = Array.isArray(data.photoDownloadUrls)
        ? (data.photoDownloadUrls as string[])
        : [];
      const remotePaths = Array.isArray(data.photoStoragePaths)
        ? (data.photoStoragePaths as string[])
        : [];
      const remoteCaptions = Array.isArray(data.photoCaptions)
        ? (data.photoCaptions as string[])
        : [];

      const photos =
        existing?.photos && existing.photos.length > 0
          ? existing.photos
          : remoteUrls.map((url, idx) => ({
            id: `ph_remote_${idx}`,
            dataUrl: url,
            downloadUrl: url,
            storagePath: remotePaths[idx],
            mimeType: 'image/jpeg',
            caption: remoteCaptions[idx] || 'Synced field photograph',
            capturedAt: new Date().toISOString(),
            uploadState: 'uploaded' as const,
          }));

      const merged: InspectionRecord = {
        id: d.id,
        reference: String(data.reference || d.id),
        orgId,
        accountScope,
        createdByUid: String(data.ownerId || user.uid),
        ownerId: String(data.ownerId || user.uid),
        orgName: String(data.orgName || 'Helios Grid Services Nigeria'),
        customerName: String(data.customerName || ''),
        siteName: String(data.siteName || ''),
        siteLocation: String(data.siteLocation || ''),
        inspectionDate: String(data.inspectionDate || ''),
        assignedTechnician: String(data.assignedTechnician || ''),
        equipmentCategory: data.equipmentCategory || 'Inverter',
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
        status: data.status || 'submitted',
        approvedByUid: String(data.approvedByUid || ''),
        approvedAt:
          typeof data.approvedAt?.toDate === 'function'
            ? data.approvedAt.toDate().toISOString()
            : typeof data.approvedAt === 'string'
              ? data.approvedAt
              : '',
        reviewNote: String(data.reviewNote || ''),
        syncState: 'synced',
        version: Number(data.version || 1),
        aiResults: existing?.aiResults || [],
        aiSummary: String(data.aiSummary || existing?.aiSummary || ''),
        lastInferenceSource: data.lastInferenceSource || existing?.lastInferenceSource || 'NONE',
        createdAt: existing?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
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
