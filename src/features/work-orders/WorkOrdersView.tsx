import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Lock,
  Plus,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useFieldOps } from '../../context/FieldOpsContext';
import type {
  WorkOrderPriority,
  WorkOrderRecord,
  WorkOrderStatus,
} from '../../types/fieldops';
import {
  formatShortTimestamp,
  PriorityLabel,
  SyncStateLabel,
  WorkOrderStatusLabel,
} from '../../components/common/StatusIndicators';
import { canTransitionWorkOrder } from '../../services/governance/work-order-rules';

export function WorkOrdersView() {
  const { user, readiness, workOrders, inspections, createWorkOrder, updateWorkOrder, notify } =
    useFieldOps();

  const [selectedId, setSelectedId] = useState<string | null>(workOrders[0]?.id || null);
  const [statusFilter, setStatusFilter] = useState<'all' | WorkOrderStatus>('all');
  const [supervisorNote, setSupervisorNote] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);

  // Create form fields
  const [newInspectionId, setNewInspectionId] = useState(inspections[0]?.id || 'standalone');
  const [newEquipment, setNewEquipment] = useState('');
  const [newFault, setNewFault] = useState('');
  const [newPriority, setNewPriority] = useState<WorkOrderPriority>('Medium');
  const [newSteps, setNewSteps] = useState('');
  const [newParts, setNewParts] = useState('');

  const filtered = workOrders.filter(
    (wo) => statusFilter === 'all' || wo.status === statusFilter
  );

  const selected = workOrders.find((w) => w.id === selectedId) || filtered[0] || null;
  const isSupervisor = user.role === 'supervisor';

  const handleTransition = async (wo: WorkOrderRecord, nextStatus: WorkOrderStatus) => {
    const decision = canTransitionWorkOrder(user.role, wo.status, nextStatus);
    if (!decision.allowed) {
      notify(wo.status === 'Closed' ? 'warning' : 'error', decision.reason || 'Action not permitted.');
      return;
    }

    await updateWorkOrder({
      ...wo,
      status: nextStatus,
      supervisorNote: isSupervisor && supervisorNote.trim() ? supervisorNote.trim() : wo.supervisorNote,
      reviewedBy: isSupervisor ? user.displayName : wo.reviewedBy,
    });
    setSupervisorNote('');
    notify('success', `Work order ${wo.reference} updated to ${nextStatus}.`);
  };

  const handleEscalate = async (wo: WorkOrderRecord) => {
    if (!isSupervisor) {
      notify('warning', 'Escalation requires supervisor approval.');
      return;
    }
    await updateWorkOrder({
      ...wo,
      priority: 'Critical',
      status: 'Under Review',
      supervisorNote:
        supervisorNote.trim() ||
        'Escalated to senior electrical engineering team for specialist review.',
      reviewedBy: user.displayName,
    });
    setSupervisorNote('');
    notify('warning', `Work order ${wo.reference} escalated to Critical priority.`);
  };

  const handleCreate = async () => {
    if (!newEquipment.trim() || !newFault.trim()) {
      notify('error', 'Equipment summary and reported fault are required.');
      return;
    }
    const linkedInspection = inspections.find((i) => i.id === newInspectionId);
    const created = await createWorkOrder({
      inspectionId: newInspectionId || 'standalone',
      equipmentId: linkedInspection?.equipmentId || undefined,
      orgName: user.orgName,
      equipmentSummary: newEquipment.trim(),
      reportedFault: newFault.trim(),
      assignedTechnician: user.displayName,
      priority: newPriority,
      status: 'Submitted',
      recommendedSteps: newSteps.trim() || 'Isolate circuits per LOTO and perform verification checklist.',
      requiredParts: newParts.trim() || 'CAT III Multimeter, Insulated PPE',
      supervisorNote: '',
      reviewedBy: '',
    });
    setSelectedId(created.id);
    setShowCreateModal(false);
    setNewEquipment('');
    setNewFault('');
    setNewSteps('');
    setNewParts('');
    notify('success', `Work order ${created.reference} created.`);
  };

  const statusTabs: Array<'all' | WorkOrderStatus> = [
    'all',
    'Draft',
    'Submitted',
    'Under Review',
    'In Progress',
    'Resolved',
    'Closed',
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Work Orders</h1>
          <p className="text-sm text-slate-600 mt-1">
            Convert field inspections into assigned maintenance work with supervisor approval gates.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreateModal(true)}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          Create Work Order
        </button>
      </div>

      {/* Status Filter Bar */}
      <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto max-w-full">
        {statusTabs.map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setStatusFilter(tab)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              statusFilter === tab
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {tab === 'all' ? 'All' : tab}
          </button>
        ))}
      </div>

      {/* Main Grid: Table + Review Drawer */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">Reference</th>
                  <th className="py-3 px-4">Equipment &amp; Fault</th>
                  <th className="py-3 px-4">Priority</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-5 text-right">Sync</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-xs text-slate-500">
                      No work orders in this status.
                    </td>
                  </tr>
                ) : (
                  filtered.map((wo) => {
                    const isSelected = selected?.id === wo.id;
                    return (
                      <tr
                        key={wo.id}
                        onClick={() => setSelectedId(wo.id)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-blue-50/60' : 'hover:bg-slate-50/80'
                        }`}
                      >
                        <td className="py-3.5 px-5 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                          {wo.reference}
                          <div className="text-[11px] font-sans font-normal text-slate-400 mt-0.5">
                            {wo.assignedTechnician}
                          </div>
                        </td>
                        <td className="py-3.5 px-4">
                          <p className="font-medium text-slate-900 text-sm">{wo.equipmentSummary}</p>
                          <p className="text-xs text-slate-500 mt-0.5 line-clamp-1">
                            {wo.reportedFault}
                          </p>
                        </td>
                        <td className="py-3.5 px-4">
                          <PriorityLabel priority={wo.priority} />
                        </td>
                        <td className="py-3.5 px-4">
                          <WorkOrderStatusLabel status={wo.status} />
                        </td>
                        <td className="py-3.5 px-5 text-right">
                          <span className="inline-flex justify-end">
                            <SyncStateLabel
                              state={wo.syncState}
                              isOnline={readiness.effectiveOnline}
                            />
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Selected Work Order Details & Supervisor Governance */}
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          {!selected ? (
            <p className="text-sm text-slate-500">Select a work order to review details.</p>
          ) : (
            <>
              <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-bold font-mono text-slate-900">
                      {selected.reference}
                    </h2>
                    <span className="text-slate-300">·</span>
                    <WorkOrderStatusLabel status={selected.status} />
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    Updated {formatShortTimestamp(selected.updatedAt)} · Assigned to{' '}
                    {selected.assignedTechnician}
                  </p>
                </div>
                <PriorityLabel priority={selected.priority} />
              </div>

              <div className="space-y-4 text-sm">
                <div>
                  <h3 className="text-xs font-semibold text-slate-500">Equipment</h3>
                  <p className="text-slate-900 font-medium mt-0.5">{selected.equipmentSummary}</p>
                </div>
                <div>
                  <h3 className="text-xs font-semibold text-slate-500">Reported Fault</h3>
                  <p className="text-slate-800 mt-0.5 leading-relaxed">{selected.reportedFault}</p>
                </div>
                <div>
                  <h3 className="text-xs font-semibold text-slate-500">Recommended Steps</h3>
                  <pre className="text-xs font-sans whitespace-pre-wrap text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-3 mt-1 leading-relaxed">
                    {selected.recommendedSteps}
                  </pre>
                </div>
                <div>
                  <h3 className="text-xs font-semibold text-slate-500">Required Tools &amp; Parts</h3>
                  <p className="text-xs text-slate-700 mt-1">{selected.requiredParts}</p>
                </div>

                {selected.supervisorNote && (
                  <div className="bg-blue-50/60 border border-blue-200 rounded-lg p-3.5 text-xs">
                    <p className="font-semibold text-slate-900">
                      Supervisor Review Note ({selected.reviewedBy || 'Supervisor'})
                    </p>
                    <p className="text-slate-700 mt-1">{selected.supervisorNote}</p>
                  </div>
                )}
              </div>

              {/* Action Controls */}
              <div className="pt-4 border-t border-slate-200 space-y-3">
                {selected.status === 'Closed' ? (
                  <div className="flex items-center gap-2 text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3">
                    <Lock className="w-4 h-4 text-slate-500 shrink-0" />
                    <span>
                      This work order is closed and locked by supervisor review (
                      {selected.reviewedBy || 'Supervisor'}).
                    </span>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      {selected.status !== 'In Progress' && (
                        <button
                          type="button"
                          onClick={() => handleTransition(selected, 'In Progress')}
                          className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                        >
                          Start Work (In Progress)
                        </button>
                      )}
                      {selected.status === 'Draft' && (
                        <button
                          type="button"
                          onClick={() => handleTransition(selected, 'Submitted')}
                          className="px-3 py-1.5 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg"
                        >
                          Submit for Review
                        </button>
                      )}
                    </div>

                    {/* Supervisor Governance Panel */}
                    <div className="pt-3 border-t border-slate-100 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5">
                          <ShieldCheck className="w-3.5 h-3.5 text-[#0F766E]" />
                          Supervisor Governance Actions
                        </span>
                        <span className="text-[11px] text-slate-500">
                          Active role: <strong>{user.role}</strong>
                        </span>
                      </div>

                      {!isSupervisor ? (
                        <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3 flex items-start gap-2">
                          <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>
                            Technicians cannot close or approve work orders. Switch to a Supervisor
                            account (or adjust your local demo role in Settings) to approve or close.
                          </span>
                        </div>
                      ) : (
                        <>
                          <textarea
                            rows={2}
                            value={supervisorNote}
                            onChange={(e) => setSupervisorNote(e.target.value)}
                            placeholder="Add supervisor approval comment, safety check note, or request for additional measurements..."
                            className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                          />
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleTransition(selected, 'Under Review')}
                              className="px-3 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg"
                            >
                              Request More Info
                            </button>
                            <button
                              type="button"
                              onClick={() => handleEscalate(selected)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg"
                            >
                              <AlertTriangle className="w-3.5 h-3.5" />
                              Escalate
                            </button>
                            <button
                              type="button"
                              onClick={() => handleTransition(selected, 'Resolved')}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Mark Resolved
                            </button>
                            <button
                              type="button"
                              onClick={() => handleTransition(selected, 'Closed')}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg"
                            >
                              Approve &amp; Close
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Create Work Order Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-base font-semibold text-slate-900">Create Work Order</h2>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-sm">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Linked Inspection</span>
                <select
                  value={newInspectionId}
                  onChange={(e) => {
                    setNewInspectionId(e.target.value);
                    const ins = inspections.find((i) => i.id === e.target.value);
                    if (ins) {
                      setNewEquipment(`${ins.equipmentCategory}: ${ins.manufacturer} ${ins.model}`);
                      setNewFault(ins.problemDescription);
                    }
                  }}
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                >
                  <option value="standalone">Standalone (No linked inspection)</option>
                  {inspections.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.reference} — {i.customerName} ({i.equipmentCategory})
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Equipment Summary *</span>
                <input
                  type="text"
                  value={newEquipment}
                  onChange={(e) => setNewEquipment(e.target.value)}
                  placeholder="e.g. 10kW Hybrid Inverter S/N SE-NG-884210"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Reported Fault *</span>
                <textarea
                  rows={2}
                  value={newFault}
                  onChange={(e) => setNewFault(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Priority</span>
                <select
                  value={newPriority}
                  onChange={(e) => setNewPriority(e.target.value as WorkOrderPriority)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  <option value="Low">Low</option>
                  <option value="Medium">Medium</option>
                  <option value="High">High</option>
                  <option value="Critical">Critical</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Recommended Inspection Steps</span>
                <textarea
                  rows={2}
                  value={newSteps}
                  onChange={(e) => setNewSteps(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Required Tools &amp; Parts</span>
                <input
                  type="text"
                  value={newParts}
                  onChange={(e) => setNewParts(e.target.value)}
                  placeholder="Multimeter, PPE, replacement fuse/cable"
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                />
              </label>
            </div>

            <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-3.5 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCreate}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg"
              >
                Create Work Order
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
