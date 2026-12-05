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
  FIREBASE_STORAGE_BUCKET,
  getAppCheckDiagnostics,
  signInWithGoogle,
  signInWithGoogleRedirect,
  checkRedirectResult,
  signOutUser,
  testFirestoreConnection,
} from '../services/firebase/client';
import {
  claimGuestRecordsForAccount,
  countClaimableGuestRecords,
  ensureInitialSeedData,
  getMetaValue,
  LOCAL_GUEST_ORG_ID,
  LOCAL_GUEST_SCOPE,
  localStore,
  setMetaValue,
} from '../services/storage/indexeddb';
import { computePhotoSyncState } from '../services/storage/photo-storage';
import { isValidEquipmentId } from '../services/equipment/equipment-linking';
import {
  detectBrowserEnvironment,
  prepareChromeLocalModel,
  probeLocalModelAvailability,
} from '../services/ai/local-inference';
import { checkCloudAIHealth } from '../services/ai/cloud-inference';
import {
  buildDeterministicOrgId,
  createOrganisationInvite,
  ensureUserProfileAndOrgInFirestore,
  joinOrganisationWithInvite,
  processOfflineSyncQueue,
  pullRemoteRecordsForOrganisation,
  queueEntityForSync,
  type SyncRunSummary,
} from '../services/sync/sync-engine';
import {
  useOfflineInspectionPersistence,
  type PersistInspectionOptions,
} from '../hooks/useOfflineInspectionPersistence';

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
  claimableGuestCount: number;
  claimGuestOfflineRecords: () => Promise<number>;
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
  generateOrgInvite: (role?: UserRole) => Promise<{ inviteCode: string; joinToken: string }>;
  joinOrgWithToken: (joinToken: string) => Promise<void>;
  createInspection: (
    data: Omit<
      InspectionRecord,
      | 'id'
      | 'reference'
      | 'orgId'
      | 'accountScope'
      | 'createdByUid'
      | 'ownerId'
      | 'photoSyncState'
      | 'syncState'
      | 'version'
      | 'aiResults'
      | 'aiSummary'
      | 'lastInferenceSource'
      | 'createdAt'
      | 'updatedAt'
    >
  ) => Promise<InspectionRecord>;
  updateInspection: (
    record: InspectionRecord,
    options?: boolean | PersistInspectionOptions
  ) => Promise<void>;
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
    data: Omit<
      WorkOrderRecord,
      | 'id'
      | 'reference'
      | 'orgId'
      | 'accountScope'
      | 'createdByUid'
      | 'ownerId'
      | 'syncState'
      | 'version'
      | 'createdAt'
      | 'updatedAt'
    >
  ) => Promise<WorkOrderRecord>;
  updateWorkOrder: (record: WorkOrderRecord) => Promise<void>;
  addEquipment: (
    data: Omit<
      EquipmentRecord,
      | 'id'
      | 'orgId'
      | 'accountScope'
      | 'createdByUid'
      | 'ownerId'
      | 'syncState'
      | 'version'
      | 'createdAt'
      | 'updatedAt'
    >
  ) => Promise<EquipmentRecord>;
  /** True when a record was explicitly created inside a signed-in organisation workspace. */
  isAuthenticated: boolean;
  triggerSyncNow: () => Promise<SyncRunSummary>;
  toast: ToastMessage | null;
  dismissToast: () => void;
  notify: (tone: ToastMessage['tone'], text: string) => void;
}

const FieldOpsContext = createContext<FieldOpsContextValue | null>(null);

const DEFAULT_USER: UserProfileRecord = {
  uid: LOCAL_GUEST_SCOPE,
  displayName: 'Chinedu Okafor',
  email: 'Offline Guest Session',
  orgId: LOCAL_GUEST_ORG_ID,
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
  const [claimableGuestCount, setClaimableGuestCount] = useState(0);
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

  const accountScope = user.isAuthenticated ? user.uid : LOCAL_GUEST_SCOPE;

  const browserInfo = detectBrowserEnvironment();
  const initialAppCheck = getAppCheckDiagnostics();
  const initialAiLogicReady = Boolean(FIREBASE_PROJECT_ID);
  const initialAiLogicDetail = initialAiLogicReady
    ? 'Firebase AI Logic Hybrid SDK configured (loads on demand when AI runs or model is prepared).'
    : 'Firebase project configuration unavailable for Firebase AI Logic.';

  const [readiness, setReadiness] = useState<EnvironmentReadiness>({
    browserName: browserInfo.browserName,
    chromeVersion: browserInfo.chromeVersion,
    meetsChromeMinimum: browserInfo.meetsChromeMinimum,
    firebaseAiLogicReady: initialAiLogicReady,
    firebaseAiLogicDetail: initialAiLogicDetail,
    appCheckStatus: initialAppCheck.status,
    appCheckDetail: initialAppCheck.detail,
    appCheckEnforced: false,
    storageBucket: FIREBASE_STORAGE_BUCKET,
    localAvailability: 'checking',
    localDownloadProgress: null,
    localDetail: 'Probing on-device model readiness...',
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

  const reloadLocalStores = useCallback(
    async (scopeOverride?: string) => {
      const activeScope = scopeOverride || accountScope;
      const [ins, wo, eq, logs, q, lastSync, allInsRaw] = await Promise.all([
        localStore.getInspections(activeScope),
        localStore.getWorkOrders(activeScope),
        localStore.getEquipment(activeScope),
        localStore.getInferenceLogs(activeScope),
        localStore.getSyncQueue(activeScope),
        getMetaValue<string>(`last_synced_at_${activeScope}`),
        localStore.getAllInspectionsRaw(),
      ]);
      setInspections(ins);
      setWorkOrders(wo);
      setEquipment(eq);
      setInferenceLogs(logs);
      setSyncQueue(q);
      setLastSyncedAt(lastSync);
      setClaimableGuestCount(
        activeScope === LOCAL_GUEST_SCOPE ? 0 : countClaimableGuestRecords(allInsRaw)
      );
    },
    [accountScope]
  );

  const refreshEnvironmentReadiness = useCallback(async () => {
    const browser = detectBrowserEnvironment();
    const aiLogicReady = Boolean(FIREBASE_PROJECT_ID);
    const aiLogicDetail = aiLogicReady
      ? 'Firebase AI Logic Hybrid SDK configured (GoogleAIBackend · gemini-2.5-flash + Chrome on-device adapter, loaded on demand).'
      : 'Firebase project configuration unavailable for Firebase AI Logic.';
    const appCheckDiag = getAppCheckDiagnostics();
    const isNowOnline =
      (typeof navigator !== 'undefined' ? navigator.onLine : true) && !offlineOverride;

    const [localProbe, cloudHealth, fbConnected] = await Promise.all([
      probeLocalModelAvailability(),
      isNowOnline
        ? checkCloudAIHealth()
        : Promise.resolve({
            cloudAvailable: false,
            cloudModel: 'gemini-4-hydrogen',
            appCheckEnforced: false,
            detail: 'Cloud AI offline — device is disconnected or in Offline Mode.',
          }),
      isNowOnline ? testFirestoreConnection() : Promise.resolve(false),
    ]);

    setReadiness((prev) => ({
      ...prev,
      browserName: browser.browserName,
      chromeVersion: browser.chromeVersion,
      meetsChromeMinimum: browser.meetsChromeMinimum,
      firebaseAiLogicReady: aiLogicReady,
      firebaseAiLogicDetail: aiLogicDetail,
      appCheckStatus: appCheckDiag.status,
      appCheckDetail: appCheckDiag.detail,
      appCheckEnforced: cloudHealth.appCheckEnforced,
      storageBucket: FIREBASE_STORAGE_BUCKET,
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

  // Initial boot: seed guest IndexedDB workspace, load active partition, probe environment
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
      await reloadLocalStores(LOCAL_GUEST_SCOPE);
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

  useEffect(() => {
    checkRedirectResult()
      .then((res) => {
        if (res?.user) {
          console.log('[Auth] Redirect sign-in success for:', res.user.email);
        }
      })
      .catch((err) => {
        console.warn('[Auth] checkRedirectResult:', err);
      });
  }, []);

  // Firebase Auth listener — strict account-partitioned workspace switch
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      console.log('[Auth] onAuthStateChanged:', fbUser ? `User: ${fbUser.email} (${fbUser.uid})` : 'No user');
      if (fbUser) {
        try {
          const savedOrg = (await getMetaValue<string>('org_name')) || 'Helios Grid Services Nigeria';
          let profile = await ensureUserProfileAndOrgInFirestore(savedOrg, fbUser);
          if (!profile) {
            const fallbackOrgId = buildDeterministicOrgId(fbUser.uid);
            profile = {
              uid: fbUser.uid,
              displayName: fbUser.displayName || 'Field Technician',
              email: fbUser.email || '',
              orgId: fallbackOrgId,
              orgName: savedOrg,
              role: 'technician',
              isAuthenticated: true,
            };
          }
          setUser(profile);
          await pullRemoteRecordsForOrganisation(profile.orgId, profile.role).catch((pullErr) => {
            console.warn('[Sync] Pull remote records warning:', pullErr);
          });
          await reloadLocalStores(profile.uid);
        } catch (err) {
          console.error('Failed to initialize organisation workspace in Firestore:', err);
          const fallbackOrgId = buildDeterministicOrgId(fbUser.uid);
          setUser({
            uid: fbUser.uid,
            displayName: fbUser.displayName || 'Field Technician',
            email: fbUser.email || '',
            orgId: fallbackOrgId,
            orgName: 'Helios Grid Services Nigeria',
            role: 'technician',
            isAuthenticated: true,
          });
          await reloadLocalStores(fbUser.uid);
        }
      } else {
        const savedOrg = (await getMetaValue<string>('org_name')) || DEFAULT_USER.orgName;
        const savedRole = (await getMetaValue<UserRole>('local_role')) || DEFAULT_USER.role;
        setUser({
          ...DEFAULT_USER,
          orgName: savedOrg,
          role: savedRole,
        });
        await reloadLocalStores(LOCAL_GUEST_SCOPE);
      }
    });
    return () => unsubscribe();
  }, [reloadLocalStores]);

  const claimGuestOfflineRecords = useCallback(async (): Promise<number> => {
    if (!user.isAuthenticated) {
      notify('warning', 'Sign in with Google first to import offline guest records into your organisation.');
      return 0;
    }
    const count = await claimGuestRecordsForAccount(user.uid, user.orgId, user.orgName);
    await reloadLocalStores(user.uid);
    if (count > 0) {
      notify(
        'success',
        `Imported ${count} offline guest record(s) into ${user.orgName} and queued them for Firestore sync.`
      );
    }
    return count;
  }, [notify, reloadLocalStores, user.isAuthenticated, user.orgId, user.orgName, user.uid]);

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
      localDetail: 'Initializing on-device Gemini Nano model via Firebase AI Logic...',
    }));
    try {
      try {
        const { prepareFirebaseDeviceModel } = await import('../services/ai/firebase-ai-logic');
        await prepareFirebaseDeviceModel((pct) => {
          setReadiness((prev) => ({
            ...prev,
            localAvailability: pct < 100 ? 'downloading' : 'available',
            localDownloadProgress: pct,
            localDetail:
              pct < 100
                ? `Downloading on-device model weights via Firebase AI Logic (${pct}%)...`
                : 'On-device model ready for offline hybrid inference.',
          }));
        });
      } catch {
        // Fallback to direct Chrome LanguageModel initialization if Firebase wrapper threw
        await prepareChromeLocalModel((pct) => {
          setReadiness((prev) => ({
            ...prev,
            localAvailability: pct < 100 ? 'downloading' : 'available',
            localDownloadProgress: pct,
            localDetail:
              pct < 100
                ? `Downloading Chrome on-device model weights (${pct}%)...`
                : 'On-device model ready for offline inference.',
          }));
        });
      }
      await refreshEnvironmentReadiness();
      notify('success', 'On-device Gemini Nano model is initialized and ready.');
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
      console.log('[Auth] Attempting Google Sign-In with popup...');
      await signInWithGoogle();
      notify(
        'success',
        'Signed in with Google. Organisation-scoped Cloud Firestore & Storage sync enabled.'
      );
    } catch (err: unknown) {
      console.error('[Auth] Google Sign-In failed:', err);
      const errorObj = err as { code?: string; message?: string };
      if (
        errorObj?.code === 'auth/popup-blocked' ||
        errorObj?.code === 'auth/popup-closed-by-user' ||
        errorObj?.code === 'auth/cancelled-popup-request'
      ) {
        notify('info', 'Popup blocked or closed by browser. Redirecting to Google Sign-In...');
        try {
          await signInWithGoogleRedirect();
          return;
        } catch (redirectErr) {
          console.error('[Auth] Google Sign-In redirect failed:', redirectErr);
        }
      }
      let message = errorObj?.message || 'Google Sign-In failed.';
      if (errorObj?.code === 'auth/unauthorized-domain') {
        const currentHost = typeof window !== 'undefined' ? window.location.hostname : 'current domain';
        message = `Domain "${currentHost}" is not authorized in Firebase Console (Authentication -> Settings -> Authorized domains). Add "${currentHost}" to the list in Firebase Console.`;
      } else if (errorObj?.code === 'auth/operation-not-allowed') {
        message = 'Google Sign-In is not enabled in Firebase Console (Authentication -> Sign-in method).';
      }
      notify('error', message);
    }
  }, [effectiveOnline, notify]);

  const signOut = useCallback(async () => {
    await signOutUser();
    notify('info', 'Signed out. Your local partition remains isolated on this device.');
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
      const summary = await processOfflineSyncQueue(effectiveOnline, user.orgId);
      await reloadLocalStores();
      if (summary.skippedReason) {
        notify('warning', summary.skippedReason);
      } else if (summary.failedCount > 0 || summary.photosFailed > 0) {
        const queuedAfterRun = await localStore.getSyncQueue(user.uid);
        const firstFailure = queuedAfterRun
          .filter((item) => item.lastError)
          .sort((a, b) => b.attempts - a.attempts)[0];
        const reason = firstFailure?.lastError
          ? ` Latest reason: ${firstFailure.lastError}`
          : '';
        notify(
          'warning',
          `Synced ${summary.syncedCount} record(s) & ${summary.photosUploaded} photo(s); ${summary.failedCount} record(s) / ${summary.photosFailed} photo(s) preserved locally for retry.${reason}`
        );
      } else if (summary.syncedCount > 0) {
        notify(
          'success',
          `Synchronised ${summary.syncedCount} record(s)${
            summary.photosUploaded > 0 ? ` and ${summary.photosUploaded} photo(s) to Firestore` : ''
          }.`
        );
      } else {
        notify('info', 'All field records are already synchronised.');
      }
      return summary;
    } finally {
      setIsSyncing(false);
    }
  }, [effectiveOnline, notify, reloadLocalStores, user.orgId]);

  const { persistInspectionRecord } = useOfflineInspectionPersistence({
    effectiveOnline,
    isAuthenticated: user.isAuthenticated,
    orgId: user.orgId,
    accountScope,
    syncQueue,
    onStoresUpdated: () => reloadLocalStores(),
    onAutoSyncComplete: (summary) => {
      if (summary.syncedCount > 0) {
        notify(
          'success',
          `Auto-synchronised ${summary.syncedCount} offline queued record${
            summary.syncedCount === 1 ? '' : 's'
          } to organisation Firestore.`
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
      const cleanEquipmentId = (data.equipmentId || '').trim();
      if (!isValidEquipmentId(cleanEquipmentId)) {
        throw new Error(
          'A registered solar equipment asset (equipmentId) must be selected before creating an inspection.'
        );
      }
      const now = new Date().toISOString();
      const seq = String(inspections.length + 42).padStart(4, '0');
      const id = `ins_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const reference = `INS-2026-${seq}`;
      const taggedPhotos = data.photos.map((p) => ({
        ...p,
        uploadState: p.uploadState || ('local_only' as const),
      }));
      const record: InspectionRecord = {
        ...data,
        equipmentId: cleanEquipmentId,
        photos: taggedPhotos,
        photoSyncState: computePhotoSyncState(taggedPhotos),
        id,
        reference,
        orgId: user.orgId,
        accountScope,
        createdByUid: user.uid,
        ownerId: user.uid,
        orgName: data.orgName || user.orgName,
        syncState: 'pending_sync',
        version: 1,
        aiResults: [],
        aiSummary: '',
        lastInferenceSource: 'NONE',
        createdAt: now,
        updatedAt: now,
      };
      await persistInspectionRecord(record, {
        // The local IndexedDB write is the save commit point. Queueing for cloud sync and the
        // store reload run in the background so the Save button never blocks on them.
        queueSync: false,
        deferQueue: true,
      });
      return record;
    },
    [accountScope, inspections.length, persistInspectionRecord, user.orgId, user.orgName, user.uid]
  );

  const updateInspection = useCallback(
    async (
      record: InspectionRecord,
      options: boolean | PersistInspectionOptions = true
    ) => {
      const normalizedOptions: PersistInspectionOptions =
        typeof options === 'boolean' ? { queueSync: options } : options;
      await persistInspectionRecord(record, normalizedOptions);
    },
    [persistInspectionRecord]
  );

  const runInspectionAI: FieldOpsContextValue['runInspectionAI'] = useCallback(
    async (inspection, task, mode) => {
      const { executeHybridInference, formatInspectionContext } = await import(
        '../services/ai/inference-router'
      );
      const context = formatInspectionContext(inspection);
      try {
        const { result, logEntry, fallbackNotice } = await executeHybridInference({
          task,
          mode,
          inspectionContext: context,
          inspectionId: inspection.id,
          inspectionReference: inspection.reference,
          ownerId: user.uid,
          orgId: user.orgId,
          accountScope,
          effectiveOnline,
          photos: inspection.photos,
        });

        await localStore.saveInferenceLog(logEntry);
        if (user.isAuthenticated) {
          await queueEntityForSync(
            'inference_log',
            logEntry.id,
            `${inspection.reference} (${result.actualSource})`,
            user.orgId,
            accountScope
          );
        }

        const updatedInspection: InspectionRecord = {
          ...inspection,
          aiResults: [result, ...inspection.aiResults],
          aiSummary: result.output.summary,
          lastInferenceSource: result.actualSource,
          version: Math.max(1, inspection.version || 1),
          syncState: user.isAuthenticated ? 'pending_sync' : 'local_only',
          updatedAt: new Date().toISOString(),
        };
        await localStore.saveInspection(updatedInspection);
        if (user.isAuthenticated) {
          await queueEntityForSync(
            'inspection',
            updatedInspection.id,
            updatedInspection.reference,
            user.orgId,
            accountScope
          );
        }
        await reloadLocalStores();

        if (effectiveOnline && user.isAuthenticated) {
          processOfflineSyncQueue(true, user.orgId).then(() => reloadLocalStores());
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
    [accountScope, effectiveOnline, reloadLocalStores, user.isAuthenticated, user.orgId, user.uid]
  );

  const runWorkbenchAI: FieldOpsContextValue['runWorkbenchAI'] = useCallback(
    async (observationText, mode) => {
      const { executeHybridInference } = await import('../services/ai/inference-router');
      try {
        const { result, logEntry, fallbackNotice } = await executeHybridInference({
          task: 'poc_workbench',
          mode,
          inspectionContext: observationText,
          inspectionId: 'poc_workbench',
          inspectionReference: 'HYBRID-POC',
          ownerId: user.uid,
          orgId: user.orgId,
          accountScope,
          effectiveOnline,
        });
        await localStore.saveInferenceLog(logEntry);
        if (user.isAuthenticated) {
          await queueEntityForSync(
            'inference_log',
            logEntry.id,
            `HYBRID-POC (${result.actualSource})`,
            user.orgId,
            accountScope
          );
        }
        await reloadLocalStores();
        if (effectiveOnline && user.isAuthenticated) {
          processOfflineSyncQueue(true, user.orgId).then(() => reloadLocalStores());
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
    [accountScope, effectiveOnline, reloadLocalStores, user.isAuthenticated, user.orgId, user.uid]
  );

  const createWorkOrder: FieldOpsContextValue['createWorkOrder'] = useCallback(
    async (data) => {
      const now = new Date().toISOString();
      const seq = String(workOrders.length + 109).padStart(4, '0');
      const id = `wo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const reference = `WO-2026-${seq}`;
      // Guest-workspace work orders stay local sandbox data; never queue them as cloud writes.
      const isLocalSandboxRecord = !user.isAuthenticated;
      const record: WorkOrderRecord = {
        ...data,
        id,
        reference,
        orgId: user.orgId,
        accountScope,
        createdByUid: user.uid,
        ownerId: user.uid,
        orgName: data.orgName || user.orgName,
        syncState: isLocalSandboxRecord ? 'local_only' : 'pending_sync',
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      await localStore.saveWorkOrder(record);
      if (!isLocalSandboxRecord) {
        await queueEntityForSync('work_order', record.id, record.reference, user.orgId, accountScope);
      }
      await reloadLocalStores();
      if (effectiveOnline && user.isAuthenticated) {
        processOfflineSyncQueue(true, user.orgId).then(() => reloadLocalStores());
      }
      return record;
    },
    [
      accountScope,
      effectiveOnline,
      reloadLocalStores,
      user.isAuthenticated,
      user.orgId,
      user.orgName,
      user.uid,
      workOrders.length,
    ]
  );

  const updateWorkOrder = useCallback(
    async (record: WorkOrderRecord) => {
      const isLocalSandboxRecord = !user.isAuthenticated;
      const updated: WorkOrderRecord = {
        ...record,
        version: Math.max(1, record.version || 1),
        syncState: isLocalSandboxRecord ? 'local_only' : 'pending_sync',
        updatedAt: new Date().toISOString(),
      };
      await localStore.saveWorkOrder(updated);
      if (!isLocalSandboxRecord) {
        await queueEntityForSync('work_order', updated.id, updated.reference, updated.orgId, accountScope);
      }
      await reloadLocalStores();
      if (effectiveOnline && user.isAuthenticated) {
        processOfflineSyncQueue(true, user.orgId).then(() => reloadLocalStores());
      }
    },
    [accountScope, effectiveOnline, reloadLocalStores, user.isAuthenticated, user.orgId]
  );

  const addEquipment: FieldOpsContextValue['addEquipment'] = useCallback(
    async (data) => {
      const now = new Date().toISOString();
      const id = `eq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      // Guest-workspace assets stay local sandbox data; never queue them as cloud writes.
      const isLocalSandboxRecord = !user.isAuthenticated;
      const record: EquipmentRecord = {
        ...data,
        id,
        orgId: user.orgId,
        accountScope,
        createdByUid: user.uid,
        ownerId: user.uid,
        orgName: data.orgName || user.orgName,
        syncState: isLocalSandboxRecord ? 'local_only' : 'pending_sync',
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      await localStore.saveEquipment(record);
      if (!isLocalSandboxRecord) {
        await queueEntityForSync(
          'equipment',
          record.id,
          record.serialNumber || record.model,
          user.orgId,
          accountScope
        );
      }
      await reloadLocalStores();
      if (effectiveOnline && user.isAuthenticated) {
        processOfflineSyncQueue(true, user.orgId).then(() => reloadLocalStores());
      }
      return record;
    },
    [accountScope, effectiveOnline, reloadLocalStores, user.isAuthenticated, user.orgId, user.orgName, user.uid]
  );

  const generateOrgInvite = useCallback(
    async (role: UserRole = 'technician') => {
      if (!user.isAuthenticated) {
        throw new Error('Sign in with Google to generate an organisation invite.');
      }
      return createOrganisationInvite(user.orgId, user.orgName, role);
    },
    [user.isAuthenticated, user.orgId, user.orgName]
  );

  const joinOrgWithToken = useCallback(
    async (joinToken: string) => {
      const joined = await joinOrganisationWithInvite(joinToken);
      setUser((prev) => ({
        ...prev,
        orgId: joined.orgId,
        orgName: joined.orgName,
        role: joined.role,
      }));
      await pullRemoteRecordsForOrganisation(joined.orgId, joined.role);
      await reloadLocalStores();
      notify('success', `Joined organisation "${joined.orgName}" as ${joined.role}.`);
    },
    [notify, reloadLocalStores]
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
        claimableGuestCount,
        claimGuestOfflineRecords,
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
        generateOrgInvite,
        joinOrgWithToken,
        createInspection,
        updateInspection,
        runInspectionAI,
        runWorkbenchAI,
        createWorkOrder,
        updateWorkOrder,
        addEquipment,
        isAuthenticated: user.isAuthenticated,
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
