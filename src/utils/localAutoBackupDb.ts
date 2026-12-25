import type { LocalAutoBackup, PosDatabase } from '../types/pos';

const IDB_NAME = 'kiranasetu_vault_v1';
const IDB_VERSION = 1;
const STORE_LIVE = 'live_db';
const STORE_BACKUPS = 'auto_backups';
const MAX_IDB_BACKUPS = 20;

export interface LiveDbRecord {
  storageKey: string;
  updatedAt: number;
  sizeBytes: number;
  itemCount: number;
  invoiceCount: number;
  partyCount: number;
  payloadJson: string;
}

export type AutoBackupIntervalSec = 0 | 60 | 300 | 900; // 0 = on every edit (debounced 5s)

export interface AutoBackupPreferences {
  enabled: boolean;
  intervalSec: AutoBackupIntervalSec;
  driveAutoBackup: boolean;
  lastAutoBackupAt: string | null;
  lastDriveAutoBackupFileId: string | null;
}

export const AUTO_BACKUP_PREFS_KEY = 'kiranasetu_autobackup_prefs_v1';

export const DEFAULT_AUTO_BACKUP_PREFS: AutoBackupPreferences = {
  enabled: true,
  intervalSec: 60,
  driveAutoBackup: true,
  lastAutoBackupAt: null,
  lastDriveAutoBackupFileId: null,
};

export function loadAutoBackupPrefs(): AutoBackupPreferences {
  try {
    const raw = localStorage.getItem(AUTO_BACKUP_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AutoBackupPreferences>;
      const validInterval: AutoBackupIntervalSec =
        parsed.intervalSec === 0 ||
        parsed.intervalSec === 60 ||
        parsed.intervalSec === 300 ||
        parsed.intervalSec === 900
          ? parsed.intervalSec
          : 60;
      return {
        enabled: parsed.enabled !== false,
        intervalSec: validInterval,
        driveAutoBackup: parsed.driveAutoBackup !== false,
        lastAutoBackupAt: typeof parsed.lastAutoBackupAt === 'string' ? parsed.lastAutoBackupAt : null,
        lastDriveAutoBackupFileId:
          typeof parsed.lastDriveAutoBackupFileId === 'string'
            ? parsed.lastDriveAutoBackupFileId
            : null,
      };
    }
  } catch {
    // ignore corrupted prefs
  }
  return { ...DEFAULT_AUTO_BACKUP_PREFS };
}

export function saveAutoBackupPrefs(prefs: AutoBackupPreferences): void {
  try {
    localStorage.setItem(AUTO_BACKUP_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openVaultDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_LIVE)) {
          db.createObjectStore(STORE_LIVE, { keyPath: 'storageKey' });
        }
        if (!db.objectStoreNames.contains(STORE_BACKUPS)) {
          const store = db.createObjectStore(STORE_BACKUPS, { keyPath: 'id' });
          store.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => resolve(null);
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

export async function idbSaveLiveDb(
  storageKey: string,
  dbState: PosDatabase,
  serialized: string,
  updatedAt = Date.now(),
): Promise<boolean> {
  const db = await openVaultDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_LIVE, 'readwrite');
      const store = tx.objectStore(STORE_LIVE);
      const record: LiveDbRecord = {
        storageKey,
        updatedAt,
        sizeBytes: serialized.length,
        itemCount: dbState.items.length,
        invoiceCount: dbState.invoices.length,
        partyCount: dbState.parties.length,
        payloadJson: serialized,
      };
      store.put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function idbLoadLiveDb(storageKey: string): Promise<LiveDbRecord | null> {
  const db = await openVaultDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_LIVE, 'readonly');
      const req = tx.objectStore(STORE_LIVE).get(storageKey);
      req.onsuccess = () => resolve((req.result as LiveDbRecord | undefined) || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function idbDeleteLiveDb(storageKey: string): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_LIVE, 'readwrite');
      tx.objectStore(STORE_LIVE).delete(storageKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function idbLoadAllBackups(): Promise<LocalAutoBackup[]> {
  const db = await openVaultDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_BACKUPS, 'readonly');
      const req = tx.objectStore(STORE_BACKUPS).getAll();
      req.onsuccess = () => {
        const list = ((req.result as LocalAutoBackup[] | undefined) || []).slice();
        list.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
        resolve(list);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function idbSaveBackup(snap: LocalAutoBackup): Promise<boolean> {
  const db = await openVaultDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_BACKUPS, 'readwrite');
      const store = tx.objectStore(STORE_BACKUPS);
      store.put(snap);

      const allReq = store.getAll();
      allReq.onsuccess = () => {
        const all = ((allReq.result as LocalAutoBackup[] | undefined) || []).slice();
        all.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
        for (const old of all.slice(MAX_IDB_BACKUPS)) {
          store.delete(old.id);
        }
      };

      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function idbDeleteBackup(backupId: string): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_BACKUPS, 'readwrite');
      tx.objectStore(STORE_BACKUPS).delete(backupId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
