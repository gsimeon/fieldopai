import { useEffect, useState } from 'react';
import { Wifi, WifiOff } from 'lucide-react';

interface ConnectionIndicatorProps {
  offlineOverride: boolean;
  pendingSyncCount: number;
  lastSyncedAt: string | null;
  onClick?: () => void;
}

export function ConnectionIndicator({
  offlineOverride,
  pendingSyncCount,
  lastSyncedAt,
  onClick,
}: ConnectionIndicatorProps) {
  const [browserOnline, setBrowserOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const syncStatus = () => setBrowserOnline(navigator.onLine);
    window.addEventListener('online', syncStatus);
    window.addEventListener('offline', syncStatus);
    return () => {
      window.removeEventListener('online', syncStatus);
      window.removeEventListener('offline', syncStatus);
    };
  }, []);

  const isOnline = browserOnline && !offlineOverride;

  const tooltip = isOnline
    ? pendingSyncCount > 0
      ? `Browser is online. ${pendingSyncCount} local record(s) queued to synchronise.`
      : lastSyncedAt
        ? `Browser is online. All records synchronised (last sync ${new Date(lastSyncedAt).toLocaleTimeString()}).`
        : 'Browser is online and ready for Cloud AI & Firestore synchronisation.'
    : offlineOverride
      ? 'Working Offline (Simulated Field Mode). Records remain saved locally in IndexedDB.'
      : 'Working Offline (Browser disconnected). Records remain saved locally in IndexedDB.';

  return (
    <button
      type="button"
      onClick={onClick}
      role="status"
      aria-live="polite"
      title={tooltip}
      className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
        isOnline
          ? 'bg-emerald-50/70 border-emerald-200 text-emerald-800 hover:bg-emerald-50'
          : 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100/80'
      }`}
    >
      <span
        aria-hidden="true"
        className={`w-2 h-2 rounded-full shrink-0 ${
          isOnline ? 'bg-emerald-600' : 'bg-amber-600'
        }`}
      />
      {isOnline ? (
        <Wifi className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
      ) : (
        <WifiOff className="w-3.5 h-3.5 text-amber-700 shrink-0" />
      )}
      <span>{isOnline ? 'Online' : 'Working Offline'}</span>
      {pendingSyncCount > 0 && (
        <span className="font-mono text-[11px] tabular-nums opacity-80">
          · {pendingSyncCount} queued
        </span>
      )}
    </button>
  );
}
