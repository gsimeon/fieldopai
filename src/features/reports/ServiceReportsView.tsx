import { useState } from 'react';
import { Download, Printer, ShieldAlert } from 'lucide-react';
import { useFieldOps } from '../../context/FieldOpsContext';
import {
  formatShortTimestamp,
  InferenceSourceLabel,
  InspectionStatusLabel,
} from '../../components/common/StatusIndicators';

interface ServiceReportsViewProps {
  initialInspectionId?: string | null;
}

export function ServiceReportsView({ initialInspectionId }: ServiceReportsViewProps) {
  const { user, inspections, workOrders } = useFieldOps();
  const [selectedId, setSelectedId] = useState<string>(
    initialInspectionId || inspections[0]?.id || ''
  );

  const inspection =
    inspections.find((i) => i.id === selectedId) || inspections[0] || null;
  const linkedWorkOrders = inspection
    ? workOrders.filter((w) => w.inspectionId === inspection.id)
    : [];

  const handlePrintPdf = () => {
    window.print();
  };

  const handleExportJson = () => {
    if (!inspection) return;
    const bundle = {
      exportedAt: new Date().toISOString(),
      organisation: user.orgName,
      inspection: {
        ...inspection,
        photos: inspection.photos.map((p) => ({
          id: p.id,
          caption: p.caption,
          capturedAt: p.capturedAt,
        })),
      },
      linkedWorkOrders,
      disclaimer:
        'AI-generated recommendations are preliminary guidance and not certified engineering conclusions.',
    };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${inspection.reference}-service-report.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="no-print flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Service Reports</h1>
          <p className="text-sm text-slate-600 mt-1">
            Export formal inspection and maintenance documentation distinguishing human observations
            from hybrid AI recommendations.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <select
            value={inspection?.id || ''}
            onChange={(e) => setSelectedId(e.target.value)}
            aria-label="Select inspection for report"
            className="px-3 py-2 text-xs font-medium border border-slate-200 rounded-lg bg-white text-slate-900"
          >
            {inspections.map((ins) => (
              <option key={ins.id} value={ins.id}>
                {ins.reference} — {ins.customerName}
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={!inspection}
            onClick={handleExportJson}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg whitespace-nowrap disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            Export JSON
          </button>

          <button
            type="button"
            disabled={!inspection}
            onClick={handlePrintPdf}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg whitespace-nowrap disabled:opacity-50"
          >
            <Printer className="w-3.5 h-3.5" />
            Print / Export PDF
          </button>
        </div>
      </div>

      {!inspection ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
          Create an inspection to preview and export a formal maintenance service report.
        </div>
      ) : (
        <article className="print-only-report bg-white border border-slate-200 rounded-xl p-6 sm:p-8 lg:p-10 max-w-4xl mx-auto space-y-8 print:border-0 print:p-0 print:max-w-none">
          {inspection.isDemoData && (
            <div className="bg-amber-50 border-2 border-amber-400 rounded-lg px-4 py-3 text-xs text-amber-950 font-medium">
              <strong className="uppercase tracking-wide">DEMO DATA — NOT FOR CUSTOMER EVIDENCE:</strong>{' '}
              This report contains sample demonstration scenario data and must not be exported or issued as verified field documentation.
            </div>
          )}
          {/* Report Letterhead */}
          <header className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-slate-200 pb-6">
            <div>
              <p className="text-xs font-semibold text-[#2563EB]">FIELDOPS AI ENGINEERING REPORT</p>
              <h2 className="text-2xl font-bold text-slate-900 mt-1">
                Solar Field Inspection &amp; Maintenance Report
              </h2>
              <p className="text-sm text-slate-600 mt-1">{inspection.orgName || user.orgName}</p>
            </div>
            <div className="sm:text-right text-xs space-y-1">
              <p className="font-mono text-sm font-bold text-slate-900">{inspection.reference}</p>
              <p className="text-slate-500 font-mono tabular-nums">
                Date: {inspection.inspectionDate}
              </p>
              <div className="sm:flex sm:justify-end">
                <InspectionStatusLabel status={inspection.status} />
              </div>
            </div>
          </header>

          {/* Customer, Site & Equipment Table */}
          <section className="grid grid-cols-1 md:grid-cols-2 gap-6 text-sm">
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-500 border-b border-slate-100 pb-1.5">
                Customer &amp; Site Details
              </h3>
              <p className="font-semibold text-slate-900 break-words">{inspection.customerName}</p>
              <p className="text-slate-700 break-words">{inspection.siteName}</p>
              <p className="text-xs text-slate-500 break-words">{inspection.siteLocation || 'Not specified'}</p>
              <p className="text-xs text-slate-600 pt-1">
                Assigned Technician: <strong>{inspection.assignedTechnician}</strong>
              </p>
            </div>

            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-500 border-b border-slate-100 pb-1.5">
                Equipment Identification
              </h3>
              <p className="font-semibold text-slate-900">
                {inspection.equipmentCategory} — {inspection.manufacturer} {inspection.model}
              </p>
              <p className="text-xs font-mono text-slate-600">
                Serial Number: {inspection.serialNumber || 'Not recorded'}
              </p>
              <p className="text-xs font-mono text-slate-600">
                Installation Date: {inspection.installationDate || 'Unknown'}
              </p>
              <p className="text-xs font-mono text-red-700">
                Error Codes: {inspection.errorCodes || 'None logged'}
              </p>
            </div>
          </section>

          {/* Primary Human Observations */}
          <section className="space-y-4 border-t border-slate-200 pt-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900">
                1. Technician Field Observations (Primary Human Record)
              </h3>
              <span className="font-mono text-[11px] text-slate-600">
                Author: {inspection.assignedTechnician}
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 text-sm">
              <div>
                <p className="text-xs font-semibold text-slate-500">Reported Problem</p>
                <p className="text-slate-800 mt-1 leading-relaxed">
                  {inspection.problemDescription}
                </p>
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-500">Observed Symptoms</p>
                <p className="text-slate-800 mt-1 leading-relaxed">
                  {inspection.observedSymptoms || 'Not recorded.'}
                </p>
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-500">Recorded Measurements</p>
                {inspection.structuredMeasurements && inspection.structuredMeasurements.length > 0 && (
                  <div className="mt-1.5 mb-2 border border-slate-200 rounded-lg overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-medium text-slate-500">
                          <th className="py-1.5 px-2.5">Reading</th>
                          <th className="py-1.5 px-2.5">Value</th>
                          <th className="py-1.5 px-2.5">Point / Condition</th>
                          <th className="py-1.5 px-2.5">Captured</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {inspection.structuredMeasurements.map((m, idx) => (
                          <tr key={`${m.label}_${idx}`}>
                            <td className="py-1.5 px-2.5 font-medium text-slate-800">{m.label}</td>
                            <td className="py-1.5 px-2.5 font-mono font-semibold text-slate-900 whitespace-nowrap">
                              {m.value} {m.unit}
                            </td>
                            <td className="py-1.5 px-2.5 text-slate-600">
                              {[m.point, m.condition].filter(Boolean).join(' · ') || '—'}
                            </td>
                            <td className="py-1.5 px-2.5 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                              {m.capturedAt ? formatShortTimestamp(m.capturedAt) : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <p className="font-mono text-xs text-slate-800 bg-slate-50 border border-slate-200 rounded-lg p-3 mt-1">
                  {inspection.measurements || 'No measurements logged.'}
                </p>
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-500">Work Already Performed</p>
                <p className="text-slate-800 mt-1 leading-relaxed">
                  {inspection.actionsPerformed || 'None recorded.'}
                </p>
              </div>
            </div>
          </section>

          {/* Photographic Evidence */}
          {inspection.photos.length > 0 && (
            <section className="space-y-3 border-t border-slate-200 pt-6">
              <h3 className="text-sm font-bold text-slate-900">2. Photographic Evidence</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {inspection.photos.map((photo) => {
                  const imgSrc = photo.dataUrl || photo.downloadUrl || '';
                  return (
                    <figure
                      key={photo.id}
                      className="print-avoid-break border border-slate-200 rounded-lg overflow-hidden"
                    >
                      {imgSrc ? (
                        <img
                          src={imgSrc}
                          alt={photo.caption || 'Inspection evidence'}
                          referrerPolicy="no-referrer"
                          className="w-full aspect-[4/3] object-cover"
                        />
                      ) : (
                        <div className="w-full aspect-[4/3] bg-slate-100 flex items-center justify-center text-xs text-slate-400">
                          Photograph preview unavailable
                        </div>
                      )}
                      <figcaption className="p-2.5 text-xs text-slate-600 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-2">
                        <span>{photo.caption || 'Field photograph'}</span>
                        <span className="font-mono text-[10px] text-slate-500 shrink-0">
                          {formatShortTimestamp(photo.capturedAt)}
                        </span>
                      </figcaption>
                    </figure>
                  );
                })}
              </div>
            </section>
          )}

          {/* AI-Generated Recommendations with Explicit Provenance & Disclaimer */}
          <section className="space-y-4 border-t-2 border-slate-300 pt-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  3. AI-Generated Recommendations (Preliminary Guidance — Separate From Technician Record)
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Automated decision-support output requiring physical verification by a qualified technician
                </p>
              </div>
              <InferenceSourceLabel source={inspection.lastInferenceSource} />
            </div>

            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3.5 flex items-start gap-2.5 text-xs text-amber-900">
              <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>
                <strong>Engineering Disclaimer:</strong> AI-generated suggestions listed below are
                preliminary decision-support outputs, not certified electrical engineering
                conclusions or safety sign-offs. All electrical isolation and corrective actions
                must be verified by a qualified technician.
              </span>
            </div>

            {inspection.aiResults.length === 0 ? (
              <p className="text-xs text-slate-500">
                No AI recommendations have been attached to this inspection yet. Open Inspection
                Details to execute on-device or cloud AI analysis.
              </p>
            ) : (
              <div className="space-y-4">
                {inspection.aiResults.slice(0, 2).map((res) => (
                  <div
                    key={res.id}
                    className="print-avoid-break border border-slate-200 rounded-lg p-4 space-y-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
                      <span className="font-semibold text-slate-900">{res.taskLabel}</span>
                      <div className="flex items-center gap-2 text-slate-500">
                        <InferenceSourceLabel source={res.actualSource} engine={res.engine} />
                        <span>·</span>
                        <span className="font-mono tabular-nums">
                          {formatShortTimestamp(res.timestamp)}
                        </span>
                      </div>
                    </div>
                    <p className="text-sm text-slate-800 leading-relaxed">{res.output.summary}</p>
                    {res.output.inspectionChecklist.length > 0 && (
                      <div>
                        <p className="font-semibold text-slate-700">Recommended Checklist</p>
                        <ol className="mt-1 list-decimal pl-4 space-y-1 text-slate-700">
                          {res.output.inspectionChecklist.map((step, idx) => (
                            <li key={idx}>{step}</li>
                          ))}
                        </ol>
                      </div>
                    )}
                    <p className="text-slate-600">
                      <strong>Escalation Guidance:</strong> {res.output.escalationRecommendation}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Linked Work Orders & Corrective Actions */}
          {linkedWorkOrders.length > 0 && (
            <section className="space-y-3 border-t border-slate-200 pt-6">
              <h3 className="text-sm font-bold text-slate-900">
                4. Corrective Actions, Parts &amp; Associated Work Orders
              </h3>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                {linkedWorkOrders.map((wo) => (
                  <div key={wo.id} className="p-4 text-xs space-y-2">
                    <div className="flex flex-wrap justify-between gap-2">
                      <div>
                        <span className="font-mono font-semibold text-slate-900">{wo.reference}</span>
                        <span className="mx-2 text-slate-300">·</span>
                        <span className="text-slate-800 font-medium">{wo.reportedFault}</span>
                      </div>
                      <span className="font-semibold text-slate-800 whitespace-nowrap">
                        {wo.priority} · {wo.status}
                      </span>
                    </div>
                    {wo.recommendedSteps && (
                      <p className="text-slate-700 whitespace-pre-line leading-relaxed">
                        <strong className="text-slate-900">Corrective Steps:</strong>{' '}
                        {wo.recommendedSteps}
                      </p>
                    )}
                    {wo.requiredParts && (
                      <p className="text-slate-700">
                        <strong className="text-slate-900">Replacement Parts &amp; Tools:</strong>{' '}
                        {wo.requiredParts}
                      </p>
                    )}
                    {wo.supervisorNote && (
                      <p className="text-slate-600 italic">
                        Supervisor Note: “{wo.supervisorNote}”
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Declarations & Sign-Off */}
          <section className="grid grid-cols-1 md:grid-cols-2 gap-6 border-t border-slate-200 pt-6 text-xs">
            <div className="space-y-2">
              <p className="font-semibold text-slate-900">Technician Declaration</p>
              <p className="text-slate-600 leading-relaxed">
                I confirm the field observations and measurements above reflect actual site
                conditions observed on {inspection.inspectionDate}.
              </p>
              <p className="pt-3 font-medium text-slate-900 border-b border-slate-300 pb-1">
                {inspection.assignedTechnician}
              </p>
            </div>
            <div className="space-y-2">
              <p className="font-semibold text-slate-900">Supervisor Review &amp; Approval</p>
              <p className="text-slate-600 leading-relaxed">
                Status: <strong>{inspection.status.replace('_', ' ')}</strong>
                {inspection.approvedAt
                  ? ` · Approved ${formatShortTimestamp(inspection.approvedAt)}`
                  : ''}
                {linkedWorkOrders[0]?.reviewedBy
                  ? ` · Reviewed by ${linkedWorkOrders[0].reviewedBy}`
                  : inspection.approvedByUid
                    ? ` · Approver UID: ${inspection.approvedByUid}`
                    : ' · Awaiting final engineering supervisor review'}
              </p>
              {inspection.reviewNote && (
                <p className="text-slate-700 italic">“{inspection.reviewNote}”</p>
              )}
              <p className="pt-3 font-medium text-slate-900 border-b border-slate-300 pb-1">
                {linkedWorkOrders[0]?.reviewedBy ||
                  inspection.approvedByUid ||
                  'Supervisor Signature'}
              </p>
            </div>
          </section>
        </article>
      )}
    </div>
  );
}
