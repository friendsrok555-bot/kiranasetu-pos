import { useCallback, useEffect, useRef, useState } from 'react';

const CHECK_INTERVAL_MS = 5 * 60 * 1000;
const VERSION_STORAGE_KEY = 'kiranasetu_app_build_id';

export interface AppVersionInfo {
  version: string;
  buildId: string;
  startedAt: string;
}

export interface AutoUpdateState {
  updateAvailable: boolean;
  checking: boolean;
  applying: boolean;
  currentVersion: string;
  latestVersion: string;
  lastCheckedAt: string;
  statusMessage: string;
  checkNow: () => Promise<boolean>;
  applyUpdate: () => Promise<void>;
  dismissUpdate: () => void;
}

export function useAutoUpdate(): AutoUpdateState {
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [currentVersion, setCurrentVersion] = useState('1.0.0');
  const [latestVersion, setLatestVersion] = useState('1.0.0');
  const [lastCheckedAt, setLastCheckedAt] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [dismissed, setDismissed] = useState(false);
  const waitingWorkerRef = useRef<ServiceWorker | null>(null);
  const initialBuildIdRef = useRef<string | null>(null);

  const checkNow = useCallback(async (): Promise<boolean> => {
    if (typeof window === 'undefined' || !navigator.onLine) {
      setStatusMessage('Offline — updates will check automatically when online.');
      return false;
    }
    setChecking(true);
    setStatusMessage('');
    let foundUpdate = false;

    try {
      // 1. Check Service Worker for waiting/new scripts
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) {
          await reg.update().catch(() => {});
          if (reg.waiting) {
            waitingWorkerRef.current = reg.waiting;
            foundUpdate = true;
          }
        }
      }

      // 2. Compare server buildId from /api/app-version
      const res = await fetch('/api/app-version', {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache' },
      });
      let resolvedVersion = latestVersion;
      if (res.ok) {
        const data = (await res.json()) as Partial<AppVersionInfo>;
        const version = data.version || '1.0.0';
        resolvedVersion = version;
        const buildId = data.buildId || version;
        setLatestVersion(version);
        if (!initialBuildIdRef.current) {
          const saved = window.sessionStorage.getItem(VERSION_STORAGE_KEY);
          if (saved && saved !== buildId) {
            foundUpdate = true;
          } else {
            initialBuildIdRef.current = buildId;
            window.sessionStorage.setItem(VERSION_STORAGE_KEY, buildId);
            setCurrentVersion(version);
          }
        } else if (initialBuildIdRef.current !== buildId) {
          foundUpdate = true;
        }
      }

      const nowTime = new Date().toLocaleTimeString('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
      });
      setLastCheckedAt(nowTime);

      if (foundUpdate) {
        setDismissed(false);
        setUpdateAvailable(true);
        setStatusMessage(`New update ready (v${resolvedVersion}). Tap Update Now.`);
      } else {
        setStatusMessage('You are on the latest version.');
      }
    } catch {
      setStatusMessage('Could not check for updates right now.');
    } finally {
      setChecking(false);
    }

    return foundUpdate;
  }, [latestVersion]);

  const applyUpdate = useCallback(async () => {
    setApplying(true);
    setStatusMessage('Applying update…');
    try {
      // Clear SW caches only (never clears localStorage/IndexedDB shop data)
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter((k) => k.startsWith('kiranasetu-pwa-'))
            .map((k) => caches.delete(k)),
        );
      }

      if (waitingWorkerRef.current) {
        waitingWorkerRef.current.postMessage({ type: 'SKIP_WAITING' });
      } else if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg?.waiting) {
          reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        }
      }

      // Sync build marker so reload doesn't immediately re-prompt
      const res = await fetch('/api/app-version', { cache: 'no-store' }).catch(() => null);
      if (res && res.ok) {
        const data = (await res.json()) as Partial<AppVersionInfo>;
        if (data.buildId) {
          window.sessionStorage.setItem(VERSION_STORAGE_KEY, data.buildId);
        }
      }
    } finally {
      window.location.reload();
    }
  }, []);

  const dismissUpdate = useCallback(() => {
    setDismissed(true);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    // Listen for newly installed Service Worker updates
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .getRegistration()
        .then((reg) => {
          if (!reg) return;
          if (reg.waiting) {
            waitingWorkerRef.current = reg.waiting;
            setUpdateAvailable(true);
          }
          reg.addEventListener('updatefound', () => {
            const installing = reg.installing;
            if (!installing) return;
            installing.addEventListener('statechange', () => {
              if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                waitingWorkerRef.current = installing;
                setDismissed(false);
                setUpdateAvailable(true);
              }
            });
          });
        })
        .catch(() => {});
    }

    void checkNow();
    const timer = window.setInterval(() => {
      if (navigator.onLine) void checkNow();
    }, CHECK_INTERVAL_MS);

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        void checkNow();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    updateAvailable: updateAvailable && !dismissed,
    checking,
    applying,
    currentVersion,
    latestVersion,
    lastCheckedAt,
    statusMessage,
    checkNow,
    applyUpdate,
    dismissUpdate,
  };
}
