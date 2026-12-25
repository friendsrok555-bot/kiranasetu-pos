import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Cloud,
  CloudOff,
  CloudUpload,
  Database,
  Download,
  GitMerge,
  HardDrive,
  Loader2,
  LogOut,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { User } from '@supabase/supabase-js';
import { usePosStore } from '../contexts/PosStoreContext';
import {
  deleteSupabaseBackup,
  downloadSupabaseBackup,
  fetchSupabaseWorkspace,
  getSupabaseDeviceId,
  listSupabaseBackups,
  signInSupabaseEmail,
  signOutSupabase,
  signUpSupabaseEmail,
  subscribeSupabaseWorkspace,
  supabase,
  uploadSupabaseBackup,
  upsertSupabaseWorkspace,
  type SupabaseBackupFile,
  type SupabaseWorkspaceRow,
} from '../lib/supabase';

const AUTO_SYNC_KEY = 'kiranasetu_supabase_auto_sync';

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateTime(iso: string): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function SupabaseSyncPanel({
  onFeedback,
}: {
  onFeedback: (msg: string, isError?: boolean) => void;
}) {
  const { dbState, isOnline, importBackupJson, mergeBackupJson } = usePosStore();
  const deviceId = useMemo(() => getSupabaseDeviceId(), []);

  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  const [autoSync, setAutoSync] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(AUTO_SYNC_KEY);
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });

  const [syncState, setSyncState] = useState<'idle' | 'syncing' | 'synced' | 'conflict' | 'error'>(
    'idle',
  );
  const [syncError, setSyncError] = useState('');
  const [remoteRevision, setRemoteRevision] = useState<number | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string>('');
  const [remoteDevice, setRemoteDevice] = useState<string>('');
  const [backups, setBackups] = useState<SupabaseBackupFile[]>([]);
  const [backupsBusy, setBackupsBusy] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<
    | null
    | { type: 'restore'; file: SupabaseBackupFile }
    | { type: 'delete'; file: SupabaseBackupFile }
    | { type: 'pull' }
  >(null);

  const dbStateRef = useRef(dbState);
  dbStateRef.current = dbState;
  const autoSyncRef = useRef(autoSync);
  autoSyncRef.current = autoSync;
  const remoteRevisionRef = useRef<number | null>(null);
  remoteRevisionRef.current = remoteRevision;
  const applyingRemoteRef = useRef(false);
  const pushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPushedHashRef = useRef<string>('');
  const initializedUserRef = useRef<string | null>(null);

  const refreshBackups = useCallback(async (uid: string) => {
    setBackupsBusy(true);
    try {
      const files = await listSupabaseBackups(uid);
      setBackups(files);
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : 'Unable to load Supabase backups.', true);
    } finally {
      setBackupsBusy(false);
    }
  }, [onFeedback]);

  const applyRemoteRow = useCallback(
    (row: SupabaseWorkspaceRow, mode: 'replace' | 'merge') => {
      applyingRemoteRef.current = true;
      try {
        const json = JSON.stringify(row.payload);
        if (mode === 'merge') {
          const res = mergeBackupJson(json);
          onFeedback(
            `Smart merged cloud data (rev ${row.revision}): ${res.added} added, ${res.updated} updated.`,
          );
        } else {
          importBackupJson(json);
        }
        lastPushedHashRef.current = json;
        setRemoteRevision(Number(row.revision));
        setRemoteDevice(row.updated_by_device || '');
        setLastSyncedAt(row.updated_at || new Date().toISOString());
        setSyncState('synced');
        setSyncError('');
      } finally {
        setTimeout(() => {
          applyingRemoteRef.current = false;
        }, 500);
      }
    },
    [importBackupJson, mergeBackupJson, onFeedback],
  );

  const pushLocal = useCallback(
    async (uid: string, force = false) => {
      if (!isOnline) {
        setSyncState('error');
        setSyncError('Device is offline. Connect to the internet to sync.');
        return;
      }
      setSyncState('syncing');
      setSyncError('');
      try {
        const snapshot = dbStateRef.current;
        const json = JSON.stringify(snapshot);
        const res = await upsertSupabaseWorkspace({
          ownerId: uid,
          payload: snapshot,
          expectedRevision: remoteRevisionRef.current,
          deviceId,
          force,
        });
        if (res.conflict) {
          setRemoteRevision(Number(res.row.revision));
          setRemoteDevice(res.row.updated_by_device || '');
          setSyncState('conflict');
          setSyncError(
            `Another device (${res.row.updated_by_device || 'unknown'}) saved a newer version (rev ${res.row.revision}). Pull or Smart Merge first.`,
          );
          return;
        }
        lastPushedHashRef.current = json;
        setRemoteRevision(Number(res.row.revision));
        setRemoteDevice(deviceId);
        setLastSyncedAt(res.row.updated_at || new Date().toISOString());
        setSyncState('synced');
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Supabase sync failed.';
        setSyncState('error');
        setSyncError(msg);
        onFeedback(msg, true);
      }
    },
    [deviceId, isOnline, onFeedback],
  );

  // Restore existing Supabase session
  useEffect(() => {
    let active = true;
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (active) setUser(data.session?.user ?? null);
      })
      .finally(() => {
        if (active) setAuthLoading(false);
      });

    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
    });

    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  // Load workspace & backups + subscribe to Realtime when signed in
  useEffect(() => {
    if (!user) {
      initializedUserRef.current = null;
      setBackups([]);
      setRemoteRevision(null);
      setLastSyncedAt('');
      setSyncState('idle');
      setSyncError('');
      return;
    }
    if (initializedUserRef.current === user.id) return;
    initializedUserRef.current = user.id;

    let cancelled = false;
    let channel: ReturnType<typeof subscribeSupabaseWorkspace> | null = null;
    (async () => {
      setSyncState('syncing');
      try {
        const existing = await fetchSupabaseWorkspace(user.id);
        if (cancelled) return;
        if (existing) {
          setRemoteRevision(Number(existing.revision));
          setRemoteDevice(existing.updated_by_device || '');
          setLastSyncedAt(existing.updated_at || '');
          const localJson = JSON.stringify(dbStateRef.current);
          const remoteJson = JSON.stringify(existing.payload);
          if (localJson === remoteJson) {
            lastPushedHashRef.current = localJson;
            setSyncState('synced');
          } else {
            // Do not overwrite local data silently on first connect — let user choose Pull/Push/Smart Merge
            setSyncState('conflict');
            setSyncError(
              `Cloud data found (rev ${existing.revision} · ${existing.payload?.items?.length ?? 0} items, ${existing.payload?.invoices?.length ?? 0} bills). Choose Pull, Push, or Smart Merge.`,
            );
          }
        } else {
          setSyncState('idle');
        }
      } catch (err) {
        if (!cancelled) {
          setSyncState('error');
          setSyncError(err instanceof Error ? err.message : 'Unable to reach Supabase.');
        }
      }
      if (!cancelled) {
        void refreshBackups(user.id);
      }
    })();

    channel = subscribeSupabaseWorkspace(user.id, (row) => {
      if (row.updated_by_device === deviceId) return;
      if (remoteRevisionRef.current !== null && Number(row.revision) <= remoteRevisionRef.current) {
        return;
      }
      if (autoSyncRef.current) {
        applyRemoteRow(row, 'replace');
        onFeedback(
          `Live update received from ${row.updated_by_device || 'another device'} (rev ${row.revision}).`,
        );
      } else {
        setRemoteRevision(Number(row.revision));
        setRemoteDevice(row.updated_by_device || '');
        setSyncState('conflict');
        setSyncError(`Newer update available from ${row.updated_by_device || 'another device'}.`);
      }
    });

    return () => {
      cancelled = true;
      initializedUserRef.current = null;
      if (channel) void supabase.removeChannel(channel);
    };
  }, [applyRemoteRow, deviceId, onFeedback, refreshBackups, user]);

  // Debounced auto-push on local edits (only after initial sync is clean)
  useEffect(() => {
    if (!user || !autoSync || !isOnline) return;
    if (applyingRemoteRef.current) return;
    if (syncState !== 'synced') return;

    const currentJson = JSON.stringify(dbState);
    if (currentJson === lastPushedHashRef.current) return;

    if (pushTimerRef.current) clearTimeout(pushTimerRef.current);
    pushTimerRef.current = setTimeout(() => {
      void pushLocal(user.id, false);
    }, 1500);

    return () => {
      if (pushTimerRef.current) clearTimeout(pushTimerRef.current);
    };
  }, [autoSync, dbState, isOnline, pushLocal, syncState, user]);

  function toggleAutoSync() {
    setAutoSync((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(AUTO_SYNC_KEY, next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim() || password.length < 6) {
      onFeedback('Enter a valid email and a password of at least 6 characters.', true);
      return;
    }
    setAuthBusy(true);
    try {
      if (authMode === 'signup') {
        const res = await signUpSupabaseEmail(email, password);
        if (res.needsEmailConfirmation) {
          onFeedback(
            `Account created for ${email.trim()}. Check your inbox to confirm your email, then sign in.`,
          );
          setAuthMode('signin');
        } else {
          onFeedback('Supabase account created and signed in. Cloud sync & backups are ready!');
        }
      } else {
        await signInSupabaseEmail(email, password);
        onFeedback('Signed in to Supabase. Multi-device sync & cloud backups are ready.');
      }
      setPassword('');
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : 'Supabase authentication failed.', true);
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleSignOut() {
    try {
      await signOutSupabase();
      onFeedback('Signed out of Supabase Cloud.');
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : 'Sign out failed.', true);
    }
  }

  async function handlePull(mode: 'replace' | 'merge') {
    if (!user) return;
    setSyncState('syncing');
    setSyncError('');
    try {
      const row = await fetchSupabaseWorkspace(user.id);
      if (!row) {
        setSyncState('idle');
        onFeedback('No cloud workspace found yet. Click "Push Local → Cloud" to upload first.', true);
        return;
      }
      applyRemoteRow(row, mode);
      if (mode === 'replace') {
        onFeedback(`Pulled latest store data from cloud (rev ${row.revision}).`);
      } else {
        await pushLocal(user.id, true);
      }
      setPendingConfirm(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to pull from Supabase.';
      setSyncState('error');
      setSyncError(msg);
      onFeedback(msg, true);
    }
  }

  async function handleCreateBackup() {
    if (!user) return;
    setBackupsBusy(true);
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const fileName = `kiranasetu_backup_${stamp}.json`;
      const content = JSON.stringify(
        {
          app: 'KiranaSetu POS',
          exportedAt: new Date().toISOString(),
          deviceId,
          database: dbStateRef.current,
        },
        null,
        2,
      );
      const uploaded = await uploadSupabaseBackup(user.id, fileName, content, false);
      onFeedback(`Saved cloud backup "${uploaded.name}" (${formatBytes(uploaded.sizeBytes)}).`);
      await refreshBackups(user.id);
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : 'Backup upload failed.', true);
    } finally {
      setBackupsBusy(false);
    }
  }

  async function handleDownloadBackup(file: SupabaseBackupFile) {
    setBackupsBusy(true);
    try {
      const text = await downloadSupabaseBackup(file.path);
      const blob = new Blob([text], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      onFeedback(`Downloaded "${file.name}".`);
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : 'Backup download failed.', true);
    } finally {
      setBackupsBusy(false);
    }
  }

  async function handleRestoreBackup(file: SupabaseBackupFile, mode: 'replace' | 'merge') {
    setBackupsBusy(true);
    try {
      const text = await downloadSupabaseBackup(file.path);
      if (mode === 'merge') {
        const res = mergeBackupJson(text);
        onFeedback(`Merged backup "${file.name}": ${res.added} added, ${res.updated} updated.`);
      } else {
        importBackupJson(text);
        onFeedback(`Restored full store database from "${file.name}".`);
      }
      setPendingConfirm(null);
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : 'Backup restore failed.', true);
    } finally {
      setBackupsBusy(false);
    }
  }

  async function handleDeleteBackup(file: SupabaseBackupFile) {
    if (!user) return;
    setBackupsBusy(true);
    try {
      await deleteSupabaseBackup(file.path);
      setBackups((prev) => prev.filter((f) => f.path !== file.path));
      setPendingConfirm(null);
      onFeedback(`Deleted cloud backup "${file.name}".`);
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : 'Failed to delete backup.', true);
    } finally {
      setBackupsBusy(false);
    }
  }

  return (
    <div className="bg-white border-2 border-emerald-200 rounded-xl p-5 space-y-4 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 inline-flex items-center justify-center shrink-0">
            <Database className="w-5 h-5" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-slate-900">
                Supabase Cloud Sync &amp; Backups
              </h3>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10.5px] font-semibold">
                <ShieldCheck className="w-3 h-3" />
                No Google OAuth Needed
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Sign in with Email &amp; Password on Windows PC and Android to share the same live store data and save private cloud JSON backups (replaces Google Drive).
            </p>
          </div>
        </div>

        {isOnline ? (
          <Cloud className="w-5 h-5 text-emerald-600 shrink-0" />
        ) : (
          <CloudOff className="w-5 h-5 text-amber-600 shrink-0" />
        )}
      </div>

      {authLoading ? (
        <div className="py-4 flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Checking Supabase session…</span>
        </div>
      ) : !user ? (
        <form
          onSubmit={handleAuthSubmit}
          className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3"
        >
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setAuthMode('signin')}
              className={`px-3 py-1 rounded-md ${
                authMode === 'signin' ? 'bg-emerald-600 text-white' : 'text-slate-600'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => setAuthMode('signup')}
              className={`px-3 py-1 rounded-md ${
                authMode === 'signup' ? 'bg-emerald-600 text-white' : 'text-slate-600'
              }`}
            >
              Create Account
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Email (e.g. friendsrok555@gmail.com)"
              className="h-10 px-3 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
            <input
              type="password"
              required
              minLength={6}
              autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password (min 6 characters)"
              className="h-10 px-3 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] text-slate-500">
              Use the same email &amp; password on every device to sync automatically.
            </p>
            <button
              type="submit"
              disabled={authBusy || !isOnline}
              className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              {authBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{authMode === 'signup' ? 'Create Free Account' : 'Sign In to Sync'}</span>
            </button>
          </div>
        </form>
      ) : (
        <div className="space-y-4">
          {/* Account & Live Status Strip */}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  syncState === 'synced'
                    ? 'bg-emerald-500'
                    : syncState === 'syncing'
                      ? 'bg-sky-500 animate-pulse'
                      : syncState === 'conflict'
                        ? 'bg-amber-500'
                        : syncState === 'error'
                          ? 'bg-rose-500'
                          : 'bg-slate-400'
                }`}
              />
              <span className="font-semibold text-slate-900 truncate">{user.email}</span>
              <span className="text-slate-400">·</span>
              <span className="font-mono-num text-[11px] text-slate-600">
                {deviceId}
                {remoteRevision !== null ? ` · rev ${remoteRevision}` : ''}
              </span>
              {lastSyncedAt && (
                <>
                  <span className="text-slate-400">·</span>
                  <span className="text-[11px] text-slate-500">
                    Synced {formatDateTime(lastSyncedAt)}
                    {remoteDevice && remoteDevice !== deviceId ? ` from ${remoteDevice}` : ''}
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoSync}
                  onChange={toggleAutoSync}
                  className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span>Auto-Sync</span>
              </label>
              <button
                type="button"
                onClick={handleSignOut}
                className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 text-[11px] font-semibold inline-flex items-center gap-1"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          </div>

          {syncError && (
            <div
              className={`px-3.5 py-2.5 rounded-lg text-xs border ${
                syncState === 'conflict'
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}
            >
              {syncError}
            </div>
          )}

          {/* Sync Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={syncState === 'syncing' || !isOnline}
              onClick={() => void pushLocal(user.id, true)}
              className="h-9 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              {syncState === 'syncing' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CloudUpload className="w-3.5 h-3.5" />
              )}
              Push Local → Cloud
            </button>
            <button
              type="button"
              disabled={syncState === 'syncing' || !isOnline}
              onClick={() => setPendingConfirm({ type: 'pull' })}
              className="h-9 px-3.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Pull Cloud → Device
            </button>
            <button
              type="button"
              disabled={syncState === 'syncing' || !isOnline}
              onClick={() => void handlePull('merge')}
              className="h-9 px-3.5 rounded-lg bg-sky-50 border border-sky-200 hover:bg-sky-100 text-sky-900 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <GitMerge className="w-3.5 h-3.5" />
              Smart Merge (Keep All)
            </button>
          </div>

          {pendingConfirm?.type === 'pull' && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
              <span>
                Replace local device data with the latest cloud copy? (A local rollback snapshot is saved automatically.)
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setPendingConfirm(null)}
                  className="px-2.5 py-1 rounded-md border border-amber-300 bg-white text-slate-700 font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handlePull('replace')}
                  className="px-2.5 py-1 rounded-md bg-amber-700 text-white font-semibold"
                >
                  Confirm Pull
                </button>
              </div>
            </div>
          )}

          {/* Private Cloud Backups (replaces Google Drive) */}
          <div className="border-t border-slate-200 pt-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-emerald-700" />
                <h4 className="text-xs font-bold text-slate-900">
                  Cloud Backups (Supabase Private Storage · {backups.length})
                </h4>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={backupsBusy || !isOnline}
                  onClick={() => void refreshBackups(user.id)}
                  className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${backupsBusy ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
                <button
                  type="button"
                  disabled={backupsBusy || !isOnline}
                  onClick={() => void handleCreateBackup()}
                  className="h-8 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <CloudUpload className="w-3.5 h-3.5" />
                  Backup Now
                </button>
              </div>
            </div>

            {pendingConfirm?.type === 'restore' && (
              <div className="bg-amber-50 border border-amber-200 rounded-lg px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
                <span>
                  Restore <strong>{pendingConfirm.file.name}</strong>? Choose full replace or Smart Merge.
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setPendingConfirm(null)}
                    className="px-2.5 py-1 rounded-md border border-amber-300 bg-white text-slate-700 font-semibold"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRestoreBackup(pendingConfirm.file, 'merge')}
                    className="px-2.5 py-1 rounded-md bg-sky-700 text-white font-semibold"
                  >
                    Smart Merge
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRestoreBackup(pendingConfirm.file, 'replace')}
                    className="px-2.5 py-1 rounded-md bg-amber-700 text-white font-semibold"
                  >
                    Replace All
                  </button>
                </div>
              </div>
            )}

            {pendingConfirm?.type === 'delete' && (
              <div className="bg-rose-50 border border-rose-200 rounded-lg px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-900">
                <span>
                  Permanently delete backup <strong>{pendingConfirm.file.name}</strong>?
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setPendingConfirm(null)}
                    className="px-2.5 py-1 rounded-md border border-rose-300 bg-white text-slate-700 font-semibold"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteBackup(pendingConfirm.file)}
                    className="px-2.5 py-1 rounded-md bg-rose-700 text-white font-semibold"
                  >
                    Delete
                  </button>
                </div>
              </div>
            )}

            {backups.length === 0 ? (
              <p className="text-xs text-slate-500 bg-slate-50 border border-dashed border-slate-200 rounded-lg px-3.5 py-4 text-center">
                No cloud backups yet. Click <strong>Backup Now</strong> to store your first snapshot securely in Supabase Storage.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                {backups.map((file) => (
                  <div
                    key={file.path}
                    className="px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 bg-white text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-mono-num font-semibold text-slate-900 truncate">
                        {file.name}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {formatDateTime(file.updatedAt)} · {formatBytes(file.sizeBytes)}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={backupsBusy}
                        onClick={() => setPendingConfirm({ type: 'restore', file })}
                        className="h-7 px-2.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 hover:bg-emerald-100 text-[11px] font-semibold inline-flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Restore
                      </button>
                      <button
                        type="button"
                        disabled={backupsBusy}
                        onClick={() => void handleDownloadBackup(file)}
                        className="h-7 px-2 rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                        title="Download JSON"
                        aria-label={`Download ${file.name}`}
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={backupsBusy}
                        onClick={() => setPendingConfirm({ type: 'delete', file })}
                        className="h-7 px-2 rounded-md border border-rose-200 bg-white text-rose-600 hover:bg-rose-50"
                        title="Delete backup"
                        aria-label={`Delete ${file.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
