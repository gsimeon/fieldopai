import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase/client';
import { localStore, setMetaValue } from '../storage/indexeddb';
import { clampString } from '../ai/ai-schemas';
import type {
  EquipmentRecord,
  InferenceLogEntry,
  InspectionRecord,
  SyncQueueItem,
  UserProfileRecord,
  WorkOrderRecord,
} from '../../types/fieldops';

export interface SyncRunSummary {
  syncedCount: number;
  failedCount: number;
  skippedReason?: string;
  lastSyncedAt?: string;
}

export async function ensureUserProfileInFirestore(
  orgName: string
): Promise<UserProfileRecord | null> {
  const user = auth.currentUser;
  if (!user) return null;

  const userRef = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(userRef);
    if (snap.exists()) {
      const data = snap.data();
      return {
        uid: user.uid,
        displayName: String(data.displayName || user.displayName || 'Field Technician'),
        email: String(data.email || user.email || ''),
        orgName: String(data.orgName || orgName),
        role: data.role === 'supervisor' ? 'supervisor' : 'technician',
        isAuthenticated: true,
      };
    }

    const defaultRole =
      user.email === 'gsimeon2k@gmail.com' && user.emailVerified ? 'supervisor' : 'technician';

    const payload = {
      uid: user.uid,
      displayName: clampString(user.displayName || 'Field Technician', 120) || 'Field Technician',
      email: clampString(user.email || 'user@fieldops.local', 200),
      orgName: clampString(orgName || 'Helios Grid Services Nigeria', 120),
      role: defaultRole,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(userRef, payload);

    return {
      uid: user.uid,
      displayName: payload.displayName,
      email: payload.email,
      orgName: payload.orgName,
      role: defaultRole,
      isAuthenticated: true,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${user.uid}`);
  }
}

export async function queueEntityForSync(
  entityType: SyncQueueItem['entityType'],
  entityId: string,
  reference: string
): Promise<void> {
  const item: SyncQueueItem = {
    id: `q_${entityType}_${entityId}`,
    entityType,
    entityId,
    reference,
    operation: 'upsert',
    attempts: 0,
    queuedAt: new Date().toISOString(),
  };
  await localStore.enqueueSync(item);
}

async function syncInspectionToFirestore(record: InspectionRecord, uid: string): Promise<void> {
  const docRef = doc(db, 'inspections', record.id);
  const existingSnap = await getDoc(docRef);
  const photoCaptions = record.photos.slice(0, 20).map((p) => clampString(p.caption || 'Field photo', 180));

  const basePayload = {
    id: record.id,
    reference: clampString(record.reference, 32) || 'INS-000',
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
    photoCount: Math.min(20, record.photos.length),
    photoCaptions,
    status: existingSnap.exists() ? record.status : record.status === 'draft' ? 'draft' : 'submitted',
    aiSummary: clampString(record.aiSummary, 4000),
    lastInferenceSource: record.lastInferenceSource,
    updatedAt: serverTimestamp(),
  };

  if (existingSnap.exists()) {
    const existingData = existingSnap.data();
    await setDoc(docRef, {
      ...basePayload,
      ownerId: existingData.ownerId || uid,
      createdAt: existingData.createdAt,
    });
  } else {
    await setDoc(docRef, {
      ...basePayload,
      createdAt: serverTimestamp(),
    });
  }
}

async function syncWorkOrderToFirestore(record: WorkOrderRecord, uid: string): Promise<void> {
  const docRef = doc(db, 'work_orders', record.id);
  const existingSnap = await getDoc(docRef);

  const basePayload = {
    id: record.id,
    reference: clampString(record.reference, 32) || 'WO-000',
    inspectionId: record.inspectionId || 'standalone',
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
    updatedAt: serverTimestamp(),
  };

  if (existingSnap.exists()) {
    const existingData = existingSnap.data();
    await setDoc(docRef, {
      ...basePayload,
      ownerId: existingData.ownerId || uid,
      inspectionId: existingData.inspectionId || record.inspectionId,
      createdAt: existingData.createdAt,
    });
  } else {
    await setDoc(docRef, {
      ...basePayload,
      createdAt: serverTimestamp(),
    });
  }
}

async function syncEquipmentToFirestore(record: EquipmentRecord, uid: string): Promise<void> {
  const docRef = doc(db, 'equipment', record.id);
  const existingSnap = await getDoc(docRef);

  const basePayload = {
    id: record.id,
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
    updatedAt: serverTimestamp(),
  };

  if (existingSnap.exists()) {
    const existingData = existingSnap.data();
    await setDoc(docRef, {
      ...basePayload,
      ownerId: existingData.ownerId || uid,
      createdAt: existingData.createdAt,
    });
  } else {
    await setDoc(docRef, {
      ...basePayload,
      createdAt: serverTimestamp(),
    });
  }
}

async function syncInferenceLogToFirestore(entry: InferenceLogEntry, uid: string): Promise<void> {
  const docRef = doc(db, 'inference_logs', entry.id);
  const existingSnap = await getDoc(docRef);
  if (existingSnap.exists()) return; // Immutable append-only audit log

  await setDoc(docRef, {
    id: entry.id,
    ownerId: uid,
    inspectionId: clampString(entry.inspectionId, 64),
    task: clampString(entry.taskLabel, 120),
    configuredMode: entry.configuredMode,
    actualSource: entry.actualSource,
    status: entry.status,
    durationMs: Math.min(600000, Math.max(0, Math.round(entry.durationMs))),
    errorMessage: clampString(entry.errorMessage, 500),
    createdAt: serverTimestamp(),
  });
}

export async function processOfflineSyncQueue(effectiveOnline: boolean): Promise<SyncRunSummary> {
  if (!effectiveOnline) {
    return {
      syncedCount: 0,
      failedCount: 0,
      skippedReason: 'Device is offline. Local records remain preserved in IndexedDB.',
    };
  }

  const user = auth.currentUser;
  if (!user) {
    return {
      syncedCount: 0,
      failedCount: 0,
      skippedReason: 'Sign in with Google to synchronise queued offline records to Cloud Firestore.',
    };
  }

  const [queue, inspections, workOrders, equipment, logs] = await Promise.all([
    localStore.getSyncQueue(),
    localStore.getInspections(),
    localStore.getWorkOrders(),
    localStore.getEquipment(),
    localStore.getInferenceLogs(),
  ]);

  let syncedCount = 0;
  let failedCount = 0;

  for (const item of queue) {
    try {
      if (item.entityType === 'inspection') {
        const rec = inspections.find((i) => i.id === item.entityId);
        if (rec) {
          await syncInspectionToFirestore(rec, user.uid);
          await localStore.saveInspection({
            ...rec,
            ownerId: user.uid,
            syncState: 'synced',
            syncError: undefined,
          });
        }
      } else if (item.entityType === 'work_order') {
        const rec = workOrders.find((w) => w.id === item.entityId);
        if (rec) {
          await syncWorkOrderToFirestore(rec, user.uid);
          await localStore.saveWorkOrder({
            ...rec,
            ownerId: user.uid,
            syncState: 'synced',
            syncError: undefined,
          });
        }
      } else if (item.entityType === 'equipment') {
        const rec = equipment.find((e) => e.id === item.entityId);
        if (rec) {
          await syncEquipmentToFirestore(rec, user.uid);
          await localStore.saveEquipment({
            ...rec,
            ownerId: user.uid,
            syncState: 'synced',
          });
        }
      } else if (item.entityType === 'inference_log') {
        const rec = logs.find((l) => l.id === item.entityId);
        if (rec) {
          await syncInferenceLogToFirestore(rec, user.uid);
          await localStore.saveInferenceLog({
            ...rec,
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
      // Never delete local record on sync failure — mark failed and preserve queue item for retry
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
    await setMetaValue('last_synced_at', lastSyncedAt);
  }

  return { syncedCount, failedCount, lastSyncedAt };
}

export async function pullRemoteRecordsForUser(): Promise<{
  inspectionsPulled: number;
  workOrdersPulled: number;
}> {
  const user = auth.currentUser;
  if (!user) return { inspectionsPulled: 0, workOrdersPulled: 0 };

  let inspectionsPulled = 0;
  let workOrdersPulled = 0;

  try {
    const localInspections = await localStore.getInspections();
    const localMap = new Map(localInspections.map((i) => [i.id, i]));

    const insQuery = query(collection(db, 'inspections'), where('ownerId', '==', user.uid));
    const insSnap = await getDocs(insQuery);
    for (const d of insSnap.docs) {
      const data = d.data();
      const existing = localMap.get(d.id);
      if (existing && existing.syncState === 'pending_sync') {
        // Preserve unsynchronised local edits over remote snapshot
        continue;
      }
      const merged: InspectionRecord = {
        id: d.id,
        reference: String(data.reference || d.id),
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
        photos: existing?.photos || [],
        status: data.status || 'submitted',
        syncState: 'synced',
        aiResults: existing?.aiResults || [],
        aiSummary: String(data.aiSummary || existing?.aiSummary || ''),
        lastInferenceSource: data.lastInferenceSource || existing?.lastInferenceSource || 'NONE',
        createdAt: existing?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await localStore.saveInspection(merged);
      inspectionsPulled += 1;
    }

    const localWorkOrders = await localStore.getWorkOrders();
    const woMap = new Map(localWorkOrders.map((w) => [w.id, w]));
    const woQuery = query(collection(db, 'work_orders'), where('ownerId', '==', user.uid));
    const woSnap = await getDocs(woQuery);
    for (const d of woSnap.docs) {
      const data = d.data();
      const existing = woMap.get(d.id);
      if (existing && existing.syncState === 'pending_sync') continue;
      const merged: WorkOrderRecord = {
        id: d.id,
        reference: String(data.reference || d.id),
        inspectionId: String(data.inspectionId || ''),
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
        createdAt: existing?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await localStore.saveWorkOrder(merged);
      workOrdersPulled += 1;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'inspections|work_orders');
  }

  return { inspectionsPulled, workOrdersPulled };
}
