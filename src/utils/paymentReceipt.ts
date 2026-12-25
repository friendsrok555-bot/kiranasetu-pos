import type { KhataTransaction, Party, PosInvoice, ShopSettings } from '../types/pos';
import { formatINR, round2 } from './posMath';

export interface PaymentReceiptData {
  id: string;
  receiptNo: string;
  type: 'payment_in' | 'payment_out' | 'udhar_bill' | 'purchase_credit';
  partyName: string;
  partyPhone?: string;
  partyGstin?: string;
  date: string;
  amount: number;
  mode: 'cash' | 'upi' | 'bank' | 'card' | 'cheque' | 'credit';
  chequeNo?: string;
  note?: string;
  invoiceNumber?: string;
  previousBalance?: number;
  newBalance?: number;
}

export function getPaymentReceiptTitle(type: PaymentReceiptData['type']): {
  shortLabel: string;
  heading: string;
  amountLabel: string;
  partyLabel: string;
  prefix: string;
} {
  switch (type) {
    case 'payment_out':
      return {
        shortLabel: 'Payment Out',
        heading: 'PAYMENT OUT VOUCHER',
        amountLabel: 'Amount Paid',
        partyLabel: 'Paid To',
        prefix: 'PO',
      };
    case 'udhar_bill':
      return {
        shortLabel: 'Credit Sale',
        heading: 'CREDIT SALE SLIP',
        amountLabel: 'Credit Amount',
        partyLabel: 'Customer',
        prefix: 'CR',
      };
    case 'purchase_credit':
      return {
        shortLabel: 'Credit Purchase',
        heading: 'CREDIT PURCHASE SLIP',
        amountLabel: 'Payable Amount',
        partyLabel: 'Supplier',
        prefix: 'PC',
      };
    case 'payment_in':
    default:
      return {
        shortLabel: 'Payment In',
        heading: 'PAYMENT IN RECEIPT',
        amountLabel: 'Amount Received',
        partyLabel: 'Received From',
        prefix: 'PI',
      };
  }
}

export function makePaymentReceiptNo(
  id: string,
  type: PaymentReceiptData['type'],
  explicitNo?: string,
): string {
  if (explicitNo?.trim()) return explicitNo.trim();
  const meta = getPaymentReceiptTitle(type);
  const tail = (id || '').replace(/[^a-zA-Z0-9]/g, '').slice(-6).toUpperCase() || '000001';
  return `${meta.prefix}-${tail}`;
}

export function buildPaymentReceiptFromKhata(
  txn: KhataTransaction,
  party?: Partial<Party> | null,
  options?: {
    invoiceNumber?: string;
    previousBalance?: number;
    newBalance?: number;
    receiptNo?: string;
  },
): PaymentReceiptData {
  const amt = round2(Math.abs(txn.amount));
  const resolvedNew =
    options?.newBalance !== undefined
      ? round2(options.newBalance)
      : party?.currentBalance !== undefined
        ? round2(party.currentBalance)
        : undefined;
  const resolvedPrev =
    options?.previousBalance !== undefined
      ? round2(options.previousBalance)
      : resolvedNew !== undefined
        ? round2(
            txn.type === 'payment_in'
              ? resolvedNew + amt
              : txn.type === 'payment_out'
                ? resolvedNew - amt
                : txn.type === 'udhar_bill'
                  ? resolvedNew - amt
                  : resolvedNew + amt,
          )
        : undefined;

  return {
    id: txn.id,
    receiptNo: makePaymentReceiptNo(txn.id, txn.type, options?.receiptNo),
    type: txn.type,
    partyName: txn.partyName || party?.name || 'Party',
    partyPhone: party?.phone || undefined,
    partyGstin: party?.gstin || undefined,
    date: txn.date,
    amount: amt,
    mode: txn.mode,
    chequeNo: txn.chequeNo,
    note: txn.note,
    invoiceNumber: options?.invoiceNumber,
    previousBalance: resolvedPrev,
    newBalance: resolvedNew,
  };
}

export function buildPaymentReceiptFromInvoiceCollection(params: {
  invoice: PosInvoice;
  amount: number;
  mode: 'cash' | 'upi' | 'card' | 'bank' | 'cheque';
  chequeNo?: string;
  date: string;
  party?: Partial<Party> | null;
  txnId?: string;
}): PaymentReceiptData {
  const payAmt = round2(Math.max(0, Math.min(params.invoice.splitPayment.udhar || params.amount, params.amount)));
  const prevBillDue = round2(Math.max(0, params.invoice.splitPayment.udhar || 0));
  const remainingBillDue = round2(Math.max(0, prevBillDue - payAmt));
  const note =
    remainingBillDue > 0.01
      ? `Partial payment for ${params.invoice.invoiceNumber} (Bal due ${formatINR(remainingBillDue)})`
      : `Full due cleared for ${params.invoice.invoiceNumber}`;
  const id = params.txnId || `invpay_${params.invoice.id}_${params.date}`;

  return {
    id,
    receiptNo: makePaymentReceiptNo(id, 'payment_in'),
    type: 'payment_in',
    partyName: params.invoice.partyName || params.party?.name || 'Customer',
    partyPhone: params.invoice.partyPhone || params.party?.phone || undefined,
    partyGstin: params.invoice.partyGstin || params.party?.gstin || undefined,
    date: params.date,
    amount: payAmt,
    mode: params.mode,
    chequeNo: params.mode === 'cheque' && params.chequeNo?.trim() ? params.chequeNo.trim() : undefined,
    note,
    invoiceNumber: params.invoice.invoiceNumber,
    previousBalance: prevBillDue,
    newBalance: remainingBillDue,
  };
}

export function formatReceiptBalanceLabel(balance: number, type: PaymentReceiptData['type']): string {
  const rounded = round2(balance);
  if (Math.abs(rounded) < 0.01) return '₹0.00 (Settled)';
  if (type === 'payment_out' || type === 'purchase_credit') {
    return rounded < 0 ? `${formatINR(Math.abs(rounded))} Payable` : `${formatINR(rounded)} Advance`;
  }
  return rounded > 0 ? `${formatINR(rounded)} Due` : `${formatINR(Math.abs(rounded))} Advance`;
}

export function buildPaymentReceiptWhatsAppText(
  receipt: PaymentReceiptData,
  shop: Pick<ShopSettings, 'name' | 'phone' | 'upiId'>,
): string {
  const meta = getPaymentReceiptTitle(receipt.type);
  const lines = [
    `*${meta.heading}*`,
    `${shop.name}`,
    `Receipt #: ${receipt.receiptNo}`,
    `Date: ${receipt.date}`,
    `${meta.partyLabel}: ${receipt.partyName}`,
    ...(receipt.invoiceNumber ? [`Bill Ref: ${receipt.invoiceNumber}`] : []),
    `${meta.amountLabel}: *${formatINR(receipt.amount)}*`,
    `Mode: ${receipt.mode.toUpperCase()}${receipt.chequeNo ? ` (#${receipt.chequeNo})` : ''}`,
    ...(receipt.newBalance !== undefined
      ? [`Remaining Balance: ${formatReceiptBalanceLabel(receipt.newBalance, receipt.type)}`]
      : []),
    ...(receipt.note ? [`Note: ${receipt.note}`] : []),
    '',
    `Thank you!`,
    ...(shop.phone ? [`Ph: ${shop.phone}`] : []),
  ];
  return lines.join('\n');
}
