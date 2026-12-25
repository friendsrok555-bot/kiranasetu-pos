import React from 'react';
import { RefreshCw, X } from 'lucide-react';
import type { AutoUpdateState } from '../hooks/useAutoUpdate';

interface AppUpdateBannerProps {
  update: AutoUpdateState;
}

export function AppUpdateBanner({ update }: AppUpdateBannerProps) {
  if (!update.updateAvailable) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed left-3 right-3 sm:left-auto sm:right-4 bottom-[calc(68px+env(safe-area-inset-bottom))] lg:bottom-4 z-[90] sm:max-w-sm bg-[#0B2545] text-white rounded-2xl shadow-2xl border border-white/15 px-3.5 py-3 flex items-center gap-3 no-print"
    >
      <span className="w-9 h-9 rounded-xl bg-emerald-500/20 text-emerald-300 flex items-center justify-center shrink-0">
        <RefreshCw className={`w-4 h-4 ${update.applying ? 'animate-spin' : ''}`} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-bold leading-tight">New App Update Available</p>
        <p className="text-[11px] text-slate-300 leading-tight mt-0.5 truncate">
          Refresh safely to get latest features. Your data stays saved.
        </p>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          disabled={update.applying}
          onClick={() => void update.applyUpdate()}
          className="h-8 px-3 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white text-[11px] font-bold whitespace-nowrap disabled:opacity-60"
        >
          {update.applying ? 'Updating…' : 'Update'}
        </button>
        <button
          type="button"
          onClick={update.dismissUpdate}
          aria-label="Dismiss update notice"
          className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-slate-300 hover:text-white"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
