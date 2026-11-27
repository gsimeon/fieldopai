import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import type {
  AIResultRecord,
  AITaskType,
  ConfiguredInferenceMode,
  EnvironmentReadiness,
  EquipmentRecord,
  InferenceLogEntry,
  InspectionRecord,
  SyncQueueItem,
  UserProfileRecord,
  UserRole,
  WorkOrderRecord,
} from '../types/fieldops';
import {
  auth,
  FIREBASE_PROJECT_ID,
  signInWithGoogle,
  signOutUser,
  testFirestoreConnection,
} from '../services/firebase/client';
import {
  ensureInitialSeedData,
  getMetaValue,
  localStore,
  setMetaValue,
} from '../services/storage/indexeddb';
import {
  detectBrowserEnvironment,
  prepareChromeLocalModel,
  probeLocalModelAvailability,
} from '../services/ai/local-inference';
import { checkCloudAIHealth } from '../services/ai/cloud-inference';
import {
  executeHybridInference,
  formatInspectionContext,
} from '../services/ai/inference-router';
import {
  ensureUserProfileInFirestore,
  processOfflineSyncQueue,
  pullRemoteRecordsForUser,
  queueEntityForSync,
  type SyncRunSummary,
} from '../services/sync/sync-engine';
import { useOfflineInspectionPersistence } from '../hooks/useOfflineInspectionPersistence';

interface ToastMessage {
  id: string;
  tone: 'info' | 'success' | 'warning' | 'error';
  text: string;
}

interface FieldOpsContextValue {
  ready: boolean;
  user: UserProfileRecord;
  inspections: InspectionRecord[];
  workOrders: WorkOrderRecord[];
  equipment: EquipmentRecord[];
  inferenceLogs: InferenceLogEntry[];
  syncQueue: SyncQueueItem[];
  lastSyncedAt: string | null;
  isSyncing: boolean;
  readiness: EnvironmentReadiness;
  defaultInferenceMode: ConfiguredInferenceMode;
  setDefaultInferenceMode: (mode: ConfiguredInferenceMode) => void;
  setOfflineOverride: (offline: boolean) => void;
  refreshEnvironmentReadiness: () => Promise<void>;
  prepareLocalAIModel: () => Promise<void>;
  isPreparingLocalModel: boolean;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
  updateOrganisationSettings: (orgName: string, localDemoRole?: UserRole) => Promise<void>;
  createInspection: (
    data: Omit<
      InspectionRecord,
      'id' | 'reference' | 'ownerId' | 'syncState' | 'aiResults' | 'aiSummary' | 'lastInferenceSource' | 'createdAt' | 'updatedAt'
    >
  ) => Promise<InspectionRecord>;
  updateInspection: (record: InspectionRecord, queueSync?: boolean) => Promise<void>;
  runInspectionAI: (
    inspection: InspectionRecord,
    task: AITaskType,
    mode: ConfiguredInferenceMode
  ) => Promise<{ result: AIResultRecord; fallbackNotice?: string }>;
  runWorkbenchAI: (
    observationText: string,
    mode: ConfiguredInferenceMode
  ) => Promise<{ result: AIResultRecord; fallbackNotice?: string }>;
  createWorkOrder: (
    data: Omit<WorkOrderRecord, 'id' | 'reference' | 'ownerId' | 'syncState' | 'createdAt' | 'updatedAt'>
  ) => Promise<WorkOrderRecord>;
  updateWorkOrder: (record: WorkOrderRecord) => Promise<void>;
  addEquipment: (
    data: Omit<EquipmentRecord, 'id' | 'ownerId' | 'syncState' | 'createdAt' | 'updatedAt'>
  ) => Promise<EquipmentRecord>;
  triggerSyncNow: () => Promise<SyncRunSummary>;
  toast: ToastMessage | null;
  dismissToast: () => void;
  notify: (tone: ToastMessage['tone'], text: string) => void;
}

const FieldOpsContext = createContext<FieldOpsContextValue | null>(null);

const DEFAULT_USER: UserProfileRecord = {
  uid: 'local_technician',
  displayName: 'Chinedu Okafor',
  email: 'Offline Field Session',
  orgName: 'Helios Grid Services Nigeria',
  role: 'supervisor',
  isAuthenticated: false,
};

export function FieldOpsProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [user, setUser] = useState<UserProfileRecord>(DEFAULT_USER);
  const [inspections, setInspections] = useState<InspectionRecord[]>([]);
  const [workOrders, setWorkOrders] = useState<WorkOrderRecord[]>([]);
  const [equipment, setEquipment] = useState<EquipmentRecord[]>([]);
  const [inferenceLogs, setInferenceLogs] = useState<InferenceLogEntry[]>([]);
  const [syncQueue, setSyncQueue] = useState<SyncQueueItem[]>([]);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isPreparingLocalModel, setIsPreparingLocalModel] = useState(false);
  const [defaultInferenceMode, setDefaultInferenceMode] =
    useState<ConfiguredInferenceMode>('PREFER_ON_DEVICE');
  const [offlineOverride, setOfflineOverrideState] = useState(false);
  const [navigatorOnline, setNavigatorOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const browserInfo = detectBrowserEnvironment();
  const [readiness, setReadiness] = useState<EnvironmentReadiness>({
    browserName: browserInfo.browserName,
    chromeVersion: browserInfo.chromeVersion,
    meetsChromeMinimum: browserInfo.meetsChromeMinimum,
    localAvailability: 'checking',
    localDownloadProgress: null,
    localDetail: 'Probing Chrome Prompt API readiness...',
    cloudApiReachable: false,
    cloudModelName: 'gemini-4-hydrogen',
    cloudDetail: 'Checking Cloud Gemini API status...',
    firebaseConnected: false,
    firebaseProjectId: FIREBASE_PROJECT_ID,
    navigatorOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
    offlineOverride: false,
    effectiveOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
    lastCheckedAt: new Date().toISOString(),
  });

  const effectiveOnline = navigatorOnline && !offlineOverride;

  const notify = useCallback((tone: ToastMessage['tone'], text: string) => {
    setToast({ id: String(Date.now()), tone, text });
  }, []);

  const dismissToast = useCallback(() => setToast(null), []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5500);
    return () => clearTimeout(timer);
  }, [toast]);

  const reloadLocalStores = useCallback(async () => {
    const [ins, wo, eq, logs, q, lastSync] = await Promise.all([
      localStore.getInspections(),
      localStore.getWorkOrders(),
      localStore.getEquipment(),
      localStore.getInferenceLogs(),
      localStore.getSyncQueue(),
      getMetaValue<string>('last_synced_at'),
    ]);
    setInspections(ins);
    setWorkOrders(wo);
    setEquipment(eq);
    setInferenceLogs(logs);
    setSyncQueue(q);
    setLastSyncedAt(lastSync);
  }, []);

  const refreshEnvironmentReadiness = useCallback(async () => {
    const browser = detectBrowserEnvironment();
    const isNowOnline = (typeof navigator !== 'undefined' ? navigator.onLine : true) && !offlineOverride;

    const [localProbe, cloudHealth, fbConnected] = await Promise.all([
      probeLocalModelAvailability(),
      isNowOnline
        ? checkCloudAIHealth()
        : Promise.resolve({
            cloudAvailable: false,
            cloudModel: 'gemini-4-hydrogen',
            detail: 'Cloud AI offline — device is disconnected or in Offline Mode.',
          }),
      isNowOnline ? testFirestoreConnection() : Promise.resolve(false),
    ]);

    setReadiness((prev) => ({
      ...prev,
      browserName: browser.browserName,
      chromeVersion: browser.chromeVersion,
      meetsChromeMinimum: browser.meetsChromeMinimum,
      localAvailability: localProbe.availability,
      localDetail: localProbe.detail,
      cloudApiReachable: cloudHealth.cloudAvailable,
      cloudModelName: cloudHealth.cloudModel,
      cloudDetail: cloudHealth.detail,
      firebaseConnected: fbConnected,
      firebaseProjectId: FIREBASE_PROJECT_ID,
      navigatorOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
      offlineOverride,
      effectiveOnline: isNowOnline,
      lastCheckedAt: new Date().toISOString(),
    }));
  }, [offlineOverride]);

  // Initial boot: seed IndexedDB, load records, probe environment
  useEffect(() => {
    let active = true;
    (async () => {
      await ensureInitialSeedData();
      const savedOrg = await getMetaValue<string>('org_name');
      const savedRole = await getMetaValue<UserRole>('local_role');
      if (savedOrg || savedRole) {
        setUser((prev) => ({
          ...prev,
          orgName: savedOrg || prev.orgName,
          role: savedRole || prev.role,
        }));
      }
      await reloadLocalStores();
      if (active) setReady(true);
      await refreshEnvironmentReadiness();
    })();
    return () => {
      active = false;
    };
  }, [reloadLocalStores, refreshEnvironmentReadiness]);

  // Browser online/offline listeners
  useEffect(() => {
    const handleOnline = () => {
      setNavigatorOnline(true);
      notify('info', 'Internet connection restored. Ready to synchronise pending field records.');
    };
    const handleOffline = () => {
      setNavigatorOnline(false);
      notify('warning', 'Connection lost. Inspection records remain safely stored on this device.');
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [notify]);

  useEffect(() => {
    refreshEnvironmentReadiness();
  }, [navigatorOnline, offlineOverride, refreshEnvironmentReadiness]);

  // Firebase Auth listener
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (fbUser) {
        try {
          const savedOrg = (await getMetaValue<string>('org_name')) || 'Helios Grid Services Nigeria';
          const profile = await ensureUserProfileInFirestore(savedOrg);
          if (profile) {
            setUser(profile);
            await pullRemoteRecordsForUser();
            await reloadLocalStores();
          }
        } catch (err) {
          console.error('Failed to load Firestore profile:', err);
          setUser({
            uid: fbUser.uid,
            displayName: fbUser.displayName || 'Field Technician',
            email: fbUser.email || '',
            orgName: 'Helios Grid Services Nigeria',
            role: fbUser.email === 'gsimeon2k@gmail.com' ? 'supervisor' : 'technician',
            isAuthenticated: true,
          });
        }
      } else {
        const savedOrg = (await getMetaValue<string>('org_name')) || DEFAULT_USER.orgName;
        const savedRole = (await getMetaValue<UserRole>('local_role')) || DEFAULT_USER.role;
        setUser({
          ...DEFAULT_USER,
          orgName: savedOrg,
          role: savedRole,
        });
      }
    });
    return () => unsubscribe();
  }, [reloadLocalStores]);

  const setOfflineOverride = useCallback(
    (offline: boolean) => {
      setOfflineOverrideState(offline);
      notify(
        offline ? 'warning' : 'success',
        offline
          ? 'Offline Field Simulation enabled. Cloud AI and Firestore sync are paused; local IndexedDB and on-device AI remain active.'
          : 'Online connectivity resumed. You can now synchronise queued records and run Cloud AI enrichment.'
      );
    },
    [notify]
  );

  const prepareLocalAIModel = useCallback(async () => {
    setIsPreparingLocalModel(true);
    setReadiness((prev) => ({
      ...prev,
      localAvailability: 'downloading',
      localDownloadProgress: 0,
      localDetail: 'Initializing Chrome Built-in Gemini Nano model...',
    }));
    try {
      const result = await prepareChromeLocalModel((pct) => {
        setReadiness((prev) => ({
          ...prev,
          localAvailability: pct < 100 ? 'downloading' : 'available',
          localDownloadProgress: pct,
          localDetail:
            pct < 100
              ? `Downloading on-device model weights (${pct}%)...`
              : 'On-device model ready for offline inference.',
        }));
      });
      setReadiness((prev) => ({
        ...prev,
        localAvailability: result.availability,
        localDetail: result.detail,
        localDownloadProgress: result.availability === 'available' ? 100 : null,
      }));
      notify('success', 'On-device Chrome AI model is initialized and ready.');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to prepare local AI model.';
      await refreshEnvironmentReadiness();
      notify('warning', message);
    } finally {
      setIsPreparingLocalModel(false);
    }
  }, [notify, refreshEnvironmentReadiness]);

  const signIn = useCallback(async () => {
    if (!effectiveOnline) {
      notify('warning', 'Go online before signing in with Google.');
      return;
    }
    try {
      await signInWithGoogle();
      notify('success', 'Signed in with Google. Cloud Firestore synchronisation is now enabled.');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Google Sign-In failed.';
      notify('error', message);
    }
  }, [effectiveOnline, notify]);

  const signOut = useCallback(async () => {
    await signOutUser();
    notify('info', 'Signed out. Local IndexedDB records remain available on this device.');
  }, [notify]);

  const updateOrganisationSettings = useCallback(
    async (orgName: string, localDemoRole?: UserRole) => {
      const cleanOrg = orgName.trim() || 'Helios Grid Services Nigeria';
      await setMetaValue('org_name', cleanOrg);
      if (!user.isAuthenticated && localDemoRole) {
        await setMetaValue('local_role', localDemoRole);
      }
      setUser((prev) => ({
        ...prev,
        orgName: cleanOrg,
        role: !prev.isAuthenticated && localDemoRole ? localDemoRole : prev.role,
      }));
      notify('success', 'Workspace settings saved locally.');
    },
    [user.isAuthenticated, notify]
  );

  const triggerSyncNow = useCallback(async (): Promise<SyncRunSummary> => {
    setIsSyncing(true);
    try {
      const summary = await processOfflineSyncQueue(effectiveOnline);
      await reloadLocalStores();
      if (summary.skippedReason) {
        notify('warning', summary.skippedReason);
      } else if (summary.failedCount > 0) {
        notify(
          'error',
          `Synced ${summary.syncedCount} record(s); ${summary.failedCount} failed and remain preserved locally for retry.`
        );
      } else if (summary.syncedCount > 0) {
        notify('success', `Synchronised ${summary.syncedCount} queued record(s) to Cloud Firestore.`);
      } else {
        notify('info', 'All field records are already synchronised.');
      }
      return summary;
    } finally {
      setIsSyncing(false);
    }
  }, [effectiveOnline, notify, reloadLocalStores]);

  const { persistInspectionRecord } = useOfflineInspectionPersistence({
    effectiveOnline,
    isAuthenticated: user.isAuthenticated,
    syncQueue,
    onStoresUpdated: reloadLocalStores,
    onAutoSyncComplete: (summary) => {
      if (summary.syncedCount > 0) {
        notify(
          'success',
          `Auto-synchronised ${summary.syncedCount} offline queued record${summary.syncedCount === 1 ? '' : 's'} to Cloud Firestore.`
        );
      } else if (summary.failedCount > 0) {
        notify(
          'warning',
          `${summary.failedCount} queued record(s) could not sync yet and remain preserved locally in IndexedDB.`
        );
      }
    },
  });

  const createInspection: FieldOpsContextValue['createInspection'] = useCallback(
    async (data) => {
      const now = new Date().toISOString();
      const seq = String(inspections.length + 42).padStart(4, '0');
      const id = `ins_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const reference = `INS-2026-${seq}`;
      const record: InspectionRecord = {
        ...data,
        id,
        reference,
        ownerId: user.uid,
        orgName: data.orgName || user.orgName,
        syncState: 'pending_sync',
        aiResults: [],
        aiSummary: '',
        lastInferenceSource: 'NONE',
        createdAt: now,
        updatedAt: now,
      };
      await persistInspectionRecord(record, { queueSync: true });
      return record;
    },
    [inspections.length, persistInspectionRecord, user.orgName, user.uid]
  );

  const updateInspection = useCallback(
    async (record: InspectionRecord, queueSync = true) => {
      await persistInspectionRecord(record, { queueSync });
    },
    [persistInspectionRecord]
  );

  const runInspectionAI: FieldOpsContextValue['runInspectionAI'] = useCallback(
    async (inspection, task, mode) => {
      const context = formatInspectionContext(inspection);
      try {
        const { result, logEntry, fallbackNotice } = await executeHybridInference({
          task,
          mode,
          inspectionContext: context,
          inspectionId: inspection.id,
          inspectionReference: inspection.reference,
          ownerId: user.uid,
          effectiveOnline,
          photos: inspection.photos,
        });

        await localStore.saveInferenceLog(logEntry);
        await queueEntityForSync('inference_log', logEntry.id, `${inspection.reference} (${result.actualSource})`);

        const updatedInspection: InspectionRecord = {
          ...inspection,
          aiResults: [result, ...inspection.aiResults],
          aiSummary: result.output.summary,
          lastInferenceSource: result.actualSource,
          syncState: 'pending_sync',
          updatedAt: new Date().toISOString(),
        };
        await localStore.saveInspection(updatedInspection);
        await queueEntityForSync('inspection', updatedInspection.id, updatedInspection.reference);
        await reloadLocalStores();

        if (effectiveOnline && user.isAuthenticated) {
          processOfflineSyncQueue(true).then(() => reloadLocalStores());
        }

        return { result, fallbackNotice };
      } catch (err) {
        const failedLog = (err as Error & { failedLog?: InferenceLogEntry }).failedLog;
        if (failedLog) {
          await localStore.saveInferenceLog(failedLog);
          await reloadLocalStores();
        }
        throw err;
      }
    },
    [effectiveOnline, reloadLocalStores, user.isAuthenticated, user.uid]
  );

  const runWorkbenchAI: FieldOpsContextValue['runWorkbenchAI'] = useCallback(
    async (observationText, mode) => {
      try {
        const { result, logEntry, fallbackNotice } = await executeHybridInference({
          task: 'poc_workbench',
          mode,
          inspectionContext: observationText,
          inspectionId: 'poc_workbench',
          inspectionReference: 'HYBRID-POC',
          ownerId: user.uid,
          effectiveOnline,
        });
        await localStore.saveInferenceLog(logEntry);
        await queueEntityForSync('inference_log', logEntry.id, `HYBRID-POC (${result.actualSource})`);
        await reloadLocalStores();
        if (effectiveOnline && user.isAuthenticated) {
          processOfflineSyncQueue(true).then(() => reloadLocalStores());
        }
        return { result, fallbackNotice };
      } catch (err) {
        const failedLog = (err as Error & { failedLog?: InferenceLogEntry }).failedLog;
        if (failedLog) {
          await localStore.saveInferenceLog(failedLog);
          await reloadLocalStores();
        }
        throw err;
      }
    },
    [effectiveOnline, reloadLocalStores, user.isAuthenticated, user.uid]
  );

  const createWorkOrder: FieldOpsContextValue['createWorkOrder'] = useCallback(
    async (data) => {
      const now = new Date().toISOString();
      const seq = String(workOrders.length + 109).padStart(4, '0');
      const id = `wo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const reference = `WO-2026-${seq}`;
      const record: WorkOrderRecord = {
        ...data,
        id,
        reference,
        ownerId: user.uid,
        orgName: data.orgName || user.orgName,
        syncState: 'pending_sync',
        createdAt: now,
        updatedAt: now,
      };
      await localStore.saveWorkOrder(record);
      await queueEntityForSync('work_order', record.id, record.reference);
      await reloadLocalStores();
      if (effectiveOnline && user.isAuthenticated) {
        processOfflineSyncQueue(true).then(() => reloadLocalStores());
      }
      return record;
    },
    [effectiveOnline, reloadLocalStores, user.isAuthenticated, user.orgName, user.uid, workOrders.length]
  );

  const updateWorkOrder = useCallback(
    async (record: WorkOrderRecord) => {
      const updated: WorkOrderRecord = {
        ...record,
        syncState: 'pending_sync',
        updatedAt: new Date().toISOString(),
      };
      await localStore.saveWorkOrder(updated);
      await queueEntityForSync('work_order', updated.id, updated.reference);
      await reloadLocalStores();
      if (effectiveOnline && user.isAuthenticated) {
        processOfflineSyncQueue(true).then(() => reloadLocalStores());
      }
    },
    [effectiveOnline, reloadLocalStores, user.isAuthenticated]
  );

  const addEquipment: FieldOpsContextValue['addEquipment'] = useCallback(
    async (data) => {
      const now = new Date().toISOString();
      const id = `eq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const record: EquipmentRecord = {
        ...data,
        id,
        ownerId: user.uid,
        orgName: data.orgName || user.orgName,
        syncState: 'pending_sync',
        createdAt: now,
        updatedAt: now,
      };
      await localStore.saveEquipment(record);
      await queueEntityForSync('equipment', record.id, record.serialNumber || record.model);
      await reloadLocalStores();
      if (effectiveOnline && user.isAuthenticated) {
        processOfflineSyncQueue(true).then(() => reloadLocalStores());
      }
      return record;
    },
    [effectiveOnline, reloadLocalStores, user.isAuthenticated, user.orgName, user.uid]
  );

  return (
    <FieldOpsContext.Provider
      value={{
        ready,
        user,
        inspections,
        workOrders,
        equipment,
        inferenceLogs,
        syncQueue,
        lastSyncedAt,
        isSyncing,
        readiness,
        defaultInferenceMode,
        setDefaultInferenceMode,
        setOfflineOverride,
        refreshEnvironmentReadiness,
        prepareLocalAIModel,
        isPreparingLocalModel,
        signIn,
        signOut,
        updateOrganisationSettings,
        createInspection,
        updateInspection,
        runInspectionAI,
        runWorkbenchAI,
        createWorkOrder,
        updateWorkOrder,
        addEquipment,
        triggerSyncNow,
        toast,
        dismissToast,
        notify,
      }}
    >
      {children}
    </FieldOpsContext.Provider>
  );
}

export function useFieldOps() {
  const ctx = useContext(FieldOpsContext);
  if (!ctx) throw new Error('useFieldOps must be used inside FieldOpsProvider');
  return ctx;
}
