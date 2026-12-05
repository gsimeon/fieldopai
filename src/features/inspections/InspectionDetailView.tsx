import { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ClipboardList,
  Cloud,
  Cpu,
  Edit3,
  FileText,
  Loader2,
  RefreshCw,
  Save,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import { useFieldOps } from '../../context/FieldOpsContext';
import { fetchRemoteInspectionSnapshot } from '../../services/sync/sync-engine';
import { isBundledSamplePhotoSource } from '../../services/storage/photo-storage';
import {
  applyRemoteSnapshotToLocal,
  buildInspectionConflictSummary,
} from '../../services/sync/conflict-resolution';
import type {
  AIResultRecord,
  AITaskType,
  ConfiguredInferenceMode,
  InspectionRecord,
  RemoteInspectionSnapshot,
} from '../../types/fieldops';
import {
  formatShortTimestamp,
  InferenceSourceLabel,
  InspectionStatusLabel,
  PhotoSyncStateLabel,
  PriorityLabel,
  SyncStateLabel,
} from '../../components/common/StatusIndicators';

interface InspectionDetailViewProps {
  inspection: InspectionRecord;
  onBack: () => void;
  onOpenReport: (inspectionId: string) => void;
  onWorkOrderCreated: () => void;
}

const MODE_OPTIONS: Array<{
  id: ConfiguredInferenceMode;
  label: string;
  desc: string;
}> = [
  {
    id: 'ONLY_ON_DEVICE',
    label: 'Strict On-Device',
    desc: 'Chrome Prompt API only; never sends data to cloud.',
  },
  {
    id: 'PREFER_ON_DEVICE',
    label: 'Hybrid (Prefer Local)',
    desc: 'Tries local model first; falls back to Cloud Gemini transparently.',
  },
  {
    id: 'ONLY_IN_CLOUD',
    label: 'Strict Cloud',
    desc: 'Cloud Gemini with multimodal photo inspection & deep reasoning.',
  },
];

const AI_ACTIONS: Array<{
  task: AITaskType;
  label: string;
  description: string;
  recommendedMode?: ConfiguredInferenceMode;
}> = [
  {
    task: 'structure_notes',
    label: 'Structure my inspection notes',
    description: 'Normalise field observations into structured work-order fields',
  },
  {
    task: 'identify_missing',
    label: 'Identify missing information',
    description: 'Highlight unrecorded electrical measurements and nameplate data',
  },
  {
    task: 'generate_checklist',
    label: 'Generate a preliminary checklist',
    description: 'Create safe, non-live site inspection steps and required PPE',
  },
  {
    task: 'cloud_analysis',
    label: 'Analyse inspection using Cloud AI',
    description: 'Deep fault correlation & visual photo inspection (forces Cloud)',
    recommendedMode: 'ONLY_IN_CLOUD',
  },
  {
    task: 'maintenance_report',
    label: 'Prepare a maintenance report',
    description: 'Draft executive maintenance findings for supervisor sign-off',
  },
];

export function InspectionDetailView({
  inspection,
  onBack,
  onOpenReport,
  onWorkOrderCreated,
}: InspectionDetailViewProps) {
  const {
    user,
    readiness,
    defaultInferenceMode,
    isSyncing,
    runInspectionAI,
    updateInspection,
    createWorkOrder,
    triggerSyncNow,
    notify,
  } = useFieldOps();

  const [mode, setMode] = useState<ConfiguredInferenceMode>(defaultInferenceMode);
  const [runningTask, setRunningTask] = useState<AITaskType | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [editingResultId, setEditingResultId] = useState<string | null>(null);
  const [editedSummary, setEditedSummary] = useState('');
  const [editedEscalation, setEditedEscalation] = useState('');
  const [remoteSnapshot, setRemoteSnapshot] = useState<RemoteInspectionSnapshot | null>(null);
  const [loadingRemote, setLoadingRemote] = useState(false);
  const [resolvingConflict, setResolvingConflict] = useState(false);

  const conflictSummary = remoteSnapshot
    ? buildInspectionConflictSummary(inspection, remoteSnapshot)
    : null;

  const handleLoadRemoteConflict = async () => {
    setLoadingRemote(true);
    try {
      const snap = await fetchRemoteInspectionSnapshot(inspection.orgId, inspection.id);
      if (!snap) {
        notify('warning', 'Remote inspection snapshot could not be found.');
      }
      setRemoteSnapshot(snap);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load remote version.');
    } finally {
      setLoadingRemote(false);
    }
  };

  const handleAcceptRemote = async () => {
    if (!remoteSnapshot) return;
    setResolvingConflict(true);
    try {
      const replaced = applyRemoteSnapshotToLocal(inspection, remoteSnapshot);
      await updateInspection(replaced, {
        queueSync: false,
        preserveTimestamps: true,
        clearSyncQueue: true,
      });
      setRemoteSnapshot(null);
      notify(
        'success',
        `Accepted remote version (v${remoteSnapshot.version}) for ${inspection.reference}.`
      );
    } finally {
      setResolvingConflict(false);
    }
  };

  const handleKeepLocal = async () => {
    if (!remoteSnapshot) return;
    setResolvingConflict(true);
    try {
      await updateInspection(
        {
          ...inspection,
          version: remoteSnapshot.version || inspection.version,
          syncState: 'pending_sync',
          syncError: undefined,
        },
        { queueSync: true }
      );
      setRemoteSnapshot(null);
      notify(
        'info',
        `Rebased local edits onto remote v${remoteSnapshot.version} and re-queued for sync.`
      );
    } finally {
      setResolvingConflict(false);
    }
  };

  const handleRunTask = async (task: AITaskType, forcedMode?: ConfiguredInferenceMode) => {
    const activeMode = forcedMode || mode;
    setRunningTask(task);
    setErrorBanner(null);
    setFallbackNotice(null);
    try {
      const { result, fallbackNotice: notice } = await runInspectionAI(
        inspection,
        task,
        activeMode
      );
      if (notice) setFallbackNotice(notice);
      notify(
        'success',
        `${result.taskLabel} completed via ${result.actualSource} in ${result.durationMs} ms.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI execution failed.';
      setErrorBanner(msg);
    } finally {
      setRunningTask(null);
    }
  };

  const handleStartEditResult = (res: AIResultRecord) => {
    setEditingResultId(res.id);
    setEditedSummary(res.output.summary);
    setEditedEscalation(res.output.escalationRecommendation);
  };

  const handleSaveEditedResult = async (res: AIResultRecord) => {
    const updatedResults = inspection.aiResults.map((item) =>
      item.id === res.id
        ? {
            ...item,
            savedToInspection: true,
            technicianEdited: true,
            output: {
              ...item.output,
              summary: editedSummary.trim() || item.output.summary,
              escalationRecommendation:
                editedEscalation.trim() || item.output.escalationRecommendation,
            },
          }
        : item
    );
    await updateInspection({
      ...inspection,
      aiResults: updatedResults,
      aiSummary: editedSummary.trim() || inspection.aiSummary,
    });
    setEditingResultId(null);
    notify('success', 'Reviewed AI output saved to inspection record.');
  };

  const handleMarkSaved = async (res: AIResultRecord) => {
    const updatedResults = inspection.aiResults.map((item) =>
      item.id === res.id ? { ...item, savedToInspection: true } : item
    );
    await updateInspection({
      ...inspection,
      aiResults: updatedResults,
      aiSummary: res.output.summary,
    });
    notify('success', 'AI result confirmed and attached to inspection report.');
  };

  const handleCreateWorkOrderFromAI = async (res?: AIResultRecord) => {
    const latest = res || inspection.aiResults[0];
    const wo = await createWorkOrder({
      inspectionId: inspection.id,
      equipmentId: inspection.equipmentId,
      orgName: inspection.orgName,
      equipmentSummary: `${inspection.equipmentCategory}: ${inspection.manufacturer} ${inspection.model}${inspection.serialNumber ? ` (S/N ${inspection.serialNumber})` : ''}`,
      reportedFault: latest?.output.summary || inspection.problemDescription,
      assignedTechnician: inspection.assignedTechnician,
      priority:
        latest?.output.priorityAssessment && latest.output.priorityAssessment !== 'Unclassified'
          ? latest.output.priorityAssessment
          : 'Medium',
      status: 'Submitted',
      recommendedSteps: latest
        ? latest.output.inspectionChecklist.map((s, idx) => `${idx + 1}. ${s}`).join('\n')
        : 'Perform isolated inspection per standard solar LOTO procedure.',
      requiredParts: latest
        ? latest.output.requiredToolsAndParts.join(', ')
        : 'CAT III True-RMS Multimeter, Insulated PPE',
      supervisorNote: '',
      reviewedBy: '',
    });
    notify('success', `Work order ${wo.reference} created from ${inspection.reference}.`);
    onWorkOrderCreated();
  };

  const handleStatusChange = async (newStatus: InspectionRecord['status']) => {
    if (newStatus === 'approved' && user.role !== 'supervisor') {
      notify('warning', 'Only a supervisor can approve an inspection.');
      return;
    }
    await updateInspection({
      ...inspection,
      status: newStatus,
      ...(newStatus === 'approved'
        ? {
            approvedByUid: user.uid,
            approvedAt: new Date().toISOString(),
          }
        : {}),
    });
    notify('success', `Inspection ${inspection.reference} status updated to ${newStatus.replace('_', ' ')}.`);
  };

  return (
    <div className="space-y-6">
      {/* Top Context Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 mb-2"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Inspections
          </button>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 font-mono">
              {inspection.reference}
            </h1>
            <span className="text-slate-300">·</span>
            <InspectionStatusLabel status={inspection.status} />
            <span className="text-slate-300">·</span>
            <SyncStateLabel
              state={inspection.syncState}
              photoSyncState={inspection.photoSyncState}
              isOnline={readiness.effectiveOnline}
            />
            {inspection.photos.length > 0 && (
              <>
                <span className="text-slate-300">·</span>
                <PhotoSyncStateLabel
                  state={inspection.photoSyncState || 'pending'}
                />
              </>
            )}
          </div>
          <p className="text-sm text-slate-600 mt-1">
            {inspection.customerName} — {inspection.siteName}
            {inspection.siteLocation ? ` (${inspection.siteLocation})` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {user.role === 'supervisor' && inspection.status !== 'approved' && (
            <button
              type="button"
              onClick={() => handleStatusChange('approved')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg whitespace-nowrap"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              Approve Inspection
            </button>
          )}
          <button
            type="button"
            onClick={() => handleCreateWorkOrderFromAI()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg whitespace-nowrap"
          >
            <Wrench className="w-3.5 h-3.5 text-[#0F766E]" />
            Create Work Order
          </button>
          <button
            type="button"
            onClick={() => onOpenReport(inspection.id)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg whitespace-nowrap"
          >
            <FileText className="w-3.5 h-3.5" />
            Service Report
          </button>
        </div>
      </div>

      {inspection.isDemoData && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl px-4 py-3 text-xs text-amber-950 flex items-center gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
          <span>
            <strong className="uppercase tracking-wide">Demo Data:</strong> This inspection uses sample demonstration data and should not be treated as genuine customer evidence.
          </span>
        </div>
      )}

      {inspection.syncState === 'conflict' && (
        <section className="bg-red-50 border border-red-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-sm font-semibold text-red-900">
                  Sync Conflict Detected (Local v{inspection.version})
                </h2>
                <p className="text-xs text-red-800 mt-0.5">
                  {inspection.syncError ||
                    'Remote changes were committed while this record was edited offline. Review both versions before overwriting.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleLoadRemoteConflict}
              disabled={loadingRemote || !readiness.effectiveOnline}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-900 bg-white border border-red-300 rounded-lg hover:bg-red-100 disabled:opacity-50 shrink-0"
            >
              {loadingRemote ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
              {remoteSnapshot ? 'Refresh Remote Version' : 'Compare With Remote'}
            </button>
          </div>

          {remoteSnapshot && conflictSummary && (
            <div className="bg-white border border-red-200 rounded-lg p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-slate-800">
                  Comparison: Local v{inspection.version} vs Remote v{remoteSnapshot.version}
                </div>
                <span className="font-mono text-[11px] text-slate-500">
                  {conflictSummary.totalDifferences} difference
                  {conflictSummary.totalDifferences === 1 ? '' : 's'} detected
                </span>
              </div>

              {conflictSummary.fieldDiffs.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Record Fields, Approval &amp; AI Metadata
                  </div>
                  <div className="divide-y divide-slate-100 text-xs">
                    {conflictSummary.fieldDiffs.map((diff) => (
                      <div key={diff.key} className="py-2 grid grid-cols-1 md:grid-cols-3 gap-2">
                        <div className="font-medium text-slate-700">{diff.label}</div>
                        <div className="bg-amber-50/70 border border-amber-200 rounded p-2 text-slate-800 break-words">
                          <span className="block text-[10px] font-semibold uppercase text-amber-700 mb-0.5">
                            Local
                          </span>
                          {diff.localValue || '—'}
                        </div>
                        <div className="bg-blue-50/70 border border-blue-200 rounded p-2 text-slate-800 break-words">
                          <span className="block text-[10px] font-semibold uppercase text-blue-700 mb-0.5">
                            Remote
                          </span>
                          {diff.remoteValue || '—'}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {conflictSummary.measurementDiffs.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-slate-100">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Structured Electrical Measurements ({conflictSummary.measurementDiffs.length})
                  </div>
                  <div className="divide-y divide-slate-100 text-xs">
                    {conflictSummary.measurementDiffs.map((mDiff, idx) => (
                      <div
                        key={`${mDiff.label}_${idx}`}
                        className="py-2 grid grid-cols-1 md:grid-cols-3 gap-2"
                      >
                        <div className="font-medium text-slate-700">
                          {mDiff.label}
                          <span className="block text-[10px] font-mono text-slate-400">
                            {mDiff.kind.replace('_', ' ')}
                          </span>
                        </div>
                        <div className="bg-amber-50/70 border border-amber-200 rounded p-2 font-mono text-[11px] text-slate-800">
                          {mDiff.local
                            ? `${mDiff.local.value} ${mDiff.local.unit}${mDiff.local.point ? ` · ${mDiff.local.point}` : ''}${mDiff.local.condition ? ` (${mDiff.local.condition})` : ''}`
                            : 'Not present locally'}
                        </div>
                        <div className="bg-blue-50/70 border border-blue-200 rounded p-2 font-mono text-[11px] text-slate-800">
                          {mDiff.remote
                            ? `${mDiff.remote.value} ${mDiff.remote.unit}${mDiff.remote.point ? ` · ${mDiff.remote.point}` : ''}${mDiff.remote.condition ? ` (${mDiff.remote.condition})` : ''}`
                            : 'Not present remotely'}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {conflictSummary.photoDiffs.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-slate-100">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Photographic Evidence ({conflictSummary.photoDiffs.length})
                  </div>
                  <div className="divide-y divide-slate-100 text-xs">
                    {conflictSummary.photoDiffs.map((pDiff) => {
                      const localPreview = pDiff.local?.dataUrl || pDiff.local?.downloadUrl || '';
                      const remotePreview = pDiff.remote?.dataUrl || pDiff.remote?.downloadUrl || '';
                      return (
                        <div key={pDiff.id} className="py-2 grid grid-cols-1 md:grid-cols-3 gap-2">
                          <div className="font-mono text-[11px] text-slate-700">
                            {pDiff.id}
                            <span className="block text-[10px] text-slate-400">
                              {pDiff.kind.replace('_', ' ')}
                            </span>
                          </div>
                          <div className="bg-amber-50/70 border border-amber-200 rounded p-2 text-slate-800 space-y-1.5">
                            {pDiff.local ? (
                              <>
                                {localPreview && (
                                  <img
                                    src={localPreview}
                                    alt={pDiff.local.caption || 'Local photo'}
                                    referrerPolicy="no-referrer"
                                    className="w-full h-24 object-cover rounded border border-amber-200"
                                  />
                                )}
                                <p className="font-medium">{pDiff.local.caption || 'Field photo'}</p>
                                <p className="text-[10px] font-mono text-slate-500">
                                  {pDiff.local.uploadState || 'local_only'} ·{' '}
                                  {formatShortTimestamp(pDiff.local.capturedAt)}
                                </p>
                              </>
                            ) : (
                              'Not present locally'
                            )}
                          </div>
                          <div className="bg-blue-50/70 border border-blue-200 rounded p-2 text-slate-800 space-y-1.5">
                            {pDiff.remote ? (
                              <>
                                {remotePreview && (
                                  <img
                                    src={remotePreview}
                                    alt={pDiff.remote.caption || 'Remote photo'}
                                    referrerPolicy="no-referrer"
                                    className="w-full h-24 object-cover rounded border border-blue-200"
                                  />
                                )}
                                <p className="font-medium">{pDiff.remote.caption || 'Field photo'}</p>
                                <p className="text-[10px] font-mono text-slate-500">
                                  {pDiff.remote.uploadState || 'uploaded'} ·{' '}
                                  {formatShortTimestamp(pDiff.remote.capturedAt)}
                                </p>
                              </>
                            ) : (
                              'Not present remotely'
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {conflictSummary.localOnlyAiResultCount > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-900">
                  Accepting the remote version will clear {conflictSummary.localOnlyAiResultCount}{' '}
                  local AI analysis item{conflictSummary.localOnlyAiResultCount === 1 ? '' : 's'}{' '}
                  that no longer match the remote AI summary.
                </div>
              )}

              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs text-slate-700 space-y-1">
                <p className="font-semibold text-slate-900">What happens next:</p>
                <p>
                  <strong>Accept Remote Version</strong> replaces this device&apos;s record,
                  measurements, and photo metadata with Remote v{remoteSnapshot.version}, marks it
                  synchronised, and clears the pending retry item.
                </p>
                <p>
                  <strong>Keep Local &amp; Re-Queue Sync</strong> keeps your local observations,
                  measurements, and photographs, rebases them onto v{remoteSnapshot.version}, and
                  queues a fresh sync to publish v{remoteSnapshot.version + 1}.
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={handleAcceptRemote}
                  disabled={resolvingConflict}
                  className="px-3.5 py-2 min-h-[40px] text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
                >
                  Accept Remote Version
                </button>
                {(user.role === 'supervisor' || remoteSnapshot.status !== 'approved') && (
                  <button
                    type="button"
                    onClick={handleKeepLocal}
                    disabled={resolvingConflict}
                    className="px-3.5 py-2 min-h-[40px] text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-lg disabled:opacity-50"
                  >
                    Keep Local &amp; Re-Queue Sync
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Main Split-Pane Workspace: Left = Technician Record, Right = Structured Hybrid AI Assistant */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* LEFT PANE: Original Technician Field Record */}
        <div className="xl:col-span-6 space-y-6">
          <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Technician Field Record
                </h2>
                <p className="text-xs text-slate-500">
                  Primary human observations preserved separately from AI interpretations
                </p>
              </div>
              <span className="font-mono text-xs text-slate-500 tabular-nums">
                {inspection.inspectionDate}
              </span>
            </div>

            {/* Equipment Details Grid */}
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
              <div>
                <dt className="text-xs text-slate-500">Equipment Category</dt>
                <dd className="font-medium text-slate-900 mt-0.5">{inspection.equipmentCategory}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Manufacturer &amp; Model</dt>
                <dd className="font-medium text-slate-900 mt-0.5">
                  {inspection.manufacturer || '—'} {inspection.model}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Serial Number</dt>
                <dd className="font-mono text-xs text-slate-800 mt-0.5">
                  {inspection.serialNumber || 'Not recorded'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Assigned Technician</dt>
                <dd className="font-medium text-slate-900 mt-0.5">{inspection.assignedTechnician}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Error Codes</dt>
                <dd className="font-mono text-xs text-red-700 mt-0.5">
                  {inspection.errorCodes || 'None recorded'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Operating Conditions</dt>
                <dd className="text-xs text-slate-700 mt-0.5">
                  {inspection.operatingConditions || 'Not recorded'}
                </dd>
              </div>
            </dl>

            <div className="pt-4 border-t border-slate-100 space-y-4">
              <div>
                <h3 className="text-xs font-semibold text-slate-500">Reported Problem</h3>
                <p className="text-sm text-slate-900 mt-1 leading-relaxed">
                  {inspection.problemDescription}
                </p>
              </div>

              <div>
                <h3 className="text-xs font-semibold text-slate-500">Observed Symptoms</h3>
                <p className="text-sm text-slate-800 mt-1 leading-relaxed">
                  {inspection.observedSymptoms || 'No symptoms recorded yet.'}
                </p>
              </div>

              <div>
                <h3 className="text-xs font-semibold text-slate-500">Measurements</h3>
                {inspection.structuredMeasurements && inspection.structuredMeasurements.length > 0 && (
                  <div className="mt-1.5 mb-2 border border-slate-200 rounded-lg overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-medium text-slate-500">
                          <th className="py-2 px-3">Reading</th>
                          <th className="py-2 px-3">Value</th>
                          <th className="py-2 px-3">Point</th>
                          <th className="py-2 px-3">Condition</th>
                          <th className="py-2 px-3">Captured</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {inspection.structuredMeasurements.map((m, idx) => (
                          <tr key={`${m.label}_${idx}`} className="bg-white">
                            <td className="py-2 px-3 font-medium text-slate-800">{m.label}</td>
                            <td className="py-2 px-3 font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                              {m.value} {m.unit}
                            </td>
                            <td className="py-2 px-3 text-slate-600">{m.point || '—'}</td>
                            <td className="py-2 px-3 text-slate-600">{m.condition || '—'}</td>
                            <td className="py-2 px-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                              {m.capturedAt ? formatShortTimestamp(m.capturedAt) : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <p className="text-sm font-mono text-slate-800 bg-slate-50 border border-slate-200 rounded-lg p-3 mt-1">
                  {inspection.measurements || 'No electrical measurements recorded yet.'}
                </p>
              </div>

              <div>
                <h3 className="text-xs font-semibold text-slate-500">Actions Already Performed</h3>
                <p className="text-sm text-slate-800 mt-1 leading-relaxed">
                  {inspection.actionsPerformed || 'None recorded.'}
                </p>
              </div>

              {inspection.additionalNotes && (
                <div>
                  <h3 className="text-xs font-semibold text-slate-500">Additional Field Notes</h3>
                  <p className="text-sm text-slate-700 mt-1 leading-relaxed">
                    {inspection.additionalNotes}
                  </p>
                </div>
              )}
            </div>
          </section>

          {/* Photographic Evidence Gallery */}
          <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-900">Photographic Evidence</h2>
              <div className="flex items-center gap-3">
                {inspection.photos.some((p) => p.uploadState !== 'uploaded' && !isBundledSamplePhotoSource(p.dataUrl || '')) &&
                  readiness.effectiveOnline &&
                  user.isAuthenticated && (
                    <button
                      type="button"
                      disabled={isSyncing}
                      onClick={() => triggerSyncNow()}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold text-[#2563EB] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`} />
                      Sync Pending Photos
                    </button>
                  )}
                <span className="font-mono text-xs text-slate-500 tabular-nums">
                  {inspection.photos.length} image{inspection.photos.length === 1 ? '' : 's'}
                </span>
              </div>
            </div>
            {inspection.photos.length === 0 ? (
              <p className="text-xs text-slate-500">No photographs attached to this inspection.</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {inspection.photos.map((photo) => {
                  const imgSrc = photo.dataUrl || photo.downloadUrl || '';
                  const hasLocalCopy = Boolean(photo.dataUrl);
                  // A bundled sample asset cannot be pushed to Storage, so it is never a real
                  // upload failure — label it as a demonstration image instead of red text.
                  const isSampleAsset = isBundledSamplePhotoSource(photo.dataUrl || '');
                  const stateLabel =
                    photo.uploadState === 'uploaded'
                      ? 'Uploaded successfully'
                      : photo.uploadState === 'failed'
                        ? 'Upload failed'
                        : photo.uploadState === 'uploading'
                          ? 'Uploading...'
                          : isSampleAsset
                            ? 'Sample image (not uploaded)'
                            : 'Saved on this device';
                  const stateColor =
                    photo.uploadState === 'uploaded'
                      ? 'text-emerald-700 font-semibold'
                      : photo.uploadState === 'failed'
                        ? 'text-red-700 font-semibold'
                        : isSampleAsset
                          ? 'text-slate-500 font-medium'
                          : 'text-amber-700 font-medium';
                  return (
                    <figure
                      key={photo.id}
                      className="border border-slate-200 rounded-lg overflow-hidden bg-slate-50"
                    >
                      <div className="aspect-[4/3] bg-slate-100">
                        {imgSrc ? (
                          <img
                            src={imgSrc}
                            alt={photo.caption || 'Inspection evidence'}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-xs text-slate-400 px-3 text-center">
                            Preview unavailable offline
                          </div>
                        )}
                      </div>
                      <figcaption className="p-2.5 text-xs text-slate-600 bg-white border-t border-slate-200 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium text-slate-800">
                            {photo.caption || 'Field photograph'}
                          </span>
                          <span className={`font-mono text-[10px] shrink-0 ${stateColor}`}>
                            {stateLabel}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-slate-500">
                          <span>{formatShortTimestamp(photo.capturedAt)}</span>
                          <span>
                            {hasLocalCopy ? 'Original saved locally' : 'Cloud Storage copy'}
                          </span>
                        </div>
                        {photo.uploadError && (
                          <p className="text-[11px] text-red-700 leading-snug pt-0.5 break-words">
                            {photo.uploadError}
                          </p>
                        )}
                        {photo.uploadState !== 'uploaded' &&
                          !isSampleAsset &&
                          readiness.effectiveOnline &&
                          user.isAuthenticated && (
                            <div className="pt-1.5 space-y-1">
                              <button
                                type="button"
                                disabled={isSyncing}
                                onClick={() => triggerSyncNow()}
                                aria-label={`Sync inspection and retry upload for ${photo.caption || 'field photograph'}`}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 min-h-[34px] text-[11px] font-semibold text-[#2563EB] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md disabled:opacity-50"
                              >
                                <RefreshCw className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`} />
                                {photo.uploadState === 'failed'
                                  ? 'Sync & Retry Photo'
                                  : 'Sync Inspection & Upload'}
                              </button>
                              <p className="text-[10px] text-slate-500">
                                Runs inspection sync; already-uploaded photos are skipped.
                              </p>
                            </div>
                          )}
                      </figcaption>
                    </figure>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* RIGHT PANE: Structured Hybrid AI Assistant */}
        <div className="xl:col-span-6 space-y-6">
          <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  FieldOps Hybrid AI Assistant
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Structured engineering actions with verified execution-source telemetry
                </p>
              </div>
              <div className="text-xs font-mono text-slate-500">
                Local: <strong className="text-slate-800">{readiness.localAvailability}</strong>
              </div>
            </div>

            {/* Execution Mode Selector */}
            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-700">Inference Execution Mode</p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {MODE_OPTIONS.map((opt) => {
                  const selected = mode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setMode(opt.id)}
                      className={`text-left p-3 rounded-lg border transition-colors ${
                        selected
                          ? 'border-[#2563EB] bg-blue-50/50'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                        {opt.id === 'ONLY_IN_CLOUD' ? (
                          <Cloud className="w-3.5 h-3.5 text-[#2563EB]" />
                        ) : (
                          <Cpu className="w-3.5 h-3.5 text-[#0F766E]" />
                        )}
                        <span>{opt.label}</span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1 leading-snug">{opt.desc}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Local Unavailable Notice */}
            {readiness.localAvailability !== 'available' && (
              <div className="bg-slate-50 border border-slate-200 rounded-lg px-4 py-3 text-xs text-slate-600 leading-relaxed">
                Local AI is not ready on this device ({readiness.localAvailability}). You can
                continue recording inspections offline and use Cloud AI enrichment when connected,
                or prepare Chrome Built-in AI in the Hybrid Control Centre.
              </div>
            )}

            {/* Specific Structured AI Actions */}
            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-700">Structured Field Tasks</p>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                {AI_ACTIONS.map((action) => {
                  const isRunning = runningTask === action.task;
                  const disabled = runningTask !== null;
                  return (
                    <div
                      key={action.task}
                      className="p-3.5 bg-white flex items-center justify-between gap-4 hover:bg-slate-50/60 transition-colors"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-900">{action.label}</p>
                        <p className="text-xs text-slate-500 mt-0.5">{action.description}</p>
                      </div>
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => handleRunTask(action.task, action.recommendedMode)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        {isRunning ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            Running...
                          </>
                        ) : (
                          'Run'
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {fallbackNotice && (
              <div className="bg-blue-50 border border-blue-200 rounded-lg px-4 py-3 text-xs text-blue-900">
                <strong>Hybrid Router Notice:</strong> {fallbackNotice}
              </div>
            )}

            {errorBanner && (
              <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-xs text-red-800 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" />
                <div>
                  <p className="font-semibold">Inference Request Not Completed</p>
                  <p className="mt-0.5 leading-relaxed">{errorBanner}</p>
                </div>
              </div>
            )}
          </section>

          {/* AI Results History for This Inspection */}
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">
                Generated AI Outputs ({inspection.aiResults.length})
              </h2>
              <span className="text-xs text-slate-500">
                Schema-validated · Unverified guidance
              </span>
            </div>

            {inspection.aiResults.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
                <ClipboardList className="w-6 h-6 text-slate-400 mx-auto mb-2" />
                <p className="text-sm font-medium text-slate-800">
                  No AI analyses recorded for this inspection yet
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Run any structured field action above to execute real on-device or cloud
                  inference and inspect the verified execution source.
                </p>
              </div>
            ) : (
              inspection.aiResults.map((res) => {
                const isEditing = editingResultId === res.id;
                return (
                  <article
                    key={res.id}
                    className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
                  >
                    {/* Metadata Header — Zero-Pill Typography */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                      <div>
                        <h3 className="text-sm font-semibold text-slate-900">{res.taskLabel}</h3>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 mt-1">
                          <InferenceSourceLabel source={res.actualSource} engine={res.engine} />
                          <span>·</span>
                          <span className="font-mono tabular-nums">{res.durationMs} ms</span>
                          <span>·</span>
                          <span className="tabular-nums">{formatShortTimestamp(res.timestamp)}</span>
                          <span>·</span>
                          <span>{res.modelLabel}</span>
                        </div>
                      </div>
                      <PriorityLabel priority={res.output.priorityAssessment} />
                    </div>

                    {/* SAFETY WARNING (Unmistakable non-diagnostic boundary & LOTO rules) */}
                    <div className="bg-red-50/80 border border-red-200 rounded-lg p-3.5 space-y-2 text-xs text-red-950">
                      <div className="flex items-start gap-2">
                        <ShieldAlert className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                        <div>
                          <p className="font-semibold text-red-800 uppercase tracking-wide text-[11px]">
                            Safety Warning — Unverified AI Guidance (Not a Certified Diagnosis)
                          </p>
                          <p className="text-red-900 mt-0.5 leading-relaxed">
                            AI outputs are preliminary hypotheses only. Isolate DC/AC sources,
                            verify zero energy, and follow LOTO procedures before inspecting
                            equipment.
                          </p>
                        </div>
                      </div>
                      <ul className="space-y-1 text-red-900 list-disc pl-6">
                        {res.output.safetyPrecautions.map((s, i) => (
                          <li key={i}>{s}</li>
                        ))}
                      </ul>
                    </div>

                    {/* 1. TECHNICIAN OBSERVATION */}
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-1">
                      <h4 className="text-[11px] font-semibold uppercase tracking-wide text-slate-700">
                        1. Technician Observation (Recorded Fact)
                      </h4>
                      <p className="text-xs text-slate-800 leading-relaxed">
                        {inspection.problemDescription}
                      </p>
                      <p className="text-[11px] font-mono text-slate-600">
                        Error codes: {inspection.errorCodes || 'None recorded'} · Measurements:{' '}
                        {inspection.measurements || 'None recorded'}
                      </p>
                    </div>

                    {/* 2. AI HYPOTHESIS */}
                    <div className="space-y-3 border-l-2 border-[#2563EB] pl-3.5">
                      <div>
                        <h4 className="text-[11px] font-semibold uppercase tracking-wide text-[#2563EB]">
                          2. AI Hypothesis (Unverified Suggestion)
                        </h4>
                        {isEditing ? (
                          <textarea
                            rows={3}
                            value={editedSummary}
                            onChange={(e) => setEditedSummary(e.target.value)}
                            className="w-full mt-1.5 px-3 py-2 text-sm border border-slate-300 rounded-lg"
                          />
                        ) : (
                          <p className="text-sm text-slate-900 mt-1 leading-relaxed">
                            {res.output.summary}
                          </p>
                        )}
                      </div>

                      {res.output.photoFindings && (
                        <div>
                          <p className="text-xs font-semibold text-slate-600">
                            Visual Photo Notes (Unverified)
                          </p>
                          <p className="text-xs text-slate-800 mt-0.5 leading-relaxed">
                            {res.output.photoFindings}
                          </p>
                        </div>
                      )}

                      <div>
                        <p className="text-xs font-semibold text-slate-600">
                          Candidate Fault Categories
                        </p>
                        <ul className="mt-1 space-y-1 text-xs text-slate-700 list-disc pl-4">
                          {res.output.potentialFaultCategories.map((f, i) => (
                            <li key={i}>{f}</li>
                          ))}
                        </ul>
                      </div>
                    </div>

                    {/* 3. VERIFIED OUTCOME */}
                    <div
                      className={`rounded-lg p-3.5 border text-xs space-y-1 ${
                        inspection.status === 'approved' || res.savedToInspection
                          ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
                          : 'bg-slate-50 border-dashed border-slate-300 text-slate-700'
                      }`}
                    >
                      <h4
                        className={`text-[11px] font-semibold uppercase tracking-wide ${
                          inspection.status === 'approved' || res.savedToInspection
                            ? 'text-emerald-800'
                            : 'text-slate-600'
                        }`}
                      >
                        3. Verified Outcome (Human Confirmation)
                      </h4>
                      {inspection.status === 'approved' ? (
                        <p className="leading-relaxed">
                          <strong>Supervisor Approved</strong>
                          {inspection.approvedAt
                            ? ` on ${formatShortTimestamp(inspection.approvedAt)}`
                            : ''}
                          {inspection.reviewNote ? ` — ${inspection.reviewNote}` : '.'}
                        </p>
                      ) : res.savedToInspection ? (
                        <p className="leading-relaxed">
                          Reviewed and attached by technician
                          {res.technicianEdited ? ' (edited by technician)' : ''}. Awaiting final
                          supervisor sign-off.
                        </p>
                      ) : (
                        <p className="leading-relaxed text-slate-600">
                          Not yet verified by technician or supervisor. Use{' '}
                          <strong>Review &amp; Edit</strong> or <strong>Save to Report</strong>{' '}
                          after confirming site measurements.
                        </p>
                      )}
                    </div>

                    {/* 4. MISSING EVIDENCE & 5. RECOMMENDED CHECK */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                      <div className="bg-amber-50/50 border border-amber-200/80 rounded-lg p-3.5">
                        <h4 className="text-[11px] font-semibold uppercase tracking-wide text-amber-800">
                          Missing Evidence to Record
                        </h4>
                        <ul className="mt-1.5 space-y-1 text-xs text-slate-800 list-disc pl-4">
                          {res.output.missingInformation.map((m, i) => (
                            <li key={i}>{m}</li>
                          ))}
                        </ul>
                      </div>
                      <div className="bg-teal-50/40 border border-teal-200/80 rounded-lg p-3.5">
                        <h4 className="text-[11px] font-semibold uppercase tracking-wide text-[#0F766E]">
                          Recommended Check (Non-Live)
                        </h4>
                        <ol className="mt-1.5 space-y-1.5 text-xs text-slate-800 list-decimal pl-4">
                          {res.output.inspectionChecklist.map((step, i) => (
                            <li key={i}>{step}</li>
                          ))}
                        </ol>
                      </div>
                    </div>

                    {/* Tools & Escalation */}
                    <div className="pt-3 border-t border-slate-100 space-y-2.5 text-xs">
                      <div>
                        <span className="font-semibold text-slate-700">Required Tools &amp; PPE: </span>
                        <span className="text-slate-700">
                          {res.output.requiredToolsAndParts.join(' · ')}
                        </span>
                      </div>
                      <div>
                        <span className="font-semibold text-slate-700">Escalation: </span>
                        {isEditing ? (
                          <input
                            type="text"
                            value={editedEscalation}
                            onChange={(e) => setEditedEscalation(e.target.value)}
                            className="w-full mt-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded"
                          />
                        ) : (
                          <span className="text-slate-700">{res.output.escalationRecommendation}</span>
                        )}
                      </div>
                      <div>
                        <span className="font-semibold text-slate-500">Confidence limitations: </span>
                        <span className="text-slate-500">{res.output.confidenceLimitations}</span>
                      </div>
                    </div>

                    {/* Review, Edit, Save & Work Order Actions */}
                    <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        {isEditing ? (
                          <>
                            <button
                              type="button"
                              onClick={() => handleSaveEditedResult(res)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg"
                            >
                              <Save className="w-3.5 h-3.5" />
                              Save Edits
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingResultId(null)}
                              className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => handleStartEditResult(res)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              Review &amp; Edit
                            </button>
                            {!res.savedToInspection ? (
                              <button
                                type="button"
                                onClick={() => handleMarkSaved(res)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Save to Report
                              </button>
                            ) : (
                              <span className="text-xs font-medium text-emerald-700">
                                Saved to report{res.technicianEdited ? ' (edited)' : ''}
                              </span>
                            )}
                          </>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => handleCreateWorkOrderFromAI(res)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0F766E] bg-teal-50 hover:bg-teal-100 rounded-lg whitespace-nowrap"
                      >
                        <Wrench className="w-3.5 h-3.5" />
                        Generate Work Order
                      </button>
                    </div>
                  </article>
                );
              })
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
