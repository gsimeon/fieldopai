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
  processOfflineSyncQueue,
  queueEntityForSync,
  type SyncRunSummary,
} from '../services/sync/sync-engine';

const ACTIVE_DRAFT_KEY = 'active_inspection_draft_v2';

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
      options: { queueSync?: boolean } = {}
    ): Promise<PersistInspectionResult> => {
      const shouldQueue = options.queueSync !== false;
      const timestamp = new Date().toISOString();

      const localRecord: InspectionRecord = {
        ...record,
        orgId: record.orgId || orgId,
        accountScope: record.accountScope || accountScope,
        photoSyncState: computePhotoSyncState(record.photos),
        version: Math.max(1, (record.version || 0) + 1),
        syncState: shouldQueue ? 'pending_sync' : record.syncState,
        updatedAt: timestamp,
      };
      await localStore.saveInspection(localRecord);
      setLastPersistedAt(timestamp);

      if (shouldQueue) {
        await queueEntityForSync(
          'inspection',
          localRecord.id,
          localRecord.reference,
          localRecord.orgId,
          localRecord.accountScope
        );
      }

      await onStoresUpdated();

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

  return {
    restoredDraft,
    draftLoaded,
    lastDraftSavedAt,
    saveDraft,
    clearDraft,
  };
}
