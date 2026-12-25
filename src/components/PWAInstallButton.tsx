import React, { useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  MessageCircle,
  Monitor,
  MoreVertical,
  PlusSquare,
  QrCode,
  Share,
  Share2,
  Smartphone,
  Upload,
  X,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { usePosStore } from '../contexts/PosStoreContext';
import { QrCodeCanvas } from './QrCodeCanvas';
import { AndroidDownloadCard } from './AndroidDownloadCard';
import { todayISO } from '../utils/posMath';

interface PWAInstallButtonProps {
  variant?: 'header' | 'card' | 'mobile_banner';
  onAfterOpen?: () => void;
}

type DeviceTab = 'android' | 'windows';

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'header',
  onAfterOpen,
}) => {
  const { isInstallable, isInstalled, isIOS, isAndroid, install } = usePWAInstall();
  const {
    dbState,
    exportBackupJson,
    importBackupJson,
    mergeBackupJson,
    lastAutoSaveAt,
    pendingSyncCount,
  } = usePosStore();
  const [guideOpen, setGuideOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<DeviceTab>(isAndroid || isIOS ? 'android' : 'windows');
  const [copied, setCopied] = useState(false);
  const [shareMsg, setShareMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);

  if (isInstalled && variant === 'mobile_banner') {
    return null;
  }

  const appUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/` : '';

  const isInIframe =
    typeof window !== 'undefined' && window.self !== window.top;

  const whatsappShareUrl = `https://wa.me/?text=${encodeURIComponent(
    `Open KiranaSetu POS on your phone and tap Chrome menu → Install app:\n${appUrl}`,
  )}`;

  async function handleAction() {
    setShareMsg(null);
    setActiveTab(isAndroid || isIOS ? 'android' : 'windows');
    setGuideOpen(true);
    onAfterOpen?.();
  }

  async function handleOneTapInstall() {
    if (!isInstallable) return;
    const accepted = await install();
    if (accepted) {
      setShareMsg({ kind: 'ok', text: 'App installed on this device.' });
    }
  }

  async function handleCopyLink() {
    try {
      await navigator.clipboard.writeText(appUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  async function handleShareOrDownloadBackup() {
    setShareMsg(null);
    const filename = `kiranasetu_backup_${todayISO()}.json`;
    const jsonText = JSON.stringify(dbState, null, 2);
    const file = new File([jsonText], filename, { type: 'application/json' });
    const nav = navigator as Navigator & {
      canShare?: (data: ShareData) => boolean;
    };

    try {
      if (typeof nav.share === 'function' && nav.canShare?.({ files: [file] })) {
        await nav.share({
          title: 'KiranaSetu Billing Backup',
          text: 'Import this file in KiranaSetu on your other device to copy all bills, parties & items.',
          files: [file],
        });
        setShareMsg({ kind: 'ok', text: `Shared ${filename}` });
        return;
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
    }

    exportBackupJson();
    setShareMsg({
      kind: 'ok',
      text: `Downloaded ${filename}. Send it to your other device via WhatsApp or USB and tap Import.`,
    });
  }

  async function handleImportFile(
    e: React.ChangeEvent<HTMLInputElement>,
    mode: 'merge' | 'replace',
  ) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setShareMsg(null);
    try {
      const text = await file.text();
      if (mode === 'merge') {
        const result = mergeBackupJson(text);
        setShareMsg({
          kind: 'ok',
          text: `Merged ${file.name}: ${result.added} new added, ${result.updated} updated. Previous data was auto-saved to your vault.`,
        });
      } else {
        importBackupJson(text);
        setShareMsg({
          kind: 'ok',
          text: `Replaced data with ${file.name}. Previous data was auto-saved to your vault.`,
        });
      }
    } catch (err) {
      setShareMsg({
        kind: 'err',
        text:
          err instanceof Error
            ? err.message
            : 'Could not read that backup file. Please select a valid KiranaSetu .json backup.',
      });
    }
  }

  const formattedSavedTime = (() => {
    if (!lastAutoSaveAt) return null;
    const parsed = new Date(lastAutoSaveAt);
    if (Number.isNaN(parsed.getTime())) {
      return lastAutoSaveAt;
    }
    return parsed.toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
    });
  })();

  const trigger =
    variant === 'card' ? (
      <button
        type="button"
        onClick={() => void handleAction()}
        className="w-full px-3.5 py-3 rounded-2xl bg-gradient-to-r from-[#0B2545] to-[#0070E0] text-white flex items-center justify-between gap-3 text-left shadow-sm active:opacity-95"
      >
        <div className="flex items-center gap-3 min-w-0">
          <span className="w-9 h-9 rounded-xl bg-white/15 inline-flex items-center justify-center shrink-0">
            <QrCode className="w-5 h-5" />
          </span>
          <div className="min-w-0">
            <p className="text-xs font-bold truncate">
              {isInstalled ? 'Share Data & Add Device' : 'Install on PC + Phone'}
            </p>
            <p className="text-[11px] text-blue-100 truncate">
              {isInstalled
                ? 'QR link & backup sync between devices'
                : 'Scan QR for Android · One-tap desktop setup'}
            </p>
          </div>
        </div>
        <span className="px-2.5 py-1 rounded-lg bg-white text-[#0B2545] text-[11px] font-bold shrink-0 inline-flex items-center gap-1">
          {isInstalled ? (
            <Share2 className="w-3.5 h-3.5" />
          ) : (
            <Download className="w-3.5 h-3.5" />
          )}
          {isInstalled ? 'Share' : 'Install'}
        </span>
      </button>
    ) : variant === 'mobile_banner' ? (
      <button
        type="button"
        onClick={() => void handleAction()}
        className="w-full px-3.5 py-2.5 rounded-xl bg-[#EEF6FD] border border-[#BFDBFE] text-[#0B2545] flex items-center justify-between gap-3 text-left active:bg-blue-100"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <img
            src="/pwa-192x192.png"
            alt="KiranaSetu"
            className="w-8 h-8 rounded-lg shrink-0 shadow-xs"
          />
          <div className="min-w-0">
            <p className="text-xs font-bold text-slate-900 truncate">
              Install KiranaSetu App
            </p>
            <p className="text-[10.5px] text-slate-600 truncate">
              PC + Android ready · Offline billing &amp; backup share
            </p>
          </div>
        </div>
        <span className="px-2.5 py-1.5 rounded-lg bg-[#0070E0] text-white text-[11px] font-bold shrink-0 inline-flex items-center gap-1">
          <Download className="w-3.5 h-3.5" />
          Get App
        </span>
      </button>
    ) : (
      <button
        type="button"
        onClick={() => void handleAction()}
        title="Install KiranaSetu on Windows PC & Android, and share data"
        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-[#0070E0] bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg whitespace-nowrap shrink-0 transition-colors"
      >
        {isInstalled ? (
          <Share2 className="w-3.5 h-3.5" />
        ) : (
          <Download className="w-3.5 h-3.5" />
        )}
        <span>{isInstalled ? 'Devices & Share' : 'Install App'}</span>
      </button>
    );

  return (
    <>
      {trigger}

      {guideOpen && (
        <div
          className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-slate-900/60 p-0 sm:p-4 backdrop-blur-[1px]"
          onClick={() => setGuideOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-lg max-h-[92vh] overflow-y-auto bg-white rounded-t-3xl sm:rounded-2xl p-5 pb-[calc(20px+env(safe-area-inset-bottom))] shadow-2xl space-y-4 text-slate-900"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <img
                  src="/pwa-192x192.png"
                  alt="KiranaSetu POS"
                  className="w-11 h-11 rounded-xl border border-slate-200 shrink-0"
                />
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-slate-900">
                    Install on PC + Android &amp; Share Data
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Use full-screen offline billing on both devices
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setGuideOpen(false)}
                aria-label="Close install wizard"
                className="w-8 h-8 rounded-full inline-flex items-center justify-center text-slate-400 hover:bg-slate-100 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isInstallable && !isInstalled && (
              <button
                type="button"
                onClick={() => void handleOneTapInstall()}
                className="w-full h-10 rounded-xl bg-[#0070E0] hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors"
              >
                <Download className="w-4 h-4" />
                <span>Install on This Device Now</span>
              </button>
            )}

            {isInIframe && (
              <div className="px-3 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-[11.5px] text-amber-900 flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">
                  Open in its own browser tab to enable one-click install.
                </span>
                <a
                  href={appUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 h-8 rounded-lg bg-[#0B2545] text-white text-xs font-bold inline-flex items-center gap-1.5 shrink-0"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Open App Tab</span>
                </a>
              </div>
            )}

            {/* Tabs */}
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl">
              <button
                type="button"
                onClick={() => setActiveTab('android')}
                className={`h-9 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                  activeTab === 'android'
                    ? 'bg-white text-[#0B2545] shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>Android Phone</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('windows')}
                className={`h-9 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                  activeTab === 'windows'
                    ? 'bg-white text-[#0B2545] shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Monitor className="w-3.5 h-3.5" />
                <span>Windows PC</span>
              </button>
            </div>

            {activeTab === 'android' ? (
              <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-[148px_1fr] gap-4 items-center rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                <div className="flex flex-col items-center gap-1.5 mx-auto">
                  {appUrl ? (
                    <div className="p-1.5 bg-white rounded-xl border border-slate-200 shadow-xs">
                      <QrCodeCanvas
                        value={appUrl}
                        size={128}
                        alt="Scan with Android phone to open KiranaSetu POS"
                      />
                    </div>
                  ) : null}
                  <span className="text-[10.5px] font-medium text-slate-500">
                    Scan with Phone Camera
                  </span>
                </div>

                {isIOS ? (
                  <ol className="space-y-2 text-xs text-slate-700">
                    <li className="flex items-start gap-2">
                      <span className="w-5 h-5 rounded-full bg-blue-100 text-[#0070E0] font-bold text-[11px] inline-flex items-center justify-center shrink-0 mt-0.5">
                        1
                      </span>
                      <span>
                        Scan the QR code or open this link in <strong>Safari</strong>.
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="w-5 h-5 rounded-full bg-blue-100 text-[#0070E0] font-bold text-[11px] inline-flex items-center justify-center shrink-0 mt-0.5">
                        2
                      </span>
                      <span>
                        Tap <Share className="w-3.5 h-3.5 inline mx-0.5 text-[#0070E0]" />{' '}
                        <strong>Share</strong> → <PlusSquare className="w-3.5 h-3.5 inline mx-0.5 text-[#0070E0]" />{' '}
                        <strong>Add to Home Screen</strong>.
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="w-5 h-5 rounded-full bg-blue-100 text-[#0070E0] font-bold text-[11px] inline-flex items-center justify-center shrink-0 mt-0.5">
                        3
                      </span>
                      <span>Tap <strong>Add</strong> to pin KiranaSetu to your home screen.</span>
                    </li>
                  </ol>
                ) : (
                  <ol className="space-y-2 text-xs text-slate-700">
                    <li className="flex items-start gap-2">
                      <span className="w-5 h-5 rounded-full bg-blue-100 text-[#0070E0] font-bold text-[11px] inline-flex items-center justify-center shrink-0 mt-0.5">
                        1
                      </span>
                      <span>
                        Point your Android camera at the QR code (or send link on WhatsApp) to open in <strong>Chrome</strong>.
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="w-5 h-5 rounded-full bg-blue-100 text-[#0070E0] font-bold text-[11px] inline-flex items-center justify-center shrink-0 mt-0.5">
                        2
                      </span>
                      <span>
                        Tap the <MoreVertical className="w-3.5 h-3.5 inline mx-0.5 text-slate-700" /> menu in top-right Chrome.
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="w-5 h-5 rounded-full bg-blue-100 text-[#0070E0] font-bold text-[11px] inline-flex items-center justify-center shrink-0 mt-0.5">
                        3
                      </span>
                      <span>
                        Tap <strong>Install app</strong> (or <strong>Add to Home screen</strong>) and confirm.
                      </span>
                    </li>
                  </ol>
                )}
              </div>
              <AndroidDownloadCard compact />
            </div>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5 text-xs text-slate-700">
                <ol className="space-y-2">
                  <li className="flex items-start gap-2">
                    <span className="w-5 h-5 rounded-full bg-blue-100 text-[#0070E0] font-bold text-[11px] inline-flex items-center justify-center shrink-0 mt-0.5">
                      1
                    </span>
                    <span>
                      Open the link in <strong>Google Chrome</strong> or <strong>Microsoft Edge</strong> on your Windows PC.
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="w-5 h-5 rounded-full bg-blue-100 text-[#0070E0] font-bold text-[11px] inline-flex items-center justify-center shrink-0 mt-0.5">
                      2
                    </span>
                    <span>
                      Click the <strong>Install</strong> icon on the right side of the address bar (or menu → <strong>Apps → Install KiranaSetu</strong>).
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="w-5 h-5 rounded-full bg-blue-100 text-[#0070E0] font-bold text-[11px] inline-flex items-center justify-center shrink-0 mt-0.5">
                      3
                    </span>
                    <span>
                      Pin it to your Windows Taskbar for instant counter billing, barcode scanning, and thermal printing.
                    </span>
                  </li>
                </ol>
              </div>
            )}

            {/* Quick Link Actions */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopyLink()}
                className="flex-1 min-w-[130px] h-9 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center justify-center gap-1.5"
              >
                {copied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Link Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy App Link</span>
                  </>
                )}
              </button>
              <a
                href={whatsappShareUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex-1 min-w-[150px] h-9 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                <span>Send Link on WhatsApp</span>
              </a>
            </div>

            {/* Share Data Strip (PC <-> Android) */}
            <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-bold text-[#0B2545]">
                    Share Data Between PC &amp; Android
                  </h4>
                  <p className="text-[11px] text-slate-600">
                    All edits auto-save offline on this device
                    {formattedSavedTime ? ` (saved ${formattedSavedTime})` : ''}.
                    {pendingSyncCount > 0 ? ` ${pendingSyncCount} offline edits queued.` : ''}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleShareOrDownloadBackup()}
                  className="flex-1 min-w-[140px] h-9 rounded-lg bg-[#0B2545] hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  <span>Share / Save Backup</span>
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex-1 min-w-[130px] h-9 rounded-lg border border-[#0B2545]/30 bg-white hover:bg-slate-50 text-[#0B2545] text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Smart Merge</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  onChange={(e) => void handleImportFile(e, 'merge')}
                  className="hidden"
                />
                <input
                  ref={replaceInputRef}
                  type="file"
                  accept="application/json,.json"
                  onChange={(e) => void handleImportFile(e, 'replace')}
                  className="hidden"
                />
              </div>
              <div className="flex items-center justify-between text-[10.5px] text-slate-500">
                <span>Smart Merge keeps unique bills &amp; items from both devices.</span>
                <button
                  type="button"
                  onClick={() => replaceInputRef.current?.click()}
                  className="font-semibold text-slate-600 hover:text-rose-600 underline shrink-0 ml-2"
                >
                  Full Replace
                </button>
              </div>

              {shareMsg && (
                <p
                  className={`text-[11px] font-medium px-2.5 py-1.5 rounded-lg ${
                    shareMsg.kind === 'ok'
                      ? 'bg-emerald-100/80 text-emerald-900'
                      : 'bg-rose-100 text-rose-900'
                  }`}
                >
                  {shareMsg.text}
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};

