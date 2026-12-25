import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import type {
  AccountTransfer,
  AccountingEntry,
  BankAccount,
  BomRecipe,
  ChequeRecord,
  Godown,
  HeldCart,
  InventoryItem,
  KhataTransaction,
  MarketingCampaign,
  MiraPurchaseMemory,
  OnlineOrder,
  OnlineStoreConfig,
  Party,
  PosDatabase,
  PosInvoice,
  ProductionEntry,
  PurchaseRecord,
  SalesDocType,
  SalesmanGpsLog,
  ShopSettings,
  StaffMember,
  StockAdjustmentRecord,
  StockTransferRecord,
} from '../types/pos';
import { round2 } from './posMath';

export type SyncStatus =
  | 'local'
  | 'connecting'
  | 'syncing'
  | 'synced'
  | 'offline_pending'
  | 'offline'
  | 'error';

export type PosSettingId =
  | 'shop'
  | 'onlineStore'
  | 'staffMembers'
  | 'miraMemory'
  | 'syncMeta';

export type PosLedgerKind =
  | 'godown'
  | 'stockAdjustment'
  | 'stockTransfer'
  | 'bomRecipe'
  | 'productionEntry'
  | 'bankAccount'
  | 'accountTransfer'
  | 'cheque'
  | 'accountingEntry'
  | 'onlineOrder'
  | 'heldCart'
  | 'marketingCampaign'
  | 'gpsLog';

export interface PosSyncMeta {
  localImportCompletedAt?: string;
  localImportDeviceCode?: string;
  importedCounts?: LocalDataCounts;
}

export interface LocalDataCounts {
  items: number;
  parties: number;
  invoices: number;
  khataTxns: number;
  purchases: number;
  ledger: number;
  total: number;
}

export interface KnownCloudIds {
  items: Set<string>;
  parties: Set<string>;
  invoices: Set<string>;
  khataTxns: Set<string>;
  purchases: Set<string>;
  ledger: Set<string>;
  settings: Set<string>;
}

export function createEmptyKnownCloudIds(): KnownCloudIds {
  return {
    items: new Set(),
    parties: new Set(),
    invoices: new Set(),
    khataTxns: new Set(),
    purchases: new Set(),
    ledger: new Set(),
    settings: new Set(),
  };
}

const DEVICE_CODE_KEY = 'kiranasetu_device_code_v1';
let memoryDeviceCode: string | null = null;

/**
 * Deterministically converts any ID string into a Firestore-safe document ID
 * matching ^[a-zA-Z0-9_-]{1,128}$ so re-importing local data never creates duplicates.
 */
export function toSafeFirestoreDocId(rawId: string, fallbackPrefix = 'doc'): string {
  const trimmed = String(rawId || '').trim();
  if (/^[a-zA-Z0-9_-]{1,128}$/.test(trimmed)) {
    return trimmed;
  }
  const cleaned = trimmed
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');

  // Add short deterministic hash when characters were stripped or truncated to prevent collisions
  let hash = 2166136261;
  for (let i = 0; i < trimmed.length; i += 1) {
    hash ^= trimmed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const suffix = (hash >>> 0).toString(36);
  const base = cleaned || fallbackPrefix;
  const maxBase = Math.max(1, 128 - suffix.length - 1);
  return `${base.slice(0, maxBase)}_${suffix}`;
}

/**
 * Recursively strips `undefined` properties because Cloud Firestore rejects undefined values.
 */
export function stripUndefinedDeep<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value
      .filter((entry) => entry !== undefined)
      .map((entry) => stripUndefinedDeep(entry)) as unknown as T;
  }
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      return value;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

/**
 * Strips oversized inline base64 data URLs (> maxLen chars) so documents never exceed Firestore's 1 MiB limit.
 */
export function stripOversizedDataUrls<T>(value: T, maxLen = 60000): T {
  if (typeof value === 'string') {
    if (value.startsWith('data:image/') && value.length > maxLen) {
      return '' as unknown as T;
    }
    return value;
  }
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripOversizedDataUrls(item, maxLen)) as unknown as T;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = stripOversizedDataUrls(v, maxLen);
  }
  return out as T;
}

function sanitizePayloadForCloud<T>(value: T): T {
  return stripOversizedDataUrls(stripUndefinedDeep(value));
}

export function getOrCreateDeviceCode(): string {
  if (memoryDeviceCode) return memoryDeviceCode;
  try {
    if (typeof localStorage !== 'undefined') {
      const existing = localStorage.getItem(DEVICE_CODE_KEY);
      if (existing && /^[A-Z0-9]{3,5}$/.test(existing)) {
        memoryDeviceCode = existing;
        return existing;
      }
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let code = '';
      for (let i = 0; i < 3; i += 1) {
        code += chars[Math.floor(Math.random() * chars.length)];
      }
      localStorage.setItem(DEVICE_CODE_KEY, code);
      memoryDeviceCode = code;
      return code;
    }
  } catch {
    // fallback below
  }
  memoryDeviceCode = 'DEV';
  return memoryDeviceCode;
}

/**
 * Generates a bill number guaranteed not to collide across offline devices.
 * Online bills come from Firestore's atomic transaction counter (e.g. KS-0012).
 * Offline bills include this device's short code (e.g. KS-A7K-0012).
 */
export function computeUniqueBillNumber(
  prefix: string,
  seq: number,
  deviceCode: string,
  isOnline: boolean,
): string {
  const cleanPrefix = (prefix || 'INV').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '') || 'INV';
  const paddedSeq = String(Math.max(1, Math.floor(seq))).padStart(4, '0');
  if (isOnline) {
    return `${cleanPrefix}-${paddedSeq}`;
  }
  const cleanCode = (deviceCode || 'DEV').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || 'DEV';
  return `${cleanPrefix}-${cleanCode}-${paddedSeq}`;
}

/**
 * Computes net stock deltas in primary units for invoice line items.
 * sign = -1 deducts stock (sale), sign = 1 restores stock (return or delete sale).
 */
export function computeInvoiceStockDeltas(
  lines: Array<{ itemId: string; qty: number; unitConversionFactor?: number }>,
  sign: 1 | -1,
): Map<string, number> {
  const deltas = new Map<string, number>();
  for (const line of lines) {
    if (!line.itemId || line.itemId.startsWith('adhoc_')) continue;
    const factor = line.unitConversionFactor && line.unitConversionFactor > 0 ? line.unitConversionFactor : 1;
    const primaryQty = line.qty / factor;
    const delta = round2(primaryQty * sign);
    if (delta === 0) continue;
    deltas.set(line.itemId, round2((deltas.get(line.itemId) ?? 0) + delta));
  }
  return deltas;
}

export function diffMissingIds(localIds: string[], existingRemoteIds: Set<string>): string[] {
  const seen = new Set<string>();
  const missing: string[] = [];
  for (const rawId of localIds) {
    const safeId = toSafeFirestoreDocId(rawId);
    if (!existingRemoteIds.has(safeId) && !seen.has(safeId)) {
      seen.add(safeId);
      missing.push(rawId);
    }
  }
  return missing;
}

export function computeLocalImportCounts(dbState: PosDatabase): LocalDataCounts {
  const items = (dbState.items || []).length;
  const parties = (dbState.parties || []).length;
  const invoices = (dbState.invoices || []).length;
  const khataTxns = (dbState.khataTxns || []).length;
  const purchases = (dbState.purchases || []).length;
  const ledger =
    (dbState.godowns || []).length +
    (dbState.stockAdjustments || []).length +
    (dbState.stockTransfers || []).length +
    (dbState.bomRecipes || []).length +
    (dbState.productionEntries || []).length +
    (dbState.bankAccounts || []).length +
    (dbState.accountTransfers || []).length +
    (dbState.cheques || []).length +
    (dbState.accountingEntries || []).length +
    (dbState.onlineOrders || []).length +
    (dbState.heldCarts || []).length +
    (dbState.marketingCampaigns || []).length +
    (dbState.gpsLogs || []).length;
  return {
    items,
    parties,
    invoices,
    khataTxns,
    purchases,
    ledger,
    total: items + parties + invoices + khataTxns + purchases + ledger,
  };
}

export function resolveSyncStatus(params: {
  isSignedIn: boolean;
  isOnline: boolean;
  hasPendingWrites: boolean;
  isSyncing: boolean;
  hasError: boolean;
  hasConnectedOnce: boolean;
}): SyncStatus {
  if (!params.isSignedIn) return params.isOnline ? 'local' : 'offline';
  if (params.hasError) return 'error';
  if (!params.isOnline) {
    return params.hasPendingWrites ? 'offline_pending' : 'offline';
  }
  if (params.isSyncing || params.hasPendingWrites) return 'syncing';
  if (!params.hasConnectedOnce) return 'connecting';
  return 'synced';
}

export function getSyncStatusLabel(status: SyncStatus, pendingCount = 0): string {
  switch (status) {
    case 'synced':
      return 'Synced';
    case 'syncing':
      return pendingCount > 0 ? `Syncing (${pendingCount})` : 'Syncing…';
    case 'connecting':
      return 'Connecting…';
    case 'offline_pending':
      return pendingCount > 0 ? `Offline · ${pendingCount} queued` : 'Offline · Queued';
    case 'offline':
      return 'Offline';
    case 'error':
      return 'Sync issue';
    case 'local':
    default:
      return 'Local only';
  }
}

export interface UserPosSnapshotPayload {
  items: InventoryItem[];
  parties: Party[];
  invoices: PosInvoice[];
  khataTxns: KhataTransaction[];
  purchases: PurchaseRecord[];
  godowns: Godown[];
  stockAdjustments: StockAdjustmentRecord[];
  stockTransfers: StockTransferRecord[];
  bomRecipes: BomRecipe[];
  productionEntries: ProductionEntry[];
  bankAccounts: BankAccount[];
  accountTransfers: AccountTransfer[];
  cheques: ChequeRecord[];
  accountingEntries: AccountingEntry[];
  onlineOrders: OnlineOrder[];
  heldCarts: HeldCart[];
  marketingCampaigns: MarketingCampaign[];
  gpsLogs: SalesmanGpsLog[];
  shop?: ShopSettings;
  onlineStore?: OnlineStoreConfig;
  staffMembers?: StaffMember[];
  miraMemory?: MiraPurchaseMemory;
  syncMeta?: PosSyncMeta;
}

export interface UserPosMetaState {
  fromCache: boolean;
  hasPendingWrites: boolean;
  pendingWriteCount: number;
  initializedCollections: number;
}

export interface SubscribeUserPosOptions {
  uid: string;
  onData: (section: keyof KnownCloudIds, rows: unknown[], safeIds: Set<string>) => void;
  onMeta: (meta: UserPosMetaState) => void;
  onError: (err: unknown, path: string) => void;
}

interface LedgerDocRecord {
  kind: PosLedgerKind;
  data: Record<string, unknown>;
}

export function groupLedgerEntries(entries: LedgerDocRecord[]): {
  godowns: Godown[];
  stockAdjustments: StockAdjustmentRecord[];
  stockTransfers: StockTransferRecord[];
  bomRecipes: BomRecipe[];
  productionEntries: ProductionEntry[];
  bankAccounts: BankAccount[];
  accountTransfers: AccountTransfer[];
  cheques: ChequeRecord[];
  accountingEntries: AccountingEntry[];
  onlineOrders: OnlineOrder[];
  heldCarts: HeldCart[];
  marketingCampaigns: MarketingCampaign[];
  gpsLogs: SalesmanGpsLog[];
} {
  const grouped = {
    godowns: [] as Godown[],
    stockAdjustments: [] as StockAdjustmentRecord[],
    stockTransfers: [] as StockTransferRecord[],
    bomRecipes: [] as BomRecipe[],
    productionEntries: [] as ProductionEntry[],
    bankAccounts: [] as BankAccount[],
    accountTransfers: [] as AccountTransfer[],
    cheques: [] as ChequeRecord[],
    accountingEntries: [] as AccountingEntry[],
    onlineOrders: [] as OnlineOrder[],
    heldCarts: [] as HeldCart[],
    marketingCampaigns: [] as MarketingCampaign[],
    gpsLogs: [] as SalesmanGpsLog[],
  };
  for (const entry of entries) {
    switch (entry.kind) {
      case 'godown':
        grouped.godowns.push(entry.data as unknown as Godown);
        break;
      case 'stockAdjustment':
        grouped.stockAdjustments.push(entry.data as unknown as StockAdjustmentRecord);
        break;
      case 'stockTransfer':
        grouped.stockTransfers.push(entry.data as unknown as StockTransferRecord);
        break;
      case 'bomRecipe':
        grouped.bomRecipes.push(entry.data as unknown as BomRecipe);
        break;
      case 'productionEntry':
        grouped.productionEntries.push(entry.data as unknown as ProductionEntry);
        break;
      case 'bankAccount':
        grouped.bankAccounts.push(entry.data as unknown as BankAccount);
        break;
      case 'accountTransfer':
        grouped.accountTransfers.push(entry.data as unknown as AccountTransfer);
        break;
      case 'cheque':
        grouped.cheques.push(entry.data as unknown as ChequeRecord);
        break;
      case 'accountingEntry':
        grouped.accountingEntries.push(entry.data as unknown as AccountingEntry);
        break;
      case 'onlineOrder':
        grouped.onlineOrders.push(entry.data as unknown as OnlineOrder);
        break;
      case 'heldCart':
        grouped.heldCarts.push(entry.data as unknown as HeldCart);
        break;
      case 'marketingCampaign':
        grouped.marketingCampaigns.push(entry.data as unknown as MarketingCampaign);
        break;
      case 'gpsLog':
        grouped.gpsLogs.push(entry.data as unknown as SalesmanGpsLog);
        break;
    }
  }
  return grouped;
}

/**
 * Subscribes to all per-user POS collections with includeMetadataChanges: true.
 * Works both online and offline (serves cached IndexedDB docs and queues offline writes).
 */
export function subscribeUserPosCollections({
  uid,
  onData,
  onMeta,
  onError,
}: SubscribeUserPosOptions): () => void {
  const unsubs: Unsubscribe[] = [];
  const metaMap = new Map<string, { fromCache: boolean; hasPendingWrites: boolean; pendingDocs: number }>();
  const initialized = new Set<string>();

  const emitMeta = () => {
    let fromCache = true;
    let hasPendingWrites = false;
    let pendingWriteCount = 0;
    for (const m of metaMap.values()) {
      if (!m.fromCache) fromCache = false;
      if (m.hasPendingWrites) hasPendingWrites = true;
      pendingWriteCount += m.pendingDocs;
    }
    if (metaMap.size === 0) fromCache = true;
    onMeta({
      fromCache,
      hasPendingWrites,
      pendingWriteCount,
      initializedCollections: initialized.size,
    });
  };

  const watch = (
    key: keyof KnownCloudIds,
    colName: string,
    maxDocs: number,
    mapDoc: (data: Record<string, unknown>, id: string) => unknown,
  ) => {
    const path = `users/${uid}/${colName}`;
    const q = query(
      collection(db, 'users', uid, colName),
      where('ownerId', '==', uid),
      limit(maxDocs),
    );
    const unsub = onSnapshot(
      q,
      { includeMetadataChanges: true },
      (snap) => {
        const pendingDocs = snap.docs.filter((d) => d.metadata.hasPendingWrites).length;
        metaMap.set(key, {
          fromCache: snap.metadata.fromCache,
          hasPendingWrites: snap.metadata.hasPendingWrites,
          pendingDocs,
        });
        initialized.add(key);

        const safeIds = new Set<string>();
        const rows = snap.docs.map((d) => {
          safeIds.add(d.id);
          return mapDoc(d.data() as Record<string, unknown>, d.id);
        });
        onData(key, rows, safeIds);
        emitMeta();
      },
      (err) => {
        onError(err, path);
      },
    );
    unsubs.push(unsub);
  };

  watch('settings', 'posSettings', 20, (raw, id) => ({
    id,
    data: raw.data || {},
  }));

  watch('items', 'posItems', 1500, (raw) => {
    const base = (raw.data || {}) as InventoryItem;
    const stockQty = typeof raw.stockQty === 'number' ? raw.stockQty : base.stockQty;
    return { ...base, stockQty };
  });

  watch('parties', 'posParties', 1000, (raw) => {
    const base = (raw.data || {}) as Party;
    const currentBalance =
      typeof raw.currentBalance === 'number' ? raw.currentBalance : base.currentBalance;
    return { ...base, currentBalance };
  });

  watch('invoices', 'posInvoices', 1500, (raw) => raw.data as PosInvoice);
  watch('khataTxns', 'posKhataTxns', 2000, (raw) => raw.data as KhataTransaction);
  watch('purchases', 'posPurchases', 1000, (raw) => raw.data as PurchaseRecord);
  watch('ledger', 'posLedger', 1500, (raw) => ({
    kind: raw.kind as PosLedgerKind,
    data: (raw.data || {}) as Record<string, unknown>,
  }));

  return () => {
    for (const u of unsubs) u();
  };
}

// --- Doc Payload Builders ---
function buildItemDoc(uid: string, item: InventoryItem, isCreate: boolean) {
  const safeId = toSafeFirestoreDocId(item.id, 'itm');
  const cleanData = sanitizePayloadForCloud(item);
  return {
    safeId,
    payload: {
      id: safeId,
      ownerId: uid,
      name: (item.name || 'Item').trim().slice(0, 240) || 'Item',
      stockQty: Number.isFinite(Number(item.stockQty)) ? round2(Number(item.stockQty)) : 0,
      data: cleanData,
      ...(isCreate ? { createdAt: serverTimestamp() } : {}),
      updatedAt: serverTimestamp(),
    },
  };
}

function buildPartyDoc(uid: string, party: Party, isCreate: boolean) {
  const safeId = toSafeFirestoreDocId(party.id, 'pty');
  const cleanData = sanitizePayloadForCloud(party);
  return {
    safeId,
    payload: {
      id: safeId,
      ownerId: uid,
      name: (party.name || 'Party').trim().slice(0, 240) || 'Party',
      currentBalance: Number.isFinite(Number(party.currentBalance))
        ? round2(Number(party.currentBalance))
        : 0,
      data: cleanData,
      ...(isCreate ? { createdAt: serverTimestamp() } : {}),
      updatedAt: serverTimestamp(),
    },
  };
}

function buildInvoiceDoc(uid: string, inv: PosInvoice, isCreate: boolean) {
  const safeId = toSafeFirestoreDocId(inv.id, 'inv');
  const cleanData = sanitizePayloadForCloud(inv);
  return {
    safeId,
    payload: {
      id: safeId,
      ownerId: uid,
      invoiceNumber: (inv.invoiceNumber || safeId).trim().slice(0, 64) || safeId,
      docType: (inv.docType || 'tax_invoice').trim().slice(0, 32),
      invoiceDate: (inv.invoiceDate || new Date().toISOString().slice(0, 10)).slice(0, 20),
      partyId: (inv.partyId || 'pty_walkin').trim().slice(0, 128) || 'pty_walkin',
      grandTotal: Number.isFinite(Number(inv.grandTotal)) ? round2(Number(inv.grandTotal)) : 0,
      data: cleanData,
      ...(isCreate ? { createdAt: serverTimestamp() } : {}),
      updatedAt: serverTimestamp(),
    },
  };
}

function buildKhataDoc(uid: string, txn: KhataTransaction, isCreate: boolean) {
  const safeId = toSafeFirestoreDocId(txn.id, 'kht');
  const cleanData = sanitizePayloadForCloud(txn);
  return {
    safeId,
    payload: {
      id: safeId,
      ownerId: uid,
      partyId: (txn.partyId || 'pty_walkin').trim().slice(0, 128) || 'pty_walkin',
      type: txn.type,
      amount: Number.isFinite(Number(txn.amount)) ? round2(Number(txn.amount)) : 0,
      date: (txn.date || new Date().toISOString().slice(0, 10)).slice(0, 20),
      data: cleanData,
      ...(isCreate ? { createdAt: serverTimestamp() } : {}),
      updatedAt: serverTimestamp(),
    },
  };
}

function buildPurchaseDoc(uid: string, pur: PurchaseRecord, isCreate: boolean) {
  const safeId = toSafeFirestoreDocId(pur.id, 'pur');
  const cleanData = sanitizePayloadForCloud(pur);
  return {
    safeId,
    payload: {
      id: safeId,
      ownerId: uid,
      invoiceNumber: (pur.invoiceNumber || safeId).trim().slice(0, 64) || safeId,
      docType: (pur.docType || 'purchase_bill').trim().slice(0, 32),
      supplierId: (pur.supplierId || 'sup_default').trim().slice(0, 128) || 'sup_default',
      invoiceDate: (pur.invoiceDate || new Date().toISOString().slice(0, 10)).slice(0, 20),
      grandTotal: Number.isFinite(Number(pur.grandTotal)) ? round2(Number(pur.grandTotal)) : 0,
      data: cleanData,
      ...(isCreate ? { createdAt: serverTimestamp() } : {}),
      updatedAt: serverTimestamp(),
    },
  };
}

function buildLedgerDoc(
  uid: string,
  kind: PosLedgerKind,
  entry: { id: string } & Record<string, unknown>,
  isCreate: boolean,
) {
  const safeId = toSafeFirestoreDocId(`${kind}_${entry.id}`, kind);
  const cleanData = sanitizePayloadForCloud(entry);
  return {
    safeId,
    payload: {
      id: safeId,
      ownerId: uid,
      kind,
      data: cleanData,
      ...(isCreate ? { createdAt: serverTimestamp() } : {}),
      updatedAt: serverTimestamp(),
    },
  };
}

// --- Single-record CRUD ---
export async function upsertPosItem(
  uid: string,
  item: InventoryItem,
  knownCloudIds: KnownCloudIds,
): Promise<void> {
  const safeId = toSafeFirestoreDocId(item.id, 'itm');
  const path = `users/${uid}/posItems/${safeId}`;
  const isKnown = knownCloudIds.items.has(safeId);
  try {
    if (isKnown) {
      await updateDoc(doc(db, 'users', uid, 'posItems', safeId), {
        name: (item.name || 'Item').trim().slice(0, 240) || 'Item',
        stockQty: Number.isFinite(Number(item.stockQty)) ? round2(Number(item.stockQty)) : 0,
        data: sanitizePayloadForCloud(item),
        updatedAt: serverTimestamp(),
      });
    } else {
      const built = buildItemDoc(uid, item, true);
      await setDoc(doc(db, 'users', uid, 'posItems', safeId), built.payload);
      knownCloudIds.items.add(safeId);
    }
  } catch (err) {
    handleFirestoreError(err, isKnown ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deletePosItem(uid: string, itemId: string): Promise<void> {
  const safeId = toSafeFirestoreDocId(itemId, 'itm');
  const path = `users/${uid}/posItems/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'posItems', safeId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function upsertPosParty(
  uid: string,
  party: Party,
  knownCloudIds: KnownCloudIds,
): Promise<void> {
  const safeId = toSafeFirestoreDocId(party.id, 'pty');
  const path = `users/${uid}/posParties/${safeId}`;
  const isKnown = knownCloudIds.parties.has(safeId);
  try {
    if (isKnown) {
      await updateDoc(doc(db, 'users', uid, 'posParties', safeId), {
        name: (party.name || 'Party').trim().slice(0, 240) || 'Party',
        currentBalance: Number.isFinite(Number(party.currentBalance))
          ? round2(Number(party.currentBalance))
          : 0,
        data: sanitizePayloadForCloud(party),
        updatedAt: serverTimestamp(),
      });
    } else {
      const built = buildPartyDoc(uid, party, true);
      await setDoc(doc(db, 'users', uid, 'posParties', safeId), built.payload);
      knownCloudIds.parties.add(safeId);
    }
  } catch (err) {
    handleFirestoreError(err, isKnown ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deletePosParty(uid: string, partyId: string): Promise<void> {
  const safeId = toSafeFirestoreDocId(partyId, 'pty');
  const path = `users/${uid}/posParties/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'posParties', safeId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function upsertPosSetting(
  uid: string,
  settingId: PosSettingId,
  data: Record<string, unknown>,
  knownCloudIds: KnownCloudIds,
): Promise<void> {
  const path = `users/${uid}/posSettings/${settingId}`;
  const cleanData = sanitizePayloadForCloud(data);
  const isKnown = knownCloudIds.settings.has(settingId);
  try {
    if (isKnown) {
      await updateDoc(doc(db, 'users', uid, 'posSettings', settingId), {
        data: cleanData,
        updatedAt: serverTimestamp(),
      });
    } else {
      // Check server/cache existence safely first for offline idempotency
      const ref = doc(db, 'users', uid, 'posSettings', settingId);
      const snap = await getDoc(ref).catch(() => null);
      if (snap?.exists()) {
        await updateDoc(ref, {
          data: cleanData,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          id: settingId,
          ownerId: uid,
          data: cleanData,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      knownCloudIds.settings.add(settingId);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function upsertPosLedgerEntry(
  uid: string,
  kind: PosLedgerKind,
  entry: { id: string } & Record<string, unknown>,
  knownCloudIds: KnownCloudIds,
): Promise<void> {
  const built = buildLedgerDoc(uid, kind, entry, true);
  const path = `users/${uid}/posLedger/${built.safeId}`;
  const isKnown = knownCloudIds.ledger.has(built.safeId);
  try {
    if (isKnown) {
      await updateDoc(doc(db, 'users', uid, 'posLedger', built.safeId), {
        data: built.payload.data,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, 'users', uid, 'posLedger', built.safeId), built.payload);
      knownCloudIds.ledger.add(built.safeId);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deletePosLedgerEntry(
  uid: string,
  kind: PosLedgerKind,
  rawId: string,
): Promise<void> {
  const safeId = toSafeFirestoreDocId(`${kind}_${rawId}`, kind);
  const path = `users/${uid}/posLedger/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'posLedger', safeId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// --- Atomic Multi-Doc Billing & Stock Transactions ---
export async function commitSaleAtomic(params: {
  uid: string;
  invoice: PosInvoice;
  postsStockAndBalance: boolean;
  itemsById: Map<string, InventoryItem>;
  party?: Party;
  khataTxn?: KhataTransaction;
  cheque?: ChequeRecord;
  knownCloudIds: KnownCloudIds;
}): Promise<void> {
  const { uid, invoice, postsStockAndBalance, itemsById, party, khataTxn, cheque, knownCloudIds } = params;
  const invDoc = buildInvoiceDoc(uid, invoice, true);
  const path = `users/${uid}/posInvoices/${invDoc.safeId}`;

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', uid, 'posInvoices', invDoc.safeId), invDoc.payload);
    knownCloudIds.invoices.add(invDoc.safeId);

    if (postsStockAndBalance) {
      const stockDeltas = computeInvoiceStockDeltas(invoice.lineItems, -1);
      for (const [itemId, delta] of stockDeltas.entries()) {
        const safeItemId = toSafeFirestoreDocId(itemId, 'itm');
        const itemRef = doc(db, 'users', uid, 'posItems', safeItemId);
        if (knownCloudIds.items.has(safeItemId)) {
          batch.update(itemRef, {
            stockQty: increment(delta),
            updatedAt: serverTimestamp(),
          });
        } else {
          const itemObj = itemsById.get(itemId);
          if (itemObj) {
            const built = buildItemDoc(
              uid,
              { ...itemObj, stockQty: round2(itemObj.stockQty + delta) },
              true,
            );
            batch.set(itemRef, built.payload);
            knownCloudIds.items.add(safeItemId);
          }
        }
      }

      const udharAmt = round2(invoice.splitPayment?.udhar || 0);
      if (party && udharAmt !== 0) {
        const safePartyId = toSafeFirestoreDocId(party.id, 'pty');
        const partyRef = doc(db, 'users', uid, 'posParties', safePartyId);
        if (knownCloudIds.parties.has(safePartyId)) {
          batch.update(partyRef, {
            currentBalance: increment(udharAmt),
            updatedAt: serverTimestamp(),
          });
        } else {
          const built = buildPartyDoc(
            uid,
            { ...party, currentBalance: round2(party.currentBalance + udharAmt) },
            true,
          );
          batch.set(partyRef, built.payload);
          knownCloudIds.parties.add(safePartyId);
        }
      }

      if (khataTxn) {
        const kDoc = buildKhataDoc(uid, khataTxn, true);
        batch.set(doc(db, 'users', uid, 'posKhataTxns', kDoc.safeId), kDoc.payload);
        knownCloudIds.khataTxns.add(kDoc.safeId);
      }

      if (cheque) {
        const cDoc = buildLedgerDoc(uid, 'cheque', cheque as unknown as { id: string } & Record<string, unknown>, true);
        batch.set(doc(db, 'users', uid, 'posLedger', cDoc.safeId), cDoc.payload);
        knownCloudIds.ledger.add(cDoc.safeId);
      }
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function commitReturnInvoiceAtomic(params: {
  uid: string;
  returnInvoice: PosInvoice;
  originalInvoice: PosInvoice;
  itemsById: Map<string, InventoryItem>;
  party?: Party;
  knownCloudIds: KnownCloudIds;
}): Promise<void> {
  const { uid, returnInvoice, originalInvoice, itemsById, party, knownCloudIds } = params;
  const invDoc = buildInvoiceDoc(uid, returnInvoice, true);
  const path = `users/${uid}/posInvoices/${invDoc.safeId}`;

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', uid, 'posInvoices', invDoc.safeId), invDoc.payload);
    knownCloudIds.invoices.add(invDoc.safeId);

    const stockDeltas = computeInvoiceStockDeltas(originalInvoice.lineItems, 1);
    for (const [itemId, delta] of stockDeltas.entries()) {
      const safeItemId = toSafeFirestoreDocId(itemId, 'itm');
      const itemRef = doc(db, 'users', uid, 'posItems', safeItemId);
      if (knownCloudIds.items.has(safeItemId)) {
        batch.update(itemRef, {
          stockQty: increment(delta),
          updatedAt: serverTimestamp(),
        });
      } else {
        const itemObj = itemsById.get(itemId);
        if (itemObj) {
          const built = buildItemDoc(
            uid,
            { ...itemObj, stockQty: round2(itemObj.stockQty + delta) },
            true,
          );
          batch.set(itemRef, built.payload);
          knownCloudIds.items.add(safeItemId);
        }
      }
    }

    const udharReverse = round2(originalInvoice.splitPayment?.udhar || 0);
    if (party && udharReverse !== 0) {
      const safePartyId = toSafeFirestoreDocId(party.id, 'pty');
      const partyRef = doc(db, 'users', uid, 'posParties', safePartyId);
      if (knownCloudIds.parties.has(safePartyId)) {
        batch.update(partyRef, {
          currentBalance: increment(-udharReverse),
          updatedAt: serverTimestamp(),
        });
      }
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function commitDeleteInvoiceAtomic(params: {
  uid: string;
  invoice: PosInvoice;
  isPosted: boolean;
  linkedKhataIds: string[];
  knownCloudIds: KnownCloudIds;
}): Promise<void> {
  const { uid, invoice, isPosted, linkedKhataIds, knownCloudIds } = params;
  const safeInvId = toSafeFirestoreDocId(invoice.id, 'inv');
  const path = `users/${uid}/posInvoices/${safeInvId}`;

  try {
    const batch = writeBatch(db);
    if (knownCloudIds.invoices.has(safeInvId)) {
      batch.delete(doc(db, 'users', uid, 'posInvoices', safeInvId));
      knownCloudIds.invoices.delete(safeInvId);
    }

    if (isPosted) {
      const stockDeltas = computeInvoiceStockDeltas(invoice.lineItems, 1);
      for (const [itemId, delta] of stockDeltas.entries()) {
        const safeItemId = toSafeFirestoreDocId(itemId, 'itm');
        if (knownCloudIds.items.has(safeItemId)) {
          batch.update(doc(db, 'users', uid, 'posItems', safeItemId), {
            stockQty: increment(delta),
            updatedAt: serverTimestamp(),
          });
        }
      }

      const udharReverse = invoice.isReturn
        ? -round2(invoice.splitPayment?.udhar || 0)
        : round2(invoice.splitPayment?.udhar || 0);
      const safePartyId = toSafeFirestoreDocId(invoice.partyId, 'pty');
      if (udharReverse !== 0 && knownCloudIds.parties.has(safePartyId)) {
        batch.update(doc(db, 'users', uid, 'posParties', safePartyId), {
          currentBalance: increment(-udharReverse),
          updatedAt: serverTimestamp(),
        });
      }
    }

    for (const kId of linkedKhataIds) {
      const safeK = toSafeFirestoreDocId(kId, 'kht');
      if (knownCloudIds.khataTxns.has(safeK)) {
        batch.delete(doc(db, 'users', uid, 'posKhataTxns', safeK));
        knownCloudIds.khataTxns.delete(safeK);
      }
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function commitUpdateInvoiceAtomic(params: {
  uid: string;
  original: PosInvoice;
  updated: PosInvoice;
  postsStockAndBalance: boolean;
  knownCloudIds: KnownCloudIds;
}): Promise<void> {
  const { uid, original, updated, postsStockAndBalance, knownCloudIds } = params;
  const invDoc = buildInvoiceDoc(uid, updated, false);
  const path = `users/${uid}/posInvoices/${invDoc.safeId}`;

  try {
    const batch = writeBatch(db);
    if (knownCloudIds.invoices.has(invDoc.safeId)) {
      batch.update(doc(db, 'users', uid, 'posInvoices', invDoc.safeId), invDoc.payload);
    } else {
      batch.set(doc(db, 'users', uid, 'posInvoices', invDoc.safeId), {
        ...invDoc.payload,
        createdAt: serverTimestamp(),
      });
      knownCloudIds.invoices.add(invDoc.safeId);
    }

    if (postsStockAndBalance) {
      const deltaMap = new Map<string, number>();
      for (const [id, d] of computeInvoiceStockDeltas(original.lineItems, 1).entries()) {
        deltaMap.set(id, round2((deltaMap.get(id) ?? 0) + d));
      }
      for (const [id, d] of computeInvoiceStockDeltas(updated.lineItems, -1).entries()) {
        deltaMap.set(id, round2((deltaMap.get(id) ?? 0) + d));
      }
      for (const [itemId, delta] of deltaMap.entries()) {
        if (Math.abs(delta) < 0.0001) continue;
        const safeItemId = toSafeFirestoreDocId(itemId, 'itm');
        if (knownCloudIds.items.has(safeItemId)) {
          batch.update(doc(db, 'users', uid, 'posItems', safeItemId), {
            stockQty: increment(delta),
            updatedAt: serverTimestamp(),
          });
        }
      }

      const oldUdhar = round2(original.splitPayment?.udhar || 0);
      const newUdhar = round2(updated.splitPayment?.udhar || 0);
      if (original.partyId === updated.partyId) {
        const diff = round2(newUdhar - oldUdhar);
        const safePartyId = toSafeFirestoreDocId(updated.partyId, 'pty');
        if (diff !== 0 && knownCloudIds.parties.has(safePartyId)) {
          batch.update(doc(db, 'users', uid, 'posParties', safePartyId), {
            currentBalance: increment(diff),
            updatedAt: serverTimestamp(),
          });
        }
      } else {
        const oldSafe = toSafeFirestoreDocId(original.partyId, 'pty');
        const newSafe = toSafeFirestoreDocId(updated.partyId, 'pty');
        if (oldUdhar !== 0 && knownCloudIds.parties.has(oldSafe)) {
          batch.update(doc(db, 'users', uid, 'posParties', oldSafe), {
            currentBalance: increment(-oldUdhar),
            updatedAt: serverTimestamp(),
          });
        }
        if (newUdhar !== 0 && knownCloudIds.parties.has(newSafe)) {
          batch.update(doc(db, 'users', uid, 'posParties', newSafe), {
            currentBalance: increment(newUdhar),
            updatedAt: serverTimestamp(),
          });
        }
      }
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function commitKhataPaymentAtomic(params: {
  uid: string;
  txn: KhataTransaction;
  partyBalanceDelta: number;
  cheque?: ChequeRecord;
  knownCloudIds: KnownCloudIds;
}): Promise<void> {
  const { uid, txn, partyBalanceDelta, cheque, knownCloudIds } = params;
  const kDoc = buildKhataDoc(uid, txn, true);
  const path = `users/${uid}/posKhataTxns/${kDoc.safeId}`;

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', uid, 'posKhataTxns', kDoc.safeId), kDoc.payload);
    knownCloudIds.khataTxns.add(kDoc.safeId);

    const safePartyId = toSafeFirestoreDocId(txn.partyId, 'pty');
    if (partyBalanceDelta !== 0 && knownCloudIds.parties.has(safePartyId)) {
      batch.update(doc(db, 'users', uid, 'posParties', safePartyId), {
        currentBalance: increment(round2(partyBalanceDelta)),
        updatedAt: serverTimestamp(),
      });
    }

    if (cheque) {
      const cDoc = buildLedgerDoc(uid, 'cheque', cheque as unknown as { id: string } & Record<string, unknown>, true);
      batch.set(doc(db, 'users', uid, 'posLedger', cDoc.safeId), cDoc.payload);
      knownCloudIds.ledger.add(cDoc.safeId);
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function commitDeleteKhataPaymentAtomic(params: {
  uid: string;
  txn: KhataTransaction;
  partyBalanceDelta: number;
  knownCloudIds: KnownCloudIds;
}): Promise<void> {
  const { uid, txn, partyBalanceDelta, knownCloudIds } = params;
  const safeId = toSafeFirestoreDocId(txn.id, 'kht');
  const path = `users/${uid}/posKhataTxns/${safeId}`;

  try {
    const batch = writeBatch(db);
    if (knownCloudIds.khataTxns.has(safeId)) {
      batch.delete(doc(db, 'users', uid, 'posKhataTxns', safeId));
      knownCloudIds.khataTxns.delete(safeId);
    }

    const safePartyId = toSafeFirestoreDocId(txn.partyId, 'pty');
    if (partyBalanceDelta !== 0 && knownCloudIds.parties.has(safePartyId)) {
      batch.update(doc(db, 'users', uid, 'posParties', safePartyId), {
        currentBalance: increment(round2(partyBalanceDelta)),
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function commitCollectInvoicePaymentAtomic(params: {
  uid: string;
  updatedInvoice: PosInvoice;
  txn: KhataTransaction;
  payAmt: number;
  cheque?: ChequeRecord;
  knownCloudIds: KnownCloudIds;
}): Promise<void> {
  const { uid, updatedInvoice, txn, payAmt, cheque, knownCloudIds } = params;
  const invDoc = buildInvoiceDoc(uid, updatedInvoice, false);
  const kDoc = buildKhataDoc(uid, txn, true);
  const path = `users/${uid}/posInvoices/${invDoc.safeId}`;

  try {
    const batch = writeBatch(db);
    if (knownCloudIds.invoices.has(invDoc.safeId)) {
      batch.update(doc(db, 'users', uid, 'posInvoices', invDoc.safeId), invDoc.payload);
    } else {
      batch.set(doc(db, 'users', uid, 'posInvoices', invDoc.safeId), {
        ...invDoc.payload,
        createdAt: serverTimestamp(),
      });
      knownCloudIds.invoices.add(invDoc.safeId);
    }

    batch.set(doc(db, 'users', uid, 'posKhataTxns', kDoc.safeId), kDoc.payload);
    knownCloudIds.khataTxns.add(kDoc.safeId);

    const safePartyId = toSafeFirestoreDocId(updatedInvoice.partyId, 'pty');
    if (payAmt > 0 && knownCloudIds.parties.has(safePartyId)) {
      batch.update(doc(db, 'users', uid, 'posParties', safePartyId), {
        currentBalance: increment(-round2(payAmt)),
        updatedAt: serverTimestamp(),
      });
    }

    if (cheque) {
      const cDoc = buildLedgerDoc(uid, 'cheque', cheque as unknown as { id: string } & Record<string, unknown>, true);
      batch.set(doc(db, 'users', uid, 'posLedger', cDoc.safeId), cDoc.payload);
      knownCloudIds.ledger.add(cDoc.safeId);
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function commitPurchaseAtomic(params: {
  uid: string;
  record: PurchaseRecord;
  itemStockDeltas: Array<{ itemId: string; delta: number; fallbackItem?: InventoryItem }>;
  supplierBalanceDelta: number;
  khataTxn?: KhataTransaction;
  knownCloudIds: KnownCloudIds;
}): Promise<void> {
  const { uid, record, itemStockDeltas, supplierBalanceDelta, khataTxn, knownCloudIds } = params;
  const pDoc = buildPurchaseDoc(uid, record, true);
  const path = `users/${uid}/posPurchases/${pDoc.safeId}`;

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', uid, 'posPurchases', pDoc.safeId), pDoc.payload);
    knownCloudIds.purchases.add(pDoc.safeId);

    for (const ch of itemStockDeltas) {
      const safeItemId = toSafeFirestoreDocId(ch.itemId, 'itm');
      const itemRef = doc(db, 'users', uid, 'posItems', safeItemId);
      if (knownCloudIds.items.has(safeItemId)) {
        batch.update(itemRef, {
          stockQty: increment(round2(ch.delta)),
          updatedAt: serverTimestamp(),
        });
      } else if (ch.fallbackItem) {
        const built = buildItemDoc(uid, ch.fallbackItem, true);
        batch.set(itemRef, built.payload);
        knownCloudIds.items.add(safeItemId);
      }
    }

    const safeSupId = toSafeFirestoreDocId(record.supplierId, 'sup');
    if (supplierBalanceDelta !== 0 && knownCloudIds.parties.has(safeSupId)) {
      batch.update(doc(db, 'users', uid, 'posParties', safeSupId), {
        currentBalance: increment(round2(supplierBalanceDelta)),
        updatedAt: serverTimestamp(),
      });
    }

    if (khataTxn) {
      const kDoc = buildKhataDoc(uid, khataTxn, true);
      batch.set(doc(db, 'users', uid, 'posKhataTxns', kDoc.safeId), kDoc.payload);
      knownCloudIds.khataTxns.add(kDoc.safeId);
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function commitStockAdjustmentAtomic(params: {
  uid: string;
  itemId: string;
  qtyDelta: number;
  updatedItem: InventoryItem;
  adjustment: StockAdjustmentRecord;
  knownCloudIds: KnownCloudIds;
}): Promise<void> {
  const { uid, itemId, qtyDelta, updatedItem, adjustment, knownCloudIds } = params;
  const safeItemId = toSafeFirestoreDocId(itemId, 'itm');
  const adjDoc = buildLedgerDoc(
    uid,
    'stockAdjustment',
    adjustment as unknown as { id: string } & Record<string, unknown>,
    true,
  );
  const path = `users/${uid}/posItems/${safeItemId}`;

  try {
    const batch = writeBatch(db);
    if (knownCloudIds.items.has(safeItemId)) {
      batch.update(doc(db, 'users', uid, 'posItems', safeItemId), {
        stockQty: increment(round2(qtyDelta)),
        data: sanitizePayloadForCloud(updatedItem),
        updatedAt: serverTimestamp(),
      });
    } else {
      const built = buildItemDoc(uid, updatedItem, true);
      batch.set(doc(db, 'users', uid, 'posItems', safeItemId), built.payload);
      knownCloudIds.items.add(safeItemId);
    }
    batch.set(doc(db, 'users', uid, 'posLedger', adjDoc.safeId), adjDoc.payload);
    knownCloudIds.ledger.add(adjDoc.safeId);
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

/**
 * Atomically reserves the next unique bill sequence number via Firestore transaction when online.
 * When offline, returns a device-code-tagged unique number so two offline devices never collide.
 */
export async function reserveCloudBillNumber(params: {
  uid: string;
  docType: SalesDocType;
  prefix: string;
  fallbackSeq: number;
  deviceCode: string;
  isOnline: boolean;
}): Promise<{ numberStr: string; seqUsed: number }> {
  const { uid, docType, prefix, fallbackSeq, deviceCode, isOnline } = params;
  if (!isOnline) {
    return {
      numberStr: computeUniqueBillNumber(prefix, fallbackSeq, deviceCode, false),
      seqUsed: fallbackSeq,
    };
  }
  const counterId = toSafeFirestoreDocId(docType, 'cnt');
  const counterRef = doc(db, 'users', uid, 'posCounters', counterId);
  try {
    const seqUsed = await runTransaction(db, async (tx) => {
      const snap = await tx.get(counterRef);
      const currentSeq = snap.exists() ? Number(snap.data().seq || 0) : 0;
      const nextSeq = Math.max(currentSeq + 1, Math.floor(fallbackSeq));
      tx.set(counterRef, {
        id: counterId,
        ownerId: uid,
        docType,
        seq: nextSeq,
        updatedAt: serverTimestamp(),
      });
      return nextSeq;
    });
    return {
      numberStr: computeUniqueBillNumber(prefix, seqUsed, deviceCode, true),
      seqUsed,
    };
  } catch {
    return {
      numberStr: computeUniqueBillNumber(prefix, fallbackSeq, deviceCode, false),
      seqUsed: fallbackSeq,
    };
  }
}

/**
 * One-time duplicate-free local data upload to the signed-in user's Firestore collections.
 * Checks existing doc IDs before uploading. NEVER deletes or modifies localStorage!
 */
export async function importLocalDataToUserCloud(
  uid: string,
  localDb: PosDatabase,
  onProgress?: (label: string, uploaded: number, total: number) => void,
): Promise<{ uploaded: number; skippedDuplicates: number; counts: LocalDataCounts }> {
  const counts = computeLocalImportCounts(localDb);

  const fetchExistingIds = async (colName: string): Promise<Set<string>> => {
    const snap = await getDocs(
      query(collection(db, 'users', uid, colName), where('ownerId', '==', uid), limit(2500)),
    );
    return new Set(snap.docs.map((d) => d.id));
  };

  const [
    existingItems,
    existingParties,
    existingInvoices,
    existingKhata,
    existingPurchases,
    existingLedger,
    existingSettings,
  ] = await Promise.all([
    fetchExistingIds('posItems'),
    fetchExistingIds('posParties'),
    fetchExistingIds('posInvoices'),
    fetchExistingIds('posKhataTxns'),
    fetchExistingIds('posPurchases'),
    fetchExistingIds('posLedger'),
    fetchExistingIds('posSettings'),
  ]);

  type WriteOp = { col: string; id: string; payload: Record<string, unknown> };
  const ops: WriteOp[] = [];
  let skippedDuplicates = 0;

  for (const item of localDb.items || []) {
    const built = buildItemDoc(uid, item, true);
    if (existingItems.has(built.safeId)) {
      skippedDuplicates += 1;
    } else {
      existingItems.add(built.safeId);
      ops.push({ col: 'posItems', id: built.safeId, payload: built.payload });
    }
  }

  for (const party of localDb.parties || []) {
    const built = buildPartyDoc(uid, party, true);
    if (existingParties.has(built.safeId)) {
      skippedDuplicates += 1;
    } else {
      existingParties.add(built.safeId);
      ops.push({ col: 'posParties', id: built.safeId, payload: built.payload });
    }
  }

  for (const inv of localDb.invoices || []) {
    const built = buildInvoiceDoc(uid, inv, true);
    if (existingInvoices.has(built.safeId)) {
      skippedDuplicates += 1;
    } else {
      existingInvoices.add(built.safeId);
      ops.push({ col: 'posInvoices', id: built.safeId, payload: built.payload });
    }
  }

  for (const txn of localDb.khataTxns || []) {
    const built = buildKhataDoc(uid, txn, true);
    if (existingKhata.has(built.safeId)) {
      skippedDuplicates += 1;
    } else {
      existingKhata.add(built.safeId);
      ops.push({ col: 'posKhataTxns', id: built.safeId, payload: built.payload });
    }
  }

  for (const pur of localDb.purchases || []) {
    const built = buildPurchaseDoc(uid, pur, true);
    if (existingPurchases.has(built.safeId)) {
      skippedDuplicates += 1;
    } else {
      existingPurchases.add(built.safeId);
      ops.push({ col: 'posPurchases', id: built.safeId, payload: built.payload });
    }
  }

  const pushLedger = (kind: PosLedgerKind, rows: Array<{ id: string }> | undefined) => {
    for (const row of rows || []) {
      const built = buildLedgerDoc(uid, kind, row as { id: string } & Record<string, unknown>, true);
      if (existingLedger.has(built.safeId)) {
        skippedDuplicates += 1;
      } else {
        existingLedger.add(built.safeId);
        ops.push({ col: 'posLedger', id: built.safeId, payload: built.payload });
      }
    }
  };

  pushLedger('godown', localDb.godowns);
  pushLedger('stockAdjustment', localDb.stockAdjustments);
  pushLedger('stockTransfer', localDb.stockTransfers);
  pushLedger('bomRecipe', localDb.bomRecipes);
  pushLedger('productionEntry', localDb.productionEntries);
  pushLedger('bankAccount', localDb.bankAccounts);
  pushLedger('accountTransfer', localDb.accountTransfers);
  pushLedger('cheque', localDb.cheques);
  pushLedger('accountingEntry', localDb.accountingEntries);
  pushLedger('onlineOrder', localDb.onlineOrders);
  pushLedger('heldCart', localDb.heldCarts);
  pushLedger('marketingCampaign', localDb.marketingCampaigns);
  pushLedger('gpsLog', localDb.gpsLogs);

  const CHUNK_SIZE = 320;
  let uploaded = 0;
  const totalToWrite = ops.length;

  try {
    for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
      const slice = ops.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const op of slice) {
        batch.set(doc(db, 'users', uid, op.col, op.id), op.payload);
      }
      await batch.commit();
      uploaded += slice.length;
      onProgress?.('Uploading store data…', uploaded, totalToWrite);
    }

    // Upload settings docs (only if missing, except syncMeta which marks import completed)
    const settingsBatch = writeBatch(db);
    const writeSettingIfMissing = (id: PosSettingId, data: unknown) => {
      if (!data) return;
      if (!existingSettings.has(id)) {
        settingsBatch.set(doc(db, 'users', uid, 'posSettings', id), {
          id,
          ownerId: uid,
          data: sanitizePayloadForCloud(data),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        existingSettings.add(id);
      }
    };

    writeSettingIfMissing('shop', localDb.shop);
    writeSettingIfMissing('onlineStore', localDb.onlineStore);
    if (localDb.staffMembers) {
      writeSettingIfMissing('staffMembers', { list: localDb.staffMembers });
    }
    if (localDb.miraMemory) {
      writeSettingIfMissing('miraMemory', localDb.miraMemory);
    }

    const metaRef = doc(db, 'users', uid, 'posSettings', 'syncMeta');
    const syncMetaData: PosSyncMeta = {
      localImportCompletedAt: new Date().toISOString(),
      localImportDeviceCode: getOrCreateDeviceCode(),
      importedCounts: counts,
    };
    if (existingSettings.has('syncMeta')) {
      settingsBatch.update(metaRef, {
        data: syncMetaData,
        updatedAt: serverTimestamp(),
      });
    } else {
      settingsBatch.set(metaRef, {
        id: 'syncMeta',
        ownerId: uid,
        data: syncMetaData,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    await settingsBatch.commit();
    onProgress?.('Import complete', uploaded, totalToWrite);
    return { uploaded, skippedDuplicates, counts };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}/importLocalData`);
  }
}
