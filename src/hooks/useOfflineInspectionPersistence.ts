import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  EquipmentCategory,
  InspectionPhoto,
  InspectionRecord,
  SyncQueueItem,
} from '../types/fieldops';
import {
  getMetaValue,
  localStore,
  setMetaValue,
} from '../services/storage/indexeddb';
import {
  processOfflineSyncQueue,
  queueEntityForSync,
  type SyncRunSummary,
} from '../services/sync/sync-engine';

const ACTIVE_DRAFT_KEY = 'active_inspection_draft_v1';

export interface InspectionFormDraft {
  customerName: string;
  siteName: string;
  siteLocation: string;
  inspectionDate: string;
  assignedTechnician: string;
  equipmentCategory: EquipmentCategory;
  manufacturer: string;
  model: string;
  serialNumber: string;
  installationDate: string;
  problemDescription: string;
  dateFirstObserved: string;
  operatingConditions: string;
  errorCodes: string;
  observedSymptoms: string;
  measurements: string;
  actionsPerformed: string;
  additionalNotes: string;
  photos: InspectionPhoto[];
  savedAt: string;
}

export interface PersistInspectionResult {
  persistedLocally: boolean;
  queuedForSync: boolean;
  syncedToFirestore: boolean;
  syncError?: string;
}

interface UseOfflineInspectionPersistenceOptions {
  effectiveOnline: boolean;
  isAuthenticated: boolean;
  syncQueue: SyncQueueItem[];
  onStoresUpdated: () => Promise<void>;
  onAutoSyncComplete?: (summary: SyncRunSummary) => void;
}

/**
 * Persists inspection records to IndexedDB immediately (offline-first),
 * queues them in IndexedDB for future Firestore synchronization when offline
 * or unauthenticated, and automatically flushes queued inspections when
 * connectivity and authentication are restored.
 */
export function useOfflineInspectionPersistence({
  effectiveOnline,
  isAuthenticated,
  syncQueue,
  onStoresUpdated,
  onAutoSyncComplete,
}: UseOfflineInspectionPersistenceOptions) {
  const [isFlushingQueue, setIsFlushingQueue] = useState(false);
  const [lastPersistedAt, setLastPersistedAt] = useState<string | null>(null);
  const flushingRef = useRef(false);
  const prevOnlineRef = useRef<boolean>(effectiveOnline);

  const pendingInspectionQueue = syncQueue.filter(
    (item) => item.entityType === 'inspection'
  );

  const flushQueuedInspections = useCallback(async (): Promise<SyncRunSummary> => {
    if (flushingRef.current) {
      return { syncedCount: 0, failedCount: 0 };
    }
    if (!effectiveOnline || !isAuthenticated) {
      return {
        syncedCount: 0,
        failedCount: 0,
        skippedReason: !effectiveOnline
          ? 'Device is offline; inspections remain queued in IndexedDB.'
          : 'Sign in with Google to synchronise queued inspections to Firestore.',
      };
    }

    flushingRef.current = true;
    setIsFlushingQueue(true);
    try {
      const summary = await processOfflineSyncQueue(true);
      await onStoresUpdated();
      return summary;
    } finally {
      flushingRef.current = false;
      setIsFlushingQueue(false);
    }
  }, [effectiveOnline, isAuthenticated, onStoresUpdated]);

  const persistInspectionRecord = useCallback(
    async (
      record: InspectionRecord,
      options: { queueSync?: boolean } = {}
    ): Promise<PersistInspectionResult> => {
      const shouldQueue = options.queueSync !== false;
      const timestamp = new Date().toISOString();

      // Step 1: Always commit to IndexedDB first so data survives browser restarts/offline mode
      const localRecord: InspectionRecord = {
        ...record,
        syncState: shouldQueue ? 'pending_sync' : record.syncState,
        updatedAt: timestamp,
      };
      await localStore.saveInspection(localRecord);
      setLastPersistedAt(timestamp);

      // Step 2: Enqueue in IndexedDB sync queue with deterministic ID (prevents duplicates)
      if (shouldQueue) {
        await queueEntityForSync('inspection', localRecord.id, localRecord.reference);
      }

      await onStoresUpdated();

      // Step 3: If offline or unauthenticated, keep queued locally in IndexedDB
      const canSyncNow =
        shouldQueue &&
        effectiveOnline &&
        (typeof navigator === 'undefined' || navigator.onLine) &&
        isAuthenticated;

      if (!canSyncNow) {
        return {
          persistedLocally: true,
          queuedForSync: shouldQueue,
          syncedToFirestore: false,
        };
      }

      // Step 4: Online & authenticated — attempt immediate Firestore synchronization
      try {
        const summary = await flushQueuedInspections();
        return {
          persistedLocally: true,
          queuedForSync: summary.failedCount > 0,
          syncedToFirestore: summary.syncedCount > 0 && summary.failedCount === 0,
          syncError:
            summary.failedCount > 0
              ? 'Firestore synchronisation deferred; local record preserved in IndexedDB.'
              : undefined,
        };
      } catch (err) {
        return {
          persistedLocally: true,
          queuedForSync: true,
          syncedToFirestore: false,
          syncError: err instanceof Error ? err.message : 'Firestore sync failed; kept locally.',
        };
      }
    },
    [effectiveOnline, flushQueuedInspections, isAuthenticated, onStoresUpdated]
  );

  // Automatic flush when transitioning offline -> online while queued records exist
  useEffect(() => {
    const transitionedOnline = !prevOnlineRef.current && effectiveOnline;
    prevOnlineRef.current = effectiveOnline;

    if (
      transitionedOnline &&
      isAuthenticated &&
      syncQueue.length > 0 &&
      !flushingRef.current
    ) {
      flushQueuedInspections().then((summary) => {
        if (summary.syncedCount > 0 || summary.failedCount > 0) {
          onAutoSyncComplete?.(summary);
        }
      });
    }
  }, [
    effectiveOnline,
    flushQueuedInspections,
    isAuthenticated,
    onAutoSyncComplete,
    syncQueue.length,
  ]);

  return {
    persistInspectionRecord,
    flushQueuedInspections,
    pendingInspectionCount: pendingInspectionQueue.length,
    isFlushingQueue,
    lastPersistedAt,
  };
}

/**
 * Automatically persists an in-progress inspection form draft (including
 * photos) in IndexedDB so work in progress survives browser restarts offline.
 */
export function useOfflineInspectionDraft() {
  const [restoredDraft, setRestoredDraft] = useState<InspectionFormDraft | null>(null);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [lastDraftSavedAt, setLastDraftSavedAt] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    getMetaValue<InspectionFormDraft | null>(ACTIVE_DRAFT_KEY)
      .then((draft) => {
        if (!mounted) return;
        if (draft && (draft.customerName || draft.siteName || draft.problemDescription || draft.photos?.length)) {
          setRestoredDraft(draft);
          setLastDraftSavedAt(draft.savedAt || null);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (mounted) setDraftLoaded(true);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const saveDraft = useCallback(async (draft: Omit<InspectionFormDraft, 'savedAt'>) => {
    const savedAt = new Date().toISOString();
    await setMetaValue<InspectionFormDraft>(ACTIVE_DRAFT_KEY, {
      ...draft,
      savedAt,
    });
    setLastDraftSavedAt(savedAt);
  }, []);

  const clearDraft = useCallback(async () => {
    await setMetaValue<null>(ACTIVE_DRAFT_KEY, null);
    setRestoredDraft(null);
    setLastDraftSavedAt(null);
  }, []);

  return {
    restoredDraft,
    draftLoaded,
    lastDraftSavedAt,
    saveDraft,
    clearDraft,
  };
}
