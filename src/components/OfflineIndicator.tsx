import React from 'react';
import { CloudOff, RefreshCw, WifiOff, AlertTriangle } from 'lucide-react';
import { usePosStore } from '../contexts/PosStoreContext';

export const OfflineIndicator: React.FC = () => {
  const { isOnline, syncStatus, syncStatusLabel, pendingSyncCount } = usePosStore();

  if (isOnline && syncStatus !== 'syncing' && syncStatus !== 'error') {
    return null;
  }

  const isError = syncStatus === 'error' && isOnline;
  const isSyncing = syncStatus === 'syncing' && isOnline;

  const bgClass = isError
    ? 'bg-rose-600'
    : isSyncing
      ? 'bg-sky-700'
      : 'bg-amber-600';

  const message = !isOnline
    ? pendingSyncCount > 0
      ? `Offline — ${pendingSyncCount} change${pendingSyncCount === 1 ? '' : 's'} queued to sync`
      : 'Offline Mode — Billing works & syncs later'
    : isSyncing
      ? `${syncStatusLabel}…`
      : 'Cloud sync paused — Changes kept safe on this device';

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed bottom-[calc(70px+env(safe-area-inset-bottom))] lg:bottom-4 left-1/2 -translate-x-1/2 lg:left-4 lg:translate-x-0 z-[70] flex items-center gap-2 rounded-full lg:rounded-lg ${bgClass} px-3.5 py-1.5 text-xs font-semibold text-white shadow-lg whitespace-nowrap`}
    >
      {isError ? (
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
      ) : isSyncing ? (
        <RefreshCw className="w-3.5 h-3.5 shrink-0 animate-spin" />
      ) : syncStatus === 'offline_pending' ? (
        <CloudOff className="w-3.5 h-3.5 shrink-0" />
      ) : (
        <WifiOff className="w-3.5 h-3.5 shrink-0" />
      )}
      <span>{message}</span>
    </div>
  );
};
