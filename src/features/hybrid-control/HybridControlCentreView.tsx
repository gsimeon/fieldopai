import { useState } from 'react';
import {
  AlertTriangle,
  Cloud,
  Cpu,
  Database,
  Download,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import { useFieldOps } from '../../context/FieldOpsContext';
import type { AIResultRecord, ConfiguredInferenceMode } from '../../types/fieldops';
import {
  formatShortTimestamp,
  InferenceSourceLabel,
} from '../../components/common/StatusIndicators';

const SAMPLE_POC_OBSERVATION =
  'The inverter shuts down after approximately 20 minutes. The battery indicator shows low voltage. The technician has not yet recorded the battery terminal voltage or inverter error code.';

export function HybridControlCentreView() {
  const {
    user,
    readiness,
    inferenceLogs,
    syncQueue,
    inspections,
    lastSyncedAt,
    isSyncing,
    isPreparingLocalModel,
    refreshEnvironmentReadiness,
    prepareLocalAIModel,
    runWorkbenchAI,
    triggerSyncNow,
    setOfflineOverride,
    signIn,
    notify,
  } = useFieldOps();

  const [pocInput, setPocInput] = useState(SAMPLE_POC_OBSERVATION);
  const [pocRunningMode, setPocRunningMode] = useState<ConfiguredInferenceMode | null>(null);
  const [pocResult, setPocResult] = useState<AIResultRecord | null>(null);
  const [pocFallback, setPocFallback] = useState<string | null>(null);
  const [pocError, setPocError] = useState<string | null>(null);

  const localTotal = inferenceLogs.filter(
    (l) => l.actualSource === 'ON_DEVICE' || l.actualSource === 'FORCED_ON_DEVICE'
  ).length;
  const cloudTotal = inferenceLogs.filter(
    (l) => l.actualSource === 'IN_CLOUD' || l.actualSource === 'FORCED_IN_CLOUD'
  ).length;
  const failedTotal = inferenceLogs.filter((l) => l.status === 'failed').length;
  const pendingPhotos = inspections
    .filter((i) => i.syncState !== 'synced')
    .reduce((acc, i) => acc + i.photos.length, 0);
  const failedSyncItems = syncQueue.filter((item) => Boolean(item.lastError));

  const handleRunPoc = async (mode: ConfiguredInferenceMode) => {
    setPocRunningMode(mode);
    setPocError(null);
    setPocFallback(null);
    try {
      const { result, fallbackNotice } = await runWorkbenchAI(pocInput, mode);
      setPocResult(result);
      if (fallbackNotice) setPocFallback(fallbackNotice);
      notify(
        'success',
        `Execution completed via ${result.actualSource} in ${result.durationMs} ms.`
      );
    } catch (err) {
      setPocError(err instanceof Error ? err.message : 'Inference request failed.');
    } finally {
      setPocRunningMode(null);
    }
  };

  return (
    <div className="space-y-8">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Hybrid Intelligence Control Centre
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Live verification of Firebase AI Logic hybrid inference, App Check posture, actual
            execution sources, and organisation-scoped Firestore &amp; Storage synchronisation.
          </p>
        </div>
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => refreshEnvironmentReadiness()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Re-probe Environment
          </button>
          <button
            type="button"
            disabled={isPreparingLocalModel}
            onClick={() => prepareLocalAIModel()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#0F766E] hover:bg-teal-800 disabled:opacity-50 rounded-lg whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            {isPreparingLocalModel
              ? `Preparing (${readiness.localDownloadProgress ?? 0}%)`
              : 'Prepare Local Model'}
          </button>
        </div>
      </div>

      {/* Execution Summary — Strictly Real Recorded Operations */}
      <section aria-label="Execution Summary" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">On-Device AI Requests</p>
          <p className="text-3xl font-bold font-mono tabular-nums text-[#0F766E] mt-2">
            {localTotal}
          </p>
          <p className="text-xs text-slate-500 mt-1.5">Verified Chrome local executions</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Cloud AI Requests</p>
          <p className="text-3xl font-bold font-mono tabular-nums text-[#2563EB] mt-2">
            {cloudTotal}
          </p>
          <p className="text-xs text-slate-500 mt-1.5">Verified Gemini cloud executions</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Failed AI Requests</p>
          <p
            className={`text-3xl font-bold font-mono tabular-nums mt-2 ${
              failedTotal > 0 ? 'text-red-700' : 'text-slate-900'
            }`}
          >
            {failedTotal}
          </p>
          <p className="text-xs text-slate-500 mt-1.5">Rejected or unavailable model calls</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Pending Sync Queue</p>
          <p
            className={`text-3xl font-bold font-mono tabular-nums mt-2 ${
              syncQueue.length > 0 ? 'text-amber-700' : 'text-emerald-700'
            }`}
          >
            {syncQueue.length}
          </p>
          <p className="text-xs text-slate-500 mt-1.5">
            {pendingPhotos} local photo{pendingPhotos === 1 ? '' : 's'} preserved on device
          </p>
        </div>
      </section>

      {/* Model Readiness & Offline Operations Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* Environment & Model Readiness */}
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Model &amp; Runtime Readiness
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Live browser, Chrome Prompt API, Gemini Cloud, and Firebase diagnostics
              </p>
            </div>
            <span className="text-[11px] font-mono text-slate-400 tabular-nums">
              Checked {formatShortTimestamp(readiness.lastCheckedAt)}
            </span>
          </div>

          <dl className="divide-y divide-slate-100 text-sm">
            <div className="py-3 flex items-start justify-between gap-4">
              <dt className="text-xs font-medium text-slate-500">Browser Compatibility</dt>
              <dd className="text-right">
                <span className="font-medium text-slate-900 text-xs">{readiness.browserName}</span>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {readiness.meetsChromeMinimum
                    ? 'Meets Chrome 139+ desktop requirement'
                    : 'Chrome Desktop 139+ recommended for on-device Gemini Nano'}
                </p>
              </dd>
            </div>

            <div className="py-3 flex items-start justify-between gap-4">
              <dt className="text-xs font-medium text-slate-500">Local Model Readiness</dt>
              <dd className="text-right max-w-xs">
                <span
                  className={`font-mono text-xs font-semibold ${
                    readiness.localAvailability === 'available'
                      ? 'text-[#0F766E]'
                      : readiness.localAvailability === 'downloadable'
                        ? 'text-blue-700'
                        : 'text-amber-700'
                  }`}
                >
                  {readiness.localAvailability}
                </span>
                <p className="text-[11px] text-slate-500 mt-0.5">{readiness.localDetail}</p>
                {readiness.localDownloadProgress !== null && readiness.localDownloadProgress < 100 && (
                  <div className="mt-2 w-full bg-slate-100 h-1.5 rounded-full overflow-hidden">
                    <div
                      className="bg-[#0F766E] h-full transition-all"
                      style={{ width: `${readiness.localDownloadProgress}%` }}
                    />
                  </div>
                )}
              </dd>
            </div>

            <div className="py-3 flex items-start justify-between gap-4">
              <dt className="text-xs font-medium text-slate-500">Cloud Gemini Backend</dt>
              <dd className="text-right max-w-xs">
                <span
                  className={`font-mono text-xs font-semibold ${
                    readiness.cloudApiReachable && readiness.effectiveOnline
                      ? 'text-emerald-700'
                      : 'text-amber-700'
                  }`}
                >
                  {readiness.cloudApiReachable && readiness.effectiveOnline
                    ? readiness.cloudModelName
                    : 'Offline / Unavailable'}
                </span>
                <p className="text-[11px] text-slate-500 mt-0.5">{readiness.cloudDetail}</p>
              </dd>
            </div>

            <div className="py-3 flex items-start justify-between gap-4">
              <dt className="text-xs font-medium text-slate-500">Firebase AI Logic SDK</dt>
              <dd className="text-right max-w-xs">
                <span
                  className={`font-mono text-xs font-semibold ${
                    readiness.firebaseAiLogicReady ? 'text-[#0F766E]' : 'text-amber-700'
                  }`}
                >
                  {readiness.firebaseAiLogicReady ? 'Initialized (GoogleAIBackend)' : 'Unavailable'}
                </span>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {readiness.firebaseAiLogicDetail}
                </p>
              </dd>
            </div>

            <div className="py-3 flex items-start justify-between gap-4">
              <dt className="text-xs font-medium text-slate-500">Firebase App Check</dt>
              <dd className="text-right max-w-xs">
                <span
                  className={`font-mono text-xs font-semibold ${
                    readiness.appCheckStatus === 'active' && readiness.appCheckEnforced
                      ? 'text-emerald-700'
                      : readiness.appCheckStatus === 'active' || readiness.appCheckStatus === 'debug'
                        ? 'text-blue-700'
                        : 'text-amber-700'
                  }`}
                >
                  {readiness.appCheckStatus === 'active'
                    ? readiness.appCheckEnforced
                      ? 'Active · Server-Enforced'
                      : 'Client Active (Server Not Enforced)'
                    : readiness.appCheckStatus === 'debug'
                      ? readiness.appCheckEnforced
                        ? 'Debug · Server-Enforced'
                        : 'Debug Only (Server Not Enforced)'
                      : readiness.appCheckStatus}
                </span>
                <p className="text-[11px] text-slate-500 mt-0.5">{readiness.appCheckDetail}</p>
                {(readiness.appCheckStatus === 'unconfigured' ||
                  readiness.appCheckStatus === 'error') && (
                  <p className="mt-1.5 text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded px-2 py-1 text-left">
                    <strong>Production Setup Required:</strong> Configure{' '}
                    <span className="font-mono">VITE_RECAPTCHA_ENTERPRISE_SITE_KEY</span> before
                    production deployment — <span className="font-mono">server.ts</span> enforces
                    App Check by default when <span className="font-mono">NODE_ENV=production</span>.
                  </p>
                )}
              </dd>
            </div>

            <div className="py-3 flex items-start justify-between gap-4">
              <dt className="text-xs font-medium text-slate-500">Firebase Firestore &amp; Storage</dt>
              <dd className="text-right">
                <span
                  className={`font-mono text-xs font-semibold ${
                    readiness.firebaseConnected ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {readiness.firebaseConnected ? 'Connected' : 'Disconnected'}
                </span>
                <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                  Project: {readiness.firebaseProjectId} · Org: {user.orgId}
                </p>
                {readiness.storageBucket && (
                  <p className="text-[11px] font-mono text-slate-400">
                    Storage: {readiness.storageBucket}
                  </p>
                )}
              </dd>
            </div>
          </dl>
        </section>

        {/* Offline Operations & Synchronisation Queue */}
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Offline Persistence &amp; Sync Queue
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                IndexedDB queue with duplicate-safe deterministic Firestore IDs
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOfflineOverride(!readiness.offlineOverride)}
              className="text-xs font-medium text-[#2563EB] hover:text-[#1D4ED8] whitespace-nowrap"
            >
              {readiness.offlineOverride ? 'Exit Offline Test' : 'Simulate Offline'}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="bg-slate-50 rounded-lg p-3">
              <span className="text-slate-500">Network State</span>
              <p
                className={`font-semibold mt-1 ${
                  readiness.effectiveOnline ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                {readiness.effectiveOnline
                  ? 'Online'
                  : readiness.offlineOverride
                    ? 'Offline (Simulated)'
                    : 'Offline (Browser)'}
              </p>
            </div>
            <div className="bg-slate-50 rounded-lg p-3">
              <span className="text-slate-500">Last Successful Sync</span>
              <p className="font-mono text-slate-900 mt-1 tabular-nums">
                {lastSyncedAt ? formatShortTimestamp(lastSyncedAt) : 'Not synced yet'}
              </p>
            </div>
          </div>

          {syncQueue.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-500">
              <ShieldCheck className="w-5 h-5 text-emerald-600 mx-auto mb-1.5" />
              All local records are synchronised. Zero pending writes.
            </div>
          ) : (
            <div className="space-y-2 max-h-52 overflow-y-auto">
              {syncQueue.map((item) => (
                <div
                  key={item.id}
                  className="p-3 border border-slate-200 rounded-lg flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-mono font-semibold text-slate-900">
                      {item.reference}
                      <span className="font-sans font-normal text-slate-500 ml-2">
                        ({item.entityType.replace('_', ' ')})
                      </span>
                    </p>
                    {item.lastError ? (
                      <p className="text-red-700 mt-0.5 truncate">
                        Sync retry needed: {item.lastError} — local record preserved
                      </p>
                    ) : (
                      <p className="text-slate-500 mt-0.5">
                        Queued {formatShortTimestamp(item.queuedAt)}
                      </p>
                    )}
                  </div>
                  <Database className="w-4 h-4 text-slate-400 shrink-0" />
                </div>
              ))}
            </div>
          )}

          <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100">
            <span className="text-xs text-slate-500">
              {failedSyncItems.length > 0
                ? `${failedSyncItems.length} failed sync item(s) preserved locally.`
                : 'Local records are never deleted when sync fails.'}
            </span>
            {user.isAuthenticated ? (
              <button
                type="button"
                disabled={isSyncing || !readiness.effectiveOnline || syncQueue.length === 0}
                onClick={() => triggerSyncNow()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 rounded-lg whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                {isSyncing ? 'Synchronising...' : 'Synchronise Queue'}
              </button>
            ) : (
              <button
                type="button"
                onClick={signIn}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg whitespace-nowrap"
              >
                Sign In with Google to Sync
              </button>
            )}
          </div>
        </section>
      </div>

      {/* Live Hybrid Inference Workbench (Direct 3-Path Verification) */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="border-b border-slate-100 pb-3">
          <h2 className="text-base font-semibold text-slate-900">
            Live Hybrid Inference Verification Workbench
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Independently test Strict On-Device, Hybrid (Prefer Local), and Strict Cloud execution
            paths and verify the returned execution source.
          </p>
        </div>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700">Field Inspection Observation</span>
          <textarea
            rows={3}
            value={pocInput}
            onChange={(e) => setPocInput(e.target.value)}
            className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg text-slate-900"
          />
        </label>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={pocRunningMode !== null}
            onClick={() => handleRunPoc('ONLY_ON_DEVICE')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0F766E] hover:bg-teal-800 disabled:opacity-50 rounded-lg whitespace-nowrap"
          >
            {pocRunningMode === 'ONLY_ON_DEVICE' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Cpu className="w-3.5 h-3.5" />
            )}
            Run Local Only
          </button>

          <button
            type="button"
            disabled={pocRunningMode !== null}
            onClick={() => handleRunPoc('PREFER_ON_DEVICE')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 rounded-lg whitespace-nowrap"
          >
            {pocRunningMode === 'PREFER_ON_DEVICE' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            Run Hybrid (Prefer Local)
          </button>

          <button
            type="button"
            disabled={pocRunningMode !== null}
            onClick={() => handleRunPoc('ONLY_IN_CLOUD')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-lg whitespace-nowrap"
          >
            {pocRunningMode === 'ONLY_IN_CLOUD' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Cloud className="w-3.5 h-3.5 text-[#2563EB]" />
            )}
            Run Cloud Only
          </button>
        </div>

        {pocFallback && (
          <div className="bg-blue-50 border border-blue-200 rounded-lg px-4 py-2.5 text-xs text-blue-900">
            {pocFallback}
          </div>
        )}

        {pocError && (
          <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-xs text-red-800 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Execution Error (Recorded in Audit Log)</p>
              <p className="mt-0.5">{pocError}</p>
            </div>
          </div>
        )}

        {pocResult && (
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200">
              <div className="flex items-center gap-2 text-xs">
                <InferenceSourceLabel source={pocResult.actualSource} engine={pocResult.engine} />
                <span className="text-slate-300">·</span>
                <span className="font-mono tabular-nums text-slate-600">
                  {pocResult.durationMs} ms
                </span>
                <span className="text-slate-300">·</span>
                <span className="text-slate-600">{pocResult.modelLabel}</span>
              </div>
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                {formatShortTimestamp(pocResult.timestamp)}
              </span>
            </div>
            <p className="text-sm text-slate-900 leading-relaxed">{pocResult.output.summary}</p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs pt-1">
              <div>
                <p className="font-semibold text-slate-700">Missing Data to Collect</p>
                <ul className="mt-1 list-disc pl-4 space-y-1 text-slate-600">
                  {pocResult.output.missingInformation.map((m, idx) => (
                    <li key={idx}>{m}</li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="font-semibold text-slate-700">Preliminary Checklist</p>
                <ol className="mt-1 list-decimal pl-4 space-y-1 text-slate-600">
                  {pocResult.output.inspectionChecklist.map((s, idx) => (
                    <li key={idx}>{s}</li>
                  ))}
                </ol>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Inference Activity Audit Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Recorded Inference Activity Log
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Real execution history persisted locally and synced to Firestore audit logs
            </p>
          </div>
          <span className="font-mono text-xs text-slate-500 tabular-nums">
            {inferenceLogs.length} event{inferenceLogs.length === 1 ? '' : 's'}
          </span>
        </div>

        {inferenceLogs.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            <WifiOff className="w-5 h-5 text-slate-400 mx-auto mb-2" />
            No inference events recorded yet. Run a test in the Workbench above or open any
            inspection to generate real telemetry.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-6">Time</th>
                  <th className="py-3 px-4">Reference</th>
                  <th className="py-3 px-4">Operation</th>
                  <th className="py-3 px-4">Configured Mode</th>
                  <th className="py-3 px-4">Actual Source</th>
                  <th className="py-3 px-4">Fallback / Execution Note</th>
                  <th className="py-3 px-4 text-right">Duration</th>
                  <th className="py-3 px-6 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {inferenceLogs.map((log) => {
                  const fallbackHappened =
                    log.fallbackOccurred ??
                    (log.configuredMode === 'PREFER_ON_DEVICE' &&
                      (log.actualSource === 'IN_CLOUD' || log.actualSource === 'FORCED_IN_CLOUD'));
                  return (
                    <tr key={log.id} className="hover:bg-slate-50/70 align-top">
                      <td className="py-3 px-6 font-mono text-slate-500 whitespace-nowrap tabular-nums">
                        {formatShortTimestamp(log.timestamp)}
                      </td>
                      <td className="py-3 px-4 font-mono font-semibold text-slate-800 whitespace-nowrap">
                        {log.inspectionReference}
                      </td>
                      <td className="py-3 px-4 text-slate-900 font-medium">
                        {log.taskLabel}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-600 whitespace-nowrap">
                        {log.configuredMode}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <InferenceSourceLabel source={log.actualSource} engine={log.engine} />
                        <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                          {log.engine || 'FIREBASE_AI_LOGIC'}
                        </div>
                      </td>
                      <td className="py-3 px-4 max-w-xs">
                        {log.status === 'failed' ? (
                          <span className="text-red-700 leading-snug block">
                            No fallback: {log.errorMessage || log.fallbackReason || 'Request rejected'}
                          </span>
                        ) : fallbackHappened ? (
                          <div>
                            <span className="font-semibold text-amber-800">Fallback occurred</span>
                            <p className="text-[11px] text-slate-600 mt-0.5 leading-snug">
                              {log.fallbackReason ||
                                'Local model unavailable; routed to Cloud Gemini.'}
                            </p>
                          </div>
                        ) : (
                          <span className="text-slate-500">
                            {log.actualSource === 'ON_DEVICE' ||
                            log.actualSource === 'FORCED_ON_DEVICE'
                              ? 'Direct on-device execution'
                              : 'Direct cloud execution'}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-700 text-right whitespace-nowrap tabular-nums">
                        {log.durationMs} ms
                      </td>
                      <td className="py-3 px-6 text-right whitespace-nowrap">
                        <span
                          className={`font-medium ${
                            log.status === 'completed' ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {log.status === 'completed' ? 'Completed' : 'Failed'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
