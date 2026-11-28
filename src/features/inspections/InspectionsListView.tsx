import { useMemo, useState } from 'react';
import { Camera, Plus, Search } from 'lucide-react';
import { useFieldOps } from '../../context/FieldOpsContext';
import type { InspectionStatus } from '../../types/fieldops';
import {
  InferenceSourceLabel,
  InspectionStatusLabel,
  SyncStateLabel,
} from '../../components/common/StatusIndicators';

interface InspectionsListViewProps {
  onNewInspection: () => void;
  onOpenInspection: (id: string) => void;
}

export function InspectionsListView({
  onNewInspection,
  onOpenInspection,
}: InspectionsListViewProps) {
  const { inspections, readiness } = useFieldOps();
  const [queryText, setQueryText] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | InspectionStatus>('all');

  const filtered = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    return inspections.filter((ins) => {
      if (statusFilter !== 'all' && ins.status !== statusFilter) return false;
      if (!q) return true;
      return (
        ins.reference.toLowerCase().includes(q) ||
        ins.customerName.toLowerCase().includes(q) ||
        ins.siteName.toLowerCase().includes(q) ||
        ins.equipmentCategory.toLowerCase().includes(q) ||
        ins.model.toLowerCase().includes(q) ||
        ins.problemDescription.toLowerCase().includes(q)
      );
    });
  }, [inspections, queryText, statusFilter]);

  const filterTabs: Array<{ id: 'all' | InspectionStatus; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'draft', label: 'Draft' },
    { id: 'submitted', label: 'Submitted' },
    { id: 'under_review', label: 'Under Review' },
    { id: 'approved', label: 'Approved' },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Field Inspections
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            All inspections are saved locally first in IndexedDB and synchronised to Firestore when online.
          </p>
        </div>
        <button
          type="button"
          onClick={onNewInspection}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          New Inspection
        </button>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
          {filterTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                statusFilter === tab.id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-80">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            placeholder="Search reference, site, equipment..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400"
          />
        </div>
      </div>

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm text-slate-600">
              No inspections match the current search or filter.
            </p>
            <button
              type="button"
              onClick={onNewInspection}
              className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg"
            >
              <Plus className="w-4 h-4" />
              Create Inspection
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-6">Reference</th>
                  <th className="py-3 px-4">Site &amp; Customer</th>
                  <th className="py-3 px-4">Equipment</th>
                  <th className="py-3 px-4">Evidence</th>
                  <th className="py-3 px-4">Last AI Source</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Sync</th>
                  <th className="py-3 px-6 text-right">Open</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((ins) => (
                  <tr
                    key={ins.id}
                    onClick={() => onOpenInspection(ins.id)}
                    className="hover:bg-slate-50/80 cursor-pointer transition-colors"
                  >
                    <td className="py-3.5 px-6 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                      {ins.reference}
                      <div className="text-[11px] font-normal text-slate-400 mt-0.5 tabular-nums">
                        {ins.inspectionDate}
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      <p className="font-medium text-slate-900">{ins.customerName}</p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {ins.siteName}
                        {ins.siteLocation ? ` · ${ins.siteLocation}` : ''}
                      </p>
                    </td>
                    <td className="py-3.5 px-4">
                      <p className="text-slate-900 font-medium">{ins.equipmentCategory}</p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {ins.manufacturer} {ins.model}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-600 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                        <Camera className="w-3.5 h-3.5 text-slate-400" />
                        {ins.photos.length}
                      </span>
                    </td>
                    <td className="py-3.5 px-4">
                      <InferenceSourceLabel source={ins.lastInferenceSource} />
                    </td>
                    <td className="py-3.5 px-4">
                      <InspectionStatusLabel status={ins.status} />
                    </td>
                    <td className="py-3.5 px-4">
                      <SyncStateLabel
                        state={ins.syncState}
                        photoSyncState={ins.photoSyncState}
                        isOnline={readiness.effectiveOnline}
                      />
                    </td>
                    <td className="py-3.5 px-6 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenInspection(ins.id);
                        }}
                        className="text-xs font-semibold text-[#2563EB] hover:text-[#1D4ED8]"
                      >
                        Details &amp; AI
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
