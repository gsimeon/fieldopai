import React, { useState } from 'react';
import {
  Activity,
  ClipboardCheck,
  Cpu,
  FileText,
  HardDrive,
  LayoutDashboard,
  LogIn,
  LogOut,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Settings,
  SunMedium,
  Wifi,
  WifiOff,
  Wrench,
  X,
} from 'lucide-react';
import { useFieldOps } from '../../context/FieldOpsContext';
import { ConnectionIndicator } from '../status/ConnectionIndicator';
import { PWAInstallButton } from '../common/PWAInstallButton';

export type NavSection =
  | 'dashboard'
  | 'inspections'
  | 'new_inspection'
  | 'inspection_detail'
  | 'work_orders'
  | 'equipment'
  | 'hybrid_control'
  | 'reports'
  | 'settings';

interface AppShellProps {
  activeSection: NavSection;
  breadcrumb: string;
  onNavigate: (section: NavSection) => void;
  children: React.ReactNode;
}

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: 'dashboard', label: 'Overview', icon: LayoutDashboard },
  { id: 'inspections', label: 'Inspections', icon: ClipboardCheck },
  { id: 'work_orders', label: 'Work Orders', icon: Wrench },
  { id: 'hybrid_control', label: 'Hybrid Control Centre', icon: Cpu },
  { id: 'equipment', label: 'Equipment', icon: SunMedium },
  { id: 'reports', label: 'Service Reports', icon: FileText },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function AppShell({
  activeSection,
  breadcrumb,
  onNavigate,
  children,
}: AppShellProps) {
  const {
    user,
    readiness,
    syncQueue,
    claimableGuestCount,
    claimGuestOfflineRecords,
    lastSyncedAt,
    isSyncing,
    triggerSyncNow,
    setOfflineOverride,
    signIn,
    signOut,
    toast,
    dismissToast,
  } = useFieldOps();

  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);

  const effectiveNavId =
    activeSection === 'new_inspection' || activeSection === 'inspection_detail'
      ? 'inspections'
      : activeSection;

  const failedSyncCount = syncQueue.filter((item) => item.lastError).length;

  const MOBILE_PRIMARY_NAV: Array<{
    id: NavSection;
    label: string;
    icon: typeof LayoutDashboard;
  }> = [
    { id: 'dashboard', label: 'Overview', icon: LayoutDashboard },
    { id: 'inspections', label: 'Inspections', icon: ClipboardCheck },
    { id: 'work_orders', label: 'Work', icon: Wrench },
    { id: 'hybrid_control', label: 'Hybrid AI', icon: Cpu },
  ];

  const MOBILE_MORE_NAV: Array<{
    id: NavSection;
    label: string;
    icon: typeof LayoutDashboard;
  }> = [
    { id: 'equipment', label: 'Equipment Register', icon: SunMedium },
    { id: 'reports', label: 'Service Reports', icon: FileText },
    { id: 'settings', label: 'Settings & Role', icon: Settings },
  ];

  const isMoreActive =
    effectiveNavId === 'equipment' ||
    effectiveNavId === 'reports' ||
    effectiveNavId === 'settings';

  return (
    <div className="min-h-screen flex bg-[#F8FAFC] text-[#0F172A]">
      {/* Fixed Desktop Sidebar */}
      <aside className="no-print w-64 shrink-0 bg-white border-r border-slate-200 flex flex-col justify-between hidden lg:flex">
        <div>
          <div className="h-16 px-6 flex items-center border-b border-slate-200">
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className="flex items-center gap-2.5 text-left"
            >
              <span className="w-8 h-8 rounded-lg bg-[#2563EB] text-white flex items-center justify-center shrink-0">
                <Activity className="w-4 h-4" />
              </span>
              <span className="font-bold text-base tracking-tight text-slate-900 whitespace-nowrap">
                FieldOps AI
              </span>
            </button>
          </div>

          <div className="px-4 py-4 border-b border-slate-100">
            <p className="text-xs text-slate-500">Organisation</p>
            <p className="text-sm font-semibold text-slate-900 truncate mt-0.5">
              {user.orgName}
            </p>
            <p className="text-xs text-slate-500 mt-1">
              {user.displayName} · {user.role === 'supervisor' ? 'Supervisor' : 'Technician'}
            </p>
          </div>

          <nav className="p-3 space-y-1" aria-label="Primary Navigation">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
              const isActive = effectiveNavId === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onNavigate(id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-blue-50 text-[#2563EB]'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                  }`}
                >
                  <span className="flex items-center gap-3">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{label}</span>
                  </span>
                  {id === 'hybrid_control' && syncQueue.length > 0 && (
                    <span className="font-mono text-xs tabular-nums text-amber-700">
                      {syncQueue.length}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Auth & Device Status */}
        <div className="p-4 border-t border-slate-200 space-y-3">
          <div className="text-xs text-slate-600 space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Connectivity</span>
              <span
                className={`font-medium ${
                  readiness.effectiveOnline ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                {readiness.effectiveOnline ? 'Online' : 'Offline'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Local AI</span>
              <span
                className={`font-mono text-[11px] ${
                  readiness.localAvailability === 'available'
                    ? 'text-[#0F766E] font-semibold'
                    : 'text-slate-600'
                }`}
              >
                {readiness.localAvailability === 'available'
                  ? 'Ready'
                  : readiness.localAvailability === 'downloadable'
                    ? 'Downloadable'
                    : 'Not Ready'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Sync Queue</span>
              <span className="font-mono tabular-nums text-slate-800">
                {syncQueue.length} pending
              </span>
            </div>
          </div>

          <PWAInstallButton />

          {user.isAuthenticated ? (
            <button
              type="button"
              onClick={signOut}
              className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out ({user.email.split('@')[0]})
            </button>
          ) : (
            <button
              type="button"
              onClick={signIn}
              className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap"
            >
              <LogIn className="w-3.5 h-3.5" />
              Sign In to Sync Cloud
            </button>
          )}
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb Left — Primary Actions Right */}
        <header className="no-print h-16 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-6 sticky top-0 z-20">
          <div className="flex items-center gap-4 min-w-0">
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className="lg:hidden font-bold text-base text-slate-900 whitespace-nowrap shrink-0"
            >
              FieldOps AI
            </button>
            <div className="text-sm text-slate-500 truncate">
              <span>FieldOps</span>
              <span className="mx-2 text-slate-300">/</span>
              <span className="font-medium text-slate-900">{breadcrumb}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <ConnectionIndicator
              offlineOverride={readiness.offlineOverride}
              pendingSyncCount={syncQueue.length}
              lastSyncedAt={lastSyncedAt}
              onClick={() => onNavigate('hybrid_control')}
            />
            <button
              type="button"
              onClick={() => setOfflineOverride(!readiness.offlineOverride)}
              className={`inline-flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                readiness.effectiveOnline
                  ? 'border-slate-200 text-slate-700 bg-white hover:bg-slate-50'
                  : 'border-amber-300 text-amber-800 bg-amber-50 hover:bg-amber-100'
              }`}
              title="Toggle simulated offline field mode to test local persistence and sync recovery"
            >
              {readiness.effectiveOnline ? (
                <>
                  <Wifi className="w-3.5 h-3.5 text-emerald-700" />
                  Go Offline
                </>
              ) : (
                <>
                  <WifiOff className="w-3.5 h-3.5 text-amber-700" />
                  Reconnect
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => onNavigate('new_inspection')}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" />
              New Inspection
            </button>
          </div>
        </header>

        {/* Mobile navigation moved to fixed thumb-friendly bottom bar below */}

        {/* Persistent Offline Banner */}
        {!readiness.effectiveOnline && (
          <div className="no-print bg-amber-50 border-b border-amber-200 px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 text-sm text-amber-900">
            <div className="flex items-center gap-2.5">
              <WifiOff className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                You&apos;re offline. Your inspection data will remain safely on this device
                {readiness.offlineOverride ? ' (Offline Field Simulation active).' : '.'}
              </span>
            </div>
            {readiness.offlineOverride && (
              <button
                type="button"
                onClick={() => setOfflineOverride(false)}
                className="text-xs font-semibold text-amber-900 underline hover:text-amber-700 whitespace-nowrap"
              >
                Restore Connection
              </button>
            )}
          </div>
        )}

        {/* Pending Sync Notification Bar */}
        {readiness.effectiveOnline && syncQueue.length > 0 && (
          <div className="no-print bg-blue-50/70 border-b border-blue-200 px-6 py-2 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-800">
            <div className="flex items-center gap-2">
              <HardDrive className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />
              <span>
                <strong className="font-mono tabular-nums">{syncQueue.length}</strong> local record
                {syncQueue.length === 1 ? ' is' : 's are'} waiting to synchronise to Firestore
                {failedSyncCount > 0 ? ` (${failedSyncCount} retry pending — local data preserved)` : ''}.
              </span>
            </div>
            <div className="flex items-center gap-3">
              {user.isAuthenticated ? (
                <button
                  type="button"
                  disabled={isSyncing}
                  onClick={() => triggerSyncNow()}
                  className="inline-flex items-center gap-1.5 font-semibold text-[#2563EB] hover:text-[#1D4ED8] disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                  {isSyncing ? 'Synchronising...' : 'Synchronise Now'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={signIn}
                  className="font-semibold text-[#2563EB] hover:text-[#1D4ED8] underline whitespace-nowrap"
                >
                  Sign In with Google to Sync
                </button>
              )}
            </div>
          </div>
        )}

        {/* Explicit Opt-In Guest Offline Record Claim Bar (Shared-Device Safety) */}
        {user.isAuthenticated && claimableGuestCount > 0 && (
          <div className="no-print bg-teal-50/80 border-b border-teal-200 px-6 py-2 flex flex-wrap items-center justify-between gap-3 text-xs text-teal-900">
            <span>
              <strong className="font-mono tabular-nums">{claimableGuestCount}</strong> offline guest
              inspection{claimableGuestCount === 1 ? '' : 's'} exist on this device (kept isolated
              from your account until claimed).
            </span>
            <button
              type="button"
              onClick={() => claimGuestOfflineRecords()}
              className="font-semibold text-[#0F766E] hover:text-teal-900 underline whitespace-nowrap"
            >
              Import Guest Records into {user.orgName}
            </button>
          </div>
        )}

        {/* Toast Notification */}
        {toast && (
          <div className="no-print fixed bottom-20 lg:bottom-5 right-4 lg:right-5 z-50 max-w-md bg-white border border-slate-200 shadow-lg rounded-xl px-4 py-3 flex items-start gap-3">
            <div
              className={`text-sm ${
                toast.tone === 'error'
                  ? 'text-red-700'
                  : toast.tone === 'warning'
                    ? 'text-amber-800'
                    : toast.tone === 'success'
                      ? 'text-emerald-800'
                      : 'text-slate-800'
              }`}
            >
              {toast.text}
            </div>
            <button
              type="button"
              onClick={dismissToast}
              aria-label="Dismiss notification"
              className="text-slate-400 hover:text-slate-600 shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Main Viewport */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 pb-24 lg:pb-8 max-w-[1440px] w-full mx-auto">
          {children}
        </main>

        {/* Mobile Secondary Menu Drawer */}
        {mobileMoreOpen && (
          <div
            className="no-print lg:hidden fixed inset-0 z-40 bg-slate-900/35 flex items-end"
            onClick={() => setMobileMoreOpen(false)}
          >
            <div
              className="w-full bg-white rounded-t-2xl border-t border-slate-200 p-4 pb-20 space-y-2"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <span className="text-xs font-semibold text-slate-700">
                  {user.orgName} · {user.role === 'supervisor' ? 'Supervisor' : 'Technician'}
                </span>
                <button
                  type="button"
                  onClick={() => setMobileMoreOpen(false)}
                  aria-label="Close navigation menu"
                  className="p-1.5 text-slate-500 hover:text-slate-900"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              {MOBILE_MORE_NAV.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setMobileMoreOpen(false);
                    onNavigate(id);
                  }}
                  aria-current={effectiveNavId === id ? 'page' : undefined}
                  className={`w-full min-h-[48px] flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium ${
                    effectiveNavId === id
                      ? 'bg-blue-50 text-[#2563EB]'
                      : 'text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{label}</span>
                </button>
              ))}
              <div className="pt-2 border-t border-slate-100">
                {user.isAuthenticated ? (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMoreOpen(false);
                      signOut();
                    }}
                    className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Sign Out ({user.email.split('@')[0]})
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMoreOpen(false);
                      signIn();
                    }}
                    className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-white bg-[#2563EB] rounded-lg"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    Sign In to Sync Cloud
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Fixed Thumb-Friendly Mobile Bottom Navigation Bar */}
        <nav
          aria-label="Mobile Field Navigation"
          className="no-print lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white border-t border-slate-200 px-2 py-1 grid grid-cols-5 gap-1"
        >
          {MOBILE_PRIMARY_NAV.map(({ id, label, icon: Icon }) => {
            const isActive = effectiveNavId === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setMobileMoreOpen(false);
                  onNavigate(id);
                }}
                aria-current={isActive ? 'page' : undefined}
                className={`min-h-[52px] flex flex-col items-center justify-center gap-1 rounded-lg text-[11px] font-medium transition-colors relative ${
                  isActive ? 'text-[#2563EB] bg-blue-50/70' : 'text-slate-600'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate max-w-full px-0.5">{label}</span>
                {id === 'hybrid_control' && syncQueue.length > 0 && (
                  <span className="absolute top-1.5 right-3 w-2 h-2 rounded-full bg-amber-500" />
                )}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileMoreOpen((prev) => !prev)}
            aria-expanded={mobileMoreOpen}
            className={`min-h-[52px] flex flex-col items-center justify-center gap-1 rounded-lg text-[11px] font-medium transition-colors ${
              isMoreActive || mobileMoreOpen ? 'text-[#2563EB] bg-blue-50/70' : 'text-slate-600'
            }`}
          >
            <MoreHorizontal className="w-4 h-4 shrink-0" />
            <span>More</span>
          </button>
        </nav>
      </div>
    </div>
  );
}
