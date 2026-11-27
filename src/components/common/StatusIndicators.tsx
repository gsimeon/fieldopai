import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Cloud,
  CloudOff,
  Cpu,
  HardDrive,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import type {
  InspectionStatus,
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

export function SyncStateLabel({ state }: { state: SyncState }) {
  const config: Record<SyncState, { label: string; color: string; Icon: typeof Cloud }> = {
    synced: { label: 'Synced', color: 'text-emerald-700', Icon: Cloud },
    pending_sync: { label: 'Pending Sync', color: 'text-amber-700', Icon: HardDrive },
    sync_failed: { label: 'Sync Failed', color: 'text-red-700', Icon: AlertCircle },
    local_only: { label: 'Local Device', color: 'text-slate-600', Icon: CloudOff },
  };
  const { label, color, Icon } = config[state];
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${color}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" />
      {label}
    </span>
  );
}

export function InferenceSourceLabel({ source }: { source: VerifiedInferenceSource }) {
  if (source === 'NONE') {
    return <span className="text-xs text-slate-400 font-mono">Not analysed</span>;
  }
  if (source === 'ON_DEVICE' || source === 'FORCED_ON_DEVICE') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-mono font-medium text-[#0F766E] whitespace-nowrap">
        <Cpu className="w-3.5 h-3.5 shrink-0" />
        {source === 'FORCED_ON_DEVICE' ? 'ON-DEVICE (STRICT)' : 'ON-DEVICE'}
      </span>
    );
  }
  if (source === 'IN_CLOUD' || source === 'FORCED_IN_CLOUD') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-mono font-medium text-[#2563EB] whitespace-nowrap">
        <Cloud className="w-3.5 h-3.5 shrink-0" />
        {source === 'FORCED_IN_CLOUD' ? 'CLOUD (STRICT)' : 'CLOUD'}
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

export function PriorityLabel({ priority }: { priority: WorkOrderPriority }) {
  const colorMap: Record<WorkOrderPriority, string> = {
    Low: 'text-slate-600',
    Medium: 'text-blue-700',
    High: 'text-amber-700 font-semibold',
    Critical: 'text-red-700 font-semibold',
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
