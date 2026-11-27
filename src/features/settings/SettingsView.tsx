import { useState } from 'react';
import { LogIn, LogOut, Save, ShieldCheck } from 'lucide-react';
import { useFieldOps } from '../../context/FieldOpsContext';
import type { ConfiguredInferenceMode, UserRole } from '../../types/fieldops';

export function SettingsView() {
  const {
    user,
    readiness,
    defaultInferenceMode,
    setDefaultInferenceMode,
    updateOrganisationSettings,
    signIn,
    signOut,
  } = useFieldOps();

  const [orgName, setOrgName] = useState(user.orgName);
  const [localRole, setLocalRole] = useState<UserRole>(user.role);

  const handleSave = async () => {
    await updateOrganisationSettings(orgName, localRole);
  };

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Workspace Settings</h1>
        <p className="text-sm text-slate-600 mt-1">
          Manage your organisation profile, Firebase Authentication, hybrid AI routing defaults, and
          local privacy controls.
        </p>
      </div>

      {/* Authentication & Cloud Sync Identity */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Account &amp; Firebase Cloud Identity
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Sign in with Google to synchronise offline IndexedDB inspections to Cloud Firestore.
            </p>
          </div>
          {user.isAuthenticated ? (
            <button
              type="button"
              onClick={signOut}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          ) : (
            <button
              type="button"
              onClick={signIn}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg whitespace-nowrap"
            >
              <LogIn className="w-3.5 h-3.5" />
              Sign In with Google
            </button>
          )}
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
          <div>
            <dt className="text-xs text-slate-500">Display Name</dt>
            <dd className="font-medium text-slate-900 mt-0.5">{user.displayName}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">Email / Session</dt>
            <dd className="font-mono text-xs text-slate-800 mt-0.5">{user.email}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">Verified Role</dt>
            <dd className="font-medium text-slate-900 mt-0.5 capitalize">{user.role}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">Firebase Project ID</dt>
            <dd className="font-mono text-xs text-slate-700 mt-0.5">
              {readiness.firebaseProjectId}
            </dd>
          </div>
        </dl>
      </section>

      {/* Organisation & Role Configuration */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <h2 className="text-base font-semibold text-slate-900">Organisation &amp; Role</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Organisation Name</span>
            <input
              type="text"
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">
              {user.isAuthenticated
                ? 'Role (Enforced by Firestore Rules)'
                : 'Offline Demo Role (for Testing Governance)'}
            </span>
            <select
              disabled={user.isAuthenticated}
              value={user.isAuthenticated ? user.role : localRole}
              onChange={(e) => setLocalRole(e.target.value as UserRole)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white disabled:bg-slate-50 disabled:text-slate-500"
            >
              <option value="technician">Field Technician (Cannot Close Work Orders)</option>
              <option value="supervisor">Engineering Supervisor (Can Approve &amp; Close)</option>
            </select>
          </label>
        </div>

        <button
          type="button"
          onClick={handleSave}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg"
        >
          <Save className="w-3.5 h-3.5" />
          Save Organisation Settings
        </button>
      </section>

      {/* Hybrid AI Default Preference */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Hybrid AI Routing Preference</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Default execution strategy applied when opening an inspection AI assistant
          </p>
        </div>

        <div className="space-y-2">
          {(
            [
              {
                id: 'PREFER_ON_DEVICE',
                label: 'Hybrid — Prefer On-Device, Fall Back to Cloud (Recommended)',
                desc: 'Executes locally via Chrome Prompt API whenever ready; falls back to Cloud Gemini with verified source logging.',
              },
              {
                id: 'ONLY_ON_DEVICE',
                label: 'Strict On-Device Only',
                desc: 'Never sends inspection observations to the cloud. Requires Chrome Desktop 139+ with Gemini Nano initialized.',
              },
              {
                id: 'ONLY_IN_CLOUD',
                label: 'Strict Cloud Gemini',
                desc: 'Routes directly to server-side Cloud Gemini for multimodal photo inspection and deep engineering analysis.',
              },
            ] as Array<{ id: ConfiguredInferenceMode; label: string; desc: string }>
          ).map((item) => (
            <label
              key={item.id}
              className={`block p-3.5 rounded-lg border cursor-pointer transition-colors ${
                defaultInferenceMode === item.id
                  ? 'border-[#2563EB] bg-blue-50/40'
                  : 'border-slate-200 hover:bg-slate-50'
              }`}
            >
              <div className="flex items-start gap-3">
                <input
                  type="radio"
                  name="inferenceMode"
                  checked={defaultInferenceMode === item.id}
                  onChange={() => setDefaultInferenceMode(item.id)}
                  className="mt-0.5"
                />
                <div>
                  <p className="text-sm font-medium text-slate-900">{item.label}</p>
                  <p className="text-xs text-slate-500 mt-0.5">{item.desc}</p>
                </div>
              </div>
            </label>
          ))}
        </div>
      </section>

      {/* Data & Privacy Architecture */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <ShieldCheck className="w-4 h-4 text-[#0F766E]" />
          Data Privacy &amp; Offline Preservation Policy
        </div>
        <p className="text-xs text-slate-600 leading-relaxed">
          All inspection observations and field photographs are persisted locally in browser
          IndexedDB first. Failed cloud synchronisations never delete local records. Firestore
          security rules isolate user PII, enforce owner-scoped access, and prevent non-supervisors
          from closing work orders requiring supervisor approval.
        </p>
      </section>
    </div>
  );
}
