import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeInvoiceStockDeltas,
  computeLocalImportCounts,
  computeUniqueBillNumber,
  diffMissingIds,
  getSyncStatusLabel,
  resolveSyncStatus,
  stripOversizedDataUrls,
  stripUndefinedDeep,
  toSafeFirestoreDocId,
} from './userCloudStore.ts';
import type { PosDatabase } from '../types/pos.ts';

test('toSafeFirestoreDocId keeps valid IDs unchanged and sanitizes invalid ones deterministically', () => {
  assert.equal(toSafeFirestoreDocId('itm_123-abc'), 'itm_123-abc');
  const first = toSafeFirestoreDocId('item with spaces / slashes #1');
  const second = toSafeFirestoreDocId('item with spaces / slashes #1');
  assert.equal(first, second);
  assert.match(first, /^[a-zA-Z0-9_-]{1,128}$/);
  assert.notEqual(toSafeFirestoreDocId('a/b'), toSafeFirestoreDocId('a b'));
});

test('stripUndefinedDeep removes undefined keys recursively', () => {
  const cleaned = stripUndefinedDeep({
    a: 1,
    b: undefined,
    nested: { c: 'ok', d: undefined, arr: [1, undefined, { x: 2, y: undefined }] },
  });
  assert.deepEqual(cleaned, {
    a: 1,
    nested: { c: 'ok', arr: [1, { x: 2 }] },
  });
});

test('stripOversizedDataUrls blanks large embedded images while keeping normal strings', () => {
  const big = `data:image/png;base64,${'A'.repeat(70000)}`;
  const res = stripOversizedDataUrls({ name: 'Sugar', logo: big, small: 'data:image/png;base64,abc' });
  assert.equal(res.name, 'Sugar');
  assert.equal(res.logo, '');
  assert.equal(res.small, 'data:image/png;base64,abc');
});

test('computeUniqueBillNumber separates online sequential bills from offline device-tagged bills', () => {
  assert.equal(computeUniqueBillNumber('KS', 42, 'A7K', true), 'KS-0042');
  const pcOffline = computeUniqueBillNumber('KS', 42, 'PC1', false);
  const mobileOffline = computeUniqueBillNumber('KS', 42, 'MB9', false);
  assert.equal(pcOffline, 'KS-PC1-0042');
  assert.equal(mobileOffline, 'KS-MB9-0042');
  assert.notEqual(pcOffline, mobileOffline);
});

test('computeInvoiceStockDeltas calculates primary-unit atomic deltas and skips adhoc items', () => {
  const saleDeltas = computeInvoiceStockDeltas(
    [
      { itemId: 'itm_rice', qty: 2, unitConversionFactor: 1 },
      { itemId: 'itm_sugar', qty: 5, unitConversionFactor: 10 },
      { itemId: 'adhoc_misc', qty: 1, unitConversionFactor: 1 },
    ],
    -1,
  );
  assert.equal(saleDeltas.get('itm_rice'), -2);
  assert.equal(saleDeltas.get('itm_sugar'), -0.5);
  assert.equal(saleDeltas.has('adhoc_misc'), false);

  const restoreDeltas = computeInvoiceStockDeltas([{ itemId: 'itm_rice', qty: 3 }], 1);
  assert.equal(restoreDeltas.get('itm_rice'), 3);
});

test('diffMissingIds prevents duplicate uploads during local import', () => {
  const missing = diffMissingIds(
    ['itm_1', 'itm_2', 'itm_2', 'itm/3'],
    new Set(['itm_1', toSafeFirestoreDocId('itm/3')]),
  );
  assert.deepEqual(missing, ['itm_2']);
});

test('resolveSyncStatus and labels reflect online, offline queued, syncing, and local-only states', () => {
  assert.equal(
    resolveSyncStatus({
      isSignedIn: false,
      isOnline: true,
      hasPendingWrites: false,
      isSyncing: false,
      hasError: false,
      hasConnectedOnce: false,
    }),
    'local',
  );
  assert.equal(
    resolveSyncStatus({
      isSignedIn: true,
      isOnline: false,
      hasPendingWrites: true,
      isSyncing: false,
      hasError: false,
      hasConnectedOnce: true,
    }),
    'offline_pending',
  );
  assert.equal(getSyncStatusLabel('offline_pending', 4), 'Offline · 4 queued');
  assert.equal(
    resolveSyncStatus({
      isSignedIn: true,
      isOnline: true,
      hasPendingWrites: false,
      isSyncing: false,
      hasError: false,
      hasConnectedOnce: true,
    }),
    'synced',
  );
  assert.equal(getSyncStatusLabel('synced'), 'Synced');
});

test('computeLocalImportCounts totals all persisted collections', () => {
  const counts = computeLocalImportCounts({
    shop: {} as PosDatabase['shop'],
    items: [{ id: '1' } as never, { id: '2' } as never],
    parties: [{ id: 'p1' } as never],
    invoices: [{ id: 'i1' } as never],
    purchases: [],
    khataTxns: [{ id: 'k1' } as never],
    heldCarts: [],
    godowns: [{ id: 'g1' } as never],
  });
  assert.equal(counts.items, 2);
  assert.equal(counts.parties, 1);
  assert.equal(counts.invoices, 1);
  assert.equal(counts.khataTxns, 1);
  assert.equal(counts.ledger, 1);
  assert.equal(counts.total, 6);
});
