import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Camera,
  Cloud,
  Cpu,
  Download,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { useFieldOps } from '../../context/FieldOpsContext';
import type { InspectionPhoto } from '../../types/fieldops';
import {
  formatShortTimestamp,
  InferenceSourceLabel,
  InspectionStatusLabel,
  PriorityLabel,
  SyncStateLabel,
  WorkOrderStatusLabel,
} from '../../components/common/StatusIndicators';
import type { NavSection } from '../../components/layout/AppShell';
import { QuickScanModal } from '../inspections/QuickScanModal';

interface DashboardViewProps {
  onNavigate: (section: NavSection) => void;
  onOpenInspection: (inspectionId: string) => void;
  onQuickScanToForm: (photo: InspectionPhoto) => void;
}

export function DashboardView({
  onNavigate,
  onOpenInspection,
  onQuickScanToForm,
}: DashboardViewProps) {
  const {
    user,
    inspections,
    workOrders,
    inferenceLogs,
    syncQueue,
    readiness,
    lastSyncedAt,
    isSyncing,
    isPreparingLocalModel,
    prepareLocalAIModel,
    triggerSyncNow,
  } = useFieldOps();

  const [showQuickScan, setShowQuickScan] = useState(false);

  const openWorkOrders = workOrders.filter(
    (w) => w.status !== 'Closed' && w.status !== 'Resolved'
  );
  const assignedToMe = inspections.filter(
    (i) =>
      i.assignedTechnician.trim().toLowerCase() === user.displayName.trim().toLowerCase() ||
      i.ownerId === user.uid
  );
  const awaitingReview = inspections.filter(
    (i) => i.status === 'submitted' || i.status === 'under_review'
  );
  const unsyncedInspections = inspections.filter((i) => i.syncState !== 'synced');
  const failedOrConflictedInspections = inspections.filter(
    (i) =>
      i.syncState === 'sync_failed' ||
      i.syncState === 'conflict' ||
      i.photoSyncState === 'failed'
  );
  const failedQueueItems = syncQueue.filter((q) => Boolean(q.lastError));

  const localCallsCount = inferenceLogs.filter(
    (l) => l.actualSource === 'ON_DEVICE' || l.actualSource === 'FORCED_ON_DEVICE'
  ).length;
  const cloudCallsCount = inferenceLogs.filter(
    (l) => l.actualSource === 'IN_CLOUD' || l.actualSource === 'FORCED_IN_CLOUD'
  ).length;

  const greeting = (() => {
    const h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 18) return 'Good afternoon';
    return 'Good evening';
  })();

  return (
    <div className="space-y-8">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            {greeting}, {user.displayName.split(' ')[0]}
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Here is your field operations overview for {user.orgName}.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowQuickScan(true)}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0F766E] hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap"
          >
            <Camera className="w-4 h-4" />
            Quick Scan
          </button>
          <button
            type="button"
            onClick={() => onNavigate('hybrid_control')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
          >
            <Cpu className="w-4 h-4 text-[#0F766E]" />
            Hybrid Control Centre
          </button>
          <button
            type="button"
            onClick={() => onNavigate('new_inspection')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            New Inspection
          </button>
        </div>
      </div>

      {showQuickScan && (
        <QuickScanModal
          onClose={() => setShowQuickScan(false)}
          onContinueToForm={(photo) => {
            setShowQuickScan(false);
            onQuickScanToForm(photo);
          }}
          onQuickSaved={(inspectionId) => {
            setShowQuickScan(false);
            onOpenInspection(inspectionId);
          }}
        />
      )}

      {/* 4-Column Operational Summary KPI Strip — Answering Core Field Questions */}
      <section aria-label="Operational Summary" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Assigned to Me</p>
          <p className="text-3xl font-bold font-mono tabular-nums text-slate-900 mt-2">
            {assignedToMe.length}
          </p>
          <p className="text-xs text-slate-500 mt-2">
            {inspections.length} total inspection{inspections.length === 1 ? '' : 's'} · {openWorkOrders.length} open work order{openWorkOrders.length === 1 ? '' : 's'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Awaiting Supervisor Review</p>
          <p className="text-3xl font-bold font-mono tabular-nums text-slate-900 mt-2">
            {awaitingReview.length}
          </p>
          <p className="text-xs text-slate-500 mt-2">
            Submitted inspections pending supervisor sign-off
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Not Synchronised</p>
          <p
            className={`text-3xl font-bold font-mono tabular-nums mt-2 ${
              unsyncedInspections.length > 0 || syncQueue.length > 0 ? 'text-amber-700' : 'text-emerald-700'
            }`}
          >
            {Math.max(unsyncedInspections.length, syncQueue.length)}
          </p>
          <p className="text-xs text-slate-500 mt-2">
            {lastSyncedAt
              ? `Last sync ${formatShortTimestamp(lastSyncedAt)}`
              : 'Saved on this device · queued for Firestore'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Failed Uploads &amp; Conflicts</p>
          <p
            className={`text-3xl font-bold font-mono tabular-nums mt-2 ${
              failedOrConflictedInspections.length > 0 || failedQueueItems.length > 0
                ? 'text-red-700'
                : 'text-emerald-700'
            }`}
          >
            {Math.max(failedOrConflictedInspections.length, failedQueueItems.length)}
          </p>
          <p className="text-xs text-slate-500 mt-2">
            {failedOrConflictedInspections.length > 0 || failedQueueItems.length > 0
              ? 'Requires one-click retry or conflict review below'
              : 'No failed uploads or version conflicts'}
          </p>
        </div>
      </section>

      {/* Actionable Sync & Upload Attention Panel */}
      {(failedOrConflictedInspections.length > 0 || failedQueueItems.length > 0) && (
        <section
          aria-label="Actionable Sync and Upload Errors"
          className="bg-red-50/70 border border-red-200 rounded-xl p-5 space-y-3"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-sm font-semibold text-red-950">
                  Action Required: Failed Uploads or Sync Conflicts
                </h2>
                <p className="text-xs text-red-800 mt-0.5">
                  All field notes and original photographs remain safely stored on this device. Retry uploads or resolve conflicts directly below.
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={isSyncing || !readiness.effectiveOnline || !user.isAuthenticated}
              onClick={() => triggerSyncNow()}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[40px] text-xs font-semibold text-white bg-red-700 hover:bg-red-800 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
              {isSyncing ? 'Retrying...' : 'Retry All Syncs'}
            </button>
          </div>

          <div className="divide-y divide-red-200/70 bg-white border border-red-200 rounded-lg overflow-hidden">
            {failedOrConflictedInspections.map((ins) => (
              <div
                key={ins.id}
                className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold text-slate-900">{ins.reference}</span>
                    <span className="text-slate-400">·</span>
                    <span className="text-slate-700">{ins.customerName} — {ins.siteName}</span>
                    <span className="text-slate-400">·</span>
                    <SyncStateLabel state={ins.syncState} isOnline={readiness.effectiveOnline} />
                  </div>
                  <p className="text-red-700">
                    {ins.syncError ||
                      (ins.photoSyncState === 'failed'
                        ? 'One or more photographs failed to upload to Firebase Storage.'
                        : 'Synchronisation needs attention.')}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onOpenInspection(ins.id)}
                    className="px-3 py-1.5 min-h-[36px] text-xs font-semibold text-[#2563EB] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg whitespace-nowrap"
                  >
                    {ins.syncState === 'conflict' ? 'Resolve Conflict' : 'Open Inspection'}
                  </button>
                </div>
              </div>
            ))}
            {failedQueueItems
              .filter(
                (q) =>
                  !failedOrConflictedInspections.some(
                    (ins) => q.entityType === 'inspection' && ins.id === q.entityId
                  )
              )
              .map((q) => (
                <div
                  key={q.id}
                  className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <span className="font-mono font-semibold text-slate-900">{q.reference}</span>
                    <span className="mx-2 text-slate-400">·</span>
                    <span className="text-slate-600">
                      {q.entityType.replace('_', ' ')} (attempt {q.attempts})
                    </span>
                    <p className="text-red-700 mt-0.5">{q.lastError}</p>
                  </div>
                </div>
              ))}
          </div>
        </section>
      )}

      {/* Primary Operational Grid: Recent Inspections + Live AI Readiness */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6 items-start">
        {/* Recent Inspections Table */}
        <section className="xl:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Recent Inspections</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Inspect, capture offline, run hybrid AI analysis, and generate service reports
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('inspections')}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] hover:text-[#1D4ED8] whitespace-nowrap"
            >
              View all
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {inspections.length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-sm text-slate-600">No field inspections recorded yet.</p>
              <button
                type="button"
                onClick={() => onNavigate('new_inspection')}
                className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg"
              >
                <Plus className="w-4 h-4" />
                Record First Inspection
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Reference</th>
                    <th className="py-3 px-4">Equipment &amp; Site</th>
                    <th className="py-3 px-4">Technician</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Sync</th>
                    <th className="py-3 px-6 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {inspections.slice(0, 6).map((item) => (
                    <tr
                      key={item.id}
                      className="hover:bg-slate-50/80 transition-colors"
                    >
                      <td className="py-3.5 px-6 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                        {item.reference}
                        <div className="text-[11px] font-normal text-slate-400 mt-0.5 tabular-nums">
                          {item.inspectionDate}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="font-medium text-slate-900 text-sm">
                          {item.equipmentCategory} — {item.model || item.manufacturer}
                        </p>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {item.customerName} · {item.siteName}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600 whitespace-nowrap">
                        {item.assignedTechnician}
                      </td>
                      <td className="py-3.5 px-4">
                        <InspectionStatusLabel status={item.status} />
                      </td>
                      <td className="py-3.5 px-4">
                        <SyncStateLabel
                          state={item.syncState}
                          photoSyncState={item.photoSyncState}
                          isOnline={readiness.effectiveOnline}
                        />
                      </td>
                      <td className="py-3.5 px-6 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onOpenInspection(item.id)}
                          className="text-xs font-semibold text-[#2563EB] hover:text-[#1D4ED8]"
                        >
                          Inspect &amp; AI
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Live Hybrid AI Readiness & Recent Activity Panel */}
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">Hybrid AI Readiness</h2>
            <button
              type="button"
              onClick={() => onNavigate('hybrid_control')}
              className="text-xs font-medium text-[#2563EB] hover:text-[#1D4ED8]"
            >
              Diagnostics
            </button>
          </div>

          <div className="space-y-4 text-sm">
            {/* On-Device AI Status */}
            <div className="pb-4 border-b border-slate-100">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 font-medium text-slate-900">
                  <Cpu className="w-4 h-4 text-[#0F766E]" />
                  On-Device Chrome AI
                </span>
                <span
                  className={`font-mono text-xs font-semibold ${
                    readiness.localAvailability === 'available'
                      ? 'text-[#0F766E]'
                      : readiness.localAvailability === 'downloadable'
                        ? 'text-blue-700'
                        : 'text-amber-700'
                  }`}
                >
                  {readiness.localAvailability.replace('_', ' ')}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
                {readiness.localDetail}
              </p>
              {(readiness.localAvailability === 'downloadable' ||
                readiness.localAvailability === 'available') && (
                <button
                  type="button"
                  disabled={isPreparingLocalModel}
                  onClick={() => prepareLocalAIModel()}
                  className="mt-3 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F766E] bg-teal-50 hover:bg-teal-100 rounded-lg transition-colors disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  {isPreparingLocalModel
                    ? `Preparing (${readiness.localDownloadProgress ?? 0}%)`
                    : readiness.localAvailability === 'available'
                      ? 'Verify Local Model'
                      : 'Prepare Local Model'}
                </button>
              )}
            </div>

            {/* Cloud AI Status */}
            <div className="pb-4 border-b border-slate-100">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 font-medium text-slate-900">
                  <Cloud className="w-4 h-4 text-[#2563EB]" />
                  Cloud Gemini API
                </span>
                <span
                  className={`font-mono text-xs font-semibold ${
                    readiness.cloudApiReachable && readiness.effectiveOnline
                      ? 'text-emerald-700'
                      : 'text-amber-700'
                  }`}
                >
                  {readiness.cloudApiReachable && readiness.effectiveOnline
                    ? readiness.cloudModelName
                    : 'Offline / Standby'}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
                {readiness.cloudDetail}
              </p>
            </div>

            {/* Real Recorded Inference Operations */}
            <div className="pb-4 border-b border-slate-100">
              <p className="text-xs font-medium text-slate-500 mb-2">
                Recorded Inference Operations (Verified)
              </p>
              <div className="grid grid-cols-2 gap-3">
                <div className="bg-slate-50 rounded-lg p-3">
                  <p className="text-xs text-slate-500">On-Device</p>
                  <p className="text-xl font-bold font-mono tabular-nums text-[#0F766E] mt-0.5">
                    {localCallsCount}
                  </p>
                </div>
                <div className="bg-slate-50 rounded-lg p-3">
                  <p className="text-xs text-slate-500">Cloud</p>
                  <p className="text-xl font-bold font-mono tabular-nums text-[#2563EB] mt-0.5">
                    {cloudCallsCount}
                  </p>
                </div>
              </div>
            </div>

            {/* Recent Logged Execution */}
            <div>
              <p className="text-xs font-medium text-slate-500 mb-2">Latest Inference Event</p>
              {inferenceLogs.length === 0 ? (
                <p className="text-xs text-slate-500">
                  No AI requests executed in this session yet. Open an inspection to run real local
                  or cloud analysis.
                </p>
              ) : (
                <div className="text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-slate-900">{inferenceLogs[0].taskLabel}</span>
                    <span className="font-mono tabular-nums text-slate-500">
                      {inferenceLogs[0].durationMs} ms
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <InferenceSourceLabel
                      source={inferenceLogs[0].actualSource}
                      engine={inferenceLogs[0].engine}
                    />
                    <span className="text-slate-400 tabular-nums">
                      {formatShortTimestamp(inferenceLogs[0].timestamp)}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Quick Sync Action */}
            {syncQueue.length > 0 && (
              <div className="pt-2">
                <button
                  type="button"
                  disabled={isSyncing || !readiness.effectiveOnline}
                  onClick={() => triggerSyncNow()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                  Sync {syncQueue.length} Queued Record{syncQueue.length === 1 ? '' : 's'}
                </button>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Open Work Orders Summary */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Active Work Orders</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Work orders requiring technician action or supervisor sign-off
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('work_orders')}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] hover:text-[#1D4ED8] whitespace-nowrap"
          >
            Manage work orders
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-6">Reference</th>
                <th className="py-3 px-4">Equipment &amp; Fault</th>
                <th className="py-3 px-4">Technician</th>
                <th className="py-3 px-4">Priority</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-6 text-right">Sync</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {openWorkOrders.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-xs text-slate-500">
                    No open work orders.
                  </td>
                </tr>
              ) : (
                openWorkOrders.slice(0, 5).map((wo) => (
                  <tr
                    key={wo.id}
                    onClick={() => onNavigate('work_orders')}
                    className="hover:bg-slate-50/80 cursor-pointer transition-colors"
                  >
                    <td className="py-3.5 px-6 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                      {wo.reference}
                    </td>
                    <td className="py-3.5 px-4">
                      <p className="font-medium text-slate-900">{wo.equipmentSummary}</p>
                      <p className="text-xs text-slate-500 mt-0.5 line-clamp-1">
                        {wo.reportedFault}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-600 whitespace-nowrap">
                      {wo.assignedTechnician}
                    </td>
                    <td className="py-3.5 px-4">
                      <PriorityLabel priority={wo.priority} />
                    </td>
                    <td className="py-3.5 px-4">
                      <WorkOrderStatusLabel status={wo.status} />
                    </td>
                    <td className="py-3.5 px-6 text-right">
                      <span className="inline-flex justify-end">
                        <SyncStateLabel state={wo.syncState} />
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
