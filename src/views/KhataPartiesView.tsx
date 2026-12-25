import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BellRing,
  Check,
  ChevronDown,
  Clock,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  FileText,
  Filter,
  Image as ImageIcon,
  IndianRupee,
  Loader2,
  MessageCircle,
  MessageSquare,
  MoreVertical,
  Plus,
  Printer,
  Search,
  Settings,
  Share2,
  Sparkles,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { usePosStore } from '../contexts/PosStoreContext';
import {
  CustomerSegment,
  KhataTransaction,
  Party,
  PartyKind,
  PosInvoice,
  PurchaseRecord,
  ReminderSchedule,
  ShopSettings,
} from '../types/pos';
import type { Business, Invoice } from '../types/accounting';
import {
  buildSmsLink,
  buildUpiUri,
  buildWhatsAppLink,
  computeNextReminderDate,
  downloadCsvFile,
  formatINR,
  round2,
  todayISO,
} from '../utils/posMath';
import { downloadInvoicePdf } from '../utils/pdfInvoice';
import { generatePartyStatementPdf } from '../utils/partyStatementPdf';
import {
  copyPngBlobToClipboard,
  downloadBlobFile,
  generatePaymentReminderImage,
  openWhatsAppHref,
} from '../utils/shareCardImage';
import { QrCodeCanvas } from '../components/QrCodeCanvas';
import { ThermalReceiptModal } from '../components/ThermalReceiptModal';
import { PaymentReceiptModal } from '../components/PaymentReceiptModal';
import { EditBillModal } from '../components/EditBillModal';
import {
  PaymentReceiptData,
  buildPaymentReceiptFromKhata,
} from '../utils/paymentReceipt';

const SCHEDULE_LABELS: Record<ReminderSchedule, string> = {
  none: 'Manual Only',
  weekly: 'Every 7 Days',
  biweekly: 'Every 15 Days',
  monthly: 'Every 30 Days',
};

const DEFAULT_GROUPS = [
  'VIP Regular',
  'HoReCa / Hotel',
  'Retail Walk-in',
  'Wholesale Buyer',
  'FMCG Distributor',
  'Grain Wholesaler',
];

type PartyFilterMode = 'all' | 'customer' | 'supplier' | 'collect' | 'pay';
type PartyModalTab = 'address' | 'gst' | 'opening' | 'rates';
type TxnTypeFilter = 'all' | 'sale' | 'purchase' | 'payment_in' | 'payment_out' | 'return' | 'unpaid';
type TxnDateRange = 'all' | 'today' | 'month' | 'last30';

interface PartyTxnRow {
  id: string;
  kind: 'sale' | 'purchase' | 'payment_in' | 'payment_out' | 'return';
  typeLabel: string;
  number: string;
  date: string;
  total: number;
  balance: number;
  runningBalance?: number;
  statusColor: 'green' | 'amber' | 'rose';
  invoice?: PosInvoice;
  purchase?: PurchaseRecord;
  khataTxn?: KhataTransaction;
  sortKey: string;
}

function formatShortDate(iso: string): string {
  if (!iso) return '—';
  const clean = iso.slice(0, 10);
  const parts = clean.split('-');
  if (parts.length !== 3) return clean;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function formatAmountPlain(val: number): string {
  return new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(val || 0));
}

function buildPdfInvoiceAdapter(inv: PosInvoice, shop: ShopSettings): { invoice: Invoice; business: Business } {
  const paidAmt = round2(
    (inv.splitPayment.cash || 0) +
      (inv.splitPayment.upi || 0) +
      (inv.splitPayment.card || 0) +
      (inv.splitPayment.bank || 0) +
      (inv.splitPayment.cheque || 0),
  );
  const due = round2(Math.max(0, inv.splitPayment.udhar || 0));
  const status: Invoice['status'] =
    due <= 0.01 ? 'paid' : paidAmt > 0.01 ? 'partial' : 'unpaid';
  const primaryMode: Invoice['paymentMode'] =
    inv.splitPayment.upi > 0
      ? 'upi'
      : inv.splitPayment.bank
        ? 'bank'
        : inv.splitPayment.card > 0
          ? 'card'
          : inv.splitPayment.udhar > 0 && paidAmt === 0
            ? 'credit'
            : 'cash';

  const business: Business = {
    id: 'pos_biz',
    ownerId: 'owner',
    name: shop.name,
    gstin: shop.gstin,
    stateCode: shop.stateCode || '27',
    stateName: shop.stateName || 'Maharashtra',
    address: shop.address,
    phone: shop.phone,
    invoicePrefix: shop.invoicePrefix || 'INV',
    nextInvoiceNo: shop.nextInvoiceNo || 1,
    upiId: shop.upiId,
  };

  const invoice: Invoice = {
    id: inv.id,
    ownerId: 'owner',
    businessId: 'pos_biz',
    docType: inv.docType === 'estimate' || inv.docType === 'proforma' ? 'estimate' : 'sale',
    invoiceNumber: inv.invoiceNumber,
    invoiceDate: inv.invoiceDate,
    dueDate: inv.validUntil,
    partyId: inv.partyId,
    partyName: inv.partyName,
    partyPhone: inv.partyPhone,
    partyGstin: inv.partyGstin,
    placeOfSupplyStateCode: inv.gstSupplyType === 'inter' ? '29' : shop.stateCode || '27',
    isInterState: inv.gstSupplyType === 'inter',
    lineItems: inv.lineItems.map((l) => ({
      itemId: l.itemId,
      name: l.name,
      hsnCode: l.hsnCode || '',
      qty: l.qty,
      unit: l.unit,
      rate: l.rate,
      discountPct: 0,
      gstRate: l.gstRate,
      taxableAmount: l.taxableAmount,
      cgst: l.cgst,
      sgst: l.sgst,
      igst: l.igst,
      total: l.lineTotal,
    })),
    subtotal: inv.subtotal,
    discountTotal: inv.billDiscountAmount || 0,
    cgstTotal: inv.cgstTotal,
    sgstTotal: inv.sgstTotal,
    igstTotal: inv.igstTotal,
    taxTotal: inv.taxTotal,
    roundOff: inv.roundOff || 0,
    grandTotal: inv.grandTotal,
    paidAmount: paidAmt,
    balanceDue: due,
    status,
    paymentMode: primaryMode,
    notes: inv.termsAndConditions,
  };
  return { invoice, business };
}

export interface KhataPartiesViewProps {
  onAddSale?: () => void;
  onAddPurchase?: () => void;
}

export function KhataPartiesView({ onAddSale, onAddPurchase }: KhataPartiesViewProps = {}) {
  const {
    dbState,
    activeStaff,
    saveParty,
    deleteParty,
    markPartyReminded,
    recordKhataPayment,
    updateKhataPayment,
    updatePurchaseEntry,
    createReturnInvoice,
    deleteSaleInvoice,
  } = usePosStore();
  const { parties, invoices, purchases, khataTxns, items, shop } = dbState;

  const [viewTab, setViewTab] = useState<'name' | 'reminders'>('name');
  const [partyFilterMode, setPartyFilterMode] = useState<PartyFilterMode>('all');
  const [groupFilter, setGroupFilter] = useState<string>('all');
  const [partyFilterOpen, setPartyFilterOpen] = useState(false);
  const [partySortAsc, setPartySortAsc] = useState(true);
  const [partySearchOpen, setPartySearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [addMenuOpen, setAddMenuOpen] = useState(false);

  const [selectedPartyId, setSelectedPartyId] = useState<string>(() => parties[0]?.id || '');
  const [openPartyMenuId, setOpenPartyMenuId] = useState<string | null>(null);
  const [confirmDeletePartyId, setConfirmDeletePartyId] = useState<string | null>(null);

  // Right-pane Transactions controls
  const [txnSearch, setTxnSearch] = useState('');
  const [txnTypeFilter, setTxnTypeFilter] = useState<TxnTypeFilter>('all');
  const [txnDateRange, setTxnDateRange] = useState<TxnDateRange>('all');
  const [txnTypeFilterOpen, setTxnTypeFilterOpen] = useState(false);
  const [txnSortDesc, setTxnSortDesc] = useState(true);
  const [selectedTxnId, setSelectedTxnId] = useState<string | null>(null);
  const [openTxnMenuId, setOpenTxnMenuId] = useState<string | null>(null);
  const [txnMenuPos, setTxnMenuPos] = useState<{ top: number; right: number } | null>(null);
  const [partyTxnMenuOpen, setPartyTxnMenuOpen] = useState(false);
  const [tableTxnMenuOpen, setTableTxnMenuOpen] = useState(false);
  const [confirmDeleteInvId, setConfirmDeleteInvId] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState('');

  // Add / Edit Party modal (tabbed: Address | GST | Opening Balance | Custom Rates)
  const [partyModalOpen, setPartyModalOpen] = useState(false);
  const [partyModalTab, setPartyModalTab] = useState<PartyModalTab>('address');
  const [editingParty, setEditingParty] = useState<Party | null>(null);
  const [partyKind, setPartyKind] = useState<PartyKind>('customer');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [segment, setSegment] = useState<CustomerSegment>('udhar');
  const [groupName, setGroupName] = useState('');
  const [gstin, setGstin] = useState('');
  const [stateCode, setStateCode] = useState('27');
  const [address, setAddress] = useState('');
  const [openingBal, setOpeningBal] = useState('0');
  const [openingType, setOpeningType] = useState<'receivable' | 'payable'>('receivable');
  const [creditLimit, setCreditLimit] = useState('5000');
  const [loyaltyPts, setLoyaltyPts] = useState('0');
  const [reminderSched, setReminderSched] = useState<ReminderSchedule>('none');
  const [customPrices, setCustomPrices] = useState<Record<string, number>>({});
  const [pricePickerItemId, setPricePickerItemId] = useState('');
  const [pricePickerRate, setPricePickerRate] = useState('');
  const saveAndNewRef = useRef(false);

  // Record / Edit Payment modal
  const [payParty, setPayParty] = useState<Party | null>(null);
  const [editingKhataTxn, setEditingKhataTxn] = useState<KhataTransaction | null>(null);
  const [payType, setPayType] = useState<
    'payment_in' | 'payment_out' | 'udhar_bill' | 'purchase_credit'
  >('payment_in');
  const [payAmt, setPayAmt] = useState('');
  const [payMode, setPayMode] = useState<'cash' | 'upi' | 'bank' | 'card' | 'cheque'>('upi');
  const [payChequeNo, setPayChequeNo] = useState('');
  const [payDate, setPayDate] = useState(() => todayISO());
  const [payNote, setPayNote] = useState('');
  const [paymentReceipt, setPaymentReceipt] = useState<PaymentReceiptData | null>(null);
  const printPaymentAfterSaveRef = useRef(false);

  // WhatsApp / SMS + PDF / Image Reminder modal
  const [waParty, setWaParty] = useState<Party | null>(null);
  const [waMsg, setWaMsg] = useState('');
  const [waLoading, setWaLoading] = useState(false);
  const [pdfGenerating, setPdfGenerating] = useState(false);
  const [imgGenerating, setImgGenerating] = useState(false);
  const [reminderPreviewUrl, setReminderPreviewUrl] = useState<string>('');
  const [pdfNotice, setPdfNotice] = useState('');
  const [copied, setCopied] = useState(false);
  const [imgCopied, setImgCopied] = useState(false);

  // Invoice Preview / Edit modals
  const [previewInvoice, setPreviewInvoice] = useState<PosInvoice | null>(null);
  const [editingInvoice, setEditingInvoice] = useState<PosInvoice | null>(null);
  const [viewingTxn, setViewingTxn] = useState<PartyTxnRow | null>(null);
  const [editingPurchase, setEditingPurchase] = useState<PurchaseRecord | null>(null);
  const [purEditNumber, setPurEditNumber] = useState('');
  const [purEditDate, setPurEditDate] = useState(() => todayISO());
  const [purEditPaid, setPurEditPaid] = useState('0');
  const [purEditTransport, setPurEditTransport] = useState('');
  const [purEditNotes, setPurEditNotes] = useState('');

  const today = todayISO();

  const notify = (msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg((prev) => (prev === msg ? '' : prev)), 2600);
  };

  // Close popovers on outside click
  useEffect(() => {
    const onDocClick = () => {
      setOpenPartyMenuId(null);
      setOpenTxnMenuId(null);
      setTxnMenuPos(null);
      setAddMenuOpen(false);
      setPartyFilterOpen(false);
      setTxnTypeFilterOpen(false);
      setPartyTxnMenuOpen(false);
      setTableTxnMenuOpen(false);
    };
    const onScrollOrResize = () => {
      setOpenTxnMenuId(null);
      setTxnMenuPos(null);
    };
    window.addEventListener('click', onDocClick);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      window.removeEventListener('click', onDocClick);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, []);

  const distinctGroups = useMemo(() => {
    const set = new Set<string>();
    for (const p of parties) {
      if (p.groupName?.trim()) set.add(p.groupName.trim());
    }
    return Array.from(set).sort();
  }, [parties]);

  const filteredParties = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = parties.filter((p) => {
      if (partyFilterMode === 'customer' && p.kind !== 'customer') return false;
      if (partyFilterMode === 'supplier' && p.kind !== 'supplier') return false;
      if (partyFilterMode === 'collect' && p.currentBalance <= 0.01) return false;
      if (partyFilterMode === 'pay' && p.currentBalance >= -0.01) return false;
      if (groupFilter !== 'all' && (p.groupName || '') !== groupFilter) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.phone || '').includes(q) ||
        (p.email || '').toLowerCase().includes(q) ||
        (p.gstin || '').toLowerCase().includes(q) ||
        (p.groupName || '').toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      const cmp = a.name.localeCompare(b.name, 'en-IN', { sensitivity: 'base' });
      return partySortAsc ? cmp : -cmp;
    });
  }, [parties, partyFilterMode, groupFilter, search, partySortAsc]);

  // Keep selectedParty valid
  const selectedParty = useMemo(() => {
    const direct = parties.find((p) => p.id === selectedPartyId);
    if (direct && filteredParties.some((p) => p.id === direct.id)) return direct;
    return filteredParties[0] || direct || null;
  }, [parties, filteredParties, selectedPartyId]);

  useEffect(() => {
    if (selectedParty && selectedParty.id !== selectedPartyId) {
      setSelectedPartyId(selectedParty.id);
    }
  }, [selectedParty, selectedPartyId]);

  // Transactions for the selected party (Sales, Purchases, Payment In, Payment Out, Returns, Credit Ledger)
  const partyTxnRows = useMemo<PartyTxnRow[]>(() => {
    if (!selectedParty) return [];
    const normText = (s?: string) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const normPhone10 = (s?: string) => {
      const digits = (s || '').replace(/\D/g, '');
      return digits.length >= 10 ? digits.slice(-10) : '';
    };
    const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hasDocToken = (text: string, docNo: string) => {
      const clean = docNo.trim().toLowerCase();
      if (!clean) return false;
      const re = new RegExp(`(^|[^a-z0-9])${escapeRegExp(clean)}([^a-z0-9]|$)`, 'i');
      return re.test(text);
    };

    const nameKey = normText(selectedParty.name);
    const phoneKey = normPhone10(selectedParty.phone);
    const gstinKey = (selectedParty.gstin || '').trim().toUpperCase();
    const isWalkInParty =
      selectedParty.id === 'pty_walkin' || nameKey === 'cash sale' || nameKey === 'walk-in customer';

    const rows: PartyTxnRow[] = [];
    const seenInvIds = new Set<string>();
    const seenPurIds = new Set<string>();
    const seenDocNumbers = new Set<string>();

    const pushInvoiceRow = (inv: PosInvoice) => {
      if (seenInvIds.has(inv.id)) return;
      seenInvIds.add(inv.id);
      const isRet = Boolean(inv.isReturn);
      const due = isRet ? 0 : round2(Math.max(0, inv.splitPayment?.udhar || 0));
      if (inv.invoiceNumber) seenDocNumbers.add(inv.invoiceNumber.trim().toLowerCase());
      rows.push({
        id: `inv_${inv.id}`,
        kind: isRet ? 'return' : 'sale',
        typeLabel: isRet ? 'Credit Note' : 'Sale',
        number: inv.invoiceNumber,
        date: inv.invoiceDate,
        total: Math.abs(inv.grandTotal),
        balance: due,
        statusColor: due > 0.01 ? 'amber' : 'green',
        invoice: inv,
        sortKey: `${inv.invoiceDate}_${inv.createdAt || ''}`,
      });
    };

    const pushPurchaseRow = (pur: PurchaseRecord) => {
      if (seenPurIds.has(pur.id)) return;
      seenPurIds.add(pur.id);
      const isRet = pur.docType === 'debit_note';
      const due = isRet ? 0 : round2(Math.max(0, pur.grandTotal - (pur.paidAmount || 0)));
      if (pur.invoiceNumber) seenDocNumbers.add(pur.invoiceNumber.trim().toLowerCase());
      rows.push({
        id: `pur_${pur.id}`,
        kind: isRet ? 'return' : 'purchase',
        typeLabel: isRet
          ? 'Debit Note'
          : pur.docType === 'purchase_order'
            ? 'Purchase Order'
            : 'Purchase',
        number: pur.invoiceNumber || '—',
        date: pur.invoiceDate,
        total: Math.abs(pur.grandTotal),
        balance: due,
        statusColor: due > 0.01 ? 'amber' : 'green',
        purchase: pur,
        sortKey: `${pur.invoiceDate}_${pur.createdAt || ''}`,
      });
    };

    for (const inv of invoices) {
      const invNameKey = normText(inv.partyName);
      const invPhoneKey = normPhone10(inv.partyPhone);
      const invGstinKey = (inv.partyGstin || '').trim().toUpperCase();
      const matchesById = inv.partyId === selectedParty.id;
      const matchesByName = Boolean(nameKey && invNameKey === nameKey);
      const matchesByPhone = Boolean(!isWalkInParty && phoneKey && invPhoneKey === phoneKey);
      const matchesByGstin = Boolean(!isWalkInParty && gstinKey && invGstinKey === gstinKey);
      if (matchesById || matchesByName || matchesByPhone || matchesByGstin) {
        pushInvoiceRow(inv);
      }
    }

    for (const pur of purchases) {
      const purNameKey = normText(pur.supplierName);
      const purGstinKey = (pur.supplierGstin || '').trim().toUpperCase();
      const matchesById = pur.supplierId === selectedParty.id;
      const matchesByName = Boolean(nameKey && purNameKey === nameKey);
      const matchesByGstin = Boolean(gstinKey && purGstinKey === gstinKey);
      if (matchesById || matchesByName || matchesByGstin) {
        pushPurchaseRow(pur);
      }
    }

    for (const tx of khataTxns) {
      const txNameKey = normText(tx.partyName);
      const matchesParty =
        tx.partyId === selectedParty.id || Boolean(nameKey && txNameKey === nameKey);
      if (!matchesParty) continue;

      if (tx.type === 'payment_in' || tx.type === 'payment_out') {
        rows.push({
          id: `kht_${tx.id}`,
          kind: tx.type,
          typeLabel: tx.type === 'payment_in' ? 'Payment In' : 'Payment Out',
          number: tx.note || tx.mode.toUpperCase(),
          date: tx.date,
          total: Math.abs(tx.amount),
          balance: 0,
          statusColor: tx.type === 'payment_in' ? 'green' : 'rose',
          khataTxn: tx,
          sortKey: `${tx.date}_${tx.id}`,
        });
      } else if (tx.type === 'udhar_bill' || tx.type === 'purchase_credit') {
        const noteText = tx.note || '';
        // If this khata entry references an actual bill that wasn't matched yet, show that real bill row!
        if (tx.type === 'udhar_bill') {
          const linkedInv = invoices.find(
            (inv) => inv.invoiceNumber && hasDocToken(noteText, inv.invoiceNumber),
          );
          if (linkedInv) {
            pushInvoiceRow(linkedInv);
            continue;
          }
        } else {
          const linkedPur = purchases.find(
            (pur) => pur.invoiceNumber && hasDocToken(noteText, pur.invoiceNumber),
          );
          if (linkedPur) {
            pushPurchaseRow(linkedPur);
            continue;
          }
        }
        const alreadyLinked = Array.from(seenDocNumbers).some((docNo) =>
          hasDocToken(noteText, docNo),
        );
        if (alreadyLinked) continue;
        rows.push({
          id: `kht_${tx.id}`,
          kind: tx.type === 'udhar_bill' ? 'sale' : 'purchase',
          typeLabel: tx.type === 'udhar_bill' ? 'Credit Sale' : 'Credit Purchase',
          number: tx.note || 'LEDGER',
          date: tx.date,
          total: Math.abs(tx.amount),
          balance: Math.abs(tx.amount),
          statusColor: 'amber',
          khataTxn: tx,
          sortKey: `${tx.date}_${tx.id}`,
        });
      }
    }

    // Compute chronological running balance starting from the party's opening balance
    const chronological = [...rows].sort((a, b) => a.sortKey.localeCompare(b.sortKey));
    let running = round2(selectedParty.openingBalance ?? 0);
    for (const r of chronological) {
      if (r.kind === 'sale') {
        running = round2(running + r.balance);
      } else if (r.kind === 'purchase') {
        running = round2(running - r.balance);
      } else if (r.kind === 'payment_in') {
        running = round2(running - r.total);
      } else if (r.kind === 'payment_out') {
        running = round2(running + r.total);
      } else if (r.kind === 'return') {
        if (r.typeLabel === 'Credit Note') {
          running = round2(running - Math.max(0, r.invoice?.splitPayment?.udhar || 0));
        } else if (r.purchase) {
          running = round2(running - 0 + Math.max(0, r.purchase.grandTotal - (r.purchase.paidAmount || 0)));
        }
      }
      r.runningBalance = running;
    }

    const nowDate = new Date();
    const monthStartIso = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}-01`;
    const last30Date = new Date(nowDate);
    last30Date.setDate(nowDate.getDate() - 29);
    const last30Iso = `${last30Date.getFullYear()}-${String(last30Date.getMonth() + 1).padStart(2, '0')}-${String(last30Date.getDate()).padStart(2, '0')}`;

    const q = txnSearch.trim().toLowerCase();
    const filtered = chronological.filter((r) => {
      if (txnTypeFilter === 'unpaid') {
        if (r.balance <= 0.01) return false;
      } else if (txnTypeFilter !== 'all' && r.kind !== txnTypeFilter) {
        return false;
      }
      if (txnDateRange === 'today' && r.date.slice(0, 10) !== today) return false;
      if (txnDateRange === 'month' && r.date.slice(0, 10) < monthStartIso) return false;
      if (txnDateRange === 'last30' && r.date.slice(0, 10) < last30Iso) return false;
      if (!q) return true;
      return (
        r.typeLabel.toLowerCase().includes(q) ||
        r.number.toLowerCase().includes(q) ||
        r.date.includes(q) ||
        formatShortDate(r.date).includes(q)
      );
    });

    return filtered.sort((a, b) => {
      const cmp = a.sortKey.localeCompare(b.sortKey);
      return txnSortDesc ? -cmp : cmp;
    });
  }, [selectedParty, invoices, purchases, khataTxns, txnSearch, txnTypeFilter, txnDateRange, txnSortDesc, today]);

  const partyTxnSummary = useMemo(() => {
    let billed = 0;
    let settled = 0;
    let unpaidSum = 0;
    for (const r of partyTxnRows) {
      if (r.kind === 'sale' || r.kind === 'purchase') {
        billed = round2(billed + r.total);
        unpaidSum = round2(unpaidSum + r.balance);
      } else if (r.kind === 'payment_in' || r.kind === 'payment_out') {
        settled = round2(settled + r.total);
      }
    }
    return { billed, settled, unpaidSum };
  }, [partyTxnRows]);

  const scheduledDueParties = useMemo(() => {
    return parties
      .filter((p) => p.kind === 'customer' && p.currentBalance > 0)
      .sort((a, b) => {
        const aDue = a.nextReminderDate && a.nextReminderDate <= today ? 0 : 1;
        const bDue = b.nextReminderDate && b.nextReminderDate <= today ? 0 : 1;
        if (aDue !== bDue) return aDue - bDue;
        return b.currentBalance - a.currentBalance;
      });
  }, [parties, today]);

  const overdueReminderCount = useMemo(
    () => scheduledDueParties.filter((p) => p.nextReminderDate && p.nextReminderDate <= today).length,
    [scheduledDueParties, today],
  );

  const totalToCollect = useMemo(
    () => parties.filter((p) => p.currentBalance > 0).reduce((s, p) => s + p.currentBalance, 0),
    [parties],
  );

  function resetPartyForm(kind: PartyKind) {
    setEditingParty(null);
    setPartyKind(kind);
    setPartyModalTab('address');
    setName('');
    setPhone('');
    setEmail('');
    setSegment(kind === 'supplier' ? 'wholesale' : 'udhar');
    setGroupName('');
    setGstin('');
    setStateCode(shop.stateCode || '27');
    setAddress('');
    setOpeningBal('0');
    setOpeningType(kind === 'supplier' ? 'payable' : 'receivable');
    setCreditLimit(kind === 'supplier' ? '50000' : '5000');
    setLoyaltyPts('0');
    setReminderSched('none');
    setCustomPrices({});
    setPricePickerItemId(items[0]?.id || '');
    setPricePickerRate('');
  }

  function openNewPartyModal(kind: PartyKind = 'customer') {
    resetPartyForm(kind);
    setPartyModalOpen(true);
    setAddMenuOpen(false);
  }

  function openEditPartyModal(p: Party, initialTab: PartyModalTab = 'address') {
    setEditingParty(p);
    setPartyKind(p.kind);
    setPartyModalTab(initialTab);
    setName(p.name);
    setPhone(p.phone || '');
    setEmail(p.email || '');
    setSegment(p.segment);
    setGroupName(p.groupName || '');
    setGstin(p.gstin || '');
    setStateCode(p.stateCode || '27');
    setAddress(p.address || '');
    const ob = p.openingBalance ?? 0;
    setOpeningBal(String(Math.abs(ob)));
    setOpeningType(ob < 0 || (ob === 0 && p.kind === 'supplier') ? 'payable' : 'receivable');
    setCreditLimit(String(p.creditLimit || 0));
    setLoyaltyPts(String(p.loyaltyPoints ?? 0));
    setReminderSched(p.reminderSchedule || 'none');
    setCustomPrices({ ...(p.customPrices || {}) });
    setPricePickerItemId(items[0]?.id || '');
    setPricePickerRate('');
    setPartyModalOpen(true);
  }

  function addCustomPriceRow() {
    if (!pricePickerItemId) return;
    const rate = round2(Number(pricePickerRate) || 0);
    if (rate <= 0) return;
    setCustomPrices((prev) => ({ ...prev, [pricePickerItemId]: rate }));
    setPricePickerRate('');
  }

  function handleSaveParty(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    const rawOpening = round2(Math.max(0, Number(openingBal) || 0));
    const signedOpening = openingType === 'payable' ? -rawOpening : rawOpening;
    const prevOpening = editingParty?.openingBalance ?? 0;
    const nextCurrentBalance = editingParty
      ? round2(editingParty.currentBalance + (signedOpening - prevOpening))
      : signedOpening;

    const savedId = saveParty(
      {
        kind: partyKind,
        segment: partyKind === 'supplier' ? 'wholesale' : segment,
        groupName: groupName.trim() || undefined,
        name: name.trim(),
        phone: phone.trim(),
        email: email.trim() || undefined,
        gstin: gstin.trim().toUpperCase() || undefined,
        stateCode: stateCode.trim() || '27',
        address: address.trim() || undefined,
        openingBalance: signedOpening,
        creditLimit: round2(Math.max(0, Number(creditLimit) || 0)),
        currentBalance: nextCurrentBalance,
        customPrices: Object.keys(customPrices).length > 0 ? customPrices : undefined,
        loyaltyPoints:
          partyKind === 'customer' ? Math.max(0, Math.floor(Number(loyaltyPts) || 0)) : undefined,
        reminderSchedule: partyKind === 'customer' ? reminderSched : undefined,
        nextReminderDate:
          partyKind === 'customer'
            ? editingParty?.reminderSchedule === reminderSched && editingParty?.nextReminderDate
              ? editingParty.nextReminderDate
              : computeNextReminderDate(reminderSched, today)
            : undefined,
        lastRemindedAt: editingParty?.lastRemindedAt,
      },
      editingParty?.id,
    );

    setSelectedPartyId(savedId);
    notify(editingParty ? `Updated "${name.trim()}"` : `Added "${name.trim()}"`);

    if (saveAndNewRef.current) {
      saveAndNewRef.current = false;
      resetPartyForm(partyKind);
    } else {
      setPartyModalOpen(false);
      setEditingParty(null);
    }
  }

  function openNewPaymentModal(p: Party, prefillAmt?: number, forcedType?: 'payment_in' | 'payment_out') {
    setEditingKhataTxn(null);
    setPayParty(p);
    setPayType(forcedType || (p.kind === 'supplier' ? 'payment_out' : 'payment_in'));
    const amt = prefillAmt !== undefined ? prefillAmt : Math.abs(p.currentBalance);
    setPayAmt(amt > 0 ? String(round2(amt)) : '');
    setPayMode('upi');
    setPayChequeNo('');
    setPayDate(todayISO());
    setPayNote('');
  }

  function openEditKhataModal(tx: KhataTransaction) {
    const foundParty = parties.find((p) => p.id === tx.partyId);
    const targetParty: Party = foundParty || {
      id: tx.partyId,
      name: tx.partyName,
      kind: tx.type === 'payment_out' || tx.type === 'purchase_credit' ? 'supplier' : 'customer',
      segment: 'retail',
      phone: '',
      stateCode: shop.stateCode || '27',
      creditLimit: 0,
      currentBalance: 0,
    };
    setEditingKhataTxn(tx);
    setPayParty(targetParty);
    setPayType(tx.type);
    setPayAmt(String(tx.amount));
    setPayMode(tx.mode === 'credit' ? 'cash' : tx.mode);
    setPayChequeNo(tx.chequeNo || '');
    setPayDate(tx.date || todayISO());
    setPayNote(tx.note || '');
  }

  function closePayModal() {
    setPayParty(null);
    setEditingKhataTxn(null);
    setPayAmt('');
    setPayChequeNo('');
    setPayNote('');
    setPayDate(todayISO());
  }

  function openEditPurchaseModal(pur: PurchaseRecord) {
    setEditingPurchase(pur);
    setPurEditNumber(pur.invoiceNumber || '');
    setPurEditDate(pur.invoiceDate || todayISO());
    setPurEditPaid(String(pur.paidAmount || 0));
    setPurEditTransport(pur.transportRef || '');
    setPurEditNotes(pur.notes || '');
  }

  function handleSavePurchaseEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingPurchase) return;
    const paid = Math.max(0, Number(purEditPaid) || 0);
    const updated = updatePurchaseEntry({
      purchaseId: editingPurchase.id,
      invoiceNumber: purEditNumber,
      invoiceDate: purEditDate || todayISO(),
      paidAmount: paid,
      transportRef: purEditTransport,
      notes: purEditNotes,
    });
    if (updated) {
      notify(`Updated ${updated.invoiceNumber}`);
      if (viewingTxn?.purchase?.id === updated.id) {
        setViewingTxn({
          ...viewingTxn,
          number: updated.invoiceNumber || '—',
          date: updated.invoiceDate,
          balance:
            updated.docType === 'debit_note'
              ? 0
              : round2(Math.max(0, updated.grandTotal - (updated.paidAmount || 0))),
          purchase: updated,
        });
      }
    }
    setEditingPurchase(null);
  }

  function openEditForTxnRow(row: PartyTxnRow) {
    if (row.invoice) {
      if (row.invoice.isReturn) {
        notify('Credit notes cannot be edited directly. Delete & recreate if changes are needed.');
        return;
      }
      setEditingInvoice(row.invoice);
    } else if (row.khataTxn) {
      openEditKhataModal(row.khataTxn);
    } else if (row.purchase) {
      openEditPurchaseModal(row.purchase);
    }
  }

  function handleSaveKhataPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!payParty) return;
    const amt = Number(payAmt) || 0;
    if (amt <= 0) return;
    const resolvedNote =
      payNote.trim() ||
      (payMode === 'cheque' && payChequeNo.trim()
        ? `Cheque #${payChequeNo.trim()} settlement`
        : payType === 'payment_out'
          ? 'Payment Out settlement'
          : payType === 'udhar_bill'
            ? 'Credit Sale entry'
            : payType === 'purchase_credit'
              ? 'Credit Purchase entry'
              : 'Payment In settlement');
    const shouldPrint = printPaymentAfterSaveRef.current;
    printPaymentAfterSaveRef.current = false;

    if (editingKhataTxn) {
      updateKhataPayment({
        txnId: editingKhataTxn.id,
        type: payType,
        amount: amt,
        mode: payMode,
        chequeNo: payMode === 'cheque' ? payChequeNo : undefined,
        date: payDate || todayISO(),
        note: resolvedNote,
      });
      const label =
        payType === 'payment_out'
          ? 'Payment Out'
          : payType === 'udhar_bill'
            ? 'Credit Sale'
            : payType === 'purchase_credit'
              ? 'Credit Purchase'
              : 'Payment In';
      notify(`Updated ${label} ${formatINR(amt)}`);
      if (shouldPrint) {
        const deltaFor = (t: KhataTransaction['type'], v: number) =>
          t === 'payment_in' || t === 'purchase_credit' ? -v : v;
        const nextBal = round2(
          payParty.currentBalance +
            deltaFor(payType, amt) -
            deltaFor(editingKhataTxn.type, editingKhataTxn.amount),
        );
        const updatedTxn: KhataTransaction = {
          ...editingKhataTxn,
          type: payType,
          amount: round2(amt),
          mode: payType === 'udhar_bill' || payType === 'purchase_credit' ? 'credit' : payMode,
          chequeNo: payMode === 'cheque' && payChequeNo.trim() ? payChequeNo.trim() : undefined,
          date: payDate || todayISO(),
          note: resolvedNote,
        };
        setPaymentReceipt(
          buildPaymentReceiptFromKhata(updatedTxn, payParty, { newBalance: nextBal }),
        );
      }
    } else {
      const recordType: 'payment_in' | 'payment_out' =
        payType === 'payment_out' || payType === 'purchase_credit' ? 'payment_out' : 'payment_in';
      const created = recordKhataPayment({
        partyId: payParty.id,
        type: recordType,
        amount: amt,
        mode: payMode,
        chequeNo: payMode === 'cheque' ? payChequeNo : undefined,
        date: payDate || todayISO(),
        note: resolvedNote,
      });
      notify(`Recorded ${payType === 'payment_out' ? 'Payment Out' : 'Payment In'} ${formatINR(amt)}`);
      if (shouldPrint && created) {
        const prevBal = round2(payParty.currentBalance);
        const nextBal = round2(
          recordType === 'payment_in' ? prevBal - amt : prevBal + amt,
        );
        setPaymentReceipt(
          buildPaymentReceiptFromKhata(created, payParty, {
            previousBalance: prevBal,
            newBalance: nextBal,
          }),
        );
      }
    }
    closePayModal();
  }

  function buildReminderText(party: Party): string {
    return `Namaste ${party.name},\nGentle reminder from ${shop.name}: Your current Udhar khata balance is ${formatINR(party.currentBalance)}.\nPlease settle at your earliest convenience via UPI: ${shop.upiId}.\nThank you!`;
  }

  function openReminderModal(party: Party) {
    setWaParty(party);
    setCopied(false);
    setImgCopied(false);
    setPdfNotice('');
    setReminderPreviewUrl('');
    const initialMsg = buildReminderText(party);
    setWaMsg(initialMsg);
    void refreshReminderPreview(party, initialMsg);
  }

  async function refreshReminderPreview(party: Party, msgText: string) {
    try {
      const rendered = await generatePaymentReminderImage({
        party,
        shop,
        message: msgText,
        invoices,
      });
      setReminderPreviewUrl(rendered.dataUrl);
    } catch {
      setReminderPreviewUrl('');
    }
  }

  function handleQuickDraftReminder() {
    if (!waParty) return;
    setWaLoading(true);
    try {
      const bal = formatINR(waParty.currentBalance);
      const dueInvs = invoices
        .filter((i) => i.partyId === waParty.id && (i.splitPayment?.udhar || 0) > 0)
        .slice(0, 3)
        .map((i) => i.invoiceNumber)
        .join(', ');
      const draft = dueInvs
        ? `Namaste ${waParty.name}, pending khata balance at ${shop.name} is ${bal} (Bills: ${dueInvs}). Kindly pay via UPI: ${shop.upiId || 'at store'}. Thank you!`
        : buildReminderText(waParty);
      setWaMsg(draft);
      void refreshReminderPreview(waParty, draft);
    } finally {
      setWaLoading(false);
    }
  }

  async function handleDownloadPartyPdf(party: Party) {
    setPdfGenerating(true);
    setPdfNotice('');
    try {
      const { doc, filename } = await generatePartyStatementPdf({
        party,
        shop,
        invoices,
        purchases,
        khataTxns,
      });
      doc.save(filename);
      notify(`Saved ${filename}`);
    } finally {
      setPdfGenerating(false);
    }
  }

  async function handleAttachPdfAndSend(channel: 'whatsapp' | 'sms' | 'share') {
    if (!waParty) return;
    setPdfGenerating(true);
    setPdfNotice('');
    try {
      const { doc, filename, file } = await generatePartyStatementPdf({
        party: waParty,
        shop,
        invoices,
        purchases,
        khataTxns,
      });
      if (
        channel === 'share' &&
        typeof navigator !== 'undefined' &&
        typeof navigator.share === 'function' &&
        navigator.canShare?.({ files: [file] })
      ) {
        await navigator.share({
          title: `${waParty.name} — Statement`,
          text: waMsg,
          files: [file],
        });
        markPartyReminded(waParty.id);
        setPdfNotice(`Shared ${filename}.`);
        return;
      }
      doc.save(filename);
      markPartyReminded(waParty.id);
      setPdfNotice(`Downloaded ${filename} for attachment.`);
      const href =
        channel === 'sms'
          ? buildSmsLink(waParty.phone, waMsg)
          : buildWhatsAppLink(waParty.phone, waMsg);
      const a = document.createElement('a');
      a.href = href;
      if (channel !== 'sms') {
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
      }
      a.click();
    } finally {
      setPdfGenerating(false);
    }
  }

  async function handleReminderImageAction(mode: 'download' | 'copy' | 'share' | 'whatsapp') {
    if (!waParty) return;
    setImgGenerating(true);
    setPdfNotice('');
    try {
      const rendered = await generatePaymentReminderImage({
        party: waParty,
        shop,
        message: waMsg,
        invoices,
      });
      setReminderPreviewUrl(rendered.dataUrl);
      if (mode === 'download') {
        downloadBlobFile(rendered.blob, rendered.filename);
        setPdfNotice(`Saved ${rendered.filename}`);
        return;
      }
      if (mode === 'copy') {
        const ok = await copyPngBlobToClipboard(rendered.blob);
        if (ok) {
          setImgCopied(true);
          setTimeout(() => setImgCopied(false), 2000);
          setPdfNotice('Image copied! Paste directly into WhatsApp.');
        } else {
          downloadBlobFile(rendered.blob, rendered.filename);
          setPdfNotice(`Saved ${rendered.filename}.`);
        }
        return;
      }
      if (
        (mode === 'share' || mode === 'whatsapp') &&
        typeof navigator !== 'undefined' &&
        typeof navigator.share === 'function' &&
        navigator.canShare?.({ files: [rendered.file] })
      ) {
        try {
          await navigator.share({
            title: `${waParty.name} — Payment Reminder`,
            text: waMsg,
            files: [rendered.file],
          });
          markPartyReminded(waParty.id);
          setPdfNotice(`Shared ${rendered.filename}.`);
          return;
        } catch {
          // fall through
        }
      }
      const copiedOk = await copyPngBlobToClipboard(rendered.blob);
      downloadBlobFile(rendered.blob, rendered.filename);
      markPartyReminded(waParty.id);
      setPdfNotice(
        copiedOk
          ? `Downloaded & copied ${rendered.filename} — paste in WhatsApp.`
          : `Downloaded ${rendered.filename} — attach in WhatsApp.`,
      );
      openWhatsAppHref(buildWhatsAppLink(waParty.phone, waMsg));
    } finally {
      setImgGenerating(false);
    }
  }

  function handleExportPartyCsv(party: Party) {
    const pInvs = invoices.filter((i) => i.partyId === party.id);
    downloadCsvFile(
      `${party.name.replace(/\s+/g, '_')}_transactions.csv`,
      ['Type', 'Number', 'Date', 'Total', 'Balance'],
      partyTxnRows.map((r) => [r.typeLabel, r.number, formatShortDate(r.date), r.total, r.balance]),
    );
    notify(`Exported ${pInvs.length > 0 ? partyTxnRows.length : 0} rows for ${party.name}`);
  }

  function handleOpenInvoicePdf(inv: PosInvoice) {
    const adapted = buildPdfInvoiceAdapter(inv, shop);
    downloadInvoicePdf(adapted.invoice, adapted.business);
    notify(`Downloaded PDF for ${inv.invoiceNumber}`);
  }

  function handlePrintInvoice(inv: PosInvoice) {
    setPreviewInvoice(inv);
    window.setTimeout(() => window.print(), 350);
  }

  const isPartyFiltered = partyFilterMode !== 'all' || groupFilter !== 'all';

  return (
    <div className="min-h-[calc(100vh-56px)] flex flex-col bg-[#EDF1F5]">
      {/* Toast notice */}
      {toastMsg && (
        <div className="fixed bottom-5 right-5 z-[70] bg-slate-900 text-white text-xs font-medium px-4 py-2.5 rounded-lg shadow-lg">
          {toastMsg}
        </div>
      )}

      {/* Full-width Centered Tab Bar matching reference: NAME with cyan-blue underline */}
      <div className="bg-white border-b border-slate-200 px-5 flex items-center justify-between h-10 shrink-0">
        <div className="w-28 hidden sm:block" />
        <div className="flex items-center h-full gap-6 mx-auto">
          <button
            type="button"
            onClick={() => setViewTab('name')}
            className={`h-full px-8 text-[12.5px] font-semibold tracking-wide border-b-2 transition-colors ${
              viewTab === 'name'
                ? 'border-[#17A2B8] text-[#17A2B8]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            NAME
          </button>
          <button
            type="button"
            onClick={() => setViewTab('reminders')}
            className={`h-full px-3 text-[13px] font-semibold tracking-wide border-b-2 transition-colors inline-flex items-center gap-1.5 ${
              viewTab === 'reminders'
                ? 'border-[#0070E0] text-[#00A3C4]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            REMINDERS
            {overdueReminderCount > 0 && (
              <span className="text-[11px] font-mono-num text-rose-600">
                ({overdueReminderCount})
              </span>
            )}
          </button>
        </div>
        <div className="w-28 hidden sm:flex justify-end">
          <button
            type="button"
            onClick={() => selectedParty && handleDownloadPartyPdf(selectedParty)}
            disabled={!selectedParty || pdfGenerating}
            className="text-xs font-medium text-slate-600 hover:text-[#0070E0] disabled:opacity-40 whitespace-nowrap"
          >
            {pdfGenerating ? 'Exporting...' : 'Statement PDF'}
          </button>
        </div>
      </div>

      {viewTab === 'name' ? (
        /* Two-Pane Master-Detail Layout matching screenshots 2 & 3 */
        <div className="flex-1 p-3 grid grid-cols-1 lg:grid-cols-[310px_1fr] gap-3 items-stretch">
          {/* LEFT PANE: Party List Card */}
          <aside className="bg-white border border-slate-200 rounded-[3px] shadow-[0_1px_3px_rgba(0,0,0,0.08)] flex flex-col min-h-[520px] max-h-[calc(100vh-120px)]">
            {/* Search toggle + Amber Split Add Party button */}
            <div className="p-3 flex items-center justify-between gap-2 relative">
              {partySearchOpen ? (
                <div className="flex-1 flex items-center gap-1.5 bg-slate-50 border border-slate-300 rounded-md px-2.5 h-9">
                  <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <input
                    type="text"
                    autoFocus
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search party..."
                    className="flex-1 bg-transparent text-xs focus:outline-none min-w-0"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setSearch('');
                      setPartySearchOpen(false);
                    }}
                    className="text-slate-400 hover:text-slate-700"
                    aria-label="Close search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setPartySearchOpen(true)}
                  aria-label="Search parties"
                  className="w-9 h-9 rounded-full bg-slate-100 hover:bg-slate-200 inline-flex items-center justify-center text-slate-600 shrink-0 transition-colors"
                >
                  <Search className="w-4 h-4" />
                </button>
              )}

              <div
                className="relative flex items-center shrink-0"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="inline-flex rounded-md overflow-hidden shadow-xs">
                  <button
                    type="button"
                    onClick={() => openNewPartyModal('customer')}
                    className="h-9 px-3 bg-[#F5A623] hover:bg-[#E09612] text-white text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                    Add Party
                  </button>
                  <button
                    type="button"
                    onClick={() => setAddMenuOpen((prev) => !prev)}
                    aria-label="Add party options"
                    className="h-9 px-2 bg-[#E89B1E] hover:bg-[#D48A14] text-white border-l border-white/25 inline-flex items-center justify-center"
                  >
                    <ChevronDown className="w-3.5 h-3.5" />
                  </button>
                </div>
                {addMenuOpen && (
                  <div className="absolute right-0 top-10 z-30 w-44 bg-white border border-slate-200 rounded-md shadow-lg py-1 text-xs">
                    <button
                      type="button"
                      onClick={() => openNewPartyModal('customer')}
                      className="w-full text-left px-3.5 py-2 text-slate-700 hover:bg-slate-50"
                    >
                      Add Customer
                    </button>
                    <button
                      type="button"
                      onClick={() => openNewPartyModal('supplier')}
                      className="w-full text-left px-3.5 py-2 text-slate-700 hover:bg-slate-50"
                    >
                      Add Supplier
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Table Column Header: ↑ PARTY | Filter Funnel | AMOUNT */}
            <div className="px-3.5 py-2 border-y border-slate-200 flex items-center justify-between text-[11px] font-semibold text-slate-500 uppercase tracking-wide relative">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => setPartySortAsc((prev) => !prev)}
                  className="inline-flex items-center gap-1 hover:text-slate-900"
                >
                  {partySortAsc ? (
                    <ArrowUp className="w-3 h-3" />
                  ) : (
                    <ArrowDown className="w-3 h-3" />
                  )}
                  Party
                </button>
                <div className="relative" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    onClick={() => setPartyFilterOpen((prev) => !prev)}
                    aria-label="Filter parties"
                    className={`p-1 rounded hover:bg-slate-100 ${
                      isPartyFiltered ? 'text-rose-600' : 'text-rose-500'
                    }`}
                  >
                    <Filter className="w-3 h-3" />
                  </button>
                  {partyFilterOpen && (
                    <div className="absolute left-0 top-7 z-30 w-48 bg-white border border-slate-200 rounded-md shadow-lg py-1.5 text-xs normal-case font-normal">
                      {(
                        [
                          { id: 'all', label: 'All Parties' },
                          { id: 'customer', label: 'Customers Only' },
                          { id: 'supplier', label: 'Suppliers Only' },
                          { id: 'collect', label: 'To Collect (+)' },
                          { id: 'pay', label: 'To Pay (-)' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setPartyFilterMode(opt.id);
                            setPartyFilterOpen(false);
                          }}
                          className={`w-full text-left px-3 py-1.5 flex items-center justify-between hover:bg-slate-50 ${
                            partyFilterMode === opt.id
                              ? 'text-[#0070E0] font-semibold bg-sky-50/70'
                              : 'text-slate-700'
                          }`}
                        >
                          <span>{opt.label}</span>
                          {partyFilterMode === opt.id && <Check className="w-3 h-3" />}
                        </button>
                      ))}
                      {distinctGroups.length > 0 && (
                        <>
                          <div className="my-1 border-t border-slate-100" />
                          <div className="px-3 py-1 text-[10px] font-semibold text-slate-400 uppercase">
                            Group
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setGroupFilter('all');
                              setPartyFilterOpen(false);
                            }}
                            className={`w-full text-left px-3 py-1 hover:bg-slate-50 ${
                              groupFilter === 'all' ? 'text-[#0070E0] font-semibold' : 'text-slate-700'
                            }`}
                          >
                            All Groups
                          </button>
                          {distinctGroups.map((g) => (
                            <button
                              key={g}
                              type="button"
                              onClick={() => {
                                setGroupFilter(g);
                                setPartyFilterOpen(false);
                              }}
                              className={`w-full text-left px-3 py-1 truncate hover:bg-slate-50 ${
                                groupFilter === g ? 'text-[#0070E0] font-semibold' : 'text-slate-700'
                              }`}
                            >
                              {g}
                            </button>
                          ))}
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <span className="pr-5">Amount</span>
            </div>

            {/* Scrollable Party Rows */}
            <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
              {filteredParties.length === 0 ? (
                <p className="p-6 text-center text-xs text-slate-500">
                  No parties match your filter.
                </p>
              ) : (
                filteredParties.map((p) => {
                  const active = selectedParty?.id === p.id;
                  const bal = p.currentBalance || 0;
                  return (
                    <div
                      key={p.id}
                      onClick={() => {
                        setSelectedPartyId(p.id);
                        setSelectedTxnId(null);
                      }}
                      className={`group relative px-3.5 py-2.5 flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                        active ? 'bg-[#CFE7F5]' : 'hover:bg-slate-50'
                      }`}
                    >
                      <span className="text-[13px] font-normal text-slate-800 truncate">
                        {p.name}
                      </span>
                      <div
                        className="flex items-center gap-1 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span
                          className={`text-[12.5px] font-mono-num font-medium ${
                            bal < -0.01 ? 'text-rose-600' : 'text-emerald-600'
                          }`}
                        >
                          {bal < -0.01 ? '-' : ''}
                          {formatAmountPlain(bal)}
                        </span>
                        <div className="relative">
                          <button
                            type="button"
                            onClick={() =>
                              setOpenPartyMenuId((prev) => (prev === p.id ? null : p.id))
                            }
                            aria-label={`Actions for ${p.name}`}
                            className="p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-black/5"
                          >
                            <MoreVertical className="w-3.5 h-3.5" />
                          </button>
                          {openPartyMenuId === p.id && (
                            <div className="absolute right-0 top-7 z-40 w-44 bg-white border border-slate-200 rounded-md shadow-lg py-1 text-xs">
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenPartyMenuId(null);
                                  openEditPartyModal(p);
                                }}
                                className="w-full text-left px-3.5 py-2 text-slate-700 hover:bg-slate-50"
                              >
                                View / Edit Party
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenPartyMenuId(null);
                                  openNewPaymentModal(p, undefined, 'payment_in');
                                }}
                                className="w-full text-left px-3.5 py-2 text-emerald-700 hover:bg-emerald-50 font-medium"
                              >
                                Payment In
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenPartyMenuId(null);
                                  openNewPaymentModal(p, undefined, 'payment_out');
                                }}
                                className="w-full text-left px-3.5 py-2 text-rose-700 hover:bg-rose-50 font-medium"
                              >
                                Payment Out
                              </button>
                              {onAddSale && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenPartyMenuId(null);
                                    onAddSale();
                                  }}
                                  className="w-full text-left px-3.5 py-2 text-slate-700 hover:bg-slate-50"
                                >
                                  Add Sale
                                </button>
                              )}
                              {onAddPurchase && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenPartyMenuId(null);
                                    onAddPurchase();
                                  }}
                                  className="w-full text-left px-3.5 py-2 text-slate-700 hover:bg-slate-50"
                                >
                                  Add Purchase
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenPartyMenuId(null);
                                  openReminderModal(p);
                                }}
                                className="w-full text-left px-3.5 py-2 text-slate-700 hover:bg-slate-50"
                              >
                                Send Reminder
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenPartyMenuId(null);
                                  void handleDownloadPartyPdf(p);
                                }}
                                className="w-full text-left px-3.5 py-2 text-slate-700 hover:bg-slate-50"
                              >
                                Statement PDF
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenPartyMenuId(null);
                                  openEditPartyModal(p, 'rates');
                                }}
                                className="w-full text-left px-3.5 py-2 text-slate-700 hover:bg-slate-50"
                              >
                                Custom Rates
                              </button>
                              {activeStaff.permissions.deleteDocs && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenPartyMenuId(null);
                                    setConfirmDeletePartyId(p.id);
                                  }}
                                  className="w-full text-left px-3.5 py-2 text-rose-600 hover:bg-rose-50"
                                >
                                  Delete Party
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </aside>

          {/* RIGHT PANE: Stacked Party Details Card + Transactions Card */}
          <section className="flex flex-col gap-3 min-w-0">
            {/* Top Card: Party Details */}
            <div className="bg-white border border-slate-200 rounded-[3px] shadow-[0_1px_3px_rgba(0,0,0,0.08)] px-5 py-4 min-h-[112px]">
              {selectedParty ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <h2 className="text-[15px] font-semibold text-slate-900 uppercase tracking-wide truncate">
                        {selectedParty.name}
                      </h2>
                      <button
                        type="button"
                        onClick={() => openEditPartyModal(selectedParty)}
                        className="text-xs font-medium text-[#0070E0] hover:underline shrink-0"
                      >
                        Edit
                      </button>
                    </div>

                    {/* Right-side Add Transaction + SMS / WhatsApp / Reminder Icons */}
                    <div className="flex items-center gap-2 shrink-0">
                      <div className="relative" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => {
                            setTableTxnMenuOpen(false);
                            setPartyTxnMenuOpen((prev) => !prev);
                          }}
                          className="h-8 px-3 rounded-md bg-[#0070E0] hover:bg-[#005CC0] text-white text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap shadow-xs transition-colors"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Add Transaction
                          <ChevronDown className="w-3.5 h-3.5 opacity-90" />
                        </button>
                        {partyTxnMenuOpen && (
                          <div className="absolute right-0 top-9 z-40 w-44 bg-white border border-slate-200 rounded-md shadow-lg py-1 text-xs">
                            <button
                              type="button"
                              onClick={() => {
                                setPartyTxnMenuOpen(false);
                                openNewPaymentModal(selectedParty, undefined, 'payment_in');
                              }}
                              className="w-full text-left px-3.5 py-2 text-emerald-700 hover:bg-emerald-50 font-medium inline-flex items-center gap-2"
                            >
                              <IndianRupee className="w-3.5 h-3.5" />
                              Payment In
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setPartyTxnMenuOpen(false);
                                openNewPaymentModal(selectedParty, undefined, 'payment_out');
                              }}
                              className="w-full text-left px-3.5 py-2 text-rose-700 hover:bg-rose-50 font-medium inline-flex items-center gap-2"
                            >
                              <IndianRupee className="w-3.5 h-3.5" />
                              Payment Out
                            </button>
                            {(onAddSale || onAddPurchase) && (
                              <div className="my-1 border-t border-slate-100" />
                            )}
                            {onAddSale && (
                              <button
                                type="button"
                                onClick={() => {
                                  setPartyTxnMenuOpen(false);
                                  onAddSale();
                                }}
                                className="w-full text-left px-3.5 py-2 text-slate-700 hover:bg-slate-50 inline-flex items-center gap-2"
                              >
                                <FileText className="w-3.5 h-3.5 text-[#C81D3A]" />
                                Add Sale
                              </button>
                            )}
                            {onAddPurchase && (
                              <button
                                type="button"
                                onClick={() => {
                                  setPartyTxnMenuOpen(false);
                                  onAddPurchase();
                                }}
                                className="w-full text-left px-3.5 py-2 text-slate-700 hover:bg-slate-50 inline-flex items-center gap-2"
                              >
                                <FileText className="w-3.5 h-3.5 text-[#0070E0]" />
                                Add Purchase
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                      {selectedParty.currentBalance > 0.01 && selectedParty.phone && (
                        <button
                          type="button"
                          onClick={() => {
                            const due = round2(selectedParty.currentBalance);
                            const upiText = shop.upiId?.trim()
                              ? `\nPay easily via UPI: ${buildUpiUri(shop, due, `DUE-${selectedParty.name.slice(0, 10)}`)}`
                              : '';
                            const msg = `Namaste ${selectedParty.name},\nGentle reminder: your pending balance at ${shop.name} is ₹${formatAmountPlain(due)}.${upiText}\nThank you!`;
                            openWhatsAppHref(buildWhatsAppLink(selectedParty.phone, msg));
                          }}
                          title="One-tap WhatsApp reminder with due amount & UPI link"
                          className="h-8 px-2.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold inline-flex items-center gap-1 whitespace-nowrap transition-colors"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          <span>WA Remind</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openReminderModal(selectedParty)}
                        title="Send SMS Reminder"
                        aria-label="Send SMS Reminder"
                        className="w-8 h-8 rounded-full inline-flex items-center justify-center text-amber-500 hover:bg-amber-50 transition-colors"
                      >
                        <MessageSquare className="w-[18px] h-[18px]" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openReminderModal(selectedParty)}
                        title="Open WhatsApp Reminder Card & Schedule"
                        aria-label="Send WhatsApp Reminder"
                        className="w-8 h-8 rounded-full inline-flex items-center justify-center text-emerald-500 hover:bg-emerald-50 transition-colors"
                      >
                        <MessageCircle className="w-[18px] h-[18px]" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openReminderModal(selectedParty)}
                        title="Payment Reminder Schedule"
                        aria-label="Payment Reminder Schedule"
                        className="w-8 h-8 rounded-full inline-flex items-center justify-center text-slate-500 hover:bg-slate-100 transition-colors"
                      >
                        <Clock className="w-[18px] h-[18px]" />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-[12px]">
                    <p className="text-slate-600 truncate">
                      <span className="font-medium text-slate-500 uppercase mr-1.5">Phone:</span>
                      <span className="font-mono-num text-slate-900">
                        {selectedParty.phone || ''}
                      </span>
                    </p>
                    <p className="text-slate-600 sm:text-right truncate">
                      <span className="font-medium text-slate-500 uppercase mr-1.5">Address:</span>
                      <span className="text-slate-900">{selectedParty.address || ''}</span>
                    </p>
                    <p className="text-slate-600 truncate">
                      <span className="font-medium text-slate-500 uppercase mr-1.5">Email:</span>
                      <span className="text-slate-900">{selectedParty.email || ''}</span>
                    </p>
                    <p className="text-slate-600 sm:text-right truncate">
                      <span className="font-medium text-slate-500 uppercase mr-1.5">GSTIN:</span>
                      <span className="font-mono-num text-slate-900">
                        {selectedParty.gstin || ''}
                      </span>
                    </p>
                  </div>
                </div>
              ) : (
                <div className="h-full flex items-center justify-center text-xs text-slate-400">
                  Select a party on the left to view details and transactions.
                </div>
              )}
            </div>

            {/* Bottom Card: TRANSACTIONS table */}
            <div className="flex-1 bg-white border border-slate-200 rounded-[3px] shadow-[0_1px_3px_rgba(0,0,0,0.08)] flex flex-col min-h-[400px]">
              {/* Header: TRANSACTIONS + Search box */}
              <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[13.5px] font-semibold text-slate-800 uppercase tracking-wide">
                  Transactions
                </h3>
                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-1.5 border border-slate-300 rounded px-2.5 h-8 bg-white w-52 sm:w-60">
                    <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <input
                      type="text"
                      value={txnSearch}
                      onChange={(e) => setTxnSearch(e.target.value)}
                      placeholder=""
                      aria-label="Search transactions"
                      className="flex-1 bg-transparent text-xs focus:outline-none min-w-0"
                    />
                    {txnSearch && (
                      <button
                        type="button"
                        onClick={() => setTxnSearch('')}
                        className="text-slate-400 hover:text-slate-600"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                  {selectedParty && (
                    <div className="relative" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => {
                          setPartyTxnMenuOpen(false);
                          setTableTxnMenuOpen((prev) => !prev);
                        }}
                        className="h-8 px-2.5 border border-[#0070E0]/40 bg-sky-50/70 hover:bg-sky-100 rounded text-xs font-semibold text-[#0070E0] inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Transaction
                        <ChevronDown className="w-3 h-3" />
                      </button>
                      {tableTxnMenuOpen && (
                        <div className="absolute right-0 top-9 z-40 w-44 bg-white border border-slate-200 rounded-md shadow-lg py-1 text-xs">
                          <button
                            type="button"
                            onClick={() => {
                              setTableTxnMenuOpen(false);
                              openNewPaymentModal(selectedParty, undefined, 'payment_in');
                            }}
                            className="w-full text-left px-3.5 py-2 text-emerald-700 hover:bg-emerald-50 font-medium"
                          >
                            Payment In
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setTableTxnMenuOpen(false);
                              openNewPaymentModal(selectedParty, undefined, 'payment_out');
                            }}
                            className="w-full text-left px-3.5 py-2 text-rose-700 hover:bg-rose-50 font-medium"
                          >
                            Payment Out
                          </button>
                          {onAddSale && (
                            <button
                              type="button"
                              onClick={() => {
                                setTableTxnMenuOpen(false);
                                onAddSale();
                              }}
                              className="w-full text-left px-3.5 py-2 text-slate-700 hover:bg-slate-50"
                            >
                              Add Sale
                            </button>
                          )}
                          {onAddPurchase && (
                            <button
                              type="button"
                              onClick={() => {
                                setTableTxnMenuOpen(false);
                                onAddPurchase();
                              }}
                              className="w-full text-left px-3.5 py-2 text-slate-700 hover:bg-slate-50"
                            >
                              Add Purchase
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  {selectedParty && (
                    <button
                      type="button"
                      onClick={() => handleExportPartyCsv(selectedParty)}
                      title="Export CSV"
                      className="h-8 px-2.5 border border-slate-200 rounded text-xs text-slate-600 hover:bg-slate-50 inline-flex items-center gap-1"
                    >
                      <Download className="w-3.5 h-3.5" />
                      CSV
                    </button>
                  )}
                </div>
              </div>

              {/* Quick Filter Chips, Date Range & Filtered Summary */}
              <div className="px-5 pb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'sale', label: 'Sales' },
                      { id: 'purchase', label: 'Purchases' },
                      { id: 'payment_in', label: 'Payment In' },
                      { id: 'payment_out', label: 'Payment Out' },
                      { id: 'unpaid', label: 'Unpaid' },
                    ] as const
                  ).map((chip) => (
                    <button
                      key={chip.id}
                      type="button"
                      onClick={() => setTxnTypeFilter(chip.id)}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                        txnTypeFilter === chip.id
                          ? 'bg-[#0B2545] text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900'
                      }`}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={txnDateRange}
                    onChange={(e) => setTxnDateRange(e.target.value as TxnDateRange)}
                    aria-label="Filter transactions by date range"
                    className="h-7 px-2 text-[11px] font-medium border border-slate-200 rounded-md bg-white text-slate-700"
                  >
                    <option value="all">All Time</option>
                    <option value="today">Today</option>
                    <option value="month">This Month</option>
                    <option value="last30">Last 30 Days</option>
                  </select>
                  {selectedParty && (
                    <div className="flex items-center gap-2 text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-md px-2.5 py-1 font-mono-num">
                      <span>
                        Billed: <strong className="text-slate-900">₹{formatAmountPlain(partyTxnSummary.billed)}</strong>
                      </span>
                      <span className="text-slate-300">|</span>
                      <span>
                        Paid/Rcvd: <strong className="text-emerald-700">₹{formatAmountPlain(partyTxnSummary.settled)}</strong>
                      </span>
                      <span className="text-slate-300">|</span>
                      <span>
                        Bal:{' '}
                        <strong
                          className={
                            selectedParty.currentBalance > 0.01
                              ? 'text-emerald-700'
                              : selectedParty.currentBalance < -0.01
                                ? 'text-rose-600'
                                : 'text-slate-900'
                          }
                        >
                          ₹{formatAmountPlain(selectedParty.currentBalance)}
                        </strong>
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Bordered Transactions Table */}
              <div className="flex-1 overflow-x-auto px-3 pb-4">
                <table className="w-full text-left border-collapse min-w-[740px]">
                  <thead>
                    <tr className="border-y border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                      <th className="w-9 py-2.5 px-2" />
                      <th className="py-2.5 px-3 border-l border-slate-200">
                        <div className="flex items-center justify-between gap-2 relative" onClick={(e) => e.stopPropagation()}>
                          <span>Type</span>
                          <button
                            type="button"
                            onClick={() => setTxnTypeFilterOpen((prev) => !prev)}
                            aria-label="Filter transaction type"
                            className={`p-0.5 rounded hover:bg-slate-100 ${
                              txnTypeFilter !== 'all' ? 'text-[#0070E0]' : 'text-slate-400'
                            }`}
                          >
                            <Filter className="w-3 h-3" />
                          </button>
                          {txnTypeFilterOpen && (
                            <div className="absolute right-0 top-6 z-30 w-40 bg-white border border-slate-200 rounded-md shadow-lg py-1 text-xs normal-case font-normal">
                              {(
                                [
                                  { id: 'all', label: 'All Types' },
                                  { id: 'sale', label: 'Sale' },
                                  { id: 'purchase', label: 'Purchase' },
                                  { id: 'payment_in', label: 'Payment In' },
                                  { id: 'payment_out', label: 'Payment Out' },
                                  { id: 'return', label: 'Return / Note' },
                                ] as const
                              ).map((opt) => (
                                <button
                                  key={opt.id}
                                  type="button"
                                  onClick={() => {
                                    setTxnTypeFilter(opt.id);
                                    setTxnTypeFilterOpen(false);
                                  }}
                                  className={`w-full text-left px-3 py-1.5 flex items-center justify-between hover:bg-slate-50 ${
                                    txnTypeFilter === opt.id
                                      ? 'text-[#0070E0] font-semibold'
                                      : 'text-slate-700'
                                  }`}
                                >
                                  <span>{opt.label}</span>
                                  {txnTypeFilter === opt.id && <Check className="w-3 h-3" />}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </th>
                      <th className="py-2.5 px-3 border-l border-slate-200">
                        <div className="flex items-center justify-between gap-2">
                          <span>Number</span>
                          <Filter className="w-3 h-3 text-slate-400" />
                        </div>
                      </th>
                      <th className="py-2.5 px-3 border-l border-slate-200">
                        <button
                          type="button"
                          onClick={() => setTxnSortDesc((prev) => !prev)}
                          className="w-full flex items-center justify-between gap-2 hover:text-slate-900"
                        >
                          <span className="inline-flex items-center gap-1">
                            {txnSortDesc ? (
                              <ArrowDown className="w-3 h-3" />
                            ) : (
                              <ArrowUp className="w-3 h-3" />
                            )}
                            Date
                          </span>
                          <Filter className="w-3 h-3 text-slate-400" />
                        </button>
                      </th>
                      <th className="py-2.5 px-3 border-l border-slate-200">
                        <div className="flex items-center justify-between gap-2">
                          <span>Total</span>
                          <Filter className="w-3 h-3 text-slate-400" />
                        </div>
                      </th>
                      <th className="py-2.5 px-3 border-l border-slate-200">
                        <div className="flex items-center justify-between gap-2">
                          <span>Balance</span>
                          <Filter className="w-3 h-3 text-slate-400" />
                        </div>
                      </th>
                      <th className="py-2.5 px-3 border-l border-slate-200 text-right">
                        Running Bal.
                      </th>
                      <th className="w-24 py-2.5 px-2 text-center">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-[12.5px]">
                    {partyTxnRows.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-16 text-center text-xs text-slate-400">
                          No transactions match your current filters.
                        </td>
                      </tr>
                    ) : (
                      partyTxnRows.map((row) => {
                        const menuOpen = openTxnMenuId === row.id;
                        const isSelected = selectedTxnId === row.id || menuOpen;
                        return (
                          <tr
                            key={row.id}
                            onClick={() => {
                              setSelectedTxnId(row.id);
                              setViewingTxn(row);
                            }}
                            className={`cursor-pointer transition-colors ${
                              isSelected ? 'bg-[#CFE7F5]' : 'hover:bg-slate-50'
                            }`}
                          >
                            <td className="py-2.5 px-2 text-center">
                              <span
                                className={`inline-block w-2 h-2 rounded-full ${
                                  row.statusColor === 'rose'
                                    ? 'bg-rose-500'
                                    : row.statusColor === 'amber'
                                      ? 'bg-amber-500'
                                      : 'bg-emerald-400'
                                }`}
                              />
                            </td>
                            <td className="py-2.5 px-3 text-slate-800">{row.typeLabel}</td>
                            <td className="py-2.5 px-3 text-right font-mono-num text-slate-700">
                              {row.number}
                            </td>
                            <td className="py-2.5 px-3 font-mono-num text-slate-700">
                              {formatShortDate(row.date)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono-num text-slate-800">
                              ₹ {formatAmountPlain(row.total)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono-num text-slate-800">
                              ₹ {formatAmountPlain(row.balance)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono-num text-[12px] font-semibold">
                              <span
                                className={
                                  (row.runningBalance ?? 0) > 0.01
                                    ? 'text-emerald-700'
                                    : (row.runningBalance ?? 0) < -0.01
                                      ? 'text-rose-600'
                                      : 'text-slate-500'
                                }
                              >
                                {(row.runningBalance ?? 0) < -0.01 ? '-' : ''}₹{' '}
                                {formatAmountPlain(row.runningBalance ?? 0)}
                              </span>
                            </td>
                            <td
                              className="py-2.5 px-2 text-center relative"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="inline-flex items-center gap-0.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedTxnId(row.id);
                                    setViewingTxn(row);
                                  }}
                                  title="Show Transaction"
                                  aria-label={`Show ${row.typeLabel} ${row.number}`}
                                  className="p-1 rounded text-slate-500 hover:text-[#0070E0] hover:bg-black/5"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedTxnId(row.id);
                                    openEditForTxnRow(row);
                                  }}
                                  title="Edit Transaction"
                                  aria-label={`Edit ${row.typeLabel} ${row.number}`}
                                  className="px-1.5 py-1 rounded text-[11px] font-semibold text-[#0070E0] bg-blue-50 hover:bg-blue-100 inline-flex items-center gap-1"
                                >
                                  <Edit3 className="w-3 h-3" />
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    if (menuOpen) {
                                      setOpenTxnMenuId(null);
                                      setTxnMenuPos(null);
                                      return;
                                    }
                                    const rect = e.currentTarget.getBoundingClientRect();
                                    const estimatedHeight = 340;
                                    const openUp =
                                      window.innerHeight - rect.bottom < estimatedHeight &&
                                      rect.top > estimatedHeight;
                                    setTxnMenuPos({
                                      top: openUp
                                        ? Math.max(8, rect.top - estimatedHeight)
                                        : rect.bottom + 4,
                                      right: Math.max(8, window.innerWidth - rect.right),
                                    });
                                    setSelectedTxnId(row.id);
                                    setOpenTxnMenuId(row.id);
                                  }}
                                  aria-label={`Transaction actions for ${row.typeLabel} ${row.number}`}
                                  className="p-1 rounded text-slate-500 hover:text-slate-900 hover:bg-black/5"
                                >
                                  <MoreVertical className="w-4 h-4" />
                                </button>
                              </div>

                              {/* 3-dot Transaction Dropdown Menu (fixed to prevent clipping) */}
                              {menuOpen && txnMenuPos && (
                                <div
                                  style={{ top: txnMenuPos.top, right: txnMenuPos.right }}
                                  className="fixed z-50 w-56 bg-white border border-slate-200 rounded-[3px] shadow-xl py-1 text-left text-[13px] text-slate-700"
                                >
                                  {row.invoice ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenTxnMenuId(null);
                                          setViewingTxn(row);
                                        }}
                                        className="w-full text-left px-4 py-2 hover:bg-slate-50 font-medium text-[#0070E0]"
                                      >
                                        Show Transaction
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenTxnMenuId(null);
                                          openEditForTxnRow(row);
                                        }}
                                        className="w-full text-left px-4 py-2 hover:bg-slate-50"
                                      >
                                        Edit Transaction
                                      </button>
                                      {activeStaff.permissions.deleteDocs && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setOpenTxnMenuId(null);
                                            setConfirmDeleteInvId(row.invoice!.id);
                                          }}
                                          className="w-full text-left px-4 py-2 hover:bg-slate-50"
                                        >
                                          Delete
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenTxnMenuId(null);
                                          handleOpenInvoicePdf(row.invoice!);
                                        }}
                                        className="w-full text-left px-4 py-2 hover:bg-slate-50"
                                      >
                                        Open PDF
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenTxnMenuId(null);
                                          setPreviewInvoice(row.invoice!);
                                        }}
                                        className="w-full text-left px-4 py-2 hover:bg-slate-50"
                                      >
                                        Preview
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenTxnMenuId(null);
                                          handlePrintInvoice(row.invoice!);
                                        }}
                                        className="w-full text-left px-4 py-2 hover:bg-slate-50"
                                      >
                                        Print
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenTxnMenuId(null);
                                          setPreviewInvoice({
                                            ...row.invoice!,
                                            docType: 'delivery_challan',
                                          });
                                        }}
                                        className="w-full text-left px-4 py-2 hover:bg-slate-50"
                                      >
                                        Preview As Delivery Challan
                                      </button>
                                      {!row.invoice.isReturn && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setOpenTxnMenuId(null);
                                            const cn = createReturnInvoice(row.invoice!);
                                            notify(`Created Credit Note ${cn.invoiceNumber}`);
                                          }}
                                          className="w-full text-left px-4 py-2 hover:bg-slate-50"
                                        >
                                          Convert To Return
                                        </button>
                                      )}
                                      {selectedParty && !row.invoice.isReturn && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setOpenTxnMenuId(null);
                                            openNewPaymentModal(
                                              selectedParty,
                                              row.balance > 0 ? row.balance : Math.abs(selectedParty.currentBalance),
                                              'payment_in',
                                            );
                                          }}
                                          className="w-full text-left px-4 py-2 hover:bg-slate-50"
                                        >
                                          Receive Payment
                                        </button>
                                      )}
                                    </>
                                  ) : row.khataTxn ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenTxnMenuId(null);
                                          setViewingTxn(row);
                                        }}
                                        className="w-full text-left px-4 py-2 hover:bg-slate-50 font-medium text-[#0070E0]"
                                      >
                                        Show Transaction
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenTxnMenuId(null);
                                          setPaymentReceipt(
                                            buildPaymentReceiptFromKhata(row.khataTxn!, selectedParty),
                                          );
                                        }}
                                        className="w-full text-left px-4 py-2 hover:bg-slate-50 font-medium text-orange-700"
                                      >
                                        Print Receipt
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenTxnMenuId(null);
                                          openEditKhataModal(row.khataTxn!);
                                        }}
                                        className="w-full text-left px-4 py-2 hover:bg-slate-50"
                                      >
                                        Edit Transaction
                                      </button>
                                      {selectedParty && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setOpenTxnMenuId(null);
                                            void handleDownloadPartyPdf(selectedParty);
                                          }}
                                          className="w-full text-left px-4 py-2 hover:bg-slate-50"
                                        >
                                          Open Statement PDF
                                        </button>
                                      )}
                                    </>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenTxnMenuId(null);
                                          setViewingTxn(row);
                                        }}
                                        className="w-full text-left px-4 py-2 hover:bg-slate-50 font-medium text-[#0070E0]"
                                      >
                                        Show Transaction
                                      </button>
                                      {row.purchase && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setOpenTxnMenuId(null);
                                            openEditPurchaseModal(row.purchase!);
                                          }}
                                          className="w-full text-left px-4 py-2 hover:bg-slate-50"
                                        >
                                          Edit Transaction
                                        </button>
                                      )}
                                      {selectedParty && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setOpenTxnMenuId(null);
                                            openNewPaymentModal(
                                              selectedParty,
                                              row.balance > 0 ? row.balance : undefined,
                                              'payment_out',
                                            );
                                          }}
                                          className="w-full text-left px-4 py-2 hover:bg-slate-50"
                                        >
                                          Pay Payment
                                        </button>
                                      )}
                                      {selectedParty && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setOpenTxnMenuId(null);
                                            void handleDownloadPartyPdf(selectedParty);
                                          }}
                                          className="w-full text-left px-4 py-2 hover:bg-slate-50"
                                        >
                                          Open Statement PDF
                                        </button>
                                      )}
                                    </>
                                  )}
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        </div>
      ) : (
        /* Reminders Hub Tab */
        <div className="m-3 bg-white border border-slate-200 rounded-[3px] shadow-[0_1px_3px_rgba(0,0,0,0.08)] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Payment Reminders (WhatsApp, SMS & PDF Statements)
              </h3>
              <p className="text-xs text-slate-500">
                Schedule reminder cycles and send payment reminders with PDF statements
              </p>
            </div>
            <span className="text-xs font-mono-num font-semibold text-[#0070E0]">
              Total Receivable: {formatINR(totalToCollect)}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[700px]">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="py-2.5 px-4">Customer</th>
                  <th className="py-2.5 px-3 text-right">Due Balance</th>
                  <th className="py-2.5 px-3">Schedule</th>
                  <th className="py-2.5 px-3">Next Due Date</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {scheduledDueParties.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-slate-500">
                      No pending receivables right now.
                    </td>
                  </tr>
                ) : (
                  scheduledDueParties.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4">
                        <p className="font-semibold text-slate-900">{p.name}</p>
                        <p className="text-slate-500 font-mono-num">{p.phone || '—'}</p>
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num font-semibold text-rose-600">
                        {formatINR(p.currentBalance)}
                      </td>
                      <td className="py-3 px-3">
                        <select
                          value={p.reminderSchedule || 'none'}
                          onChange={(e) =>
                            markPartyReminded(p.id, e.target.value as ReminderSchedule)
                          }
                          className="px-2 py-1 text-xs border border-slate-200 rounded bg-white"
                        >
                          {(Object.keys(SCHEDULE_LABELS) as ReminderSchedule[]).map((k) => (
                            <option key={k} value={k}>
                              {SCHEDULE_LABELS[k]}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-3 px-3 font-mono-num text-slate-700">
                        {p.nextReminderDate ? formatShortDate(p.nextReminderDate) : '—'}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => openReminderModal(p)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded"
                        >
                          <BellRing className="w-3.5 h-3.5" />
                          Remind
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Confirm Delete Invoice Modal */}
      {confirmDeleteInvId && (
        <div className="fixed inset-0 z-[65] bg-slate-900/45 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg border border-slate-200 shadow-xl w-full max-w-sm p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">Delete Bill?</h3>
            <p className="text-xs text-slate-600">
              This will remove the bill and reverse its stock and party balance changes.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteInvId(null)}
                className="px-4 py-1.5 text-xs font-medium border border-slate-300 rounded text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  deleteSaleInvoice(confirmDeleteInvId);
                  setConfirmDeleteInvId(null);
                  notify('Bill deleted');
                }}
                className="px-4 py-1.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Delete Party Modal */}
      {confirmDeletePartyId && (
        <div className="fixed inset-0 z-[65] bg-slate-900/45 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg border border-slate-200 shadow-xl w-full max-w-sm p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">Delete Party?</h3>
            <p className="text-xs text-slate-600">
              Are you sure you want to delete this party profile?
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeletePartyId(null)}
                className="px-4 py-1.5 text-xs font-medium border border-slate-300 rounded text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  deleteParty(confirmDeletePartyId);
                  setConfirmDeletePartyId(null);
                  notify('Party deleted');
                }}
                className="px-4 py-1.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Party Modal matching screenshot 1 */}
      {partyModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveParty}
            className="bg-white rounded-lg shadow-2xl border border-slate-200 w-full max-w-[780px] min-h-[430px] flex flex-col overflow-hidden"
          >
            {/* Header */}
            <div className="px-6 py-4 flex items-center justify-between">
              <h3 className="text-[16px] font-semibold text-slate-900">
                {editingParty ? 'Edit Party' : 'Add Party'}
              </h3>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setPartyModalTab('opening')}
                  title="Party settings & opening balance"
                  className="text-slate-500 hover:text-slate-800"
                >
                  <Settings className="w-[18px] h-[18px]" />
                </button>
                <button
                  type="button"
                  onClick={() => setPartyModalOpen(false)}
                  aria-label="Close"
                  className="text-slate-500 hover:text-slate-800"
                >
                  <X className="w-[19px] h-[19px]" />
                </button>
              </div>
            </div>

            {/* Body */}
            <div className="flex-1 px-6 pb-4 space-y-5 overflow-y-auto">
              {/* Top Row: Floating-label Party Name * | Phone No. */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
                <div className="relative">
                  <label className="absolute -top-2 left-2.5 px-1 bg-white text-[11px] font-medium text-[#1A73E8]">
                    Party Name *
                  </label>
                  <input
                    type="text"
                    required
                    autoFocus
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Enter party name"
                    className="w-full h-10 px-3 text-sm text-slate-900 border-[1.5px] border-[#1A73E8] rounded focus:outline-none focus:ring-1 focus:ring-[#1A73E8]"
                  />
                </div>
                <div>
                  <input
                    type="text"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="Phone No."
                    className="w-full h-10 px-3 text-sm text-slate-900 border border-slate-300 rounded focus:outline-none focus:border-[#1A73E8] font-mono-num"
                  />
                </div>
              </div>

              {/* Tabs: Address | GST | Opening Balance (| Custom Rates) */}
              <div className="border-b border-slate-200 flex items-center gap-7">
                {(
                  [
                    { id: 'address', label: 'Address' },
                    { id: 'gst', label: 'GST' },
                    { id: 'opening', label: 'Opening Balance' },
                    ...(items.length > 0 ? [{ id: 'rates', label: 'Custom Rates' } as const] : []),
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setPartyModalTab(t.id)}
                    className={`pb-2.5 text-[13.5px] font-semibold border-b-2 transition-colors whitespace-nowrap ${
                      partyModalTab === t.id
                        ? 'border-[#1A73E8] text-[#1A73E8]'
                        : 'border-transparent text-slate-400 hover:text-slate-700'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {/* Tab Content */}
              {partyModalTab === 'address' && (
                <div className="max-w-xs sm:max-w-[300px] space-y-4">
                  <textarea
                    rows={3}
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="Billing Address"
                    className="w-full px-3 py-2.5 text-sm text-slate-900 border border-slate-300 rounded resize-none focus:outline-none focus:border-[#1A73E8]"
                  />
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="Email ID"
                    className="w-full h-10 px-3 text-sm text-slate-900 border border-slate-300 rounded focus:outline-none focus:border-[#1A73E8]"
                  />
                </div>
              )}

              {partyModalTab === 'gst' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-lg">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      GSTIN
                    </label>
                    <input
                      type="text"
                      maxLength={15}
                      value={gstin}
                      onChange={(e) => setGstin(e.target.value.toUpperCase())}
                      placeholder="15-digit GSTIN (Optional)"
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded font-mono-num focus:outline-none focus:border-[#1A73E8]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      State Code
                    </label>
                    <input
                      type="text"
                      maxLength={2}
                      value={stateCode}
                      onChange={(e) => setStateCode(e.target.value.replace(/\D/g, ''))}
                      placeholder="27"
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded font-mono-num focus:outline-none focus:border-[#1A73E8]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Party Type
                    </label>
                    <select
                      value={partyKind}
                      onChange={(e) => setPartyKind(e.target.value as PartyKind)}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded bg-white focus:outline-none focus:border-[#1A73E8]"
                    >
                      <option value="customer">Customer</option>
                      <option value="supplier">Supplier</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Party Group
                    </label>
                    <input
                      type="text"
                      list="party-group-suggestions"
                      value={groupName}
                      onChange={(e) => setGroupName(e.target.value)}
                      placeholder="e.g. VIP Regular"
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#1A73E8]"
                    />
                    <datalist id="party-group-suggestions">
                      {Array.from(new Set([...DEFAULT_GROUPS, ...distinctGroups])).map((g) => (
                        <option key={g} value={g} />
                      ))}
                    </datalist>
                  </div>
                  {partyKind === 'customer' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        Pricing Segment
                      </label>
                      <select
                        value={segment}
                        onChange={(e) => setSegment(e.target.value as CustomerSegment)}
                        className="w-full h-10 px-3 text-sm border border-slate-300 rounded bg-white focus:outline-none focus:border-[#1A73E8]"
                      >
                        <option value="retail">Retail</option>
                        <option value="wholesale">Wholesale</option>
                        <option value="udhar">Udhar Account</option>
                      </select>
                    </div>
                  )}
                </div>
              )}

              {partyModalTab === 'opening' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-lg">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Opening Balance (₹)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={openingBal}
                      onChange={(e) => setOpeningBal(e.target.value)}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded font-mono-num focus:outline-none focus:border-[#1A73E8]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Balance Type
                    </label>
                    <select
                      value={openingType}
                      onChange={(e) => setOpeningType(e.target.value as 'receivable' | 'payable')}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded bg-white focus:outline-none focus:border-[#1A73E8]"
                    >
                      <option value="receivable">To Receive (+)</option>
                      <option value="payable">To Pay (-)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Credit Limit (₹)
                    </label>
                    <input
                      type="number"
                      min="0"
                      value={creditLimit}
                      onChange={(e) => setCreditLimit(e.target.value)}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded font-mono-num focus:outline-none focus:border-[#1A73E8]"
                    />
                  </div>
                  {partyKind === 'customer' && (
                    <>
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          Loyalty Points
                        </label>
                        <input
                          type="number"
                          min="0"
                          value={loyaltyPts}
                          onChange={(e) => setLoyaltyPts(e.target.value)}
                          className="w-full h-10 px-3 text-sm border border-slate-300 rounded font-mono-num focus:outline-none focus:border-[#1A73E8]"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          Auto Payment Reminder Cycle
                        </label>
                        <select
                          value={reminderSched}
                          onChange={(e) => setReminderSched(e.target.value as ReminderSchedule)}
                          className="w-full h-10 px-3 text-sm border border-slate-300 rounded bg-white focus:outline-none focus:border-[#1A73E8]"
                        >
                          {(Object.keys(SCHEDULE_LABELS) as ReminderSchedule[]).map((k) => (
                            <option key={k} value={k}>
                              {SCHEDULE_LABELS[k]}
                            </option>
                          ))}
                        </select>
                      </div>
                    </>
                  )}
                </div>
              )}

              {partyModalTab === 'rates' && (
                <div className="space-y-3 max-w-xl">
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={pricePickerItemId}
                      onChange={(e) => setPricePickerItemId(e.target.value)}
                      className="flex-1 min-w-[200px] h-9 px-2.5 text-xs border border-slate-300 rounded bg-white"
                    >
                      {items.map((it) => (
                        <option key={it.id} value={it.id}>
                          {it.name} (Std ₹{it.retailPrice}/{it.unit})
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={pricePickerRate}
                      onChange={(e) => setPricePickerRate(e.target.value)}
                      placeholder="Custom ₹"
                      className="w-28 h-9 px-2.5 text-xs font-mono-num border border-slate-300 rounded"
                    />
                    <button
                      type="button"
                      onClick={addCustomPriceRow}
                      className="h-9 px-3 text-xs font-semibold text-white bg-[#1A73E8] rounded hover:bg-[#1557B0] inline-flex items-center gap-1"
                    >
                      <Tag className="w-3.5 h-3.5" />
                      Set Rate
                    </button>
                  </div>

                  {Object.keys(customPrices).length > 0 && (
                    <div className="divide-y divide-slate-200 border border-slate-200 rounded overflow-hidden">
                      {Object.entries(customPrices).map(([itemId, specialRate]) => {
                        const it = items.find((i) => i.id === itemId);
                        if (!it) return null;
                        return (
                          <div
                            key={itemId}
                            className="px-3 py-2 flex items-center justify-between text-xs"
                          >
                            <span className="font-medium text-slate-800">{it.name}</span>
                            <div className="flex items-center gap-2">
                              <span className="font-mono-num font-semibold text-[#1A73E8]">
                                {formatINR(specialRate)}/{it.unit}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  setCustomPrices((prev) => {
                                    const next = { ...prev };
                                    delete next[itemId];
                                    return next;
                                  })
                                }
                                className="p-1 text-slate-400 hover:text-rose-600"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Footer: Outlined Blue Save & New | Solid Blue Save */}
            <div className="px-6 py-4 flex items-center justify-end gap-3 border-t border-slate-100">
              <button
                type="submit"
                onClick={() => {
                  saveAndNewRef.current = true;
                }}
                className="h-10 px-5 text-[13px] font-semibold text-[#1A73E8] bg-white border-[1.5px] border-[#1A73E8] rounded hover:bg-blue-50 transition-colors"
              >
                Save &amp; New
              </button>
              <button
                type="submit"
                onClick={() => {
                  saveAndNewRef.current = false;
                }}
                className="h-10 px-8 text-[13px] font-semibold text-white bg-[#1A73E8] hover:bg-[#1557B0] rounded shadow-xs transition-colors"
              >
                Save
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Record / Edit Payment Modal (Payment In/Out + Date + 5 Modes + Dynamic UPI QR) */}
      {payParty && (
        <div className="fixed inset-0 z-[60] bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg shadow-xl w-full max-w-md overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 bg-[#0B2545] text-white">
              <h3 className="text-base font-semibold">
                {editingKhataTxn
                  ? payType === 'payment_out'
                    ? 'Edit Payment Out'
                    : payType === 'udhar_bill'
                      ? 'Edit Credit Sale'
                      : payType === 'purchase_credit'
                        ? 'Edit Credit Purchase'
                        : 'Edit Payment In'
                  : payType === 'payment_out'
                    ? 'Record Payment Out'
                    : 'Record Payment In'}
              </h3>
              <button
                type="button"
                onClick={closePayModal}
                className="p-1 text-slate-300 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveKhataPayment} className="p-5 space-y-3.5">
              <div className="text-xs bg-slate-50 border border-slate-200 rounded px-3 py-2 flex justify-between">
                <span className="font-medium text-slate-900">{payParty.name}</span>
                <span className="font-mono-num font-semibold">
                  Balance: {formatINR(Math.abs(payParty.currentBalance))}
                </span>
              </div>

              {(payType === 'payment_in' || payType === 'payment_out') && (
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setPayType('payment_in')}
                    className={`py-2 text-xs font-semibold rounded border ${
                      payType === 'payment_in'
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-white text-slate-700 border-slate-200'
                    }`}
                  >
                    Payment In (Received)
                  </button>
                  <button
                    type="button"
                    onClick={() => setPayType('payment_out')}
                    className={`py-2 text-xs font-semibold rounded border ${
                      payType === 'payment_out'
                        ? 'bg-rose-600 text-white border-rose-600'
                        : 'bg-white text-slate-700 border-slate-200'
                    }`}
                  >
                    Payment Out (Paid)
                  </button>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Amount (₹) *
                  </label>
                  <input
                    type="number"
                    required
                    min="0.01"
                    step="any"
                    value={payAmt}
                    onChange={(e) => setPayAmt(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded font-mono-num"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Date *</label>
                  <input
                    type="date"
                    required
                    value={payDate}
                    onChange={(e) => setPayDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded font-mono-num"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Payment Mode
                </label>
                <div className="grid grid-cols-5 gap-1.5">
                  {(['cash', 'upi', 'bank', 'card', 'cheque'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setPayMode(m)}
                      className={`py-2 text-[11px] font-semibold rounded border uppercase ${
                        payMode === m
                          ? 'bg-[#0B2545] text-white border-[#0B2545]'
                          : 'bg-white text-slate-700 border-slate-200'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>

              {payMode === 'cheque' && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Cheque Number / Bank Name
                  </label>
                  <input
                    type="text"
                    value={payChequeNo}
                    onChange={(e) => setPayChequeNo(e.target.value)}
                    placeholder="e.g. 448910 · HDFC"
                    className="w-full px-3 py-2 text-xs font-mono-num border border-slate-200 rounded"
                  />
                </div>
              )}

              {payMode === 'upi' && payType === 'payment_in' && Number(payAmt) > 0 && shop.upiId && (
                <div className="bg-slate-50 border border-slate-200 rounded p-3 flex flex-col items-center gap-1.5">
                  <QrCodeCanvas
                    value={buildUpiUri(shop, Number(payAmt) || 0, `KHATA-${payParty.name.slice(0, 10)}`)}
                    size={128}
                    alt="Khata UPI Payment QR"
                  />
                  <span className="text-[11px] font-mono-num text-slate-600">
                    Scan to pay {formatINR(Number(payAmt) || 0)} to {shop.upiId}
                  </span>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Note / Reference
                </label>
                <input
                  type="text"
                  value={payNote}
                  onChange={(e) => setPayNote(e.target.value)}
                  placeholder="e.g. Paid via NEFT / PhonePe / Cash"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded"
                />
              </div>

              <div className="flex flex-wrap justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={closePayModal}
                  className="px-4 py-2 text-sm border border-slate-200 rounded"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  onClick={() => {
                    printPaymentAfterSaveRef.current = true;
                  }}
                  className="px-4 py-2 text-sm font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded inline-flex items-center gap-1.5"
                >
                  <Printer className="w-3.5 h-3.5" />
                  {editingKhataTxn ? 'Update & Print' : 'Save & Print'}
                </button>
                <button
                  type="submit"
                  onClick={() => {
                    printPaymentAfterSaveRef.current = false;
                  }}
                  className="px-4 py-2 text-sm font-semibold text-white bg-[#1A73E8] hover:bg-[#1557B0] rounded"
                >
                  {editingKhataTxn ? 'Update Entry' : 'Save Entry'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* WhatsApp & SMS Payment Reminder Modal */}
      {waParty && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg w-full max-w-lg max-h-[92vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 bg-[#0B2545] text-white">
              <h3 className="text-sm font-semibold">
                Payment Reminder & Statement — {waParty.name}
              </h3>
              <button
                type="button"
                onClick={() => setWaParty(null)}
                className="p-1 text-slate-300 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3.5 overflow-y-auto text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-700">Message</span>
                <button
                  type="button"
                  onClick={handleQuickDraftReminder}
                  disabled={waLoading}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-[#1A73E8] hover:bg-blue-50 rounded"
                >
                  <Sparkles className="w-3 h-3" />
                  Refresh Draft
                </button>
              </div>
              <textarea
                rows={4}
                value={waMsg}
                onChange={(e) => setWaMsg(e.target.value)}
                className="w-full p-3 border border-slate-200 rounded text-xs"
              />
              {reminderPreviewUrl && (
                <div className="border border-slate-200 rounded p-2 bg-slate-50 flex justify-center">
                  <img
                    src={reminderPreviewUrl}
                    alt="Reminder card preview"
                    className="max-h-48 rounded"
                  />
                </div>
              )}
              {pdfNotice && (
                <p className="text-[11px] text-emerald-700 font-medium">{pdfNotice}</p>
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(waMsg).catch(() => {});
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1800);
                  }}
                  className="inline-flex items-center gap-1 px-3 py-2 border border-slate-200 rounded hover:bg-slate-50"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied' : 'Copy Text'}
                </button>
                <button
                  type="button"
                  onClick={() => handleReminderImageAction('copy')}
                  disabled={imgGenerating}
                  className="inline-flex items-center gap-1 px-3 py-2 border border-slate-200 rounded hover:bg-slate-50"
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  {imgCopied ? 'Image Copied' : 'Copy Image'}
                </button>
                <button
                  type="button"
                  onClick={() => handleReminderImageAction('whatsapp')}
                  disabled={imgGenerating}
                  className="inline-flex items-center gap-1 px-3.5 py-2 font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded"
                >
                  {imgGenerating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <MessageCircle className="w-3.5 h-3.5" />}
                  WhatsApp + Image
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadPartyPdf(waParty)}
                  disabled={pdfGenerating}
                  className="inline-flex items-center gap-1 px-3 py-2 border border-slate-200 rounded hover:bg-slate-50"
                >
                  <FileText className="w-3.5 h-3.5" />
                  PDF Statement
                </button>
                <button
                  type="button"
                  onClick={() => handleAttachPdfAndSend('sms')}
                  disabled={pdfGenerating}
                  className="inline-flex items-center gap-1 px-3 py-2 font-semibold text-white bg-[#0B2545] rounded"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  SMS + PDF
                </button>
                <button
                  type="button"
                  onClick={() => handleAttachPdfAndSend('share')}
                  disabled={pdfGenerating}
                  className="inline-flex items-center gap-1 px-3 py-2 bg-slate-100 hover:bg-slate-200 rounded font-medium text-slate-800"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  Share PDF
                </button>
                <button
                  type="button"
                  onClick={() => handleAttachPdfAndSend('whatsapp')}
                  disabled={pdfGenerating}
                  className="inline-flex items-center gap-1 px-3 py-2 font-semibold text-white bg-slate-800 rounded"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  WhatsApp + PDF
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Invoice Preview & Delivery Challan Modal */}
      <ThermalReceiptModal
        invoice={previewInvoice}
        shop={shop}
        partyPhone={
          previewInvoice
            ? previewInvoice.partyPhone ||
              parties.find((p) => p.id === previewInvoice.partyId)?.phone
            : undefined
        }
        onClose={() => setPreviewInvoice(null)}
      />

      {/* Payment In / Payment Out Printable Receipt Modal */}
      <PaymentReceiptModal
        receipt={paymentReceipt}
        shop={shop}
        onClose={() => setPaymentReceipt(null)}
      />

      {/* Edit Sale Bill Modal */}
      {editingInvoice && (
        <EditBillModal
          key={editingInvoice.id}
          invoice={editingInvoice}
          onClose={() => setEditingInvoice(null)}
          onSaved={(updated) => {
            setEditingInvoice(null);
            notify(`Updated bill ${updated.invoiceNumber}`);
          }}
        />
      )}
      {/* Show Transaction Detail Modal (Sale / Credit Note / Purchase / Payment In / Payment Out) */}
      {viewingTxn && (
        <div
          className="fixed inset-0 z-[60] bg-slate-900/50 flex items-center justify-center p-4"
          onClick={() => setViewingTxn(null)}
        >
          <div
            className="bg-white border border-slate-200 rounded-md w-full max-w-2xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <div>
                <h3 className="text-[15px] font-semibold text-slate-900">
                  {viewingTxn.typeLabel}{' '}
                  <span className="font-mono-num text-slate-500">#{viewingTxn.number}</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {selectedParty?.name || ''} · {formatShortDate(viewingTxn.date)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewingTxn(null)}
                className="p-1.5 rounded text-slate-500 hover:bg-slate-200"
                aria-label="Close transaction details"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              <div className="grid grid-cols-3 gap-3">
                <div className="p-3 bg-slate-50 border border-slate-200 rounded">
                  <p className="text-[11px] text-slate-500">Total Amount</p>
                  <p className="text-sm font-bold font-mono-num text-slate-900 mt-0.5">
                    {formatINR(viewingTxn.total)}
                  </p>
                </div>
                <div className="p-3 bg-slate-50 border border-slate-200 rounded">
                  <p className="text-[11px] text-slate-500">Paid / Settled</p>
                  <p className="text-sm font-bold font-mono-num text-emerald-700 mt-0.5">
                    {formatINR(Math.max(0, round2(viewingTxn.total - viewingTxn.balance)))}
                  </p>
                </div>
                <div className="p-3 bg-slate-50 border border-slate-200 rounded">
                  <p className="text-[11px] text-slate-500">Balance Due</p>
                  <p
                    className={`text-sm font-bold font-mono-num mt-0.5 ${
                      viewingTxn.balance > 0.01 ? 'text-rose-600' : 'text-emerald-700'
                    }`}
                  >
                    {formatINR(viewingTxn.balance)}
                  </p>
                </div>
              </div>

              {viewingTxn.invoice && (
                <div className="space-y-3">
                  <div className="border border-slate-200 rounded overflow-hidden">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                          <th className="py-2 px-3">Item</th>
                          <th className="py-2 px-3 text-right">Qty</th>
                          <th className="py-2 px-3 text-right">Rate</th>
                          <th className="py-2 px-3 text-right">Tax</th>
                          <th className="py-2 px-3 text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {viewingTxn.invoice.lineItems.map((line, idx) => (
                          <tr key={`${line.itemId}_${idx}`}>
                            <td className="py-2 px-3 font-medium text-slate-800">{line.name}</td>
                            <td className="py-2 px-3 text-right font-mono-num">
                              {line.qty} {line.unit}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-num">
                              {formatINR(line.rate)}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-num">
                              {formatINR((line.cgst || 0) + (line.sgst || 0) + (line.igst || 0))}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-num font-semibold">
                              {formatINR(line.lineTotal)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {viewingTxn.invoice.termsAndConditions && (
                    <p className="text-slate-600 bg-slate-50 border border-slate-200 rounded px-3 py-2">
                      <strong>Notes:</strong> {viewingTxn.invoice.termsAndConditions}
                    </p>
                  )}
                </div>
              )}

              {viewingTxn.purchase && (
                <div className="space-y-3">
                  <div className="border border-slate-200 rounded overflow-hidden">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                          <th className="py-2 px-3">Item</th>
                          <th className="py-2 px-3 text-right">Qty</th>
                          <th className="py-2 px-3 text-right">Cost/Unit</th>
                          <th className="py-2 px-3 text-right">GST%</th>
                          <th className="py-2 px-3 text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {viewingTxn.purchase.items.map((line, idx) => (
                          <tr key={`${line.itemId || line.name}_${idx}`}>
                            <td className="py-2 px-3 font-medium text-slate-800">{line.name}</td>
                            <td className="py-2 px-3 text-right font-mono-num">
                              {line.qty} {line.unit}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-num">
                              {formatINR(line.purchaseRate)}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-num">
                              {line.gstRate || 0}%
                            </td>
                            <td className="py-2 px-3 text-right font-mono-num font-semibold">
                              {formatINR(line.lineTotal)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {(viewingTxn.purchase.transportRef || viewingTxn.purchase.notes) && (
                    <div className="bg-slate-50 border border-slate-200 rounded px-3 py-2 space-y-1 text-slate-600">
                      {viewingTxn.purchase.transportRef && (
                        <p>
                          <strong>LR / Transport Ref:</strong> {viewingTxn.purchase.transportRef}
                        </p>
                      )}
                      {viewingTxn.purchase.notes && (
                        <p>
                          <strong>Notes:</strong> {viewingTxn.purchase.notes}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {viewingTxn.khataTxn && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 border border-slate-200 rounded p-3.5">
                  <div>
                    <p className="text-[11px] text-slate-500">Payment Type</p>
                    <p className="font-semibold text-slate-900 mt-0.5">{viewingTxn.typeLabel}</p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Payment Mode</p>
                    <p className="font-semibold text-slate-900 uppercase mt-0.5">
                      {viewingTxn.khataTxn.mode}
                      {viewingTxn.khataTxn.chequeNo ? ` (#${viewingTxn.khataTxn.chequeNo})` : ''}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Date</p>
                    <p className="font-mono-num text-slate-900 mt-0.5">
                      {formatShortDate(viewingTxn.khataTxn.date)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Note / Reference</p>
                    <p className="text-slate-900 mt-0.5">{viewingTxn.khataTxn.note || '—'}</p>
                  </div>
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-slate-200 bg-white flex flex-wrap items-center justify-end gap-2">
              {viewingTxn.invoice && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const inv = viewingTxn.invoice!;
                      setViewingTxn(null);
                      setPreviewInvoice(inv);
                    }}
                    className="h-9 px-3 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-50"
                  >
                    Preview
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenInvoicePdf(viewingTxn.invoice!)}
                    className="h-9 px-3 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-50"
                  >
                    Open PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePrintInvoice(viewingTxn.invoice!)}
                    className="h-9 px-3 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-50"
                  >
                    Print
                  </button>
                </>
              )}
              {viewingTxn.khataTxn && (
                <button
                  type="button"
                  onClick={() => {
                    const kt = viewingTxn.khataTxn!;
                    setViewingTxn(null);
                    setPaymentReceipt(buildPaymentReceiptFromKhata(kt, selectedParty));
                  }}
                  className="h-9 px-3.5 text-xs font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded inline-flex items-center gap-1.5"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print Receipt
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const target = viewingTxn;
                  setViewingTxn(null);
                  openEditForTxnRow(target);
                }}
                className="h-9 px-4 text-xs font-semibold text-white bg-[#0070E0] hover:bg-[#005CC0] rounded inline-flex items-center gap-1.5"
              >
                <Edit3 className="w-3.5 h-3.5" />
                Edit Transaction
              </button>
              <button
                type="button"
                onClick={() => setViewingTxn(null)}
                className="h-9 px-3.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Purchase Transaction Modal */}
      {editingPurchase && (
        <div
          className="fixed inset-0 z-[60] bg-slate-900/50 flex items-center justify-center p-4"
          onClick={() => setEditingPurchase(null)}
        >
          <form
            onSubmit={handleSavePurchaseEdit}
            onClick={(e) => e.stopPropagation()}
            className="bg-white border border-slate-200 rounded-md w-full max-w-md shadow-2xl overflow-hidden text-xs"
          >
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <h3 className="text-[14px] font-semibold text-slate-900">
                Edit Purchase Transaction
              </h3>
              <button
                type="button"
                onClick={() => setEditingPurchase(null)}
                className="p-1 rounded text-slate-500 hover:bg-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3.5">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded flex items-center justify-between">
                <span className="text-slate-600 font-medium">{editingPurchase.supplierName}</span>
                <span className="font-mono-num font-bold text-slate-900">
                  Total {formatINR(editingPurchase.grandTotal)}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">Bill Number</span>
                  <input
                    type="text"
                    value={purEditNumber}
                    onChange={(e) => setPurEditNumber(e.target.value)}
                    className="w-full h-9 px-3 border border-slate-300 rounded font-mono-num focus:outline-none focus:border-[#0070E0]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">Bill Date</span>
                  <input
                    type="date"
                    value={purEditDate}
                    onChange={(e) => setPurEditDate(e.target.value)}
                    className="w-full h-9 px-3 border border-slate-300 rounded font-mono-num focus:outline-none focus:border-[#0070E0]"
                  />
                </label>
              </div>
              {editingPurchase.docType !== 'purchase_order' && (
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">Paid Amount (₹)</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    max={editingPurchase.grandTotal}
                    value={purEditPaid}
                    onChange={(e) => setPurEditPaid(e.target.value)}
                    className="w-full h-9 px-3 border border-slate-300 rounded font-mono-num focus:outline-none focus:border-[#0070E0]"
                  />
                  <span className="text-[11px] text-slate-500 font-mono-num">
                    New Balance Due:{' '}
                    {formatINR(
                      Math.max(0, round2(editingPurchase.grandTotal - (Number(purEditPaid) || 0))),
                    )}
                  </span>
                </label>
              )}
              <label className="block space-y-1">
                <span className="font-medium text-slate-700">Transport / LR Ref</span>
                <input
                  type="text"
                  value={purEditTransport}
                  onChange={(e) => setPurEditTransport(e.target.value)}
                  className="w-full h-9 px-3 border border-slate-300 rounded focus:outline-none focus:border-[#0070E0]"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-slate-700">Notes</span>
                <textarea
                  rows={2}
                  value={purEditNotes}
                  onChange={(e) => setPurEditNotes(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded focus:outline-none focus:border-[#0070E0]"
                />
              </label>
            </div>
            <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingPurchase(null)}
                className="h-9 px-3.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="h-9 px-4 text-xs font-semibold text-white bg-[#0070E0] hover:bg-[#005CC0] rounded"
              >
                Save Changes
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
