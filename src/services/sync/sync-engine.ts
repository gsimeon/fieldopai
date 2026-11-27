import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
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
  photosUploaded: number;
  photosFailed: number;
  skippedReason?: string;
  lastSyncedAt?: string;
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
  // Step 1: Upload local photos to Firebase Storage first (preserving local dataUrl on failure)
  const photoUploadOutcome = await uploadInspectionPhotosToStorage(orgId, record.id, record.photos);
  const updatedPhotos = photoUploadOutcome.photos;
  const photoSyncState = photoUploadOutcome.photoSyncState;

  const docRef = doc(db, 'organisations', orgId, 'inspections', record.id);
  const existingSnap = await getDoc(docRef);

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

  const existingVersion = existingSnap.exists() ? Number(existingSnap.data().version || 1) : 0;
  const nextVersion = Math.max(record.version || 1, existingVersion + (existingSnap.exists() ? 1 : 0), 1);

  const basePayload = {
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
    actionsPerformed: clampString(record.actionsPerformed, 2000),
    additionalNotes: clampString(record.additionalNotes, 2000),
    photoCount: Math.min(20, updatedPhotos.length),
    photoCaptions,
    photoStoragePaths,
    photoDownloadUrls,
    photoSyncState,
    status: existingSnap.exists() ? record.status : record.status === 'draft' ? 'draft' : 'submitted',
    version: existingSnap.exists() ? nextVersion : 1,
    aiSummary: clampString(record.aiSummary, 4000),
    lastInferenceSource: record.lastInferenceSource,
    updatedAt: serverTimestamp(),
  };

  if (existingSnap.exists()) {
    const existingData = existingSnap.data();
    await setDoc(docRef, {
      ...basePayload,
      ownerId: existingData.ownerId || uid,
      orgId: existingData.orgId || orgId,
      createdAt: existingData.createdAt,
    });
  } else {
    await setDoc(docRef, {
      ...basePayload,
      createdAt: serverTimestamp(),
    });
  }

  return {
    updatedRecord: {
      ...record,
      orgId,
      ownerId: existingSnap.exists() ? String(existingSnap.data().ownerId || uid) : uid,
      photos: updatedPhotos,
      photoSyncState,
      version: basePayload.version,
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
  const existingSnap = await getDoc(docRef);
  const existingVersion = existingSnap.exists() ? Number(existingSnap.data().version || 1) : 0;
  const nextVersion = Math.max(record.version || 1, existingVersion + (existingSnap.exists() ? 1 : 0), 1);

  const basePayload = {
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
    status: existingSnap.exists() ? record.status : record.status === 'Draft' ? 'Draft' : 'Submitted',
    recommendedSteps: clampString(record.recommendedSteps, 3000),
    requiredParts: clampString(record.requiredParts, 1000),
    supervisorNote: existingSnap.exists() ? clampString(record.supervisorNote, 1000) : '',
    reviewedBy: existingSnap.exists() ? clampString(record.reviewedBy, 120) : '',
    version: existingSnap.exists() ? nextVersion : 1,
    updatedAt: serverTimestamp(),
  };

  if (existingSnap.exists()) {
    const existingData = existingSnap.data();
    await setDoc(docRef, {
      ...basePayload,
      ownerId: existingData.ownerId || uid,
      orgId: existingData.orgId || orgId,
      inspectionId: existingData.inspectionId || record.inspectionId,
      createdAt: existingData.createdAt,
    });
  } else {
    await setDoc(docRef, {
      ...basePayload,
      createdAt: serverTimestamp(),
    });
  }

  return {
    ...record,
    orgId,
    ownerId: existingSnap.exists() ? String(existingSnap.data().ownerId || uid) : uid,
    version: basePayload.version,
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
  const existingSnap = await getDoc(docRef);
  const existingVersion = existingSnap.exists() ? Number(existingSnap.data().version || 1) : 0;
  const nextVersion = Math.max(record.version || 1, existingVersion + (existingSnap.exists() ? 1 : 0), 1);

  const basePayload = {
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
    version: existingSnap.exists() ? nextVersion : 1,
    updatedAt: serverTimestamp(),
  };

  if (existingSnap.exists()) {
    const existingData = existingSnap.data();
    await setDoc(docRef, {
      ...basePayload,
      ownerId: existingData.ownerId || uid,
      orgId: existingData.orgId || orgId,
      createdAt: existingData.createdAt,
    });
  } else {
    await setDoc(docRef, {
      ...basePayload,
      createdAt: serverTimestamp(),
    });
  }

  return {
    ...record,
    orgId,
    ownerId: existingSnap.exists() ? String(existingSnap.data().ownerId || uid) : uid,
    version: basePayload.version,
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
  let photosUploaded = 0;
  let photosFailed = 0;

  for (const item of queue) {
    try {
      if (item.entityType === 'inspection') {
        const rec = inspections.find((i) => i.id === item.entityId);
        if (rec) {
          const res = await syncInspectionToFirestore(rec, user.uid, orgId);
          photosUploaded += res.photosUploaded;
          photosFailed += res.photosFailed;
          await localStore.saveInspection(res.updatedRecord);
        }
      } else if (item.entityType === 'work_order') {
        const rec = workOrders.find((w) => w.id === item.entityId);
        if (rec) {
          const updated = await syncWorkOrderToFirestore(rec, user.uid, orgId);
          await localStore.saveWorkOrder(updated);
        }
      } else if (item.entityType === 'equipment') {
        const rec = equipment.find((e) => e.id === item.entityId);
        if (rec) {
          const updated = await syncEquipmentToFirestore(rec, user.uid, orgId);
          await localStore.saveEquipment(updated);
        }
      } else if (item.entityType === 'inference_log') {
        const rec = logs.find((l) => l.id === item.entityId);
        if (rec) {
          await syncInferenceLogToFirestore(rec, user.uid, orgId);
          await localStore.saveInferenceLog({
            ...rec,
            orgId,
            ownerId: user.uid,
            syncedToCloud: true,
          });
        }
      }

      await localStore.removeSyncItem(item.id);
      syncedCount += 1;
    } catch (err) {
      failedCount += 1;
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
            syncState: 'sync_failed',
            syncError: reason.slice(0, 300),
          });
        }
      } else if (item.entityType === 'work_order') {
        const rec = workOrders.find((w) => w.id === item.entityId);
        if (rec) {
          await localStore.saveWorkOrder({
            ...rec,
            syncState: 'sync_failed',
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

  return { syncedCount, failedCount, photosUploaded, photosFailed, lastSyncedAt };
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
      if (existing && existing.syncState === 'pending_sync') {
        // Preserve unsynchronised local edits over remote snapshot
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
        actionsPerformed: String(data.actionsPerformed || ''),
        additionalNotes: String(data.additionalNotes || ''),
        photos,
        photoSyncState:
          (data.photoSyncState as InspectionRecord['photoSyncState']) ||
          computePhotoSyncState(photos),
        status: data.status || 'submitted',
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
