import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPaymentReceiptFromInvoiceCollection,
  buildPaymentReceiptFromKhata,
  buildPaymentReceiptWhatsAppText,
  formatReceiptBalanceLabel,
  getPaymentReceiptTitle,
  makePaymentReceiptNo,
} from './paymentReceipt.ts';

test('getPaymentReceiptTitle maps payment_in and payment_out properly', () => {
  const pi = getPaymentReceiptTitle('payment_in');
  assert.equal(pi.heading, 'PAYMENT IN RECEIPT');
  assert.equal(pi.prefix, 'PI');
  assert.equal(pi.partyLabel, 'Received From');

  const po = getPaymentReceiptTitle('payment_out');
  assert.equal(po.heading, 'PAYMENT OUT VOUCHER');
  assert.equal(po.prefix, 'PO');
  assert.equal(po.partyLabel, 'Paid To');
});

test('makePaymentReceiptNo uses explicit receiptNo or deterministic prefix+tail', () => {
  assert.equal(makePaymentReceiptNo('kht_abc123', 'payment_out', 'PV-99'), 'PV-99');
  assert.equal(makePaymentReceiptNo('kht_a1b2c3d4', 'payment_in'), 'PI-B2C3D4');
  assert.equal(makePaymentReceiptNo('kht_xy9876', 'payment_out'), 'PO-XY9876');
});

test('buildPaymentReceiptFromKhata infers previous balance accurately for Payment In and Out', () => {
  const payIn = buildPaymentReceiptFromKhata(
    {
      id: 'kht_111111',
      partyId: 'p1',
      partyName: 'Sharma Kirana',
      type: 'payment_in',
      amount: 500,
      mode: 'upi',
      date: '2026-12-23',
      note: 'UPI settlement',
    },
    { currentBalance: 700, phone: '9876543210' },
  );
  assert.equal(payIn.previousBalance, 1200);
  assert.equal(payIn.newBalance, 700);
  assert.equal(payIn.partyPhone, '9876543210');

  const payOut = buildPaymentReceiptFromKhata(
    {
      id: 'kht_222222',
      partyId: 's1',
      partyName: 'Apex Distributors',
      type: 'payment_out',
      amount: 1500,
      mode: 'bank',
      date: '2026-12-23',
      note: 'NEFT ref',
    },
    { currentBalance: -2500 },
  );
  assert.equal(payOut.previousBalance, -4000);
  assert.equal(payOut.newBalance, -2500);
});

test('buildPaymentReceiptFromInvoiceCollection clamps overpayment and computes remaining bill due', () => {
  const receipt = buildPaymentReceiptFromInvoiceCollection({
    invoice: {
      id: 'inv_1',
      invoiceNumber: 'INV-0042',
      createdAt: '2026-12-23T10:00:00Z',
      invoiceDate: '2026-12-23',
      partyId: 'p1',
      partyName: 'Ramesh Traders',
      partyPhone: '9000011111',
      pricingTier: 'retail',
      gstSupplyType: 'intra',
      lineItems: [],
      subtotal: 1000,
      cgstTotal: 0,
      sgstTotal: 0,
      igstTotal: 0,
      taxTotal: 0,
      billDiscountPct: 0,
      billDiscountAmount: 0,
      roundOff: 0,
      grandTotal: 1000,
      totalMrpSavings: 0,
      totalCostOfGoods: 800,
      totalProfit: 200,
      splitPayment: { cash: 400, upi: 0, card: 0, udhar: 600 },
      cashTendered: 400,
      changeReturned: 0,
      isReturn: false,
    },
    amount: 900,
    mode: 'cheque',
    chequeNo: '448910',
    date: '2026-12-23',
  });
  assert.equal(receipt.amount, 600);
  assert.equal(receipt.previousBalance, 600);
  assert.equal(receipt.newBalance, 0);
  assert.equal(receipt.chequeNo, '448910');
  assert.match(receipt.note || '', /Full due cleared for INV-0042/);
});

test('formatReceiptBalanceLabel and WhatsApp message format clearly', () => {
  assert.equal(formatReceiptBalanceLabel(0, 'payment_in'), '₹0.00 (Settled)');
  assert.match(formatReceiptBalanceLabel(-450, 'payment_out'), /450\.00 Payable/);
  assert.match(formatReceiptBalanceLabel(250, 'payment_in'), /250\.00 Due/);

  const text = buildPaymentReceiptWhatsAppText(
    {
      id: 'kht_abc123',
      receiptNo: 'PO-ABC123',
      type: 'payment_out',
      partyName: 'Metro Wholesale',
      date: '2026-12-23',
      amount: 1200,
      mode: 'upi',
      note: 'Bill settled',
      newBalance: -300,
    },
    { name: 'Shree Ganesh Kirana', phone: '9820011122', upiId: 'shop@upi' },
  );
  assert.match(text, /PAYMENT OUT VOUCHER/);
  assert.match(text, /PO-ABC123/);
  assert.match(text, /Metro Wholesale/);
  assert.match(text, /300\.00 Payable/);
});
