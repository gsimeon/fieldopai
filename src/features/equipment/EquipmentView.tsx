import { useState } from 'react';
import { Plus, Search, X } from 'lucide-react';
import { useFieldOps } from '../../context/FieldOpsContext';
import type { EquipmentCategory, EquipmentRecord } from '../../types/fieldops';
import { SyncStateLabel } from '../../components/common/StatusIndicators';

const CATEGORIES: EquipmentCategory[] = [
  'Inverter',
  'Battery Bank',
  'PV Array',
  'Charge Controller',
  'Distribution Board',
  'Other',
];

export function EquipmentView() {
  const { user, equipment, inspections, addEquipment, notify } = useFieldOps();
  const [search, setSearch] = useState('');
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

  const handleAdd = async () => {
    if (!manufacturer.trim() || !model.trim() || !siteName.trim()) {
      notify('error', 'Manufacturer, model, and site name are required.');
      return;
    }
    await addEquipment({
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
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg whitespace-nowrap shrink-0"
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
                const linkedCount = inspections.filter(
                  (i) =>
                    (item.serialNumber && i.serialNumber === item.serialNumber) ||
                    i.siteName === item.siteName
                ).length;
                const statusColor =
                  item.status === 'Operational'
                    ? 'text-emerald-700'
                    : item.status === 'Fault Reported'
                      ? 'text-red-700 font-semibold'
                      : 'text-amber-700';
                return (
                  <tr key={item.id} className="hover:bg-slate-50/70">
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
