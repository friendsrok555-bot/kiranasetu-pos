import { createClient, type RealtimeChannel, type Session, type User } from '@supabase/supabase-js';
import defaultConfig from './supabaseConfig.json';
import type { PosDatabase } from '../types/pos';

const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;

export const SUPABASE_URL = env?.VITE_SUPABASE_URL || defaultConfig.url;
export const SUPABASE_PUBLISHABLE_KEY =
  env?.VITE_SUPABASE_PUBLISHABLE_KEY || defaultConfig.publishableKey;
export const SUPABASE_BACKUPS_BUCKET = defaultConfig.backupsBucket || 'pos-backups';

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

const DEVICE_ID_STORAGE_KEY = 'kiranasetu_supabase_device_id';

export function getSupabaseDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing) return existing;
    const isMobile =
      typeof navigator !== 'undefined' && /android|iphone|ipad|mobile/i.test(navigator.userAgent);
    const prefix = isMobile ? 'mobile' : 'desktop';
    const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
    const id = `${prefix}-${rand}`;
    localStorage.setItem(DEVICE_ID_STORAGE_KEY, id);
    return id;
  } catch {
    return 'device-local';
  }
}

export interface SupabaseWorkspaceRow {
  owner_id: string;
  shop_name: string;
  payload: PosDatabase;
  revision: number;
  updated_by_device: string;
  created_at: string;
  updated_at: string;
}

export interface SupabaseBackupFile {
  name: string;
  path: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface SupabaseAuthState {
  session: Session | null;
  user: User | null;
}

export async function signInSupabaseEmail(email: string, password: string): Promise<SupabaseAuthState> {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error) throw new Error(error.message);
  return { session: data.session, user: data.user };
}

export async function signUpSupabaseEmail(
  email: string,
  password: string,
): Promise<SupabaseAuthState & { needsEmailConfirmation: boolean }> {
  const { data, error } = await supabase.auth.signUp({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error) throw new Error(error.message);
  return {
    session: data.session,
    user: data.user,
    needsEmailConfirmation: !data.session,
  };
}

export async function signOutSupabase(): Promise<void> {
  const { error } = await supabase.auth.signOut();
  if (error) throw new Error(error.message);
}

export async function fetchSupabaseWorkspace(ownerId: string): Promise<SupabaseWorkspaceRow | null> {
  const { data, error } = await supabase
    .from('pos_workspaces')
    .select('owner_id, shop_name, payload, revision, updated_by_device, created_at, updated_at')
    .eq('owner_id', ownerId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as SupabaseWorkspaceRow | null;
}

export async function upsertSupabaseWorkspace(params: {
  ownerId: string;
  payload: PosDatabase;
  expectedRevision?: number | null;
  deviceId: string;
  force?: boolean;
}): Promise<{ row: SupabaseWorkspaceRow; conflict: false } | { row: SupabaseWorkspaceRow; conflict: true }> {
  const { ownerId, payload, expectedRevision, deviceId, force = false } = params;
  const shopName = payload.shop?.name || '';

  // Check current remote revision to avoid silently overwriting newer edits from another device
  if (!force) {
    const current = await fetchSupabaseWorkspace(ownerId);
    if (current && expectedRevision !== undefined && expectedRevision !== null) {
      if (Number(current.revision) > Number(expectedRevision)) {
        return { row: current, conflict: true };
      }
    }
    const nextRevision = current ? Number(current.revision) + 1 : 1;
    const { data, error } = await supabase
      .from('pos_workspaces')
      .upsert(
        {
          owner_id: ownerId,
          shop_name: shopName,
          payload,
          revision: nextRevision,
          updated_by_device: deviceId,
        },
        { onConflict: 'owner_id' },
      )
      .select('owner_id, shop_name, payload, revision, updated_by_device, created_at, updated_at')
      .single();
    if (error) throw new Error(error.message);
    return { row: data as SupabaseWorkspaceRow, conflict: false };
  }

  const current = await fetchSupabaseWorkspace(ownerId);
  const nextRevision = current ? Number(current.revision) + 1 : 1;
  const { data, error } = await supabase
    .from('pos_workspaces')
    .upsert(
      {
        owner_id: ownerId,
        shop_name: shopName,
        payload,
        revision: nextRevision,
        updated_by_device: deviceId,
      },
      { onConflict: 'owner_id' },
    )
    .select('owner_id, shop_name, payload, revision, updated_by_device, created_at, updated_at')
    .single();
  if (error) throw new Error(error.message);
  return { row: data as SupabaseWorkspaceRow, conflict: false };
}

export function subscribeSupabaseWorkspace(
  ownerId: string,
  onChange: (row: SupabaseWorkspaceRow) => void,
): RealtimeChannel {
  const channel = supabase
    .channel(`pos_workspace_${ownerId}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'pos_workspaces',
        filter: `owner_id=eq.${ownerId}`,
      },
      (payload) => {
        if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
          const next = payload.new as SupabaseWorkspaceRow;
          if (next && next.payload) {
            onChange(next);
          }
        }
      },
    )
    .subscribe();
  return channel;
}

export async function listSupabaseBackups(ownerId: string): Promise<SupabaseBackupFile[]> {
  const { data, error } = await supabase.storage
    .from(SUPABASE_BACKUPS_BUCKET)
    .list(ownerId, {
      limit: 50,
      sortBy: { column: 'updated_at', order: 'desc' },
    });
  if (error) throw new Error(error.message);
  return (data || [])
    .filter((f) => f.name.endsWith('.json'))
    .map((f) => ({
      name: f.name,
      path: `${ownerId}/${f.name}`,
      sizeBytes: Number((f.metadata as { size?: number } | null)?.size || 0),
      updatedAt: f.updated_at || f.created_at || '',
    }));
}

export async function uploadSupabaseBackup(
  ownerId: string,
  fileName: string,
  jsonContent: string,
  upsert = false,
): Promise<SupabaseBackupFile> {
  const safeName = fileName.endsWith('.json') ? fileName : `${fileName}.json`;
  const path = `${ownerId}/${safeName}`;
  const blob = new Blob([jsonContent], { type: 'application/json' });
  const { error } = await supabase.storage.from(SUPABASE_BACKUPS_BUCKET).upload(path, blob, {
    contentType: 'application/json',
    upsert,
  });
  if (error) throw new Error(error.message);
  return {
    name: safeName,
    path,
    sizeBytes: blob.size,
    updatedAt: new Date().toISOString(),
  };
}

export async function downloadSupabaseBackup(path: string): Promise<string> {
  const { data, error } = await supabase.storage.from(SUPABASE_BACKUPS_BUCKET).download(path);
  if (error) throw new Error(error.message);
  return data.text();
}

export async function deleteSupabaseBackup(path: string): Promise<void> {
  const { error } = await supabase.storage.from(SUPABASE_BACKUPS_BUCKET).remove([path]);
  if (error) throw new Error(error.message);
}
