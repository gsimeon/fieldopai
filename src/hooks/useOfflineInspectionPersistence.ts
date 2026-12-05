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
import { computePhotoSyncState } from '../services/storage/photo-storage';
import {
  buildSyncQueueKey,
  processOfflineSyncQueue,
  queueEntityForSync,
  type SyncRunSummary,
} from '../services/sync/sync-engine';

const ACTIVE_DRAFT_KEY = 'active_inspection_draft_v2';

/** Exposed so a save can drop the draft inside the same IndexedDB transaction as the record. */
export const INSPECTION_DRAFT_KEY = ACTIVE_DRAFT_KEY;

export interface InspectionFormDraft {
  customerName: string;
  siteName: string;
  siteLocation: string;
  inspectionDate: string;
  assignedTechnician: string;
  equipmentId: string;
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
  measurementPoint?: string;
  measurementCondition?: string;
  actionsPerformed: string;
  additionalNotes: string;
  /**
   * Photograph bytes are deliberately NOT persisted in the draft: inline data URLs can be
   * 0.5–1 MB each and writing them on every debounced keystroke stalls the main thread.
   * Photos live in the record itself and in `initialPhotos` (Quick Scan hand-off).
   */
  photos?: InspectionPhoto[];
  savedAt: string;
}

export interface PersistInspectionOptions {
  queueSync?: boolean;
  /**
   * Keep the local IndexedDB write as the only awaited work. The sync-queue write, the store
   * reload and any cloud flush then run in the background so a Save click resolves immediately.
   */
  deferQueue?: boolean;
  preserveTimestamps?: boolean;
  clearSyncQueue?: boolean;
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
  orgId: string;
  accountScope: string;
  syncQueue: SyncQueueItem[];
  onStoresUpdated: () => Promise<void>;
  onAutoSyncComplete?: (summary: SyncRunSummary) => void;
}

export function useOfflineInspectionPersistence({
  effectiveOnline,
  isAuthenticated,
  orgId,
  accountScope,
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
      return { syncedCount: 0, failedCount: 0, conflictCount: 0, photosUploaded: 0, photosFailed: 0 };
    }
    if (!effectiveOnline || !isAuthenticated) {
      return {
        syncedCount: 0,
        failedCount: 0,
        conflictCount: 0,
        photosUploaded: 0,
        photosFailed: 0,
        skippedReason: !effectiveOnline
          ? 'Device is offline; inspections remain queued in IndexedDB.'
          : 'Sign in with Google to synchronise queued inspections to Firestore.',
      };
    }

    flushingRef.current = true;
    setIsFlushingQueue(true);
    try {
      const summary = await processOfflineSyncQueue(true, orgId);
      await onStoresUpdated();
      return summary;
    } finally {
      flushingRef.current = false;
      setIsFlushingQueue(false);
    }
  }, [effectiveOnline, isAuthenticated, onStoresUpdated, orgId]);

  const persistInspectionRecord = useCallback(
    async (
      record: InspectionRecord,
      options: PersistInspectionOptions = {}
    ): Promise<PersistInspectionResult> => {
      const shouldQueue = options.queueSync !== false;
      const timestamp = new Date().toISOString();

      // Keep base version intact on local edits so Firestore's optimistic-locking transaction
      // compares local base version == remote version and increments atomically on commit.
      const localRecord: InspectionRecord = {
        ...record,
        orgId: record.orgId || orgId,
        accountScope: record.accountScope || accountScope,
        photoSyncState: record.photoSyncState || computePhotoSyncState(record.photos),
        version: Math.max(1, record.version || 1),
        syncState: shouldQueue ? 'pending_sync' : record.syncState,
        updatedAt: options.preserveTimestamps && record.updatedAt ? record.updatedAt : timestamp,
      };
      await localStore.saveInspection(localRecord);
      setLastPersistedAt(timestamp);

      const canSyncNow =
        shouldQueue &&
        effectiveOnline &&
        (typeof navigator === 'undefined' || navigator.onLine) &&
        isAuthenticated;

      if (options.deferQueue) {
        // Everything after the local write is best-effort background work: queue the cloud
        // sync, refresh the stores, then flush. Failures stay retryable in the sync queue.
        void (async () => {
          try {
            if (options.clearSyncQueue) {
              await localStore.removeSyncItem(buildSyncQueueKey('inspection', localRecord.id));
            } else if (shouldQueue) {
              await queueEntityForSync(
                'inspection',
                localRecord.id,
                localRecord.reference,
                localRecord.orgId,
                localRecord.accountScope
              );
            }
            await onStoresUpdated();
            if (canSyncNow) {
              await flushQueuedInspections();
              await onStoresUpdated();
            }
          } catch (err) {
            console.warn(
              '[Persistence] Deferred queue/flush failed for inspection:',
              localRecord.id,
              err instanceof Error ? err.message : err
            );
          }
        })();
        return { persistedLocally: true, queuedForSync: shouldQueue, syncedToFirestore: false };
      }

      if (options.clearSyncQueue) {
        await localStore.removeSyncItem(buildSyncQueueKey('inspection', localRecord.id));
      } else if (shouldQueue) {
        await queueEntityForSync(
          'inspection',
          localRecord.id,
          localRecord.reference,
          localRecord.orgId,
          localRecord.accountScope
        );
      }

      await onStoresUpdated();

      if (!canSyncNow) {
        return {
          persistedLocally: true,
          queuedForSync: shouldQueue,
          syncedToFirestore: false,
        };
      }

      try {
        const summary = await flushQueuedInspections();
        return {
          persistedLocally: true,
          queuedForSync: summary.failedCount > 0 || summary.conflictCount > 0,
          syncedToFirestore:
            summary.syncedCount > 0 && summary.failedCount === 0 && summary.conflictCount === 0,
          syncError:
            summary.conflictCount > 0
              ? 'Version conflict detected; review local vs remote changes before re-syncing.'
              : summary.failedCount > 0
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
    [accountScope, effectiveOnline, flushQueuedInspections, isAuthenticated, onStoresUpdated, orgId]
  );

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

export function useOfflineInspectionDraft() {
  const [restoredDraft, setRestoredDraft] = useState<InspectionFormDraft | null>(null);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [lastDraftSavedAt, setLastDraftSavedAt] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    getMetaValue<InspectionFormDraft | null>(ACTIVE_DRAFT_KEY)
      .then((draft) => {
        if (!mounted) return;
        if (
          draft &&
          (draft.customerName || draft.siteName || draft.problemDescription || draft.photos?.length)
        ) {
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

  /**
   * Marks the draft as discarded without issuing another IndexedDB write. Used when the draft
   * row was already deleted atomically alongside the saved record.
   */
  const markDraftCleared = useCallback(() => {
    setRestoredDraft(null);
    setLastDraftSavedAt(null);
  }, []);

  return {
    restoredDraft,
    draftLoaded,
    lastDraftSavedAt,
    saveDraft,
    clearDraft,
    markDraftCleared,
  };
}
