import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRightLeft,
  Brain,
  Calculator,
  Camera,
  CheckCircle2,
  ChevronDown,
  ClipboardPaste,
  Edit3,
  Eye,
  EyeOff,
  FilePlus2,
  FileText,
  History,
  IndianRupee,
  Loader2,
  Plus,
  Printer,
  Search,
  Settings,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { usePosStore } from '../contexts/PosStoreContext';
import { useColorTheme } from '../contexts/ThemeContext';
import {
  BillingMode,
  InventoryItem,
  PurchaseDocType,
  PurchaseLineItem,
  PurchaseRecord,
  TaxMode,
  UnitType,
} from '../types/pos';
import { formatINR, getAllUnits, round2, todayISO } from '../utils/posMath';
import { AddItemModal } from '../components/AddItemModal';
import { MiraCameraCaptureModal } from '../components/MiraCameraCaptureModal';
import { MiraMemoryModal } from '../components/MiraMemoryModal';
import { MobilePurchaseView } from '../components/MobilePurchaseView';
import { PaymentReceiptModal } from '../components/PaymentReceiptModal';
import {
  PaymentReceiptData,
  buildPaymentReceiptFromKhata,
} from '../utils/paymentReceipt';
import {
  AppliedMiraScan,
  applyMiraMemoryToScan,
  extractMiraCorrections,
  MiraScanResultPayload,
} from '../utils/miraPurchaseMemory';
import { extractImageFromClipboardData } from '../utils/productImages';
import { handleSpaceAsTab } from '../utils/keyboardNav';

const GST_RATES = [0, 5, 12, 18, 28];

const INDIAN_STATES: Array<{ code: string; name: string }> = [
  { code: '27', name: 'Maharashtra' },
  { code: '07', name: 'Delhi' },
  { code: '24', name: 'Gujarat' },
  { code: '29', name: 'Karnataka' },
  { code: '33', name: 'Tamil Nadu' },
  { code: '09', name: 'Uttar Pradesh' },
  { code: '06', name: 'Haryana' },
  { code: '08', name: 'Rajasthan' },
  { code: '19', name: 'West Bengal' },
  { code: '36', name: 'Telangana' },
  { code: '23', name: 'Madhya Pradesh' },
  { code: '03', name: 'Punjab' },
  { code: '32', name: 'Kerala' },
];

type PurchaseTab = PurchaseDocType | 'payment_out';
type PurchasePaymentType = 'cash' | 'upi' | 'bank' | 'credit';

interface EditablePurchaseRow extends PurchaseLineItem {
  discountPct: number;
  rawExtractedName?: string;
  rawExtractedUnit?: UnitType;
  rawExtractedQty?: number;
  rawExtractedHsn?: string;
  rawExtractedGst?: number;
  memoryApplied?: boolean;
}

interface PurchaseEntryViewProps {
  initialOpenScan?: boolean;
  onConsumedInitialScan?: () => void;
  onClose?: () => void;
}

function emptyRow(overrides?: Partial<EditablePurchaseRow>): EditablePurchaseRow {
  return {
    itemId: '',
    name: '',
    hsnCode: '2106',
    batchNo: 'NEW-01',
    expiryDate: '2027-12-31',
    qty: 1,
    unit: 'PCS',
    purchaseRate: 0,
    mrp: 0,
    gstRate: 5,
    discountPct: 0,
    lineTotal: 0,
    ...overrides,
  };
}

function calcPurchaseRowMetrics(
  qty: number,
  rate: number,
  discountPct: number,
  gstRate: number,
  taxMode: TaxMode,
  billingMode: BillingMode = 'gst',
) {
  const q = Math.max(0, Number(qty) || 0);
  const r = Math.max(0, Number(rate) || 0);
  const dPct = Math.min(100, Math.max(0, Number(discountPct) || 0));
  const g = billingMode === 'non_gst' ? 0 : Math.max(0, Number(gstRate) || 0);

  const gross = round2(q * r);
  const discountAmount = round2(gross * (dPct / 100));
  const netBase = round2(gross - discountAmount);

  if (taxMode === 'inclusive') {
    const lineTotal = netBase;
    const taxable = g > 0 ? round2(lineTotal / (1 + g / 100)) : lineTotal;
    const taxAmount = round2(lineTotal - taxable);
    return { taxable, discountAmount, taxAmount, lineTotal };
  }
  const taxAmount = round2(netBase * (g / 100));
  const lineTotal = round2(netBase + taxAmount);
  return { taxable: netBase, discountAmount, taxAmount, lineTotal };
}

async function prepareBillFileForScan(
  file: Blob,
  fileName?: string,
): Promise<{ dataUrl: string; base64: string; mimeType: string; isPdf: boolean }> {
  const rawType = (file.type || '').toLowerCase();
  const isPdf = rawType === 'application/pdf' || Boolean(fileName?.toLowerCase().endsWith('.pdf'));

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected purchase bill file.'));
    reader.readAsDataURL(file);
  });

  if (isPdf) {
    if (file.size > 6 * 1024 * 1024) {
      throw new Error('PDF exceeds 6 MB limit. Please upload a smaller PDF or take a photo of the bill.');
    }
    const commaIdx = dataUrl.indexOf(',');
    return {
      dataUrl,
      base64: commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl,
      mimeType: 'application/pdf',
      isPdf: true,
    };
  }

  const optimizedUrl = await new Promise<string>((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(dataUrl);
    img.onload = () => {
      const renderAt = (maxDim: number, quality: number) => {
        const w = img.width || 1;
        const h = img.height || 1;
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const tw = Math.max(1, Math.round(w * scale));
        const th = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = tw;
        canvas.height = th;
        const ctx = canvas.getContext('2d');
        if (!ctx) return dataUrl;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, tw, th);
        ctx.drawImage(img, 0, 0, tw, th);
        return canvas.toDataURL('image/jpeg', quality);
      };

      let out = renderAt(1600, 0.84);
      if (out.length > 1_800_000) {
        out = renderAt(1280, 0.72);
      }
      resolve(out);
    };
    img.src = dataUrl;
  });

  const commaIdx = optimizedUrl.indexOf(',');
  const headerMime = optimizedUrl.match(/^data:([^;]+);/)?.[1] || file.type || 'image/jpeg';
  return {
    dataUrl: optimizedUrl,
    base64: commaIdx >= 0 ? optimizedUrl.slice(commaIdx + 1) : optimizedUrl,
    mimeType: headerMime,
    isPdf: false,
  };
}

export function PurchaseEntryView({
  initialOpenScan,
  onConsumedInitialScan,
  onClose,
}: PurchaseEntryViewProps) {
  const {
    dbState,
    activeStaff,
    savePurchaseEntry,
    updatePurchaseEntry,
    convertPurchaseOrderToBill,
    recordKhataPayment,
    saveParty,
    saveItem,
    saveMiraMemoryCorrections,
    deleteMiraMemoryRule,
    clearMiraMemory,
  } = usePosStore();
  const { theme } = useColorTheme();
  const { parties, items, purchases, shop, miraMemory } = dbState;
  const allUnits = useMemo(() => getAllUnits(shop.customUnits), [shop.customUnits]);

  const currentMemory = useMemo(
    () => miraMemory || { supplierRules: [], itemRules: [] },
    [miraMemory],
  );
  const totalMemoryRules = currentMemory.supplierRules.length + currentMemory.itemRules.length;

  const suppliers = useMemo(() => parties.filter((p) => p.kind === 'supplier'), [parties]);

  const shopDefaultMode: BillingMode = shop.defaultBillingMode === 'gst' ? 'gst' : 'non_gst';
  const [modeTab, setModeTab] = useState<PurchaseTab>('purchase_bill');
  const [billingMode, setBillingMode] = useState<BillingMode>(shopDefaultMode);
  const [taxMode, setTaxMode] = useState<TaxMode>('exclusive');
  const [supplierId, setSupplierId] = useState<string>('');
  const [customSupplierName, setCustomSupplierName] = useState('');
  const [supplierGstin, setSupplierGstin] = useState('');
  const [stateCode, setStateCode] = useState<string>('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(todayISO());
  const [paymentType, setPaymentType] = useState<PurchasePaymentType>('cash');
  const [paidAmount, setPaidAmount] = useState('');
  const [paidTouched, setPaidTouched] = useState<boolean>(false);
  const [roundOffEnabled, setRoundOffEnabled] = useState<boolean>(true);
  const [transportRef, setTransportRef] = useState('');
  const [notes, setNotes] = useState('');
  const [descriptionOpen, setDescriptionOpen] = useState(false);
  const [rows, setRows] = useState<EditablePurchaseRow[]>([]);

  // Inline "Add Item" row state matching screenshot 2
  const [inlineSearchText, setInlineSearchText] = useState('');
  const [inlineDropdownOpen, setInlineDropdownOpen] = useState(false);
  const [inlineHighlightIdx, setInlineHighlightIdx] = useState(0);
  const [dropdownCoords, setDropdownCoords] = useState<{
    top: number;
    left: number;
    width: number;
    maxH: number;
  } | null>(null);
  const [qtyDrafts, setQtyDrafts] = useState<Record<number, string>>({});

  // Supplier dropdown state
  const [supplierDropdownOpen, setSupplierDropdownOpen] = useState(false);
  const [supplierQuery, setSupplierQuery] = useState('');

  // Quick Calculator popover state
  const [calcOpen, setCalcOpen] = useState(false);
  const [calcExpr, setCalcExpr] = useState('');
  const [payOutReceipt, setPayOutReceipt] = useState<PaymentReceiptData | null>(null);
  const printPayOutAfterSaveRef = useRef(false);

  // Scan & Record + Mira AI state
  const [ocrOpen, setOcrOpen] = useState<boolean>(Boolean(initialOpenScan));
  const [cameraModalOpen, setCameraModalOpen] = useState(false);
  const [memoryModalOpen, setMemoryModalOpen] = useState(false);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [saveMenuOpen, setSaveMenuOpen] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [showBillPreview, setShowBillPreview] = useState(true);
  const [zoomedBillOpen, setZoomedBillOpen] = useState(false);
  const [scanPreview, setScanPreview] = useState<{
    url: string;
    isPdf: boolean;
    fileName: string;
  } | null>(null);
  const [scanSnapshot, setScanSnapshot] = useState<AppliedMiraScan | null>(null);

  // Settings & modals
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showBatchCols, setShowBatchCols] = useState(false);
  const [addItemModalOpen, setAddItemModalOpen] = useState(false);
  const [targetRowIdx, setTargetRowIdx] = useState<number | null>(null);
  const lastCreatedItemRef = useRef<InventoryItem | null>(null);

  // Payment-Out state
  const [payOutSupplierId, setPayOutSupplierId] = useState<string>(suppliers[0]?.id || '');
  const [payOutAmount, setPayOutAmount] = useState('');
  const [payOutMode, setPayOutMode] = useState<'cash' | 'upi' | 'bank'>('upi');
  const [payOutDate, setPayOutDate] = useState(todayISO());
  const [payOutNote, setPayOutNote] = useState('');

  // History filter & edit modal
  const [historyFilter, setHistoryFilter] = useState<'all' | PurchaseDocType>('all');
  const [editingHistoryPur, setEditingHistoryPur] = useState<PurchaseRecord | null>(null);
  const [editPurBillNo, setEditPurBillNo] = useState('');
  const [editPurDate, setEditPurDate] = useState('');
  const [editPurPaid, setEditPurPaid] = useState('');
  const [editPurTransport, setEditPurTransport] = useState('');
  const [editPurNotes, setEditPurNotes] = useState('');

  // AI OCR status
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrStatus, setOcrStatus] = useState('');
  const [ocrError, setOcrError] = useState('');
  const [saveNotice, setSaveNotice] = useState('');

  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastScanFileRef = useRef<{ file: Blob; fileName?: string } | null>(null);
  const inlineCellRef = useRef<HTMLDivElement | null>(null);
  const inlineItemSearchRef = useRef<HTMLInputElement | null>(null);
  const inlineOptionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const lastQtyInputRef = useRef<HTMLInputElement | null>(null);
  const saveMenuRef = useRef<HTMLDivElement | null>(null);
  const supplierPickerRef = useRef<HTMLDivElement | null>(null);
  const calcRef = useRef<HTMLDivElement | null>(null);

  const isCashMode = paymentType !== 'credit';

  const updateDropdownPosition = useCallback(() => {
    const el = inlineItemSearchRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const maxW = Math.min(840, Math.max(360, window.innerWidth - rect.left - 120));
    const maxH = Math.min(370, Math.max(200, window.innerHeight - rect.bottom - 88));
    setDropdownCoords({
      top: rect.bottom + 2,
      left: Math.max(8, rect.left),
      width: maxW,
      maxH,
    });
  }, []);

  useEffect(() => {
    if (initialOpenScan) {
      setOcrOpen(true);
      setModeTab('purchase_bill');
      onConsumedInitialScan?.();
    }
  }, [initialOpenScan, onConsumedInitialScan]);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (saveMenuRef.current && !saveMenuRef.current.contains(e.target as Node)) {
        setSaveMenuOpen(false);
      }
      if (supplierPickerRef.current && !supplierPickerRef.current.contains(e.target as Node)) {
        setSupplierDropdownOpen(false);
      }
      if (calcRef.current && !calcRef.current.contains(e.target as Node)) {
        setCalcOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, []);

  useEffect(() => {
    if (!inlineDropdownOpen) return;
    updateDropdownPosition();
    const onReposition = () => updateDropdownPosition();
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    return () => {
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }, [inlineDropdownOpen, rows.length, updateDropdownPosition]);

  const selectedSupplier = useMemo(
    () => suppliers.find((s) => s.id === supplierId) || null,
    [suppliers, supplierId],
  );

  const selectedPayOutSupplier = useMemo(
    () => suppliers.find((s) => s.id === payOutSupplierId) || suppliers[0] || null,
    [suppliers, payOutSupplierId],
  );

  const filteredSuppliers = useMemo(() => {
    const q = supplierQuery.trim().toLowerCase();
    if (!q) return suppliers;
    return suppliers.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.phone || '').includes(q) ||
        (s.gstin || '').toLowerCase().includes(q),
    );
  }, [suppliers, supplierQuery]);

  const dropdownItems = useMemo(() => {
    const q = inlineSearchText.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (it) =>
        it.name.toLowerCase().includes(q) ||
        it.aliases.toLowerCase().includes(q) ||
        it.barcode.toLowerCase().includes(q) ||
        it.sku.toLowerCase().includes(q),
    );
  }, [items, inlineSearchText]);

  const rowComputed = useMemo(
    () =>
      rows.map((r) => ({
        row: r,
        metrics: calcPurchaseRowMetrics(
          r.qty,
          r.purchaseRate,
          r.discountPct,
          r.gstRate,
          taxMode,
          billingMode,
        ),
      })),
    [rows, taxMode, billingMode],
  );

  const totals = useMemo(() => {
    let totalQty = 0;
    let totalDiscount = 0;
    let totalTax = 0;
    let grandTotal = 0;
    for (const { row, metrics } of rowComputed) {
      if (!row.name.trim() && row.purchaseRate <= 0) continue;
      totalQty += Number(row.qty) || 0;
      totalDiscount += metrics.discountAmount;
      totalTax += metrics.taxAmount;
      grandTotal += metrics.lineTotal;
    }
    const gTotal = round2(grandTotal);
    const roundDelta = roundOffEnabled ? round2(Math.round(gTotal) - gTotal) : 0;
    const netPayable = round2(gTotal + roundDelta);
    return {
      totalQty: round2(totalQty),
      totalDiscount: round2(totalDiscount),
      totalTax: round2(totalTax),
      grandTotal: gTotal,
      roundDelta,
      netPayable,
    };
  }, [rowComputed, roundOffEnabled]);

  const effectivePaidDisplay = useMemo(() => {
    if (modeTab !== 'purchase_bill') return 0;
    if (paidTouched) {
      return Math.min(totals.netPayable, Math.max(0, round2(Number(paidAmount) || 0)));
    }
    return paymentType === 'credit' ? 0 : totals.netPayable;
  }, [modeTab, paidTouched, paidAmount, paymentType, totals.netPayable]);

  const balanceDueDisplay = useMemo(
    () => round2(Math.max(0, totals.netPayable - effectivePaidDisplay)),
    [totals.netPayable, effectivePaidDisplay],
  );

  const filteredPurchases = useMemo(() => {
    if (historyFilter === 'all') return purchases;
    return purchases.filter((p) => (p.docType || 'purchase_bill') === historyFilter);
  }, [purchases, historyFilter]);

  function openEditHistoryPurchase(pur: PurchaseRecord) {
    setEditingHistoryPur(pur);
    setEditPurBillNo(pur.invoiceNumber || '');
    setEditPurDate(pur.invoiceDate || todayISO());
    setEditPurPaid(String(pur.paidAmount ?? 0));
    setEditPurTransport(pur.transportRef || '');
    setEditPurNotes(pur.notes || '');
  }

  function handleSaveHistoryPurchaseEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingHistoryPur) return;
    const paid = Number(editPurPaid);
    const updated = updatePurchaseEntry({
      purchaseId: editingHistoryPur.id,
      invoiceNumber: editPurBillNo.trim() || editingHistoryPur.invoiceNumber,
      invoiceDate: editPurDate || editingHistoryPur.invoiceDate,
      paidAmount: Number.isFinite(paid) ? paid : editingHistoryPur.paidAmount,
      transportRef: editPurTransport.trim() || undefined,
      notes: editPurNotes.trim() || undefined,
    });
    if (updated) {
      setSaveNotice(`Updated ${updated.invoiceNumber} successfully.`);
    }
    setEditingHistoryPur(null);
  }

  function switchTab(next: PurchaseTab) {
    setModeTab(next);
    setSaveNotice('');
    setOcrError('');
    if (next === 'purchase_order') {
      const prefix = shop.docPrefixes?.purchase_order || 'PO';
      const no = shop.nextDocNos?.purchase_order || 101;
      setInvoiceNumber(`${prefix}-${String(no).padStart(4, '0')}`);
    } else if (next === 'debit_note') {
      const prefix = shop.docPrefixes?.debit_note || 'DN';
      const no = shop.nextDocNos?.debit_note || 1;
      setInvoiceNumber(`${prefix}-${String(no).padStart(4, '0')}`);
    } else if (next === 'purchase_bill') {
      setInvoiceNumber('');
    }
  }

  function handleSelectSupplier(id: string) {
    setSupplierId(id);
    const found = suppliers.find((s) => s.id === id);
    if (found) {
      setSupplierGstin(found.gstin || '');
      if (found.stateCode) setStateCode(found.stateCode);
    } else {
      setSupplierGstin('');
    }
    setSupplierDropdownOpen(false);
    setSupplierQuery('');
  }

  function handleBillingModeChange(nextMode: BillingMode) {
    setBillingMode(nextMode);
    setRows((prev) =>
      prev.map((r) => ({
        ...r,
        lineTotal: calcPurchaseRowMetrics(
          r.qty,
          r.purchaseRate,
          r.discountPct,
          r.gstRate,
          taxMode,
          nextMode,
        ).lineTotal,
      })),
    );
  }

  function handleTaxModeChange(nextTaxMode: TaxMode) {
    setTaxMode(nextTaxMode);
    setRows((prev) =>
      prev.map((r) => ({
        ...r,
        lineTotal: calcPurchaseRowMetrics(
          r.qty,
          r.purchaseRate,
          r.discountPct,
          r.gstRate,
          nextTaxMode,
          billingMode,
        ).lineTotal,
      })),
    );
  }

  function updateRow(idx: number, patch: Partial<EditablePurchaseRow>) {
    setRows((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const next = { ...row, ...patch };
        next.lineTotal = calcPurchaseRowMetrics(
          next.qty,
          next.purchaseRate,
          next.discountPct,
          next.gstRate,
          taxMode,
          billingMode,
        ).lineTotal;
        return next;
      }),
    );
  }

  function updateRowRateFromAmount(idx: number, targetTotal: number) {
    const row = rows[idx];
    if (!row || row.qty <= 0 || !Number.isFinite(targetTotal) || targetTotal < 0) return;
    const g = billingMode === 'non_gst' ? 0 : Math.max(0, row.gstRate || 0);
    const taxFactor = taxMode === 'exclusive' && g > 0 ? 1 + g / 100 : 1;
    const discFactor = Math.max(0.0001, 1 - Math.min(100, Math.max(0, row.discountPct || 0)) / 100);
    const nextRate = round2(targetTotal / (row.qty * taxFactor * discFactor));
    updateRow(idx, { purchaseRate: nextRate });
  }

  function addCatalogItemAsRow(it: InventoryItem) {
    setRows((prev) => {
      const existingIdx = prev.findIndex((r) => r.itemId && r.itemId === it.id);
      if (existingIdx >= 0) {
        return prev.map((r, i) => {
          if (i !== existingIdx) return r;
          const nextQty = Number(((r.qty || 0) + 1).toFixed(3));
          return {
            ...r,
            qty: nextQty,
            lineTotal: calcPurchaseRowMetrics(
              nextQty,
              r.purchaseRate,
              r.discountPct,
              r.gstRate,
              taxMode,
              billingMode,
            ).lineTotal,
          };
        });
      }
      const nextRow = emptyRow({
        itemId: it.id,
        name: it.name,
        hsnCode: it.hsnCode || '2106',
        batchNo: it.batchNo || 'NEW-01',
        expiryDate: it.expiryDate || '2027-12-31',
        qty: 1,
        unit: it.unit,
        purchaseRate: it.unitCost || 0,
        mrp: it.mrp || 0,
        gstRate: it.gstRate ?? 5,
        discountPct: 0,
        lineTotal: calcPurchaseRowMetrics(
          1,
          it.unitCost || 0,
          0,
          it.gstRate ?? 5,
          taxMode,
          billingMode,
        ).lineTotal,
      });
      return [...prev, nextRow];
    });
    setInlineSearchText('');
    setInlineHighlightIdx(0);
    setInlineDropdownOpen(false);
    setTimeout(() => {
      lastQtyInputRef.current?.focus();
      lastQtyInputRef.current?.select();
    }, 0);
  }

  function addCustomItemRow(typedName?: string) {
    const clean = (typedName ?? inlineSearchText).trim();
    const nextRow = emptyRow({
      name: clean || 'Custom Item',
      purchaseRate: 0,
      gstRate: billingMode === 'non_gst' ? 0 : 5,
    });
    setRows((prev) => [...prev, nextRow]);
    setInlineSearchText('');
    setInlineDropdownOpen(false);
    setTimeout(() => {
      lastQtyInputRef.current?.focus();
      lastQtyInputRef.current?.select();
    }, 0);
  }

  function removeRow(idx: number) {
    setRows((prev) => prev.filter((_, i) => i !== idx));
    setQtyDrafts({});
  }

  function resetForm() {
    setRows([]);
    setQtyDrafts({});
    setInlineSearchText('');
    setInlineDropdownOpen(false);
    setPaymentType('cash');
    setPaidTouched(false);
    setPaidAmount('');
    setTransportRef('');
    setNotes('');
    setDescriptionOpen(false);
    setInvoiceNumber('');
    setScanPreview(null);
    setScanSnapshot(null);
    setOcrStatus('');
    setOcrError('');
    setSaveMenuOpen(false);
    inlineItemSearchRef.current?.focus();
  }

  // Evaluate safe simple arithmetic in calculator popover
  function evalCalc() {
    const cleaned = calcExpr.replace(/[^0-9+\-*/().\s]/g, '').trim();
    if (!cleaned) return;
    try {
      const fn = new Function(`"use strict"; return (${cleaned});`);
      const res = fn();
      if (typeof res === 'number' && Number.isFinite(res)) {
        setCalcExpr(String(round2(res)));
      }
    } catch {
      // ignore invalid expression
    }
  }

  // Keyboard shortcuts F1 Reset, F2 Focus Item Search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        addItemModalOpen ||
        cameraModalOpen ||
        memoryModalOpen ||
        historyModalOpen ||
        zoomedBillOpen
      ) {
        return;
      }
      if (e.key === 'F1') {
        e.preventDefault();
        resetForm();
      } else if (e.key === 'F2') {
        e.preventDefault();
        updateDropdownPosition();
        inlineItemSearchRef.current?.focus();
        setInlineDropdownOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const processBillFile = useCallback(
    async (file: Blob, fileName?: string) => {
      lastScanFileRef.current = { file, fileName };
      setOcrError('');
      setOcrStatus('');
      setSaveNotice('');
      setOcrLoading(true);
      setModeTab('purchase_bill');
      setOcrOpen(true);

      try {
        const prepared = await prepareBillFileForScan(file, fileName);
        setScanPreview({
          url: prepared.dataUrl,
          isPdf: prepared.isPdf,
          fileName: fileName || (prepared.isPdf ? 'purchase-bill.pdf' : 'purchase-bill.jpg'),
        });
        setShowBillPreview(true);

        const compactCatalog = items.slice(0, 120).map((it) => ({
          id: it.id,
          name: it.name,
          hsnCode: it.hsnCode,
          unit: it.unit,
          gstRate: it.gstRate,
          mrp: it.mrp,
        }));
        const compactSuppliers = suppliers.slice(0, 50).map((s) => ({
          id: s.id,
          name: s.name,
          gstin: s.gstin || '',
          stateCode: s.stateCode,
        }));

        const res = await fetch('/api/ai/purchase-ocr', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fileBase64: prepared.base64,
            mimeType: prepared.mimeType,
            catalog: compactCatalog,
            suppliers: compactSuppliers,
            miraMemory: currentMemory,
          }),
        });

        const rawResponseText = await res.text();
        let json: (MiraScanResultPayload & { error?: string }) | null = null;
        try {
          json = JSON.parse(rawResponseText) as MiraScanResultPayload & { error?: string };
        } catch {
          if (res.status === 413) {
            throw new Error(
              'Bill image or PDF is too large for upload. Please try a compressed photo or smaller PDF.',
            );
          }
          if (res.status === 504 || res.status === 502 || res.status === 503) {
            throw new Error(
              'AI servers took too long or are temporarily busy. Please click Retry Scan to try again.',
            );
          }
          throw new Error(
            `Scan service returned an unexpected response (HTTP ${res.status}). Please try again.`,
          );
        }

        if (!res.ok || !json) {
          throw new Error(
            json?.error || `Mira AI could not read this purchase bill (HTTP ${res.status}).`,
          );
        }

        const applied = applyMiraMemoryToScan({
          scan: json,
          suppliers,
          items,
          memory: currentMemory,
          defaultStateCode: shop.stateCode || '27',
          fallbackTaxMode: taxMode,
        });

        setScanSnapshot(applied);
        setSupplierId(applied.supplierId);
        setCustomSupplierName(applied.customSupplierName);
        setSupplierGstin(applied.supplierGstin);
        setStateCode(applied.stateCode);
        setTaxMode(applied.taxMode);
        setBillingMode('gst');
        if (applied.invoiceNumber) setInvoiceNumber(applied.invoiceNumber);
        if (applied.invoiceDate) setInvoiceDate(applied.invoiceDate);

        if (applied.rows.length === 0) {
          setOcrError(
            'Mira AI could not find line items on this bill. Try a clearer photo/PDF or add rows manually.',
          );
        } else {
          const mappedRows: EditablePurchaseRow[] = applied.rows.map((r) => ({
            ...r,
            lineTotal: calcPurchaseRowMetrics(
              r.qty,
              r.purchaseRate,
              r.discountPct,
              r.gstRate,
              applied.taxMode,
              'gst',
            ).lineTotal,
          }));
          setRows(mappedRows);

          const rememberedPart =
            applied.memoryRulesUsedCount > 0
              ? ` · Applied ${applied.memoryRulesUsedCount} remembered rule${applied.memoryRulesUsedCount === 1 ? '' : 's'}`
              : '';
          setOcrStatus(
            `Mira AI captured ${mappedRows.length} item${mappedRows.length === 1 ? '' : 's'}, party, GST & HSN${rememberedPart}. Review & save to update stock.`,
          );
        }
      } catch (err) {
        setOcrError(err instanceof Error ? err.message : 'Purchase bill scan failed.');
      } finally {
        setOcrLoading(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    },
    [currentMemory, items, shop.stateCode, suppliers, taxMode],
  );

  // Support Ctrl+V / Cmd+V pasting a bill screenshot/photo
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (modeTab === 'payment_out' || addItemModalOpen || cameraModalOpen || memoryModalOpen) {
        return;
      }
      const imgBlob = extractImageFromClipboardData(e.clipboardData);
      if (imgBlob) {
        e.preventDefault();
        void processBillFile(imgBlob, 'pasted-purchase-bill.png');
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [addItemModalOpen, cameraModalOpen, memoryModalOpen, modeTab, processBillFile]);

  async function handlePasteBillClick() {
    setOcrError('');
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.read) {
        const clipItems = await navigator.clipboard.read();
        for (const clipItem of clipItems) {
          const imgType = clipItem.types.find((t) => t.startsWith('image/'));
          if (imgType) {
            const blob = await clipItem.getType(imgType);
            await processBillFile(blob, 'pasted-purchase-bill.png');
            return;
          }
        }
      }
      setOcrError('No image found on clipboard. Copy a bill image or screenshot, then press Ctrl+V.');
    } catch {
      setOcrError('Clipboard permission needed—press Ctrl+V (or Cmd+V) directly to scan a copied bill image.');
    }
  }

  function handleOcrFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    void processBillFile(file, file.name);
  }

  function handleDropBill(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (
      !file.type.startsWith('image/') &&
      file.type !== 'application/pdf' &&
      !file.name.toLowerCase().endsWith('.pdf')
    ) {
      setOcrError('Upload an image (JPG, PNG, WEBP) or PDF purchase bill.');
      return;
    }
    void processBillFile(file, file.name);
  }

  function handleSavePurchase(e?: React.FormEvent, action: 'save' | 'save_new' = 'save') {
    e?.preventDefault();
    if (modeTab === 'payment_out') return;
    setSaveNotice('');
    setOcrError('');

    const filteredRows = rows.filter((r) => r.name.trim() && r.qty > 0 && r.purchaseRate >= 0);
    const validRows = filteredRows.map((r) => {
      const netRate = round2(
        r.purchaseRate * (1 - Math.min(100, Math.max(0, r.discountPct)) / 100),
      );
      return {
        itemId: r.itemId,
        name: r.name,
        hsnCode: r.hsnCode,
        batchNo: r.batchNo,
        expiryDate: r.expiryDate,
        qty: r.qty,
        unit: r.unit,
        purchaseRate: netRate,
        mrp: r.mrp,
        gstRate: billingMode === 'non_gst' ? 0 : r.gstRate,
        lineTotal: r.lineTotal,
      };
    });

    if (validRows.length === 0) {
      setOcrError('Add at least one item with name and quantity before saving.');
      return;
    }

    let finalSupplierId = supplierId || '__custom__';
    const finalSupplierName = selectedSupplier?.name || customSupplierName.trim();
    if (!finalSupplierName) {
      setOcrError('Please select a Party (Supplier) before saving.');
      setSupplierDropdownOpen(true);
      return;
    }

    if (finalSupplierId === '__custom__') {
      finalSupplierId = saveParty({
        kind: 'supplier',
        segment: 'wholesale',
        name: finalSupplierName,
        phone: '',
        gstin: supplierGstin.trim().toUpperCase() || undefined,
        stateCode: stateCode || shop.stateCode || '27',
        creditLimit: 0,
        currentBalance: 0,
      });
    }

    const paid =
      modeTab === 'purchase_bill'
        ? paidTouched
          ? Math.min(totals.netPayable, Math.max(0, round2(Number(paidAmount) || 0)))
          : paymentType === 'credit'
            ? 0
            : totals.netPayable
        : 0;

    const finalBillNo =
      invoiceNumber.trim() || `PUR-${Math.floor(1000 + Math.random() * 9000)}`;

    savePurchaseEntry({
      docType: modeTab,
      taxMode,
      supplierId: finalSupplierId,
      supplierName: finalSupplierName,
      supplierGstin: supplierGstin.trim().toUpperCase(),
      invoiceNumber: finalBillNo,
      invoiceDate: invoiceDate || todayISO(),
      paidAmount: paid,
      transportRef: transportRef.trim() || undefined,
      notes: notes.trim() || undefined,
      items: validRows,
    });

    let learnedCount = 0;
    if (scanSnapshot) {
      const batch = extractMiraCorrections({
        snapshot: scanSnapshot,
        finalSupplierId,
        finalSupplierName,
        finalSupplierGstin: supplierGstin.trim().toUpperCase(),
        finalStateCode: stateCode || shop.stateCode || '27',
        finalTaxMode: taxMode,
        finalRows: filteredRows,
      });
      learnedCount = saveMiraMemoryCorrections(batch, {
        supplierRuleId: scanSnapshot.appliedSupplierRuleId,
        itemRuleIds: scanSnapshot.appliedItemRuleIds,
      });
    }

    const learnedSuffix =
      learnedCount > 0
        ? ` · Mira AI remembered ${learnedCount} correction${learnedCount === 1 ? '' : 's'}`
        : '';

    setSaveNotice(
      modeTab === 'purchase_order'
        ? `Saved PO ${finalBillNo}${learnedSuffix}`
        : modeTab === 'debit_note'
          ? `Saved Debit Note ${finalBillNo} & adjusted stock${learnedSuffix}`
          : `Saved ${finalBillNo} · ${formatINR(totals.netPayable)}${action === 'save_new' ? ' — Ready for next bill' : ''}${learnedSuffix}`,
    );

    resetForm();
    if (action !== 'save_new') {
      window.setTimeout(() => setSaveNotice(''), 3500);
    }
  }

  function handleSavePaymentOut(e: React.FormEvent) {
    e.preventDefault();
    setSaveNotice('');
    setOcrError('');
    if (!selectedPayOutSupplier) return;
    const amt = round2(Math.max(0, Number(payOutAmount) || 0));
    if (amt <= 0) {
      setOcrError('Enter a valid Payment-Out amount greater than ₹0.');
      return;
    }
    const created = recordKhataPayment({
      partyId: selectedPayOutSupplier.id,
      type: 'payment_out',
      amount: amt,
      mode: payOutMode,
      date: payOutDate || todayISO(),
      note: payOutNote.trim() || `Payment-Out to ${selectedPayOutSupplier.name}`,
    });
    const shouldPrint = printPayOutAfterSaveRef.current;
    printPayOutAfterSaveRef.current = false;
    if (shouldPrint && created) {
      const prevBal = round2(selectedPayOutSupplier.currentBalance);
      setPayOutReceipt(
        buildPaymentReceiptFromKhata(created, selectedPayOutSupplier, {
          previousBalance: prevBal,
          newBalance: round2(prevBal + amt),
        }),
      );
    }
    setSaveNotice(
      `Recorded Payment-Out of ${formatINR(amt)} to ${selectedPayOutSupplier.name} via ${payOutMode.toUpperCase()}.`,
    );
    setPayOutAmount('');
    setPayOutNote('');
  }

  const billDiff =
    scanSnapshot && scanSnapshot.billGrandTotal > 0
      ? round2(totals.netPayable - scanSnapshot.billGrandTotal)
      : 0;

  const headingLabel =
    modeTab === 'purchase_order'
      ? 'Purchase Order'
      : modeTab === 'debit_note'
        ? 'Debit Note'
        : modeTab === 'payment_out'
          ? 'Payment-Out'
          : 'Purchase';

  return (
    <div
      ref={workspaceRef}
      onKeyDown={(e) => {
        if (
          !addItemModalOpen &&
          !cameraModalOpen &&
          !memoryModalOpen &&
          !historyModalOpen &&
          !zoomedBillOpen &&
          window.innerWidth >= 768
        ) {
          handleSpaceAsTab(e, workspaceRef.current);
        }
      }}
      className="flex-1 h-full bg-[#F5F7F9] flex flex-col overflow-y-auto md:overflow-hidden"
    >
      {/* Hidden OCR file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,.pdf,application/pdf"
        onChange={handleOcrFileUpload}
        className="hidden"
        id="purchase-ocr-upload"
      />

      {/* DEDICATED TOUCH-FRIENDLY MOBILE PURCHASE INTERFACE (md:hidden) */}
      {modeTab !== 'payment_out' && (
        <MobilePurchaseView
          docType={modeTab}
          invoiceNumber={invoiceNumber}
          invoiceDate={invoiceDate}
          onInvoiceNumberChange={setInvoiceNumber}
          onInvoiceDateChange={setInvoiceDate}
          suppliers={suppliers}
          supplierId={supplierId || '__custom__'}
          customSupplierName={customSupplierName}
          onSelectSupplier={(id) => {
            setSupplierId(id);
            const found = suppliers.find((s) => s.id === id);
            if (found) {
              setSupplierGstin(found.gstin || '');
              setStateCode(found.stateCode || shop.stateCode || '27');
            }
          }}
          onCustomSupplierNameChange={setCustomSupplierName}
          transportRef={transportRef}
          onTransportRefChange={setTransportRef}
          notes={notes}
          onNotesChange={setNotes}
          stateCode={stateCode || shop.stateCode || '27'}
          onStateCodeChange={setStateCode}
          indianStates={INDIAN_STATES}
          taxMode={taxMode}
          onTaxModeChange={handleTaxModeChange}
          items={items}
          allUnits={allUnits}
          rows={rows}
          onAddLine={(line) => {
            setRows((prev) => {
              const cleaned = prev.filter((r) => r.name.trim() || r.purchaseRate > 0);
              return [...cleaned, line];
            });
          }}
          onRemoveLine={(idx) => {
            setRows((prev) => prev.filter((_, i) => i !== idx));
          }}
          onOpenNewItemModal={() => {
            setTargetRowIdx(null);
            setAddItemModalOpen(true);
          }}
          onOpenScanBill={() => setCameraModalOpen(true)}
          roundOffEnabled={roundOffEnabled}
          onRoundOffEnabledChange={setRoundOffEnabled}
          isCashPurchase={isCashMode}
          onCashPurchaseChange={(cash) => {
            setPaymentType(cash ? 'cash' : 'credit');
            setPaidTouched(false);
            setPaidAmount(cash ? '' : '0');
          }}
          paidAmount={paidAmount}
          onPaidAmountChange={(val) => {
            setPaidTouched(true);
            setPaidAmount(val);
          }}
          onSave={() => {
            handleSavePurchase();
          }}
          saveNotice={saveNotice}
          errorNotice={ocrError}
          onBack={onClose}
        />
      )}

      {/* DESKTOP PURCHASE INTERFACE MATCHING REFERENCE SCREENSHOTS */}
      <div
        className={
          modeTab !== 'payment_out'
            ? 'hidden md:flex md:flex-col md:flex-1 md:h-full md:min-h-0 md:overflow-hidden'
            : 'flex flex-col flex-1 h-full min-h-0 overflow-hidden'
        }
      >
        {/* SINGLE CLEAN WHITE HEADER BAR (Title on left + Calculator, Settings, Close X on right) */}
        <header className="h-14 px-6 bg-white border-b border-slate-200 flex items-center justify-between shrink-0 z-30">
          <h2 className="text-[19px] font-bold text-[#1E2430] tracking-tight">
            {headingLabel}
          </h2>

          <div className="flex items-center gap-5">
            {/* Calculator Icon + Popover */}
            <div ref={calcRef} className="relative">
              <button
                type="button"
                data-skip-space-nav="true"
                onClick={() => setCalcOpen((v) => !v)}
                title="Quick Calculator"
                aria-label="Quick Calculator"
                className={`p-1.5 rounded transition-colors ${
                  calcOpen ? 'bg-slate-100 text-slate-900' : 'text-[#8C939F] hover:text-slate-800'
                }`}
              >
                <Calculator className="w-[21px] h-[21px] stroke-[1.8]" />
              </button>
              {calcOpen && (
                <div className="absolute right-0 top-10 z-50 w-60 bg-white border border-slate-200 rounded-lg shadow-xl p-3 space-y-2 text-xs">
                  <input
                    type="text"
                    autoFocus
                    value={calcExpr}
                    onChange={(e) => setCalcExpr(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        evalCalc();
                      }
                    }}
                    placeholder="e.g. 12*45+18"
                    className="w-full h-9 px-2.5 text-right font-mono-num text-sm border border-slate-300 rounded focus:border-[#1A73E8] focus:outline-none"
                  />
                  <div className="grid grid-cols-4 gap-1 font-mono-num">
                    {['7', '8', '9', '/', '4', '5', '6', '*', '1', '2', '3', '-', '0', '.', 'C', '+'].map(
                      (k) => (
                        <button
                          key={k}
                          type="button"
                          onClick={() =>
                            k === 'C' ? setCalcExpr('') : setCalcExpr((p) => `${p}${k}`)
                          }
                          className="h-8 bg-slate-100 hover:bg-slate-200 rounded font-semibold text-slate-800"
                        >
                          {k}
                        </button>
                      ),
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={evalCalc}
                    className="w-full h-8 bg-[#0078FF] hover:bg-[#0066DB] text-white font-semibold rounded"
                  >
                    = Calculate
                  </button>
                </div>
              )}
            </div>

            {/* Settings Gear Icon */}
            <button
              type="button"
              data-skip-space-nav="true"
              onClick={() => setSettingsOpen((v) => !v)}
              title="Purchase Settings, History & Mira AI Tools"
              aria-label="Purchase Settings"
              className={`p-1.5 rounded transition-colors ${
                settingsOpen ? 'bg-slate-100 text-slate-900' : 'text-[#8C939F] hover:text-slate-800'
              }`}
            >
              <Settings className="w-[21px] h-[21px] stroke-[1.8]" />
            </button>

            {/* Circular Filled Gray Close (X) Button */}
            <button
              type="button"
              data-skip-space-nav="true"
              onClick={() => {
                if (onClose) {
                  onClose();
                } else {
                  resetForm();
                }
              }}
              title={onClose ? 'Close Purchase' : 'Reset Form (F1)'}
              aria-label="Close Purchase"
              className="w-6 h-6 inline-flex items-center justify-center rounded-full bg-[#8C939F] hover:bg-slate-700 text-white transition-colors"
            >
              <X className="w-3.5 h-3.5 stroke-[2.5]" />
            </button>
          </div>
        </header>

        {/* Collapsible Settings & Tools Strip (Doc Mode, GST, Batch/MRP, GSTIN, History, Memory) */}
        {settingsOpen && (
          <div className="px-6 py-2.5 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5 text-xs shrink-0 shadow-xs">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Purchase document mode"
                value={modeTab}
                onChange={(e) => switchTab(e.target.value as PurchaseTab)}
                className="h-7 px-2 bg-slate-50 border border-slate-300 rounded font-medium text-slate-700"
              >
                <option value="purchase_bill">Purchase Bill</option>
                <option value="purchase_order">Purchase Order (PO)</option>
                <option value="debit_note">Debit Note / Return</option>
                <option value="payment_out">Payment-Out</option>
              </select>

              {modeTab !== 'payment_out' && (
                <>
                  <div className="inline-flex rounded border border-slate-200 bg-slate-100 p-0.5 text-[11px] font-semibold">
                    <button
                      type="button"
                      onClick={() => handleBillingModeChange('non_gst')}
                      className={`px-2 py-0.5 rounded ${
                        billingMode === 'non_gst' ? 'bg-slate-800 text-white' : 'text-slate-600'
                      }`}
                    >
                      Without GST
                    </button>
                    <button
                      type="button"
                      onClick={() => handleBillingModeChange('gst')}
                      className={`px-2 py-0.5 rounded ${
                        billingMode === 'gst' ? 'bg-slate-800 text-white' : 'text-slate-600'
                      }`}
                    >
                      With GST
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowBatchCols((v) => !v)}
                    className={`h-7 px-2.5 rounded border font-medium ${
                      showBatchCols
                        ? 'bg-sky-50 border-sky-300 text-sky-800'
                        : 'bg-white border-slate-300 text-slate-700'
                    }`}
                  >
                    {showBatchCols ? 'Batch/MRP: On' : 'Batch & MRP'}
                  </button>

                  <input
                    type="text"
                    value={supplierGstin}
                    onChange={(e) => setSupplierGstin(e.target.value.toUpperCase())}
                    placeholder="Supplier GSTIN"
                    maxLength={15}
                    className="h-7 px-2 bg-white border border-slate-300 rounded font-mono-num w-36"
                  />

                  <input
                    type="text"
                    value={transportRef}
                    onChange={(e) => setTransportRef(e.target.value)}
                    placeholder="LR / E-Way Ref"
                    className="h-7 px-2 bg-white border border-slate-300 rounded w-36"
                  />
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setMemoryModalOpen(true)}
                className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-medium"
              >
                <Brain className="w-3.5 h-3.5" />
                Memory ({totalMemoryRules})
              </button>
              <button
                type="button"
                onClick={() => setHistoryModalOpen(true)}
                className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-medium"
              >
                <History className="w-3.5 h-3.5" />
                History ({purchases.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setTargetRowIdx(null);
                  setAddItemModalOpen(true);
                }}
                className="h-7 px-2.5 inline-flex items-center gap-1 rounded bg-[#0078FF] hover:bg-[#0066DB] text-white font-semibold"
              >
                <Plus className="w-3.5 h-3.5" />
                New Item
              </button>
            </div>
          </div>
        )}

        {/* Collapsible Mira AI Scan Panel (triggered by Camera icon below Add Description) */}
        {modeTab !== 'payment_out' && ocrOpen && (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDropBill}
            className={`px-6 py-2.5 border-b border-blue-200 transition-colors shrink-0 ${
              dragActive ? 'bg-blue-100/80' : 'bg-blue-50/70'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <Sparkles className="w-4 h-4 shrink-0 text-[#0078FF]" />
                <p className="text-xs text-slate-700 truncate">
                  <strong className="text-slate-900">Mira AI Scan:</strong> Upload photo/PDF or press Ctrl+V to auto-fill supplier, items, HSN &amp; GST.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={ocrLoading}
                  onClick={() => fileInputRef.current?.click()}
                  className="h-7 px-3 inline-flex items-center gap-1.5 text-xs font-semibold rounded bg-[#0078FF] text-white hover:bg-[#0066DB] disabled:opacity-50"
                >
                  {ocrLoading ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Reading...
                    </>
                  ) : (
                    <>
                      <Upload className="w-3.5 h-3.5" />
                      Upload Image / PDF
                    </>
                  )}
                </button>
                <button
                  type="button"
                  disabled={ocrLoading}
                  onClick={() => setCameraModalOpen(true)}
                  className="h-7 px-2.5 inline-flex items-center gap-1 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded disabled:opacity-50"
                >
                  <Camera className="w-3.5 h-3.5" />
                  Photo
                </button>
                <button
                  type="button"
                  disabled={ocrLoading}
                  onClick={() => void handlePasteBillClick()}
                  className="h-7 px-2.5 inline-flex items-center gap-1 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded disabled:opacity-50"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                  Paste
                </button>
                <button
                  type="button"
                  onClick={() => setOcrOpen(false)}
                  className="p-1 text-slate-500 hover:text-slate-800"
                  aria-label="Hide scan bar"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Alerts / Notices (only shown when active) */}
        {(ocrStatus || saveNotice || ocrError) && (
          <div className="px-6 py-1.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
            <div className="flex flex-wrap items-center gap-3">
              {ocrStatus && (
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  {ocrStatus}
                </span>
              )}
              {saveNotice && (
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  {saveNotice}
                </span>
              )}
              {ocrError && <span className="font-semibold text-rose-700">{ocrError}</span>}
            </div>
            {ocrError && lastScanFileRef.current && !ocrLoading && (
              <button
                type="button"
                onClick={() => {
                  const last = lastScanFileRef.current;
                  if (last) void processBillFile(last.file, last.fileName);
                }}
                className="px-2.5 py-0.5 text-[11px] font-semibold text-rose-700 bg-white border border-rose-300 hover:bg-rose-50 rounded shrink-0"
              >
                Retry Scan
              </button>
            )}
          </div>
        )}

        {/* Payment-Out Mode Body */}
        {modeTab === 'payment_out' ? (
          <div className="flex-1 overflow-y-auto p-6">
            <div className="max-w-5xl mx-auto bg-white border border-slate-200 rounded-lg shadow-xs p-5 grid grid-cols-1 lg:grid-cols-12 gap-5">
              <form onSubmit={handleSavePaymentOut} className="lg:col-span-7 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Supplier</label>
                    <select
                      value={payOutSupplierId}
                      onChange={(e) => {
                        setPayOutSupplierId(e.target.value);
                        const found = suppliers.find((s) => s.id === e.target.value);
                        if (found && found.currentBalance < 0) {
                          setPayOutAmount(String(Math.abs(found.currentBalance)));
                        }
                      }}
                      className="w-full h-9 px-2.5 bg-white border border-slate-300 rounded-md"
                    >
                      {suppliers.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}{' '}
                          {s.currentBalance < 0
                            ? `(Payable ₹${Math.abs(s.currentBalance)})`
                            : '(Settled)'}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">
                      Amount Paid (₹)
                    </label>
                    <input
                      type="number"
                      min="1"
                      step="any"
                      value={payOutAmount}
                      onChange={(e) => setPayOutAmount(e.target.value)}
                      placeholder="0.00"
                      className="w-full h-9 px-3 font-mono-num border border-slate-300 rounded-md"
                      required
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Payment Mode</label>
                    <select
                      value={payOutMode}
                      onChange={(e) => setPayOutMode(e.target.value as 'cash' | 'upi' | 'bank')}
                      className="w-full h-9 px-2.5 bg-white border border-slate-300 rounded-md"
                    >
                      <option value="upi">UPI</option>
                      <option value="bank">NEFT / RTGS / Bank</option>
                      <option value="cash">Cash Counter</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Payment Date</label>
                    <input
                      type="date"
                      value={payOutDate}
                      onChange={(e) => setPayOutDate(e.target.value)}
                      className="w-full h-9 px-2.5 font-mono-num border border-slate-300 rounded-md"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-semibold text-slate-600 mb-1">
                      Reference / Cheque / UTR Note
                    </label>
                    <input
                      type="text"
                      value={payOutNote}
                      onChange={(e) => setPayOutNote(e.target.value)}
                      placeholder="e.g. Settled PUR-8841 via NEFT"
                      className="w-full h-9 px-3 border border-slate-300 rounded-md"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    onClick={() => {
                      printPayOutAfterSaveRef.current = true;
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded-md"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    Save &amp; Print Receipt
                  </button>
                  <button
                    type="submit"
                    onClick={() => {
                      printPayOutAfterSaveRef.current = false;
                    }}
                    className="inline-flex items-center gap-2 px-5 py-2 text-xs font-semibold text-white bg-[#0078FF] hover:bg-[#0066DB] rounded-md"
                  >
                    <IndianRupee className="w-3.5 h-3.5" />
                    Save Payment-Out
                  </button>
                </div>
              </form>

              <div className="lg:col-span-5 bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-2.5">
                <h3 className="text-xs font-bold uppercase tracking-wide text-slate-600">
                  Supplier Payable Balances
                </h3>
                <div className="divide-y divide-slate-200">
                  {suppliers.map((s) => (
                    <div key={s.id} className="py-2 flex items-center justify-between text-xs">
                      <div>
                        <p className="font-semibold text-slate-900">{s.name}</p>
                        <p className="text-slate-500 font-mono-num text-[11px]">
                          {s.gstin || s.phone || 'Supplier'}
                        </p>
                      </div>
                      <div className="text-right">
                        {s.currentBalance < 0 ? (
                          <button
                            type="button"
                            onClick={() => {
                              setPayOutSupplierId(s.id);
                              setPayOutAmount(String(Math.abs(s.currentBalance)));
                            }}
                            className="font-mono-num font-bold text-rose-600 hover:underline"
                          >
                            Pay {formatINR(Math.abs(s.currentBalance))}
                          </button>
                        ) : (
                          <span className="font-mono-num font-semibold text-emerald-700">
                            Settled
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* MAIN SCROLLABLE #F5F7F9 CANVAS MATCHING BOTH SCREENSHOTS */}
            <div className="flex-1 overflow-y-auto flex flex-col bg-[#F5F7F9]">
              {/* Scanned Bill Preview strip (only visible when a bill is uploaded) */}
              {scanPreview && (
                <div className="px-6 py-2.5 border-b border-slate-200 bg-white shrink-0">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <button
                        type="button"
                        onClick={() => setZoomedBillOpen(true)}
                        className="w-10 h-10 rounded border border-slate-200 bg-slate-50 flex items-center justify-center overflow-hidden shrink-0"
                        title="Click to inspect scanned bill"
                      >
                        {scanPreview.isPdf ? (
                          <FileText className="w-5 h-5 text-rose-600" />
                        ) : (
                          <img
                            src={scanPreview.url}
                            alt="Scanned purchase bill"
                            className="w-full h-full object-cover"
                          />
                        )}
                      </button>
                      <div className="min-w-0 text-xs">
                        <p className="font-semibold text-slate-900 truncate">
                          {scanPreview.fileName}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {scanSnapshot?.billGrandTotal && scanSnapshot.billGrandTotal > 0 ? (
                            <>
                              Bill {formatINR(scanSnapshot.billGrandTotal)}
                              {Math.abs(billDiff) <= 1 ? (
                                <span className="text-emerald-700 font-semibold"> (Matched)</span>
                              ) : (
                                <span className="text-amber-700 font-semibold">
                                  {' '}
                                  (Diff {billDiff > 0 ? `+${formatINR(billDiff)}` : formatINR(billDiff)})
                                </span>
                              )}
                            </>
                          ) : (
                            'Scanned bill attached'
                          )}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => setShowBillPreview((v) => !v)}
                        className="px-2.5 py-1 text-slate-700 bg-slate-100 hover:bg-slate-200 rounded inline-flex items-center gap-1 font-medium"
                      >
                        {showBillPreview ? (
                          <>
                            <EyeOff className="w-3.5 h-3.5" />
                            Hide Preview
                          </>
                        ) : (
                          <>
                            <Eye className="w-3.5 h-3.5" />
                            Show Preview
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="px-2.5 py-1 text-slate-700 border border-slate-200 hover:bg-slate-50 rounded font-medium"
                      >
                        Upload New
                      </button>
                    </div>
                  </div>
                  {showBillPreview && (
                    <div className="mt-2.5 border border-slate-200 rounded-md bg-slate-50 overflow-hidden">
                      {scanPreview.isPdf ? (
                        <iframe
                          src={scanPreview.url}
                          title="Uploaded PDF purchase bill"
                          className="w-full h-56 bg-white"
                        />
                      ) : (
                        <div className="max-h-56 overflow-auto flex justify-center p-2 bg-slate-100">
                          <img
                            src={scanPreview.url}
                            alt="Purchase bill preview"
                            onClick={() => setZoomedBillOpen(true)}
                            className="max-h-52 w-auto object-contain rounded cursor-zoom-in"
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* AIRY UPPER BAND: Floating-label Party * picker (left) + Right-aligned Bill Number / Date / State */}
              <div className="px-6 pt-8 pb-10 min-h-[195px] flex flex-col md:flex-row md:items-start justify-between gap-6 shrink-0">
                {/* Left: Floating-label Party * box */}
                <div ref={supplierPickerRef} className="relative w-full md:w-[235px]">
                  <label className="absolute -top-2 left-2.5 z-10 px-1 bg-[#F5F7F9] text-[11px] font-medium text-slate-500 leading-none pointer-events-none">
                    Party <span className="text-rose-500">*</span>
                  </label>
                  <button
                    type="button"
                    data-skip-space-nav="true"
                    onClick={() => setSupplierDropdownOpen((v) => !v)}
                    className="w-full h-11 px-3 bg-white border border-slate-300 hover:border-slate-400 rounded-[4px] flex items-center justify-between gap-2 text-left text-[13px] focus:outline-none focus:border-[#1A73E8]"
                  >
                    <span
                      className={`truncate ${
                        selectedSupplier || customSupplierName
                          ? 'font-medium text-slate-900'
                          : 'text-slate-400'
                      }`}
                    >
                      {supplierId === '__custom__'
                        ? customSupplierName || ''
                        : selectedSupplier?.name || ''}
                    </span>
                    <span className="flex items-center gap-1 text-slate-700 shrink-0">
                      <span className="text-[11px] tracking-widest leading-none">...</span>
                      <ChevronDown className="w-4 h-4 text-slate-700" />
                    </span>
                  </button>

                  {supplierDropdownOpen && (
                    <div className="absolute left-0 right-0 top-12 z-40 bg-white border border-slate-200 rounded shadow-xl overflow-hidden min-w-[260px]">
                      <div className="p-2 border-b border-slate-100 flex items-center gap-1.5">
                        <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <input
                          type="text"
                          autoFocus
                          value={supplierQuery}
                          onChange={(e) => setSupplierQuery(e.target.value)}
                          placeholder="Search party..."
                          className="flex-1 text-xs focus:outline-none min-w-0"
                        />
                      </div>
                      <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 text-xs">
                        <button
                          type="button"
                          onClick={() => {
                            setSupplierId('__custom__');
                            setSupplierGstin('');
                            if (supplierQuery.trim()) setCustomSupplierName(supplierQuery.trim());
                            setSupplierDropdownOpen(false);
                            setSupplierQuery('');
                          }}
                          className="w-full px-3 py-2 text-left font-semibold text-[#1A73E8] hover:bg-blue-50 flex items-center gap-1.5"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>
                            Add Party{supplierQuery.trim() ? `: "${supplierQuery.trim()}"` : ''}
                          </span>
                        </button>
                        {filteredSuppliers.map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => handleSelectSupplier(s.id)}
                            className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-slate-50 ${
                              s.id === supplierId ? 'bg-sky-50' : ''
                            }`}
                          >
                            <div className="min-w-0">
                              <p className="font-medium text-slate-900 truncate">{s.name}</p>
                              <p className="text-[10px] text-slate-500 font-mono-num truncate">
                                {s.gstin || s.phone || 'Supplier'}
                              </p>
                            </div>
                            <span
                              className={`text-[11px] font-mono-num font-semibold shrink-0 ${
                                s.currentBalance < 0 ? 'text-rose-600' : 'text-emerald-600'
                              }`}
                            >
                              {formatINR(Math.abs(s.currentBalance), 0)}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {supplierId === '__custom__' && (
                    <input
                      type="text"
                      value={customSupplierName}
                      onChange={(e) => setCustomSupplierName(e.target.value)}
                      placeholder="Enter Party Name *"
                      className="mt-2 w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-[4px] focus:border-[#1A73E8] focus:outline-none"
                    />
                  )}

                  {selectedSupplier && (
                    <p className="mt-1.5 px-1 text-[11px] text-slate-500 font-mono-num">
                      BAL:{' '}
                      <span
                        className={
                          selectedSupplier.currentBalance < 0
                            ? 'text-rose-600 font-semibold'
                            : 'text-emerald-600 font-semibold'
                        }
                      >
                        {formatINR(Math.abs(selectedSupplier.currentBalance))}
                      </span>
                    </p>
                  )}
                </div>

                {/* Right: Stacked Bill Number, Bill Date, State of supply */}
                <div className="w-full md:w-[295px] space-y-3 text-[12px]">
                  <div className="flex items-center justify-end gap-4">
                    <span className="text-[#949AA6] font-normal text-right whitespace-nowrap">
                      {modeTab === 'purchase_order'
                        ? 'PO Number'
                        : modeTab === 'debit_note'
                          ? 'Debit Note No.'
                          : 'Bill Number'}
                    </span>
                    <input
                      type="text"
                      value={invoiceNumber}
                      onChange={(e) => setInvoiceNumber(e.target.value)}
                      aria-label="Bill Number"
                      className="w-[175px] h-7 px-1 text-[12.5px] font-mono-num text-slate-800 bg-transparent border-b border-slate-300 focus:border-[#1A73E8] focus:outline-none"
                    />
                  </div>

                  <div className="flex items-center justify-end gap-4">
                    <span className="text-[#949AA6] font-normal text-right whitespace-nowrap">
                      Bill Date
                    </span>
                    <input
                      type="date"
                      value={invoiceDate}
                      onChange={(e) => setInvoiceDate(e.target.value)}
                      aria-label="Bill Date"
                      className="w-[175px] h-7 px-1 text-[12.5px] font-mono-num text-slate-800 bg-transparent border-b border-slate-300 focus:border-[#1A73E8] focus:outline-none"
                    />
                  </div>

                  <div className="flex items-center justify-end gap-4">
                    <span className="text-[#949AA6] font-normal text-right whitespace-nowrap">
                      State of supply
                    </span>
                    <select
                      aria-label="State of supply"
                      value={stateCode}
                      onChange={(e) => setStateCode(e.target.value)}
                      className={`w-[175px] h-7 px-1 text-[12.5px] bg-transparent border-b border-slate-300 focus:border-[#1A73E8] focus:outline-none ${
                        stateCode ? 'text-slate-800' : 'text-slate-400'
                      }`}
                    >
                      <option value="">Select</option>
                      {INDIAN_STATES.map((st) => (
                        <option key={st.code} value={st.code} className="text-slate-800">
                          {st.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* FULL-WIDTH SPREADSHEET TABLE MATCHING BOTH SCREENSHOTS */}
              <div className="bg-white border-y border-slate-200 shrink-0 overflow-visible">
                <div className="overflow-x-auto overflow-y-visible">
                  <table className="w-full min-w-[980px] table-fixed text-left border-collapse">
                    <colgroup>
                      <col className="w-[46px]" />
                      <col className="w-[38%]" />
                      <col className="w-[7%]" />
                      <col className="w-[7%]" />
                      <col className="w-[10.5%]" />
                      <col className="w-[5%]" />
                      <col className="w-[7%]" />
                      <col className="w-[8.5%]" />
                      <col className="w-[6.5%]" />
                      <col className="w-[10.5%]" />
                    </colgroup>
                    <thead>
                      <tr className="bg-white border-b border-slate-200 text-[11px] font-semibold text-[#3C424F] uppercase">
                        <th
                          rowSpan={2}
                          className="py-2.5 px-2 text-center border-r border-slate-200 align-middle"
                        >
                          #
                        </th>
                        <th
                          rowSpan={2}
                          className="py-2.5 px-3 border-r border-slate-200 align-middle"
                        >
                          ITEM
                        </th>
                        <th
                          rowSpan={2}
                          className="py-2.5 px-2 border-r border-slate-200 align-middle"
                        >
                          QTY
                        </th>
                        <th
                          rowSpan={2}
                          className="py-2.5 px-2 border-r border-slate-200 align-middle"
                        >
                          UNIT
                        </th>
                        <th className="pt-2 pb-1 px-2 text-center border-r border-b border-slate-200">
                          PRICE/UNIT
                        </th>
                        <th
                          colSpan={2}
                          className="py-1.5 px-2 text-center border-r border-b border-slate-200"
                        >
                          DISCOUNT
                        </th>
                        <th
                          colSpan={2}
                          className="py-1.5 px-2 text-center border-r border-b border-slate-200"
                        >
                          TAX
                        </th>
                        <th rowSpan={2} className="py-2.5 px-2.5 text-center align-middle">
                          <div className="flex items-center justify-between gap-2">
                            <span>AMOUNT</span>
                            <button
                              type="button"
                              data-skip-space-nav="true"
                              onClick={() => {
                                updateDropdownPosition();
                                inlineItemSearchRef.current?.focus();
                                setInlineDropdownOpen(true);
                              }}
                              title="Add item row"
                              className="w-5 h-5 shrink-0 inline-flex items-center justify-center rounded-full border-[1.5px] border-[#0078FF] text-[#0078FF] hover:bg-blue-50"
                            >
                              <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                            </button>
                          </div>
                        </th>
                      </tr>
                      <tr className="bg-white border-b border-slate-200 text-[10.5px] font-medium text-slate-600">
                        <th className="py-1 px-2 border-r border-slate-200 text-left">
                          <select
                            data-skip-space-nav="true"
                            aria-label="Purchase price tax inclusion mode"
                            value={taxMode}
                            onChange={(e) => handleTaxModeChange(e.target.value as TaxMode)}
                            className="w-full bg-transparent text-[11px] font-medium text-slate-600 focus:outline-none cursor-pointer"
                          >
                            <option value="exclusive">Without Tax</option>
                            <option value="inclusive">With Tax</option>
                          </select>
                        </th>
                        <th className="py-1 px-1 text-center border-r border-slate-200">%</th>
                        <th className="py-1 px-1 text-center border-r border-slate-200 uppercase">
                          AMOUNT
                        </th>
                        <th className="py-1 px-1 text-center border-r border-slate-200">%</th>
                        <th className="py-1 px-1 text-center border-r border-slate-200 uppercase">
                          AMOUNT
                        </th>
                      </tr>
                    </thead>

                    <tbody className="divide-y divide-slate-200 text-[12.5px]">
                      {rowComputed.map(({ row, metrics }, idx) => (
                        <tr
                          key={idx}
                          className={idx % 2 === 0 ? 'bg-[#F8F9FB]' : 'bg-white'}
                        >
                          <td className="py-2 px-1 border-r border-slate-200 text-center align-middle">
                            <button
                              type="button"
                              data-skip-space-nav="true"
                              onClick={() => removeRow(idx)}
                              className="w-6 h-6 inline-flex items-center justify-center text-slate-400 hover:text-rose-600"
                              title="Delete row"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>

                          <td className="py-1.5 px-2 border-r border-slate-200 align-middle">
                            <input
                              type="text"
                              data-skip-space-nav="true"
                              value={row.name}
                              onChange={(e) => updateRow(idx, { name: e.target.value })}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  inlineItemSearchRef.current?.focus();
                                  setInlineDropdownOpen(true);
                                }
                              }}
                              placeholder="Item name..."
                              className="w-full h-8 px-2 text-xs font-medium text-slate-900 bg-white border border-slate-200 focus:border-[#1A73E8] rounded-[3px] focus:outline-none truncate"
                            />
                            {showBatchCols && (
                              <div className="mt-1 grid grid-cols-4 gap-1">
                                <input
                                  type="text"
                                  value={row.hsnCode}
                                  onChange={(e) => updateRow(idx, { hsnCode: e.target.value })}
                                  placeholder="HSN"
                                  className="h-6 px-1.5 text-[10px] font-mono-num border border-slate-200 rounded bg-white"
                                />
                                <input
                                  type="text"
                                  value={row.batchNo}
                                  onChange={(e) => updateRow(idx, { batchNo: e.target.value })}
                                  placeholder="Batch"
                                  className="h-6 px-1.5 text-[10px] font-mono-num border border-slate-200 rounded bg-white"
                                />
                                <input
                                  type="date"
                                  value={row.expiryDate}
                                  onChange={(e) => updateRow(idx, { expiryDate: e.target.value })}
                                  className="h-6 px-1 text-[10px] font-mono-num border border-slate-200 rounded bg-white"
                                />
                                <input
                                  type="number"
                                  step="any"
                                  min="0"
                                  value={row.mrp || ''}
                                  onChange={(e) =>
                                    updateRow(idx, { mrp: Number(e.target.value) || 0 })
                                  }
                                  placeholder="MRP"
                                  className="h-6 px-1.5 text-[10px] text-right font-mono-num border border-slate-200 rounded bg-white"
                                />
                              </div>
                            )}
                          </td>

                          <td className="py-1.5 px-1.5 border-r border-slate-200 align-middle">
                            <input
                              ref={idx === rowComputed.length - 1 ? lastQtyInputRef : undefined}
                              type="text"
                              inputMode="decimal"
                              value={qtyDrafts[idx] ?? String(row.qty)}
                              onFocus={(e) => {
                                setQtyDrafts((prev) => ({ ...prev, [idx]: String(row.qty) }));
                                e.currentTarget.select();
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  inlineItemSearchRef.current?.focus();
                                  setInlineDropdownOpen(true);
                                }
                              }}
                              onChange={(e) => {
                                const raw = e.target.value;
                                if (!/^\d*\.?\d{0,3}$/.test(raw)) return;
                                setQtyDrafts((prev) => ({ ...prev, [idx]: raw }));
                                if (raw === '' || raw === '.') return;
                                const parsed = Number(raw);
                                if (Number.isFinite(parsed) && parsed > 0) {
                                  updateRow(idx, { qty: parsed });
                                }
                              }}
                              onBlur={() => {
                                setQtyDrafts((prev) => {
                                  if (!(idx in prev)) return prev;
                                  const next = { ...prev };
                                  delete next[idx];
                                  return next;
                                });
                              }}
                              className="w-full h-8 px-2 text-right font-mono-num border border-slate-200 rounded-[3px] text-xs bg-white focus:border-[#1A73E8] focus:outline-none"
                            />
                          </td>

                          <td className="py-1.5 px-1.5 border-r border-slate-200 align-middle">
                            <select
                              data-skip-space-nav="true"
                              aria-label="Purchase unit"
                              value={row.unit}
                              onChange={(e) =>
                                updateRow(idx, { unit: e.target.value as UnitType })
                              }
                              className="w-full h-8 px-1 text-[11px] font-medium border border-slate-200 rounded-[3px] bg-white text-slate-800"
                            >
                              {getAllUnits([...allUnits, row.unit]).map((u) => (
                                <option key={u} value={u}>
                                  {u}
                                </option>
                              ))}
                            </select>
                          </td>

                          <td className="py-1.5 px-1.5 border-r border-slate-200 align-middle">
                            <input
                              type="number"
                              min="0"
                              step="any"
                              aria-label="Purchase rate per unit"
                              value={row.purchaseRate}
                              onFocus={(e) => e.currentTarget.select()}
                              onChange={(e) =>
                                updateRow(idx, { purchaseRate: Number(e.target.value) || 0 })
                              }
                              className="w-full h-8 px-2 text-right font-mono-num border border-slate-200 rounded-[3px] text-xs bg-white text-slate-800 focus:border-[#1A73E8] focus:outline-none"
                            />
                          </td>

                          <td className="py-1.5 px-1 border-r border-slate-200 align-middle">
                            <input
                              type="number"
                              min="0"
                              max="100"
                              step="any"
                              aria-label="Discount percent"
                              value={row.discountPct || ''}
                              onFocus={(e) => e.currentTarget.select()}
                              onChange={(e) => {
                                const val = e.target.value;
                                updateRow(idx, {
                                  discountPct:
                                    val === '' ? 0 : Math.min(100, Math.max(0, Number(val))),
                                });
                              }}
                              className="w-full h-8 px-1 text-right font-mono-num border border-slate-200 rounded-[3px] text-xs bg-white focus:border-[#1A73E8] focus:outline-none"
                            />
                          </td>

                          <td className="py-1.5 px-1 border-r border-slate-200 align-middle">
                            <input
                              type="number"
                              min="0"
                              step="any"
                              aria-label="Discount amount"
                              value={metrics.discountAmount > 0 ? metrics.discountAmount : ''}
                              onFocus={(e) => e.currentTarget.select()}
                              onChange={(e) => {
                                const gross = row.qty * row.purchaseRate;
                                const amt = Math.max(0, Number(e.target.value) || 0);
                                const pct = gross > 0 ? Math.min(100, (amt / gross) * 100) : 0;
                                updateRow(idx, { discountPct: round2(pct) });
                              }}
                              className="w-full h-8 px-1 text-right font-mono-num border border-slate-200 rounded-[3px] text-xs bg-white focus:border-[#1A73E8] focus:outline-none"
                            />
                          </td>

                          <td className="py-1.5 px-1 border-r border-slate-200 align-middle">
                            <select
                              data-skip-space-nav="true"
                              aria-label="Item GST rate"
                              disabled={billingMode === 'non_gst'}
                              value={billingMode === 'non_gst' ? '0' : String(row.gstRate)}
                              onChange={(e) => updateRow(idx, { gstRate: Number(e.target.value) })}
                              className="w-full h-8 px-1 text-[11px] font-mono-num border border-slate-200 rounded-[3px] bg-white text-slate-700 disabled:bg-slate-100 disabled:text-slate-400"
                            >
                              {GST_RATES.map((g) => (
                                <option key={g} value={g}>
                                  {g}%
                                </option>
                              ))}
                            </select>
                          </td>

                          <td className="py-1.5 px-1.5 border-r border-slate-200 text-right font-mono-num text-xs text-slate-600 align-middle">
                            {metrics.taxAmount > 0 ? metrics.taxAmount.toFixed(2) : ''}
                          </td>

                          <td className="py-1.5 px-2 align-middle">
                            <input
                              type="number"
                              min="0"
                              step="any"
                              aria-label="Line total amount"
                              value={metrics.lineTotal > 0 ? round2(metrics.lineTotal) : ''}
                              onFocus={(e) => e.currentTarget.select()}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                if (Number.isFinite(val) && val >= 0) {
                                  updateRowRateFromAmount(idx, val);
                                }
                              }}
                              className="w-full h-8 px-2 text-right font-mono-num font-semibold text-slate-900 border border-slate-200 rounded-[3px] text-xs bg-white focus:border-[#1A73E8] focus:outline-none"
                            />
                          </td>
                        </tr>
                      ))}

                      {/* ACTIVE ENTRY ROW (matches screenshot 1 & screenshot 2!) */}
                      <tr className="bg-[#F8F9FB]">
                        <td className="py-2 px-1 border-r border-slate-200 text-center align-middle">
                          <button
                            type="button"
                            data-skip-space-nav="true"
                            onClick={() => setInlineSearchText('')}
                            title="Clear entry row"
                            className="w-6 h-6 inline-flex items-center justify-center text-slate-400 hover:text-slate-600"
                          >
                            {inlineDropdownOpen || inlineSearchText ? (
                              <Trash2 className="w-3.5 h-3.5 fill-slate-400 text-slate-400" />
                            ) : (
                              <span className="font-mono-num text-xs text-slate-500">
                                {rowComputed.length + 1}
                              </span>
                            )}
                          </button>
                        </td>

                        <td className="py-1.5 px-1.5 border-r border-slate-200 align-middle">
                          <div
                            ref={inlineCellRef}
                            onBlur={(e) => {
                              if (!inlineCellRef.current?.contains(e.relatedTarget as Node)) {
                                setInlineDropdownOpen(false);
                              }
                            }}
                            className="relative flex-1 min-w-0"
                          >
                            <input
                              ref={inlineItemSearchRef}
                              type="text"
                              value={inlineSearchText}
                              onFocus={(e) => {
                                updateDropdownPosition();
                                setInlineDropdownOpen(true);
                                setInlineHighlightIdx(0);
                                e.currentTarget.select();
                              }}
                              onChange={(e) => {
                                updateDropdownPosition();
                                setInlineSearchText(e.target.value);
                                setInlineDropdownOpen(true);
                                setInlineHighlightIdx(0);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'ArrowDown') {
                                  e.preventDefault();
                                  updateDropdownPosition();
                                  setInlineDropdownOpen(true);
                                  setInlineHighlightIdx((prev) => {
                                    const next = Math.min(
                                      Math.max(0, dropdownItems.length - 1),
                                      prev + 1,
                                    );
                                    setTimeout(
                                      () =>
                                        inlineOptionRefs.current[next]?.scrollIntoView({
                                          block: 'nearest',
                                        }),
                                      0,
                                    );
                                    return next;
                                  });
                                } else if (e.key === 'ArrowUp') {
                                  e.preventDefault();
                                  updateDropdownPosition();
                                  setInlineDropdownOpen(true);
                                  setInlineHighlightIdx((prev) => {
                                    const next = Math.max(0, prev - 1);
                                    setTimeout(
                                      () =>
                                        inlineOptionRefs.current[next]?.scrollIntoView({
                                          block: 'nearest',
                                        }),
                                      0,
                                    );
                                    return next;
                                  });
                                } else if (e.key === 'Escape') {
                                  setInlineDropdownOpen(false);
                                } else if (e.key === 'Enter') {
                                  e.preventDefault();
                                  if (inlineDropdownOpen && dropdownItems[inlineHighlightIdx]) {
                                    addCatalogItemAsRow(dropdownItems[inlineHighlightIdx]);
                                  } else if (inlineSearchText.trim()) {
                                    addCustomItemRow(inlineSearchText.trim());
                                  } else {
                                    updateDropdownPosition();
                                    setInlineDropdownOpen(true);
                                  }
                                }
                              }}
                              aria-label="Search or add item"
                              className={`w-full h-9 px-2.5 text-[13px] rounded-[3px] text-slate-900 focus:outline-none ${
                                inlineDropdownOpen
                                  ? 'bg-white border-[1.5px] border-[#1A73E8]'
                                  : 'bg-transparent border border-transparent hover:border-slate-200 focus:bg-white focus:border-[#1A73E8]'
                              }`}
                            />

                            {/* FLOATING MULTI-COLUMN DROPDOWN MATCHING SCREENSHOT 2 */}
                            {inlineDropdownOpen && dropdownCoords && (
                              <div
                                style={{
                                  position: 'fixed',
                                  top: `${dropdownCoords.top}px`,
                                  left: `${dropdownCoords.left}px`,
                                  width: `${dropdownCoords.width}px`,
                                }}
                                className="z-50 bg-white border border-slate-200 rounded-[2px] shadow-[0_8px_24px_rgba(15,23,42,0.18)] overflow-hidden"
                              >
                                <div className="px-3.5 py-2.5 bg-white flex items-center gap-4 text-[11px] font-medium uppercase tracking-wide text-slate-400">
                                  <button
                                    type="button"
                                    data-skip-space-nav="true"
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => {
                                      setInlineDropdownOpen(false);
                                      setTargetRowIdx(null);
                                      setAddItemModalOpen(true);
                                    }}
                                    className="flex-1 min-w-0 inline-flex items-center gap-1.5 text-[12px] font-medium normal-case tracking-normal text-[#1A73E8] hover:underline text-left"
                                  >
                                    <span className="w-4 h-4 rounded-full border-[1.5px] border-[#1A73E8] inline-flex items-center justify-center text-[12px] leading-none shrink-0">
                                      +
                                    </span>
                                    Add Item
                                  </button>
                                  <span className="w-24 text-right shrink-0">Sale Price</span>
                                  <span className="w-28 text-right shrink-0">Purchase Price</span>
                                  <span className="w-16 text-right shrink-0">Stock</span>
                                  <span className="w-24 text-right shrink-0">Location</span>
                                </div>

                                <div
                                  style={{ maxHeight: `${dropdownCoords.maxH}px` }}
                                  className="overflow-y-auto"
                                >
                                  {dropdownItems.map((it, oIdx) => {
                                    const active = oIdx === inlineHighlightIdx;
                                    const locationLabel =
                                      it.batchNo &&
                                      !['CUSTOM', 'INIT', 'NEW', 'NEW-01', '-'].includes(
                                        it.batchNo.toUpperCase(),
                                      )
                                        ? it.batchNo
                                        : '0';
                                    return (
                                      <button
                                        key={it.id}
                                        ref={(el) => {
                                          inlineOptionRefs.current[oIdx] = el;
                                        }}
                                        type="button"
                                        data-skip-space-nav="true"
                                        onMouseDown={(e) => e.preventDefault()}
                                        onMouseEnter={() => setInlineHighlightIdx(oIdx)}
                                        onClick={() => addCatalogItemAsRow(it)}
                                        className={`w-full px-3.5 py-2.5 text-left text-[12.5px] flex items-center gap-4 transition-colors ${
                                          active
                                            ? 'bg-slate-100 text-slate-900'
                                            : 'bg-white text-slate-800 hover:bg-slate-50'
                                        }`}
                                      >
                                        <span className="flex-1 min-w-0 font-normal text-slate-900 truncate">
                                          {it.name}
                                        </span>
                                        <span className="w-24 text-right font-mono-num text-slate-800 shrink-0">
                                          {Number(it.retailPrice || 0)}
                                        </span>
                                        <span className="w-28 text-right font-mono-num text-slate-800 shrink-0">
                                          {Number(it.unitCost || 0)}
                                        </span>
                                        <span
                                          className={`w-16 text-right font-mono-num font-medium shrink-0 ${
                                            it.stockQty <= 0 ? 'text-rose-500' : 'text-emerald-600'
                                          }`}
                                        >
                                          {Number(it.stockQty)}
                                        </span>
                                        <span className="w-24 text-right font-mono-num text-slate-700 uppercase truncate shrink-0">
                                          {locationLabel}
                                        </span>
                                      </button>
                                    );
                                  })}
                                  {dropdownItems.length === 0 && (
                                    <div className="px-3.5 py-4 text-xs text-slate-500 flex items-center justify-between">
                                      <span>No matching item found for &ldquo;{inlineSearchText}&rdquo;</span>
                                      <button
                                        type="button"
                                        data-skip-space-nav="true"
                                        onMouseDown={(e) => e.preventDefault()}
                                        onClick={() => addCustomItemRow(inlineSearchText.trim())}
                                        className="font-semibold text-[#1A73E8] hover:underline"
                                      >
                                        + Add &ldquo;{inlineSearchText || 'Custom Item'}&rdquo;
                                      </button>
                                    </div>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        </td>

                        <td className="py-1.5 px-1.5 border-r border-slate-200 align-middle">
                          <div className={inlineDropdownOpen ? 'w-full h-9 border border-slate-200 rounded-[3px] bg-white' : 'h-9'} />
                        </td>
                        <td className="py-1.5 px-2 border-r border-slate-200 align-middle">
                          <div className="h-9 flex items-center justify-between text-[12px] text-slate-800">
                            <span>NONE</span>
                            <ChevronDown className="w-3.5 h-3.5 text-slate-600" />
                          </div>
                        </td>
                        <td className="py-1.5 px-1.5 border-r border-slate-200 align-middle">
                          <div className={inlineDropdownOpen ? 'w-full h-9 border border-slate-200 rounded-[3px] bg-white' : 'h-9'} />
                        </td>
                        <td className="py-1.5 px-1 border-r border-slate-200 align-middle">
                          <div className={inlineDropdownOpen ? 'w-full h-9 border border-slate-200 rounded-[3px] bg-white' : 'h-9'} />
                        </td>
                        <td className="py-1.5 px-1 border-r border-slate-200 align-middle">
                          <div className={inlineDropdownOpen ? 'w-full h-9 border border-slate-200 rounded-[3px] bg-white' : 'h-9'} />
                        </td>
                        <td className="py-1.5 px-2 border-r border-slate-200 align-middle">
                          <div className={`h-9 flex items-center justify-between text-[12px] text-slate-400 ${inlineDropdownOpen ? 'px-1.5 border border-slate-200 rounded-[3px] bg-white' : ''}`}>
                            <span>Select</span>
                            <ChevronDown className="w-3.5 h-3.5 text-slate-600" />
                          </div>
                        </td>
                        <td className="py-1.5 px-1.5 border-r border-slate-200 align-middle">
                          <div className={inlineDropdownOpen ? 'w-full h-9 border border-slate-200 rounded-[3px] bg-white' : 'h-9'} />
                        </td>
                        <td className="py-1.5 px-2 align-middle">
                          <div className={inlineDropdownOpen ? 'w-full h-9 border border-slate-200 rounded-[3px] bg-white' : 'h-9'} />
                        </td>
                      </tr>

                      {/* SECOND EMPTY ROW (matches screenshot 1 & screenshot 2!) */}
                      {rowComputed.length === 0 && (
                        <tr
                          onClick={() => {
                            updateDropdownPosition();
                            inlineItemSearchRef.current?.focus();
                            setInlineDropdownOpen(true);
                          }}
                          className="bg-white cursor-pointer hover:bg-slate-50"
                        >
                          <td className="py-2.5 px-1 text-center font-mono-num text-xs text-slate-500 border-r border-slate-200">
                            2
                          </td>
                          <td className="py-2.5 px-2 border-r border-slate-200" />
                          <td className="py-2.5 px-2 border-r border-slate-200" />
                          <td className="py-2.5 px-2 border-r border-slate-200">
                            <div className="flex items-center justify-between text-[12px] text-slate-800">
                              <span>NONE</span>
                              <ChevronDown className="w-3.5 h-3.5 text-slate-600" />
                            </div>
                          </td>
                          <td className="py-2.5 px-2 border-r border-slate-200" />
                          <td className="py-2.5 px-1 border-r border-slate-200" />
                          <td className="py-2.5 px-1 border-r border-slate-200" />
                          <td className="py-2.5 px-2 border-r border-slate-200">
                            <div className="flex items-center justify-between text-[12px] text-slate-400">
                              <span>Select</span>
                              <ChevronDown className="w-3.5 h-3.5 text-slate-600" />
                            </div>
                          </td>
                          <td className="py-2.5 px-2 border-r border-slate-200" />
                          <td className="py-2.5 px-2" />
                        </tr>
                      )}
                    </tbody>

                    {/* TOTAL ROW WITH OUTLINED BLUE ADD ROW BUTTON */}
                    <tfoot>
                      <tr className="bg-white border-t border-slate-200 text-xs font-semibold text-slate-800">
                        <td className="py-2.5 px-1 border-r border-slate-200" />
                        <td className="py-2.5 px-3 border-r border-slate-200">
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              data-skip-space-nav="true"
                              onClick={() => {
                                updateDropdownPosition();
                                inlineItemSearchRef.current?.focus();
                                setInlineDropdownOpen(true);
                              }}
                              className="px-3.5 py-1.5 text-[11.5px] font-semibold uppercase tracking-wide text-[#3B82F6] bg-white border border-[#93C5FD] hover:bg-blue-50 rounded-[4px]"
                            >
                              ADD ROW
                            </button>
                            <span className="text-[11.5px] font-bold uppercase text-slate-700">
                              TOTAL
                            </span>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num border-r border-slate-200">
                          {totals.totalQty}
                        </td>
                        <td className="border-r border-slate-200" />
                        <td className="border-r border-slate-200" />
                        <td className="border-r border-slate-200" />
                        <td className="py-2.5 px-2 text-right font-mono-num border-r border-slate-200">
                          {totals.totalDiscount > 0 ? totals.totalDiscount.toFixed(2) : 0}
                        </td>
                        <td className="border-r border-slate-200" />
                        <td className="py-2.5 px-2 text-right font-mono-num border-r border-slate-200">
                          {totals.totalTax > 0 ? totals.totalTax.toFixed(2) : 0}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num">
                          {totals.grandTotal > 0 ? totals.grandTotal.toFixed(2) : 0}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>

              {/* BOTTOM SUMMARY BAND MATCHING SCREENSHOT 1 */}
              <div className="flex-1 px-6 py-7 flex flex-col lg:flex-row lg:items-start justify-between gap-6">
                {/* Left Vertical Stack: Floating-label Payment Type -> ADD DESCRIPTION -> Camera Icon */}
                <div className="flex flex-col items-start gap-4">
                  <div className="relative w-44">
                    <label className="absolute -top-2 left-2.5 z-10 px-1 bg-[#F5F7F9] text-[11px] font-medium text-slate-500 leading-none pointer-events-none">
                      Payment Type
                    </label>
                    <select
                      aria-label="Payment Type"
                      value={paymentType}
                      onChange={(e) => {
                        const next = e.target.value as PurchasePaymentType;
                        setPaymentType(next);
                        setPaidTouched(false);
                        setPaidAmount(next === 'credit' ? '0' : '');
                      }}
                      className="w-full h-11 px-3 bg-white border border-slate-300 rounded-[4px] text-[13px] font-medium text-slate-800 focus:border-[#1A73E8] focus:outline-none"
                    >
                      <option value="cash">Cash</option>
                      <option value="upi">UPI</option>
                      <option value="bank">Bank / NEFT</option>
                      <option value="credit">Credit</option>
                    </select>
                  </div>

                  {descriptionOpen ? (
                    <textarea
                      rows={2}
                      autoFocus
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Add description or reference note..."
                      className="w-64 px-3 py-2 text-xs bg-white border border-slate-300 rounded-[4px] focus:border-[#1A73E8] focus:outline-none resize-none"
                    />
                  ) : (
                    <button
                      type="button"
                      data-skip-space-nav="true"
                      onClick={() => setDescriptionOpen(true)}
                      className="h-10 px-4 bg-[#EEF1F4] hover:bg-slate-200 border border-slate-300 rounded-[4px] inline-flex items-center gap-2 text-[11.5px] font-semibold text-slate-400 uppercase tracking-wide transition-colors"
                    >
                      <FilePlus2 className="w-4 h-4 text-slate-400" />
                      ADD DESCRIPTION
                    </button>
                  )}

                  <button
                    type="button"
                    data-skip-space-nav="true"
                    onClick={() => setOcrOpen((v) => !v)}
                    title="Attach / Scan Purchase Bill Photo (Mira AI)"
                    aria-label="Scan Purchase Bill Photo"
                    className="p-1.5 ml-1 text-[#9AA0AC] hover:text-[#1A73E8] transition-colors"
                  >
                    <Camera className="w-6 h-6 stroke-[1.8]" />
                  </button>
                </div>

                {/* Right: Round Off checkbox + delta + Total box (+ Paid/Balance in Credit mode) */}
                <div className="flex flex-col items-end gap-3 text-[12.5px]">
                  <div className="flex items-center justify-end gap-3">
                    <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={roundOffEnabled}
                        onChange={(e) => setRoundOffEnabled(e.target.checked)}
                        className="w-4 h-4 accent-[#1A73E8] rounded"
                      />
                      <span className="text-[12px] text-slate-400 font-medium">Round Off</span>
                    </label>
                    <input
                      type="text"
                      readOnly
                      value={
                        totals.roundDelta === 0
                          ? '0'
                          : totals.roundDelta > 0
                            ? `+${totals.roundDelta}`
                            : String(totals.roundDelta)
                      }
                      aria-label="Round off adjustment"
                      className="w-16 h-8 px-2 text-right font-mono-num text-xs bg-white border border-slate-300 rounded-[3px] text-slate-700"
                    />
                    <span className="font-medium text-slate-700 ml-3">Total</span>
                    <div className="w-[185px] h-10 px-3 bg-white border border-slate-300 rounded-[4px] flex items-center justify-end font-mono-num text-sm font-bold text-slate-900">
                      {totals.netPayable > 0 ? formatINR(totals.netPayable) : ''}
                    </div>
                  </div>

                  {paymentType === 'credit' && (
                    <>
                      <div className="flex items-center justify-end gap-3">
                        <span className="text-xs font-medium text-slate-500">Paid</span>
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={paidTouched ? paidAmount : '0'}
                          onFocus={(e) => e.currentTarget.select()}
                          onChange={(e) => {
                            setPaidTouched(true);
                            setPaidAmount(e.target.value);
                          }}
                          className="w-[185px] h-8 px-3 text-right font-mono-num text-xs bg-white border border-slate-300 rounded-[4px]"
                        />
                      </div>
                      <div className="flex items-center justify-end gap-3">
                        <span className="text-xs font-semibold text-slate-500">Balance</span>
                        <span className="w-[185px] text-right px-3 font-mono-num text-xs font-bold text-amber-700">
                          {formatINR(balanceDueDisplay)}
                        </span>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* CLEAN WHITE BOTTOM FOOTER BAR (Save & New | v + Save) */}
            <footer className="h-[68px] px-7 bg-white border-t border-slate-200 flex items-center justify-end gap-3.5 shrink-0">
              <div ref={saveMenuRef} className="relative inline-flex rounded-[4px]">
                <button
                  type="button"
                  onClick={() => handleSavePurchase(undefined, 'save_new')}
                  disabled={rowComputed.length === 0}
                  className="h-10 px-4 text-[13px] font-medium text-[#1A73E8] bg-white border border-[#60A5FA] hover:bg-blue-50 rounded-l-[4px] disabled:opacity-50 whitespace-nowrap"
                >
                  Save &amp; <span className="underline decoration-dotted">N</span>ew
                </button>
                <button
                  type="button"
                  data-skip-space-nav="true"
                  onClick={() => setSaveMenuOpen((v) => !v)}
                  disabled={rowComputed.length === 0}
                  aria-label="More save options"
                  className="h-10 px-2.5 bg-white border border-l-0 border-[#60A5FA] text-[#1A73E8] hover:bg-blue-50 rounded-r-[4px] disabled:opacity-50"
                >
                  <ChevronDown className="w-4 h-4" />
                </button>

                {saveMenuOpen && (
                  <div className="absolute right-0 bottom-full mb-2 w-48 bg-white border border-slate-200 rounded shadow-xl py-1 z-40 text-xs">
                    <button
                      type="button"
                      onClick={() => handleSavePurchase(undefined, 'save_new')}
                      className="w-full px-3.5 py-2 text-left text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                    >
                      <Plus className="w-3.5 h-3.5 text-[#1A73E8]" />
                      Save &amp; New Bill
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSaveMenuOpen(false);
                        setHistoryModalOpen(true);
                      }}
                      className="w-full px-3.5 py-2 text-left text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                    >
                      <History className="w-3.5 h-3.5 text-[#1A73E8]" />
                      Purchase History
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => handleSavePurchase(undefined, 'save')}
                style={{ backgroundColor: theme.accent === '#0070E0' ? '#0078FF' : theme.accent }}
                className="h-10 px-10 text-[13px] font-semibold text-white hover:opacity-95 rounded-[4px] shadow-xs whitespace-nowrap"
              >
                <span className="underline decoration-dotted">S</span>ave
              </button>
            </footer>
          </>
        )}
      </div>

      {/* Purchase History Modal */}
      {historyModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          onClick={() => setHistoryModalOpen(false)}
        >
          <div
            className="bg-white border border-slate-200 rounded-xl shadow-2xl w-full max-w-5xl max-h-[85vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <h3 className="text-sm font-bold text-slate-900">
                  Purchase History ({filteredPurchases.length})
                </h3>
                <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-lg text-xs">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'purchase_bill', label: 'Bills' },
                      { id: 'purchase_order', label: 'Orders (PO)' },
                      { id: 'debit_note', label: 'Debit Notes' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setHistoryFilter(f.id)}
                      className={`px-2.5 py-1 rounded-md font-medium ${
                        historyFilter === f.id ? 'bg-[#0F172A] text-white' : 'text-slate-600'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setHistoryModalOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100"
                aria-label="Close history"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="text-left px-4 py-2.5 font-semibold">Date</th>
                    <th className="text-left px-4 py-2.5 font-semibold">Doc #</th>
                    <th className="text-left px-4 py-2.5 font-semibold">Supplier</th>
                    <th className="text-left px-4 py-2.5 font-semibold">GSTIN</th>
                    <th className="text-right px-4 py-2.5 font-semibold">Items</th>
                    <th className="text-right px-4 py-2.5 font-semibold">Total</th>
                    <th className="text-right px-4 py-2.5 font-semibold">Paid</th>
                    <th className="text-right px-4 py-2.5 font-semibold">Due / Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredPurchases.map((pur) => {
                    const dt: PurchaseDocType = pur.docType || 'purchase_bill';
                    const due =
                      dt === 'purchase_bill'
                        ? round2(Math.max(0, pur.grandTotal - pur.paidAmount))
                        : 0;
                    return (
                      <tr key={pur.id} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5 font-mono-num text-slate-600">
                          {pur.invoiceDate}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono-num font-semibold text-slate-900">
                              {pur.invoiceNumber}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 text-[10px] font-semibold rounded ${
                                dt === 'purchase_order'
                                  ? 'bg-amber-100 text-amber-800'
                                  : dt === 'debit_note'
                                    ? 'bg-rose-100 text-rose-800'
                                    : 'bg-emerald-100 text-emerald-800'
                              }`}
                            >
                              {dt === 'purchase_order'
                                ? 'PO'
                                : dt === 'debit_note'
                                  ? 'Debit Note'
                                  : 'Bill'}
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-2.5 font-medium text-slate-900">
                          {pur.supplierName}
                        </td>
                        <td className="px-4 py-2.5 font-mono-num text-slate-500">
                          {pur.supplierGstin || 'Unregistered'}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono-num text-slate-700">
                          {pur.items.length}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono-num font-semibold text-slate-900">
                          {formatINR(pur.grandTotal)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono-num text-emerald-700">
                          {dt === 'purchase_bill' ? formatINR(pur.paidAmount) : '—'}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono-num">
                          <div className="inline-flex items-center justify-end gap-2">
                            {dt === 'purchase_order' ? (
                              pur.convertedToBillId ? (
                                <span className="text-emerald-700 font-semibold">
                                  Converted to Bill
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const bill = convertPurchaseOrderToBill(pur.id);
                                    if (bill) {
                                      setSaveNotice(
                                        `Converted PO ${pur.invoiceNumber} → Purchase Bill ${bill.invoiceNumber} and updated stock!`,
                                      );
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-white bg-[#0078FF] hover:bg-blue-700 rounded"
                                >
                                  <ArrowRightLeft className="w-3 h-3" />
                                  Convert PO → Bill
                                </button>
                              )
                            ) : dt === 'debit_note' ? (
                              <span className="text-rose-700 font-medium">Returned</span>
                            ) : (
                              <span
                                className={
                                  due > 0 ? 'font-medium text-amber-700' : 'text-emerald-700'
                                }
                              >
                                {due > 0 ? formatINR(due) : 'Settled'}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => openEditHistoryPurchase(pur)}
                              title="Edit Transaction"
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-[#0078FF] bg-blue-50 hover:bg-blue-100 rounded border border-blue-200 transition-colors"
                            >
                              <Edit3 className="w-3 h-3" />
                              Edit
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {filteredPurchases.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-12 text-center text-slate-400">
                        No purchase entries recorded yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Bill Lightbox Modal */}
      {zoomedBillOpen && scanPreview && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/80 flex items-center justify-center p-4"
          onClick={() => setZoomedBillOpen(false)}
        >
          <div
            className="bg-white rounded-xl max-w-4xl w-full max-h-[90vh] overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-2.5 border-b border-slate-200 flex items-center justify-between">
              <span className="text-xs font-bold text-slate-900">{scanPreview.fileName}</span>
              <button
                type="button"
                onClick={() => setZoomedBillOpen(false)}
                className="p-1 text-slate-500 hover:text-slate-900 rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-auto bg-slate-100 p-3 flex items-center justify-center">
              {scanPreview.isPdf ? (
                <iframe
                  src={scanPreview.url}
                  title="Scanned PDF bill"
                  className="w-full h-[78vh] bg-white rounded"
                />
              ) : (
                <img
                  src={scanPreview.url}
                  alt="Scanned purchase bill full view"
                  className="max-w-full max-h-[78vh] object-contain"
                />
              )}
            </div>
          </div>
        </div>
      )}

      <MiraCameraCaptureModal
        open={cameraModalOpen}
        onClose={() => setCameraModalOpen(false)}
        onCaptureFile={(file) => void processBillFile(file, file.name)}
      />

      <MiraMemoryModal
        open={memoryModalOpen}
        memory={currentMemory}
        onClose={() => setMemoryModalOpen(false)}
        onDeleteRule={deleteMiraMemoryRule}
        onClearAll={clearMiraMemory}
      />

      <AddItemModal
        open={addItemModalOpen}
        canSeeCost={activeStaff.permissions.viewPurchaseCost}
        initialName={
          targetRowIdx !== null ? rows[targetRowIdx]?.name || '' : inlineSearchText.trim()
        }
        onClose={() => {
          setAddItemModalOpen(false);
          setTargetRowIdx(null);
          setTimeout(() => inlineItemSearchRef.current?.focus(), 0);
        }}
        onSaveItem={(itemData, editId) => {
          const savedId = saveItem(itemData, editId);
          lastCreatedItemRef.current = { ...itemData, id: savedId };
          return savedId;
        }}
        onSaved={(savedId) => {
          const created = lastCreatedItemRef.current;
          lastCreatedItemRef.current = null;
          if (created && created.id === savedId) {
            if (targetRowIdx !== null) {
              updateRow(targetRowIdx, {
                itemId: savedId,
                name: created.name,
                hsnCode: created.hsnCode,
                unit: created.unit,
                purchaseRate:
                  rows[targetRowIdx]?.purchaseRate > 0
                    ? rows[targetRowIdx].purchaseRate
                    : created.unitCost,
                mrp: created.mrp,
                gstRate: created.gstRate,
                batchNo: created.batchNo,
                expiryDate: created.expiryDate,
              });
            } else {
              const newRow = emptyRow({
                itemId: savedId,
                name: created.name,
                hsnCode: created.hsnCode,
                batchNo: created.batchNo,
                expiryDate: created.expiryDate,
                qty: 1,
                unit: created.unit,
                purchaseRate: created.unitCost,
                mrp: created.mrp,
                gstRate: created.gstRate,
                discountPct: 0,
                lineTotal: calcPurchaseRowMetrics(
                  1,
                  created.unitCost,
                  0,
                  created.gstRate,
                  taxMode,
                  billingMode,
                ).lineTotal,
              });
              setRows((prev) => [...prev, newRow]);
            }
          }
          setInlineSearchText('');
          setInlineDropdownOpen(false);
          setAddItemModalOpen(false);
          setTargetRowIdx(null);
          setTimeout(() => inlineItemSearchRef.current?.focus(), 0);
        }}
      />

      {editingHistoryPur && (
        <div
          className="fixed inset-0 z-[70] bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => setEditingHistoryPur(null)}
        >
          <form
            onSubmit={handleSaveHistoryPurchaseEdit}
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Edit Purchase Transaction</h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {editingHistoryPur.supplierName} · Total{' '}
                  <span className="font-mono-num font-semibold text-slate-800">
                    {formatINR(editingHistoryPur.grandTotal)}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingHistoryPur(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-200/60"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="block font-semibold text-slate-700 mb-1">Doc / Bill Number</span>
                  <input
                    type="text"
                    required
                    value={editPurBillNo}
                    onChange={(e) => setEditPurBillNo(e.target.value)}
                    className="w-full h-9 px-3 border border-slate-300 rounded-lg font-mono-num focus:outline-none focus:ring-2 focus:ring-[#0078FF]"
                  />
                </label>
                <label className="block">
                  <span className="block font-semibold text-slate-700 mb-1">Bill Date</span>
                  <input
                    type="date"
                    required
                    value={editPurDate}
                    onChange={(e) => setEditPurDate(e.target.value)}
                    className="w-full h-9 px-3 border border-slate-300 rounded-lg font-mono-num focus:outline-none focus:ring-2 focus:ring-[#0078FF]"
                  />
                </label>
              </div>

              {(editingHistoryPur.docType || 'purchase_bill') !== 'purchase_order' && (
                <div>
                  <label className="block">
                    <span className="block font-semibold text-slate-700 mb-1">Paid Amount (₹)</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      max={editingHistoryPur.grandTotal}
                      value={editPurPaid}
                      onChange={(e) => setEditPurPaid(e.target.value)}
                      className="w-full h-9 px-3 border border-slate-300 rounded-lg font-mono-num font-semibold focus:outline-none focus:ring-2 focus:ring-[#0078FF]"
                    />
                  </label>
                  <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
                    <span>
                      Balance Due:{' '}
                      <strong className="font-mono-num text-amber-700">
                        {formatINR(
                          round2(
                            Math.max(
                              0,
                              editingHistoryPur.grandTotal - Math.max(0, Number(editPurPaid) || 0),
                            ),
                          ),
                        )}
                      </strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => setEditPurPaid(String(editingHistoryPur.grandTotal))}
                      className="text-[#0078FF] font-semibold hover:underline"
                    >
                      Mark Full Paid
                    </button>
                  </div>
                </div>
              )}

              <label className="block">
                <span className="block font-semibold text-slate-700 mb-1">
                  Transport / LR Ref (Optional)
                </span>
                <input
                  type="text"
                  value={editPurTransport}
                  onChange={(e) => setEditPurTransport(e.target.value)}
                  placeholder="E-way bill, transporter, LR #"
                  className="w-full h-9 px-3 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0078FF]"
                />
              </label>

              <label className="block">
                <span className="block font-semibold text-slate-700 mb-1">Notes (Optional)</span>
                <textarea
                  rows={2}
                  value={editPurNotes}
                  onChange={(e) => setEditPurNotes(e.target.value)}
                  placeholder="Add remarks or edit notes..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0078FF]"
                />
              </label>
            </div>

            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingHistoryPur(null)}
                className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-semibold text-white bg-[#0078FF] hover:bg-blue-700 rounded-lg shadow-xs"
              >
                Save Changes
              </button>
            </div>
          </form>
        </div>
      )}

      <PaymentReceiptModal
        receipt={payOutReceipt}
        shop={shop}
        onClose={() => setPayOutReceipt(null)}
      />
    </div>
  );
}
