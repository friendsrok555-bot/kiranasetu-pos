import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PRIVACY_STORAGE_KEYS, parseShowSensitiveFlag } from './privacyDefaults.ts';

test('parseShowSensitiveFlag hides profit and cost by default', () => {
  assert.equal(parseShowSensitiveFlag(null), false);
  assert.equal(parseShowSensitiveFlag(undefined), false);
  assert.equal(parseShowSensitiveFlag(''), false);
  assert.equal(parseShowSensitiveFlag('0'), false);
  assert.equal(parseShowSensitiveFlag('false'), false);
  assert.equal(parseShowSensitiveFlag('yes'), false);
});

test('parseShowSensitiveFlag respects explicit opt-in values', () => {
  assert.equal(parseShowSensitiveFlag('1'), true);
  assert.equal(parseShowSensitiveFlag('true'), true);
});

test('PRIVACY_STORAGE_KEYS preserves existing dashboard and POS keys', () => {
  assert.equal(PRIVACY_STORAGE_KEYS.dashboardShowProfit, 'kiranasetu_dashboard_show_profit');
  assert.equal(PRIVACY_STORAGE_KEYS.posShowProfit, 'kiranasetu_pos_show_profit');
  assert.equal(PRIVACY_STORAGE_KEYS.posShowPurchasePrice, 'kiranasetu_pos_show_purchase_price');
  assert.equal(PRIVACY_STORAGE_KEYS.inventoryShowCost, 'kiranasetu_inventory_show_cost');
  assert.equal(PRIVACY_STORAGE_KEYS.salesShowProfit, 'kiranasetu_sales_show_profit');
});
