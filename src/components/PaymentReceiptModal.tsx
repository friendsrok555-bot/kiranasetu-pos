import React, { useEffect, useState } from 'react';
import { MessageCircle, Printer, X } from 'lucide-react';
import type { ShopSettings } from '../types/pos';
import { buildUpiUri, buildWhatsAppLink, formatINR } from '../utils/posMath';
import { numberToIndianWords } from '../utils/indianGst';
import {
  PaymentReceiptData,
  buildPaymentReceiptWhatsAppText,
  formatReceiptBalanceLabel,
  getPaymentReceiptTitle,
} from '../utils/paymentReceipt';
import { getShopInitials, openWhatsAppHref } from '../utils/shareCardImage';
import { QrCodeCanvas } from './QrCodeCanvas';

export type ReceiptPaperSize = '58mm' | '80mm' | 'A4';

function formatDateDDMMYYYY(raw: string): string {
  if (!raw) return '';
  const d = new Date(raw.length === 10 ? `${raw}T00:00:00` : raw);
  if (Number.isNaN(d.getTime())) return raw.slice(0, 10);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

interface PaymentReceiptModalProps {
  receipt: PaymentReceiptData | null;
  shop: ShopSettings;
  onClose: () => void;
  defaultFormat?: ReceiptPaperSize;
}

export function PaymentReceiptModal({
  receipt,
  shop,
  onClose,
  defaultFormat = '80mm',
}: PaymentReceiptModalProps) {
  const [paperSize, setPaperSize] = useState<ReceiptPaperSize>(defaultFormat);

  useEffect(() => {
    if (!receipt) return;
    setPaperSize(defaultFormat);
  }, [receipt, defaultFormat]);

  useEffect(() => {
    if (!receipt) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'Enter' || e.key === 'F9') {
        e.preventDefault();
        window.print();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [receipt, onClose]);

  if (!receipt) return null;

  const meta = getPaymentReceiptTitle(receipt.type);
  const isSheet = paperSize === 'A4';
  const isPaymentOut = receipt.type === 'payment_out' || receipt.type === 'purchase_credit';
  const widthClass =
    paperSize === 'A4'
      ? 'width-a4 max-w-[740px]'
      : paperSize === '80mm'
        ? 'width-80mm max-w-[340px]'
        : 'max-w-[290px]';

  const words = numberToIndianWords(receipt.amount);
  const waText = buildPaymentReceiptWhatsAppText(receipt, shop);
  const showLogo = isSheet
    ? shop.showLogoOnRegular !== false
    : shop.showLogoOnThermal !== false;
  const showUpiQr =
    !isPaymentOut &&
    Boolean(shop.upiId) &&
    receipt.newBalance !== undefined &&
    receipt.newBalance > 0.01;

  return (
    <div
      className="fixed inset-0 z-[80] bg-slate-900/60 flex items-center justify-center p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        className={`bg-white border border-slate-200 rounded-xl w-full ${
          isSheet ? 'max-w-3xl' : 'max-w-md'
        } max-h-[94vh] flex flex-col overflow-hidden shadow-2xl`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Toolbar */}
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 no-print bg-white">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-900 truncate">
              {meta.shortLabel} Receipt
            </h3>
            <p className="text-[11px] text-slate-500 font-mono-num truncate">
              #{receipt.receiptNo} · Enter: Print · Esc: Close
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div
              className="inline-flex items-center p-0.5 bg-slate-100 border border-slate-200 rounded-lg"
              role="group"
              aria-label="Receipt paper size"
            >
              {(['58mm', '80mm', 'A4'] as const).map((sz) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() => setPaperSize(sz)}
                  className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors ${
                    paperSize === sz
                      ? 'bg-[#0B2545] text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {sz}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => openWhatsAppHref(buildWhatsAppLink(receipt.partyPhone || '', waText))}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              WhatsApp
            </button>

            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded-lg"
            >
              <Printer className="w-3.5 h-3.5" />
              Print ({paperSize})
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close payment receipt"
              className="p-1.5 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Printable Document */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-slate-100 flex justify-center">
          <div
            className={`thermal-print-area ${widthClass} w-full bg-white border border-slate-300 shadow-sm text-slate-900 h-fit ${
              isSheet ? 'rounded-lg p-7 space-y-5 text-xs' : 'px-4 py-5 space-y-3 text-[11px]'
            }`}
          >
            {/* Shop Header */}
            <div
              className={`${
                isSheet
                  ? 'flex items-start justify-between gap-4 pb-4 border-b-2 border-slate-800'
                  : 'text-center pb-2.5 border-b border-dashed border-slate-700'
              }`}
            >
              <div className={isSheet ? 'flex items-start gap-3' : ''}>
                {showLogo &&
                  (shop.logoDataUrl ? (
                    <img
                      src={shop.logoDataUrl}
                      alt={shop.name}
                      className={
                        isSheet
                          ? 'h-14 w-14 rounded-lg bg-white p-1 border border-slate-200 object-contain shrink-0'
                          : 'h-14 max-w-[140px] w-auto mx-auto mb-2 object-contain'
                      }
                    />
                  ) : (
                    <div
                      className={
                        isSheet
                          ? 'h-12 w-12 rounded-lg bg-[#0B2545] text-white flex items-center justify-center font-bold text-base shrink-0'
                          : 'w-11 h-11 mx-auto mb-2 rounded-full border-2 border-slate-900 flex items-center justify-center font-bold text-sm'
                      }
                    >
                      {getShopInitials(shop.name)}
                    </div>
                  ))}
                <div>
                  <p className={`${isSheet ? 'text-lg' : 'text-xs'} font-bold uppercase tracking-wide`}>
                    {shop.name}
                  </p>
                  {shop.address && <p className="text-[10px] text-slate-600 mt-0.5">{shop.address}</p>}
                  <p className="text-[10px] text-slate-600 font-mono-num">
                    Ph: {shop.phone}
                    {shop.gstin ? ` · GSTIN: ${shop.gstin}` : ''}
                  </p>
                </div>
              </div>

              {isSheet && (
                <div className="text-right shrink-0">
                  <span
                    className={`inline-block px-3 py-1 rounded text-[11px] font-bold tracking-wider uppercase ${
                      isPaymentOut
                        ? 'bg-rose-50 text-rose-800 border border-rose-200'
                        : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                    }`}
                  >
                    {meta.heading}
                  </span>
                  <p className="font-mono-num font-bold text-slate-900 mt-2">
                    No: {receipt.receiptNo}
                  </p>
                  <p className="font-mono-num text-[11px] text-slate-600">
                    Date: {formatDateDDMMYYYY(receipt.date)}
                  </p>
                </div>
              )}
            </div>

            {!isSheet && (
              <div className="text-center pb-2 border-b border-dashed border-slate-700 space-y-0.5">
                <p className="font-bold text-[11px] tracking-wider uppercase">{meta.heading}</p>
                <p className="font-mono-num text-[10px] text-slate-700">
                  Receipt: <strong>{receipt.receiptNo}</strong> · Date:{' '}
                  {formatDateDDMMYYYY(receipt.date)}
                </p>
              </div>
            )}

            {/* Party & Mode Details */}
            <div
              className={
                isSheet
                  ? 'grid grid-cols-2 gap-4 bg-slate-50 border border-slate-200 rounded-lg p-4'
                  : 'space-y-1 pb-2 border-b border-dashed border-slate-700'
              }
            >
              <div className="space-y-0.5">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  {meta.partyLabel}
                </p>
                <p className={`${isSheet ? 'text-sm' : 'text-[11px]'} font-bold text-slate-900`}>
                  {receipt.partyName}
                </p>
                {receipt.partyPhone && (
                  <p className="text-[10px] font-mono-num text-slate-600">Ph: {receipt.partyPhone}</p>
                )}
                {receipt.partyGstin && (
                  <p className="text-[10px] font-mono-num text-slate-600">
                    GSTIN: {receipt.partyGstin}
                  </p>
                )}
              </div>

              <div className={isSheet ? 'text-right space-y-1' : 'pt-1 space-y-0.5'}>
                <p className="text-[10px] text-slate-600">
                  Mode:{' '}
                  <strong className="uppercase text-slate-900">
                    {receipt.mode}
                    {receipt.chequeNo ? ` (#${receipt.chequeNo})` : ''}
                  </strong>
                </p>
                {receipt.invoiceNumber && (
                  <p className="text-[10px] font-mono-num text-slate-700">
                    Against Bill: <strong>{receipt.invoiceNumber}</strong>
                  </p>
                )}
                {receipt.note && (
                  <p className="text-[10px] text-slate-600 break-words">Ref: {receipt.note}</p>
                )}
              </div>
            </div>

            {/* Amount Highlight Box */}
            <div
              className={`border rounded-lg ${
                isSheet ? 'p-4' : 'p-2.5'
              } ${
                isPaymentOut
                  ? 'border-rose-300 bg-rose-50/40'
                  : 'border-emerald-300 bg-emerald-50/40'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-700">{meta.amountLabel}</span>
                <span
                  className={`font-mono-num font-extrabold ${
                    isSheet ? 'text-xl' : 'text-base'
                  } text-slate-900`}
                >
                  {formatINR(receipt.amount)}
                </span>
              </div>
              <p className="text-[10px] text-slate-600 italic mt-1">{words}</p>
            </div>

            {/* Balance Summary */}
            {(receipt.previousBalance !== undefined || receipt.newBalance !== undefined) && (
              <div
                className={`space-y-1 font-mono-num ${
                  isSheet
                    ? 'border border-slate-200 rounded-lg p-3.5 text-xs'
                    : 'pt-1 pb-2 border-b border-dashed border-slate-700 text-[10px]'
                }`}
              >
                {receipt.previousBalance !== undefined && (
                  <div className="flex justify-between gap-2 text-slate-600">
                    <span className="font-sans">
                      {receipt.invoiceNumber ? 'Previous Bill Due' : 'Previous Balance'}
                    </span>
                    <span>{formatReceiptBalanceLabel(receipt.previousBalance, receipt.type)}</span>
                  </div>
                )}
                <div className="flex justify-between gap-2 font-semibold text-slate-900">
                  <span className="font-sans">{meta.amountLabel}</span>
                  <span>{formatINR(receipt.amount)}</span>
                </div>
                {receipt.newBalance !== undefined && (
                  <div className="flex justify-between gap-2 font-bold text-slate-900 pt-1 border-t border-slate-200">
                    <span className="font-sans">
                      {receipt.invoiceNumber ? 'Balance Bill Due' : 'Remaining Balance'}
                    </span>
                    <span>{formatReceiptBalanceLabel(receipt.newBalance, receipt.type)}</span>
                  </div>
                )}
              </div>
            )}

            {/* UPI QR for remaining balance on Payment-In receipts */}
            {showUpiQr && (
              <div className="flex flex-col items-center pt-1 space-y-1">
                <QrCodeCanvas
                  value={buildUpiUri(shop, receipt.newBalance || 0, receipt.receiptNo)}
                  size={isSheet ? 96 : 80}
                  alt="Balance UPI QR"
                />
                <p className="text-[9.5px] text-slate-600 font-mono-num">
                  Pay balance via UPI: {shop.upiId}
                </p>
              </div>
            )}

            {/* Signature Row */}
            <div
              className={`pt-4 flex items-end justify-between gap-4 text-[10px] text-slate-600 ${
                isSheet ? 'mt-4 border-t border-slate-200' : 'pt-2'
              }`}
            >
              <div>
                <p className="border-t border-slate-400 pt-1 min-w-[90px] text-center">
                  {isPaymentOut ? 'Receiver Sign' : 'Party Sign'}
                </p>
              </div>
              <div className="text-right">
                {shop.showSignatureOnPrint !== false && shop.signatureDataUrl && (
                  <img
                    src={shop.signatureDataUrl}
                    alt="Authorized Signatory"
                    className="h-8 ml-auto object-contain mb-1"
                  />
                )}
                <p className="border-t border-slate-400 pt-1 min-w-[90px] text-center">
                  For {shop.name}
                </p>
              </div>
            </div>

            <p className="text-center text-[9.5px] text-slate-500 pt-1">
              Computer-generated {meta.shortLabel.toLowerCase()} receipt · Thank you!
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
