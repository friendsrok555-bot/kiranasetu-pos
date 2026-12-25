export const PRIVACY_STORAGE_KEYS = {
  dashboardShowProfit: 'kiranasetu_dashboard_show_profit',
  posShowProfit: 'kiranasetu_pos_show_profit',
  posShowPurchasePrice: 'kiranasetu_pos_show_purchase_price',
  inventoryShowCost: 'kiranasetu_inventory_show_cost',
  salesShowProfit: 'kiranasetu_sales_show_profit',
} as const;

export type PrivacyStorageKey =
  (typeof PRIVACY_STORAGE_KEYS)[keyof typeof PRIVACY_STORAGE_KEYS];

/**
 * Parses a persisted visibility flag for sensitive financial figures
 * (profit margins and product purchase cost).
 * Always defaults to `false` (hidden) unless explicitly opted in.
 */
export function parseShowSensitiveFlag(saved: string | null | undefined): boolean {
  return saved === '1' || saved === 'true';
}

export function readShowSensitiveFlag(key: PrivacyStorageKey): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return parseShowSensitiveFlag(window.localStorage.getItem(key));
  } catch {
    return false;
  }
}

export function writeShowSensitiveFlag(
  key: PrivacyStorageKey,
  show: boolean,
  format: 'bool' | 'bit' = 'bool',
): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(key, format === 'bit' ? (show ? '1' : '0') : String(show));
  } catch {
    // ignore storage errors
  }
}
