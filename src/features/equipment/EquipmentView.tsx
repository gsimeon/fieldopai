import { useMemo, useState } from 'react';
import { Activity, AlertCircle, Camera, ClipboardList, Plus, Search, Wrench, X } from 'lucide-react';
import { useFieldOps } from '../../context/FieldOpsContext';
import type {
  EquipmentCategory,
  EquipmentRecord,
  InspectionRecord,
  WorkOrderRecord,
} from '../../types/fieldops';
import {
  formatShortTimestamp,
  InspectionStatusLabel,
  PriorityLabel,
  SyncStateLabel,
} from '../../components/common/StatusIndicators';

const CATEGORIES: EquipmentCategory[] = [
  'Inverter',
  'Battery Bank',
  'PV Array',
  'Charge Controller',
  'Distribution Board',
  'Other',
];

function findLinkedInspections(
  asset: EquipmentRecord,
  inspections: InspectionRecord[]
): InspectionRecord[] {
  const sn = asset.serialNumber.trim().toLowerCase();
  const model = asset.model.trim().toLowerCase();
  const site = asset.siteName.trim().toLowerCase();

  return inspections
    .filter((i) => {
      if (sn && i.serialNumber.trim().toLowerCase() === sn) return true;
      const sameSite = site && i.siteName.trim().toLowerCase() === site;
      if (!sameSite) return false;
      if (model && i.model.trim().toLowerCase() === model) return true;
      return i.equipmentCategory === asset.category;
    })
    .sort((a, b) => (b.inspectionDate || b.createdAt).localeCompare(a.inspectionDate || a.createdAt));
}

function findLinkedWorkOrders(
  asset: EquipmentRecord,
  linkedInspections: InspectionRecord[],
  workOrders: WorkOrderRecord[]
): WorkOrderRecord[] {
  const inspectionIds = new Set(linkedInspections.map((i) => i.id));
  const sn = asset.serialNumber.trim().toLowerCase();
  const model = asset.model.trim().toLowerCase();

  return workOrders
    .filter((wo) => {
      if (inspectionIds.has(wo.inspectionId)) return true;
      const summary = wo.equipmentSummary.toLowerCase();
      if (sn && summary.includes(sn)) return true;
      if (model && summary.includes(model)) return true;
      return false;
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function EquipmentView() {
  const { user, equipment, inspections, workOrders, addEquipment, notify } = useFieldOps();
  const [search, setSearch] = useState('');
  const [selectedEquipmentId, setSelectedEquipmentId] = useState<string | null>(null);
  const [showModal, setShowModal] = useState(false);

  const [category, setCategory] = useState<EquipmentCategory>('Inverter');
  const [manufacturer, setManufacturer] = useState('');
  const [model, setModel] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [siteName, setSiteName] = useState('');
  const [siteLocation, setSiteLocation] = useState('');
  const [installationDate, setInstallationDate] = useState('');
  const [status, setStatus] = useState<EquipmentRecord['status']>('Operational');

  const filtered = equipment.filter((item) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      item.model.toLowerCase().includes(q) ||
      item.manufacturer.toLowerCase().includes(q) ||
      item.serialNumber.toLowerCase().includes(q) ||
      item.siteName.toLowerCase().includes(q) ||
      item.customerName.toLowerCase().includes(q)
    );
  });

  const selectedAsset = useMemo(() => {
    if (filtered.length === 0) return null;
    if (selectedEquipmentId) {
      return filtered.find((e) => e.id === selectedEquipmentId) ?? filtered[0];
    }
    return filtered[0];
  }, [filtered, selectedEquipmentId]);

  const assetHistory = useMemo(() => {
    if (!selectedAsset) return null;
    const linkedInspections = findLinkedInspections(selectedAsset, inspections);
    const linkedWorkOrders = findLinkedWorkOrders(selectedAsset, linkedInspections, workOrders);

    const faultCodes = new Map<string, number>();
    const historicalMeasurements: Array<{
      date: string;
      reference: string;
      label: string;
      value: string;
      unit: string;
      point: string;
      condition: string;
      capturedAt?: string;
    }> = [];
    const visitPhotos: Array<{
      id: string;
      src: string;
      caption: string;
      reference: string;
      date: string;
    }> = [];

    for (const ins of linkedInspections) {
      const code = ins.errorCodes.trim();
      if (code) {
        faultCodes.set(code, (faultCodes.get(code) || 0) + 1);
      }
      for (const m of ins.structuredMeasurements ?? []) {
        historicalMeasurements.push({
          date: ins.inspectionDate || ins.createdAt.slice(0, 10),
          reference: ins.reference,
          label: m.label,
          value: m.value,
          unit: m.unit,
          point: m.point || '',
          condition: m.condition || '',
          capturedAt: m.capturedAt,
        });
      }
      for (const p of ins.photos ?? []) {
        const src = p.dataUrl || p.downloadUrl || '';
        if (!src) continue;
        visitPhotos.push({
          id: `${ins.id}_${p.id}`,
          src,
          caption: p.caption || 'Field photograph',
          reference: ins.reference,
          date: ins.inspectionDate || ins.createdAt.slice(0, 10),
        });
      }
    }

    const partsList = Array.from(
      new Set(
        linkedWorkOrders
          .flatMap((wo) => wo.requiredParts.split(','))
          .map((p) => p.trim())
          .filter(Boolean)
      )
    );

    const openRecommendations = linkedWorkOrders.filter(
      (wo) => wo.status !== 'Resolved' && wo.status !== 'Closed'
    );
    const lastMaintenanceDate =
      linkedInspections[0]?.inspectionDate ||
      linkedWorkOrders[0]?.updatedAt?.slice(0, 10) ||
      null;

    return {
      linkedInspections,
      linkedWorkOrders,
      faultCodes: Array.from(faultCodes.entries()),
      historicalMeasurements,
      visitPhotos,
      partsList,
      openRecommendations,
      lastMaintenanceDate,
    };
  }, [inspections, selectedAsset, workOrders]);

  const handleAdd = async () => {
    if (!manufacturer.trim() || !model.trim() || !siteName.trim()) {
      notify('error', 'Manufacturer, model, and site name are required.');
      return;
    }
    const created = await addEquipment({
      orgName: user.orgName,
      category,
      manufacturer: manufacturer.trim(),
      model: model.trim(),
      serialNumber: serialNumber.trim(),
      customerName: customerName.trim() || 'Client Site',
      siteName: siteName.trim(),
      siteLocation: siteLocation.trim(),
      installationDate,
      status,
    });
    setSelectedEquipmentId(created.id);
    setShowModal(false);
    setManufacturer('');
    setModel('');
    setSerialNumber('');
    setCustomerName('');
    setSiteName('');
    setSiteLocation('');
    notify('success', 'Solar asset added to equipment register.');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Equipment Register</h1>
          <p className="text-sm text-slate-600 mt-1">
            Installed solar inverters, battery banks, PV arrays, and linked maintenance history.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowModal(true)}
          className="inline-flex items-center gap-2 px-4 py-2 min-h-[44px] text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          Register Equipment
        </button>
      </div>

      <div className="relative w-full md:w-80">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter by serial, model, site..."
          className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-lg"
        />
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-6">Asset &amp; Serial</th>
                <th className="py-3 px-4">Category</th>
                <th className="py-3 px-4">Site &amp; Customer</th>
                <th className="py-3 px-4">Installed</th>
                <th className="py-3 px-4">Inspections</th>
                <th className="py-3 px-4">Condition</th>
                <th className="py-3 px-6 text-right">Sync</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filtered.map((item) => {
                const linkedCount = findLinkedInspections(item, inspections).length;
                const isSelected = selectedAsset?.id === item.id;
                const statusColor =
                  item.status === 'Operational'
                    ? 'text-emerald-700'
                    : item.status === 'Fault Reported'
                      ? 'text-red-700 font-semibold'
                      : 'text-amber-700';
                return (
                  <tr
                    key={item.id}
                    onClick={() => setSelectedEquipmentId(item.id)}
                    className={`cursor-pointer transition-colors ${
                      isSelected ? 'bg-blue-50/60' : 'hover:bg-slate-50/70'
                    }`}
                  >
                    <td className="py-3.5 px-6">
                      <p className="font-medium text-slate-900">
                        {item.manufacturer} {item.model}
                      </p>
                      <p className="font-mono text-xs text-slate-500 mt-0.5">
                        S/N: {item.serialNumber || 'Not logged'}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-700 whitespace-nowrap">
                      {item.category}
                    </td>
                    <td className="py-3.5 px-4">
                      <p className="text-slate-900 text-sm">{item.customerName}</p>
                      <p className="text-xs text-slate-500">
                        {item.siteName}
                        {item.siteLocation ? ` · ${item.siteLocation}` : ''}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {item.installationDate || '—'}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-700 tabular-nums">
                      {linkedCount}
                    </td>
                    <td className="py-3.5 px-4 text-xs whitespace-nowrap">
                      <span className={statusColor}>{item.status}</span>
                    </td>
                    <td className="py-3.5 px-6 text-right">
                      <span className="inline-flex justify-end">
                        <SyncStateLabel state={item.syncState} />
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Equipment Service History Panel */}
      {selectedAsset && assetHistory && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Equipment Service History — {selectedAsset.manufacturer} {selectedAsset.model}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {selectedAsset.customerName} · {selectedAsset.siteName} · S/N:{' '}
                <span className="font-mono">{selectedAsset.serialNumber || 'Not logged'}</span>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-4 text-xs font-mono text-slate-600">
              <span>
                Last Service:{' '}
                <strong className="text-slate-900">{assetHistory.lastMaintenanceDate || 'None'}</strong>
              </span>
              <span>
                Inspections: <strong className="text-slate-900">{assetHistory.linkedInspections.length}</strong>
              </span>
              <span>
                Work Orders: <strong className="text-slate-900">{assetHistory.linkedWorkOrders.length}</strong>
              </span>
              <span>
                Photos: <strong className="text-slate-900">{assetHistory.visitPhotos.length}</strong>
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Chronological Inspection & Fault Recurrence Timeline */}
            <div className="lg:col-span-7 space-y-4">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
                <ClipboardList className="w-3.5 h-3.5 text-[#2563EB]" />
                Linked Inspections &amp; Fault Recurrence
              </div>

              {assetHistory.faultCodes.length > 0 && (
                <div className="bg-amber-50/70 border border-amber-200 rounded-lg p-3 text-xs text-amber-950 space-y-1.5">
                  <div className="font-semibold flex items-center gap-1.5 text-amber-900">
                    <AlertCircle className="w-3.5 h-3.5" />
                    Recorded &amp; Recurring Fault Codes
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px]">
                    {assetHistory.faultCodes.map(([code, count]) => (
                      <span
                        key={code}
                        className={count >= 2 ? 'text-red-800 font-semibold' : 'text-amber-950'}
                      >
                        {code} ({count}×{count >= 2 ? ' — Recurring' : ''})
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {assetHistory.linkedInspections.length === 0 ? (
                <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-4">
                  No inspections linked to this solar asset yet.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                  {assetHistory.linkedInspections.map((ins) => (
                    <div key={ins.id} className="p-3.5 bg-white space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold text-slate-900">
                            {ins.reference}
                          </span>
                          <span className="text-slate-300">·</span>
                          <span className="font-mono text-slate-500">{ins.inspectionDate}</span>
                          <span className="text-slate-300">·</span>
                          <span className="text-slate-600">{ins.assignedTechnician}</span>
                        </div>
                        <InspectionStatusLabel status={ins.status} />
                      </div>
                      <p className="text-xs text-slate-800 leading-relaxed">
                        {ins.problemDescription}
                      </p>
                      {ins.errorCodes && (
                        <p className="text-[11px] font-mono text-red-700">
                          Error Codes: {ins.errorCodes}
                        </p>
                      )}
                      {ins.measurements && (
                        <p className="text-[11px] font-mono text-slate-600">
                          Measurements: {ins.measurements}
                        </p>
                      )}
                      {ins.actionsPerformed && (
                        <p className="text-[11px] text-slate-700">
                          <strong className="text-slate-800">Actions Performed:</strong>{' '}
                          {ins.actionsPerformed}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Historical Electrical Measurements */}
              {assetHistory.historicalMeasurements.length > 0 && (
                <div className="space-y-2 pt-2">
                  <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
                    <Activity className="w-3.5 h-3.5 text-[#0F766E]" />
                    Historical Electrical Readings
                  </div>
                  <div className="border border-slate-200 rounded-lg overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-medium text-slate-500">
                          <th className="py-2 px-3">Date</th>
                          <th className="py-2 px-3">Reading</th>
                          <th className="py-2 px-3">Value</th>
                          <th className="py-2 px-3">Point / Condition</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {assetHistory.historicalMeasurements.slice(0, 12).map((row, idx) => (
                          <tr key={`${row.reference}_${row.label}_${idx}`}>
                            <td className="py-2 px-3 font-mono text-slate-500 whitespace-nowrap">
                              {row.capturedAt ? formatShortTimestamp(row.capturedAt) : row.date}
                            </td>
                            <td className="py-2 px-3 font-medium text-slate-800">{row.label}</td>
                            <td className="py-2 px-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                              {row.value} {row.unit}
                            </td>
                            <td className="py-2 px-3 text-slate-600">
                              {[row.point, row.condition].filter(Boolean).join(' · ') || '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Photographs from Previous Visits */}
              {assetHistory.visitPhotos.length > 0 && (
                <div className="space-y-2 pt-2">
                  <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
                    <Camera className="w-3.5 h-3.5 text-[#2563EB]" />
                    Photographs From Previous Visits ({assetHistory.visitPhotos.length})
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {assetHistory.visitPhotos.slice(0, 6).map((photo) => (
                      <figure
                        key={photo.id}
                        className="border border-slate-200 rounded-lg overflow-hidden bg-slate-50"
                      >
                        <img
                          src={photo.src}
                          alt={photo.caption}
                          referrerPolicy="no-referrer"
                          className="w-full aspect-[4/3] object-cover"
                        />
                        <figcaption className="p-2 bg-white border-t border-slate-200 text-[11px]">
                          <p className="font-medium text-slate-800 truncate">{photo.caption}</p>
                          <p className="font-mono text-[10px] text-slate-500 mt-0.5">
                            {photo.reference} · {photo.date}
                          </p>
                        </figcaption>
                      </figure>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Linked Work Orders & Parts History */}
            <div className="lg:col-span-5 space-y-4">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
                <Wrench className="w-3.5 h-3.5 text-[#0F766E]" />
                Work Orders &amp; Parts History
              </div>

              {assetHistory.linkedWorkOrders.length === 0 ? (
                <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-4">
                  No work orders recorded for this asset yet.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                  {assetHistory.linkedWorkOrders.map((wo) => (
                    <div key={wo.id} className="p-3.5 bg-white space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-mono font-semibold text-slate-900">
                          {wo.reference}
                        </span>
                        <div className="flex items-center gap-2">
                          <PriorityLabel priority={wo.priority} />
                          <span className="text-slate-300">·</span>
                          <span className="font-medium text-slate-700">{wo.status}</span>
                        </div>
                      </div>
                      <p className="text-xs text-slate-800 leading-relaxed">{wo.reportedFault}</p>
                      {wo.recommendedSteps && (
                        <p className="text-[11px] text-slate-700 whitespace-pre-line leading-relaxed">
                          <strong className="text-slate-800">Corrective Actions:</strong>{' '}
                          {wo.recommendedSteps}
                        </p>
                      )}
                      {wo.requiredParts && (
                        <p className="text-[11px] text-slate-600">
                          <strong className="text-slate-700">Parts / Tools:</strong> {wo.requiredParts}
                        </p>
                      )}
                      {wo.supervisorNote && (
                        <p className="text-[11px] text-slate-600 italic">
                          Supervisor Note: &ldquo;{wo.supervisorNote}&rdquo;
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {assetHistory.openRecommendations.length > 0 && (
                <div className="bg-blue-50/70 border border-blue-200 rounded-lg p-3.5 space-y-1.5 text-xs">
                  <div className="font-semibold text-blue-950">
                    Outstanding Recommendations ({assetHistory.openRecommendations.length} open)
                  </div>
                  <ul className="list-disc pl-4 space-y-1 text-blue-900">
                    {assetHistory.openRecommendations.slice(0, 4).map((wo) => (
                      <li key={wo.id}>
                        <span className="font-mono font-semibold">{wo.reference}:</span>{' '}
                        {wo.reportedFault}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {assetHistory.partsList.length > 0 && (
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-1.5 text-xs">
                  <div className="font-semibold text-slate-700">
                    Parts &amp; Consumables Referenced Across Service History
                  </div>
                  <p className="text-slate-600 leading-relaxed">
                    {assetHistory.partsList.join(' · ')}
                  </p>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-base font-semibold text-slate-900">Register Solar Equipment</h2>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Category</span>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as EquipmentCategory)}
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Condition</span>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as EquipmentRecord['status'])}
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                >
                  <option value="Operational">Operational</option>
                  <option value="Needs Inspection">Needs Inspection</option>
                  <option value="Fault Reported">Fault Reported</option>
                  <option value="Decommissioned">Decommissioned</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Manufacturer *</span>
                <input
                  type="text"
                  value={manufacturer}
                  onChange={(e) => setManufacturer(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Model *</span>
                <input
                  type="text"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Serial Number</span>
                <input
                  type="text"
                  value={serialNumber}
                  onChange={(e) => setSerialNumber(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg font-mono"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Install Date</span>
                <input
                  type="date"
                  value={installationDate}
                  onChange={(e) => setInstallationDate(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg font-mono"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Customer Name</span>
                <input
                  type="text"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Site Name *</span>
                <input
                  type="text"
                  value={siteName}
                  onChange={(e) => setSiteName(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                />
              </label>
              <label className="block space-y-1 sm:col-span-2">
                <span className="text-xs font-medium text-slate-700">Site Location</span>
                <input
                  type="text"
                  value={siteLocation}
                  onChange={(e) => setSiteLocation(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                />
              </label>
            </div>
            <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="px-3.5 py-2 text-xs font-medium text-slate-600"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleAdd}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg"
              >
                Save Equipment
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
