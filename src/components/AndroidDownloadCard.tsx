import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileArchive,
  Link2,
  Loader2,
  Package,
  QrCode,
  RefreshCw,
  Smartphone,
  Trash2,
} from 'lucide-react';
import {
  formatExportSize,
  validateApkDownloadUrl,
  type AndroidApkStatus,
  type AndroidExportInfo,
} from '../utils/androidExportFilter';
import { usePosStore } from '../contexts/PosStoreContext';
import { QrCodeCanvas } from './QrCodeCanvas';

interface AndroidDownloadCardProps {
  compact?: boolean;
  onFeedback?: (msg: string, isError?: boolean) => void;
}

export const AndroidDownloadCard: React.FC<AndroidDownloadCardProps> = ({
  compact = false,
  onFeedback,
}) => {
  const { dbState, updateShopSettings, activeStaff } = usePosStore();
  const savedApkUrl = (dbState.shop.androidApkUrl || '').trim();
  const canManageApkLink = Boolean(activeStaff?.permissions?.manageSettings);

  const [info, setInfo] = useState<AndroidExportInfo | null>(null);
  const [apkStatus, setApkStatus] = useState<AndroidApkStatus | null>(null);
  const [buildingApk, setBuildingApk] = useState(false);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkInput, setLinkInput] = useState(savedApkUrl);
  const [showQr, setShowQr] = useState(false);
  const [status, setStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    setLinkInput(savedApkUrl);
  }, [savedApkUrl]);

  const refreshApkStatus = () => {
    fetch('/api/export/android-apk-status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: AndroidApkStatus | null) => {
        if (data && typeof data.available === 'boolean') {
          setApkStatus(data);
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    let active = true;
    fetch('/api/export/android-project-info')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: AndroidExportInfo | null) => {
        if (active && data && typeof data.fileCount === 'number') {
          setInfo(data);
        }
      })
      .catch(() => {});

    fetch('/api/export/android-apk-status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: AndroidApkStatus | null) => {
        if (active && data && typeof data.available === 'boolean') {
          setApkStatus(data);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, []);

  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';

  const activeApkUrl = (() => {
    if (apkStatus?.available && apkStatus.downloadUrl) {
      return {
        url: apkStatus.downloadUrl,
        source: apkStatus.source,
        sizeLabel: apkStatus.sizeLabel,
        filename: apkStatus.filename || 'KiranaSetu-POS.apk',
      };
    }
    if (savedApkUrl) {
      const check = validateApkDownloadUrl(savedApkUrl);
      if (check.valid) {
        return {
          url: check.normalized,
          source: 'custom' as const,
          sizeLabel: '',
          filename: 'KiranaSetu-POS.apk',
        };
      }
    }
    return null;
  })();

  const qrTargetUrl = activeApkUrl
    ? activeApkUrl.url.startsWith('/') && currentOrigin
      ? `${currentOrigin}${activeApkUrl.url}`
      : activeApkUrl.url
    : '';

  async function handleBuildAndDownloadApk() {
    if (buildingApk) return;
    setBuildingApk(true);
    setStatus(null);
    try {
      const res = await fetch('/api/export/generate-apk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appUrl: currentOrigin }),
      });
      if (!res.ok) {
        let msg = 'Could not build APK right now.';
        try {
          const data = (await res.json()) as { error?: string };
          if (data?.error) msg = data.error;
        } catch {
          // ignore non-JSON body
        }
        throw new Error(msg);
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html')) {
        throw new Error(
          'APK builder API is unavailable on this static preview host. Run via the Node server (server.ts) or use your published https:// Cloud Run URL.',
        );
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'KiranaSetu-POS.apk';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);

      refreshApkStatus();
      const okMsg = `Downloaded KiranaSetu-POS.apk (${formatExportSize(blob.size)})! Tap the file on Android to install.`;
      setStatus({ kind: 'ok', text: okMsg });
      onFeedback?.(okMsg, false);
    } catch (err) {
      const errMsg =
        err instanceof Error
          ? err.message
          : 'APK build requires your published https:// app link.';
      setStatus({ kind: 'err', text: errMsg });
      onFeedback?.(errMsg, true);
    } finally {
      setBuildingApk(false);
    }
  }

  async function handleDownloadZip() {
    if (downloadingZip) return;
    setDownloadingZip(true);
    setStatus(null);
    try {
      const res = await fetch('/api/export/android-project.zip', {
        method: 'GET',
        cache: 'no-store',
      });
      if (!res.ok) {
        let msg = 'Could not generate Android project ZIP.';
        try {
          const data = (await res.json()) as { error?: string };
          if (data?.error) msg = data.error;
        } catch {
          // ignore non-JSON error body
        }
        throw new Error(msg);
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html')) {
        throw new Error(
          'Project ZIP export API is unavailable on this static preview host. Run via the Node server (server.ts) or use your published https:// Cloud Run URL.',
        );
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = info?.filename || 'kiranasetu-android-project.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);

      const okMsg = `Downloaded ${info?.filename || 'kiranasetu-android-project.zip'} — see BUILD_ANDROID_APK.md inside for APK build steps.`;
      setStatus({ kind: 'ok', text: okMsg });
      onFeedback?.(okMsg, false);
    } catch (err) {
      const errMsg =
        err instanceof Error
          ? err.message
          : 'Download requires an active connection to the app server.';
      setStatus({ kind: 'err', text: errMsg });
      onFeedback?.(errMsg, true);
    } finally {
      setDownloadingZip(false);
    }
  }

  function handleSaveApkLink(e: React.FormEvent) {
    e.preventDefault();
    setStatus(null);
    const check = validateApkDownloadUrl(linkInput);
    if (!check.valid) {
      const msg = check.error || 'Enter a valid https:// APK URL.';
      setStatus({ kind: 'err', text: msg });
      onFeedback?.(msg, true);
      return;
    }
    updateShopSettings({ androidApkUrl: check.normalized });
    setLinkOpen(false);
    const okMsg = 'Direct APK download link saved. Android users can now download KiranaSetu-POS.apk directly.';
    setStatus({ kind: 'ok', text: okMsg });
    onFeedback?.(okMsg, false);
  }

  function handleClearApkLink() {
    updateShopSettings({ androidApkUrl: '' });
    setLinkInput('');
    setShowQr(false);
    const okMsg = 'Removed saved APK download link.';
    setStatus({ kind: 'ok', text: okMsg });
    onFeedback?.(okMsg, false);
  }

  if (compact) {
    return (
      <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 space-y-2.5">
        <div className="flex items-start gap-2.5">
          <span className="w-8 h-8 rounded-lg bg-emerald-600 text-white inline-flex items-center justify-center shrink-0 mt-0.5">
            <Smartphone className="w-4 h-4" />
          </span>
          <div className="min-w-0 flex-1">
            <h4 className="text-xs font-bold text-slate-900">
              Direct Android APK Download
            </h4>
            <p className="text-[11px] text-slate-600 mt-0.5">
              {activeApkUrl
                ? `Tap below to download KiranaSetu-POS.apk${activeApkUrl.sizeLabel ? ` (${activeApkUrl.sizeLabel})` : ''}.`
                : 'One-tap signed .apk builder (works on your published link) or download the offline project ZIP.'}
            </p>
          </div>
        </div>

        {activeApkUrl ? (
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={activeApkUrl.url}
              download={activeApkUrl.filename}
              target={activeApkUrl.source === 'custom' || activeApkUrl.source === 'env' ? '_blank' : undefined}
              rel={activeApkUrl.source === 'custom' || activeApkUrl.source === 'env' ? 'noopener noreferrer' : undefined}
              className="flex-1 min-w-[165px] h-9 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download APK</span>
            </a>
            <button
              type="button"
              onClick={() => setShowQr((v) => !v)}
              className="h-9 px-3 rounded-lg border border-emerald-300 bg-white hover:bg-emerald-50 text-emerald-800 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <QrCode className="w-3.5 h-3.5" />
              <span>{showQr ? 'Hide QR' : 'QR'}</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => void handleBuildAndDownloadApk()}
              disabled={buildingApk}
              className="h-9 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
            >
              {buildingApk ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Building APK…</span>
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5" />
                  <span>Download APK</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => void handleDownloadZip()}
              disabled={downloadingZip}
              className="h-9 rounded-lg border border-emerald-300 bg-white hover:bg-emerald-50 disabled:opacity-60 text-emerald-900 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
            >
              {downloadingZip ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Packing…</span>
                </>
              ) : (
                <>
                  <FileArchive className="w-3.5 h-3.5" />
                  <span>Project (.zip){info ? ` · ${info.estimatedZipLabel}` : ''}</span>
                </>
              )}
            </button>
          </div>
        )}

        {showQr && qrTargetUrl && (
          <div className="flex flex-col items-center gap-1.5 pt-1 pb-0.5 bg-white rounded-lg border border-emerald-200 p-2.5">
            <QrCodeCanvas value={qrTargetUrl} size={116} alt="Scan to download KiranaSetu Android APK" />
            <span className="text-[10.5px] text-slate-600">Scan on Android to download .apk</span>
          </div>
        )}

        {canManageApkLink && (
          <div className="flex items-center justify-between gap-2 text-[10.5px] text-slate-600 pt-0.5">
            <button
              type="button"
              onClick={() => setLinkOpen((v) => !v)}
              className="font-semibold text-emerald-800 hover:underline inline-flex items-center gap-1"
            >
              <Link2 className="w-3 h-3" />
              <span>{activeApkUrl?.source === 'custom' ? 'Update APK Link' : 'Paste .apk URL'}</span>
            </button>
            {activeApkUrl && (
              <button
                type="button"
                onClick={() => void handleDownloadZip()}
                disabled={downloadingZip}
                className="font-medium text-slate-600 hover:text-slate-900 underline"
              >
                {downloadingZip ? 'Packing…' : 'Source (.zip)'}
              </button>
            )}
          </div>
        )}

        {linkOpen && canManageApkLink && (
          <form onSubmit={handleSaveApkLink} className="space-y-1.5 pt-1">
            <label htmlFor="compact-apk-url" className="sr-only">
              Direct HTTPS APK download URL
            </label>
            <div className="flex gap-1.5">
              <input
                id="compact-apk-url"
                type="url"
                value={linkInput}
                onChange={(e) => setLinkInput(e.target.value)}
                placeholder="https://.../KiranaSetu-POS.apk"
                className="flex-1 min-w-0 h-8 px-2.5 text-[11px] rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
              />
              <button
                type="submit"
                className="h-8 px-3 rounded-lg bg-[#0B2545] text-white text-[11px] font-semibold shrink-0"
              >
                Save
              </button>
            </div>
            {savedApkUrl && (
              <button
                type="button"
                onClick={handleClearApkLink}
                className="text-[10.5px] font-medium text-rose-700 hover:underline inline-flex items-center gap-1"
              >
                <Trash2 className="w-3 h-3" />
                <span>Remove saved APK link</span>
              </button>
            )}
          </form>
        )}

        {status && (
          <p
            className={`text-[11px] font-medium px-2.5 py-1.5 rounded-lg ${
              status.kind === 'ok'
                ? 'bg-emerald-100 text-emerald-900'
                : 'bg-rose-100 text-rose-900'
            }`}
          >
            {status.text}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white inline-flex items-center justify-center shrink-0">
            <Smartphone className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-900">
              Direct Android APK Download
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {activeApkUrl
                ? `Direct .apk download is active${activeApkUrl.sizeLabel ? ` (${activeApkUrl.sizeLabel})` : ''}. Share the button or QR code below with Android counter phones.`
                : 'Tap Download KiranaSetu-POS.apk to build and download a real signed Android APK right from your published app, or grab the offline project ZIP.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {activeApkUrl ? (
            <>
              <a
                href={activeApkUrl.url}
                download={activeApkUrl.filename}
                target={activeApkUrl.source === 'custom' || activeApkUrl.source === 'env' ? '_blank' : undefined}
                rel={activeApkUrl.source === 'custom' || activeApkUrl.source === 'env' ? 'noopener noreferrer' : undefined}
                className="inline-flex items-center justify-center gap-2 px-4 h-10 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold whitespace-nowrap transition-colors"
              >
                <Download className="w-4 h-4" />
                <span>Download KiranaSetu-POS.apk</span>
              </a>
              <button
                type="button"
                onClick={() => setShowQr((v) => !v)}
                className="inline-flex items-center justify-center gap-1.5 px-3 h-10 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold whitespace-nowrap"
              >
                <QrCode className="w-4 h-4" />
                <span>{showQr ? 'Hide QR' : 'APK QR'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleBuildAndDownloadApk()}
                disabled={buildingApk}
                title="Rebuild a fresh signed APK from your published URL"
                className="inline-flex items-center justify-center gap-1.5 px-3 h-10 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-60 text-slate-700 text-xs font-semibold whitespace-nowrap"
              >
                {buildingApk ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                <span>{buildingApk ? 'Rebuilding…' : 'Rebuild'}</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void handleBuildAndDownloadApk()}
              disabled={buildingApk}
              className="inline-flex items-center justify-center gap-2 px-4 h-10 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold whitespace-nowrap transition-colors"
            >
              {buildingApk ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Building APK (~30s)…</span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  <span>Download KiranaSetu-POS.apk</span>
                </>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleDownloadZip()}
            disabled={downloadingZip}
            className="inline-flex items-center justify-center gap-2 px-3.5 h-10 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-60 text-slate-800 text-xs font-semibold whitespace-nowrap transition-colors"
          >
            {downloadingZip ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Packing ZIP…</span>
              </>
            ) : (
              <>
                <FileArchive className="w-4 h-4" />
                <span>Download Project (.zip)</span>
              </>
            )}
          </button>
        </div>
      </div>

      {showQr && qrTargetUrl && (
        <div className="flex flex-col sm:flex-row items-center gap-4 rounded-xl border border-emerald-200 bg-emerald-50/50 p-4">
          <div className="p-2 bg-white rounded-xl border border-emerald-200 shrink-0">
            <QrCodeCanvas value={qrTargetUrl} size={128} alt="Scan on Android to download KiranaSetu APK" />
          </div>
          <div className="space-y-1 text-xs text-slate-700 text-center sm:text-left min-w-0">
            <p className="font-semibold text-slate-900">Scan on Android to Download APK</p>
            <p className="text-slate-600 break-all font-mono-num text-[11px]">{qrTargetUrl}</p>
            <p className="text-[11px] text-slate-500">
              After downloading, open the file on Android and allow installing from your browser or Files app.
            </p>
          </div>
        </div>
      )}

      {canManageApkLink && (
        <form
          onSubmit={handleSaveApkLink}
          className="rounded-lg bg-slate-50 border border-slate-200 p-3.5 flex flex-col sm:flex-row sm:items-end gap-2.5"
        >
          <div className="flex-1 min-w-0">
            <label htmlFor="settings-apk-url" className="block text-[11px] font-semibold text-slate-700 mb-1">
              Or Link a Custom Hosted APK URL (https://)
            </label>
            <input
              id="settings-apk-url"
              type="url"
              value={linkInput}
              onChange={(e) => setLinkInput(e.target.value)}
              placeholder="https://github.com/your-org/kiranasetu/releases/latest/download/app-debug.apk"
              className="w-full h-9 px-3 text-xs rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
            />
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="submit"
              className="h-9 px-4 rounded-lg bg-[#0B2545] hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Link2 className="w-3.5 h-3.5" />
              <span>Save APK Link</span>
            </button>
            {savedApkUrl && (
              <button
                type="button"
                onClick={handleClearApkLink}
                className="h-9 px-3 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-xs font-semibold inline-flex items-center gap-1"
                title="Remove saved APK link"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear</span>
              </button>
            )}
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
        <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2.5 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <div className="min-w-0">
            <p className="font-semibold text-slate-800 truncate">One-Click Signed APK</p>
            <p className="text-[11px] text-slate-500">Builds automatically on published URL</p>
          </div>
        </div>
        <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2.5 flex items-center gap-2">
          <Package className="w-4 h-4 text-slate-600 shrink-0" />
          <div className="min-w-0">
            <p className="font-semibold text-slate-800 truncate">
              {info ? `${info.fileCount} project files` : 'Complete source'}
            </p>
            <p className="text-[11px] text-slate-500">
              {info ? `~${info.estimatedZipLabel} ZIP download` : 'Lean ZIP without caches'}
            </p>
          </div>
        </div>
        <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2.5 flex items-center gap-2">
          <FileArchive className="w-4 h-4 text-blue-600 shrink-0" />
          <div className="min-w-0">
            <p className="font-semibold text-slate-800 truncate">Cloud APK Workflow</p>
            <p className="text-[11px] text-slate-500">Capacitor + GitHub Actions included</p>
          </div>
        </div>
      </div>

      {status && (
        <p
          className={`text-xs font-medium px-3 py-2 rounded-lg ${
            status.kind === 'ok'
              ? 'bg-emerald-50 border border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border border-rose-200 text-rose-900'
          }`}
        >
          {status.text}
        </p>
      )}
    </div>
  );
};
