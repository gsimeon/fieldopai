import { Download } from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { canInstall, isInstalled, promptInstall } = usePWAInstall();

  if (isInstalled || !canInstall) return null;

  return (
    <button
      type="button"
      onClick={() => {
        promptInstall().catch(() => {});
      }}
      className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-[#0F766E] bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg transition-colors whitespace-nowrap"
      title="Install FieldOps AI for offline field access"
    >
      <Download className="w-3.5 h-3.5" />
      Install Offline App
    </button>
  );
}
