import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Clock,
  Cloud,
  CloudOff,
  Cpu,
  HardDrive,
  ShieldCheck,
  UploadCloud,
  WifiOff,
} from 'lucide-react';
import type {
  InferenceEngine,
  InspectionStatus,
  PhotoSyncSummaryState,
  SyncState,
  VerifiedInferenceSource,
  WorkOrderPriority,
  WorkOrderStatus,
} from '../../types/fieldops';

export function InspectionStatusLabel({ status }: { status: InspectionStatus }) {
  const config: Record<InspectionStatus, { label: string; color: string; Icon: typeof Clock }> = {
    draft: { label: 'Draft', color: 'text-slate-600', Icon: Clock },
    submitted: { label: 'Submitted', color: 'text-blue-700', Icon: CheckCircle2 },
    under_review: { label: 'Under Review', color: 'text-amber-700', Icon: Clock },
    approved: { label: 'Approved', color: 'text-emerald-700', Icon: ShieldCheck },
  };
  const { label, color, Icon } = config[status];
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${color}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" />
      {label}
    </span>
  );
}

export interface CompositeSyncDisplay {
  kind: 'uploading' | 'synced' | 'partially_uploaded' | 'pending' | 'failed' | 'conflict' | 'local_only';
  label: string;
  color: string;
}

export function resolveCompositeSyncStatus(
  state: SyncState,
  photoSyncState?: PhotoSyncSummaryState,
  isOnline = true,
  isSyncing = false
): CompositeSyncDisplay {
  if (isSyncing) {
    return { kind: 'uploading', label: 'Uploading...', color: 'text-blue-700' };
  }
  if (state === 'conflict') {
    return {
      kind: 'conflict',
      label: 'Sync conflict (review required)',
      color: 'text-red-700',
    };
  }
  if (state === 'sync_failed') {
    return {
      kind: 'failed',
      label: photoSyncState === 'failed' ? 'Photo upload failed' : 'Synchronisation failed',
      color: 'text-red-700',
    };
  }
  if (state === 'synced') {
    if (photoSyncState === 'failed') {
      return {
        kind: 'partially_uploaded',
        label: 'Partially uploaded (photo failed)',
        color: 'text-red-700',
      };
    }
    if (photoSyncState === 'pending' || photoSyncState === 'metadata_pending') {
      return {
        kind: 'partially_uploaded',
        label:
          photoSyncState === 'metadata_pending'
            ? 'Partially uploaded (metadata pending)'
            : 'Partially uploaded (photos pending)',
        color: 'text-amber-700',
      };
    }
    return { kind: 'synced', label: 'Synchronised', color: 'text-emerald-700' };
  }
  if (state === 'pending_sync') {
    return {
      kind: 'pending',
      label: isOnline ? 'Waiting to synchronise' : 'Saved locally (offline)',
      color: 'text-amber-700',
    };
  }
  return { kind: 'local_only', label: 'Saved on this device', color: 'text-slate-700' };
}

export function SyncStateLabel({
  state,
  photoSyncState,
  isOnline = true,
  isSyncing = false,
}: {
  state: SyncState;
  photoSyncState?: PhotoSyncSummaryState;
  isOnline?: boolean;
  isSyncing?: boolean;
}) {
  const resolved = resolveCompositeSyncStatus(state, photoSyncState, isOnline, isSyncing);
  const Icon =
    resolved.kind === 'uploading'
      ? UploadCloud
      : resolved.kind === 'synced'
        ? Cloud
        : resolved.kind === 'partially_uploaded'
          ? UploadCloud
          : resolved.kind === 'pending'
            ? HardDrive
            : resolved.kind === 'local_only'
              ? CloudOff
              : AlertCircle;

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${resolved.color}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" />
      {resolved.label}
    </span>
  );
}

export function PhotoSyncStateLabel({
  state,
  isUploading = false,
}: {
  state?: PhotoSyncSummaryState;
  isUploading?: boolean;
}) {
  if (isUploading) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap text-blue-700">
        <UploadCloud className="w-3.5 h-3.5 shrink-0" />
        Uploading evidence
      </span>
    );
  }
  if (!state || state === 'none') {
    return null;
  }
  const config: Record<
    Exclude<PhotoSyncSummaryState, 'none'>,
    { label: string; color: string; Icon: typeof Camera }
  > = {
    synced: { label: 'Uploaded successfully', color: 'text-emerald-700', Icon: Camera },
    metadata_pending: { label: 'Uploaded · metadata pending', color: 'text-amber-700', Icon: UploadCloud },
    pending: { label: 'Saved on this device', color: 'text-amber-700', Icon: UploadCloud },
    failed: { label: 'Upload failed', color: 'text-red-700', Icon: AlertCircle },
  };
  const { label, color, Icon } = config[state];
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${color}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" />
      {label}
    </span>
  );
}

export function InferenceSourceLabel({
  source,
  engine,
}: {
  source: VerifiedInferenceSource;
  engine?: InferenceEngine;
}) {
  if (source === 'NONE') {
    return <span className="text-xs text-slate-400 font-mono">Not analysed</span>;
  }
  if (source === 'ON_DEVICE' || source === 'FORCED_ON_DEVICE') {
    const base = source === 'FORCED_ON_DEVICE' ? 'ON-DEVICE (STRICT)' : 'ON-DEVICE';
    const suffix = engine === 'CHROME_PROMPT_API' ? ' · CHROME FALLBACK' : '';
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-mono font-medium text-[#0F766E] whitespace-nowrap">
        <Cpu className="w-3.5 h-3.5 shrink-0" />
        {base}
        {suffix}
      </span>
    );
  }
  if (source === 'IN_CLOUD' || source === 'FORCED_IN_CLOUD') {
    const base = source === 'FORCED_IN_CLOUD' ? 'CLOUD (STRICT)' : 'CLOUD';
    const suffix =
      engine === 'SERVER_GEMINI_API'
        ? ' · SERVER FALLBACK'
        : engine === 'FIREBASE_AI_LOGIC'
          ? ' · FIREBASE AI'
          : '';
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-mono font-medium text-[#2563EB] whitespace-nowrap">
        <Cloud className="w-3.5 h-3.5 shrink-0" />
        {base}
        {suffix}
      </span>
    );
  }
  if (source === 'UNVERIFIED') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-mono font-medium text-amber-700 whitespace-nowrap">
        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
        UNVERIFIED SOURCE
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-mono font-medium text-red-700 whitespace-nowrap">
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      FAILED
    </span>
  );
}

export function WorkOrderStatusLabel({ status }: { status: WorkOrderStatus }) {
  const colorMap: Record<WorkOrderStatus, string> = {
    Draft: 'text-slate-600',
    Submitted: 'text-blue-700',
    'Under Review': 'text-amber-700',
    'In Progress': 'text-[#0F766E]',
    Resolved: 'text-emerald-700',
    Closed: 'text-slate-900 font-semibold',
  };
  return (
    <span className={`text-xs font-medium whitespace-nowrap ${colorMap[status]}`}>
      {status}
    </span>
  );
}

export function PriorityLabel({ priority }: { priority: WorkOrderPriority | 'Unclassified' }) {
  const colorMap: Record<WorkOrderPriority | 'Unclassified', string> = {
    Low: 'text-slate-600',
    Medium: 'text-blue-700',
    High: 'text-amber-700 font-semibold',
    Critical: 'text-red-700 font-semibold',
    Unclassified: 'text-slate-500 italic',
  };
  return (
    <span className={`text-xs whitespace-nowrap ${colorMap[priority]}`}>{priority}</span>
  );
}

export function formatShortTimestamp(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}
