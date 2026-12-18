import { PostingAccount, DocumentActivity, ActivityButton } from '../billing/DocumentActivity.js';
import { localDay } from '@crm-studio/shared';
import { issuePeriod, issuePeriods } from './issue-period.js';
import { useLocale } from '../../components/Localization.js';
import { useEditorDraft } from '../../components/EditorDraft.js';
import { SubscriptionChanges } from './SubscriptionChanges.js';
import { Subscriptions, billingInterval } from './Subscriptions.js';
import { BankField } from '../payments/PaymentMapping.js';
import { TaxInvoiceButton, TaxDocument } from './LiveTaxInvoice.js';
import {
  AlertTriangle,
  Ban,
  CalendarClock,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Download,
  ExternalLink,
  Eye,
  FileCheck2,
  History,
  Layers,
  Pause,
  Pencil,
  Play,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  CURRENCY_META,
  INVOICE_PAYMENT_METHOD_KEYS,
  PDF_TEMPLATES,
  RECURRING_FREQUENCIES,
  RECURRING_PLACEHOLDER_TOKENS,
  contributesToMrr,
  normalizeToMrrMinor,
  scheduleCycleMinor,
  openTerm,
  RENEWAL_GRACE_DAYS,
  computeUpcomingRunDates,
  expandRecurringPlaceholders,
  formatMoney,
  formatFxRate,
  statementMinor,
  fromMinorUnits,
  toMinorUnits,
  type CreditNoteDto,
  type DiscountTiming,
  type DiscountType,
  type InvoiceDto,
  type InvoicePaymentMethodKey,
  type PaymentDto,
  type PdfTemplateKey,
  type RecurringFrequency,
  type RecurringInvoiceDto,
  type SendDocumentOptionsDto,
  type WorkspaceBootstrapPayload,
} from '@crm-studio/shared';
import { CustomerSelect } from '../../components/CustomerSelect.js';
import { DatePicker } from '../../components/DatePicker.js';
import { DocumentPreviewModal } from '../../components/DocumentPreviewModal.js';
import { PaginationBar } from '../../components/PaginationBar.js';
import { SearchableSelect } from '../../components/SearchableSelect.js';
import { EmptyState, useToast } from '../../components/ui.js';
import { buildCsv } from '../../lib/csv.js';
import { useAuth } from '../auth/AuthContext.js';
import { useCustomers } from '../crm/useCrm.js';
import { ManualPaymentModal, LumpSumPaymentModal, PaymentDetailModal, paymentStatusBadge } from '../payments/PaymentsPage.js';
import { usePaymentMutations } from '../payments/usePayments.js';
import { BillingDocumentLivePreview } from './BillingDocumentLivePreview.js';
import { CustomerStatementPanel } from './CustomerStatementPanel.js';
import { LineItemsEditor, createBlankLineItem, fromLineItemDtos, toLineItemInputs, type EditableLineItem } from './LineItemsEditor.js';
import { SendDocumentModal } from './SendDocumentModal.js';
import {
  useBillingMutations,
  useBillingNumbering,
  useCatalogItems,
  useCreditNotes,
  useInvoiceDetail,
  useInvoices,
  useRecurringHistory,
  useRecurringInvoices,
  useTaxRates,
  useUnbilledItems,
} from './useBilling.js';

function invStatusBadge(status: string): string {
  if (status === 'paid' || status === 'closed') return 'green';
  if (status === 'overdue' || status === 'void') return 'red';
  if (status === 'partially_paid' || status === 'partially_applied' || status === 'sent' || status === 'viewed') return 'amber';
  return '';
}

export function InvoicesPage({
  data,
  initialInvoiceId,
  initialRecurringId,
  initialCreate,
}: {
  data: WorkspaceBootstrapPayload;
  initialInvoiceId?: string;
  initialRecurringId?: string;
  initialCreate?: boolean;
}) {
  const { can, session } = useAuth();
  const [postingAccountId, setPostingAccountId] = useState('');
  const postingChoice = can('accounting:read') && (can('accounting:post') || can('accounting:accounts')) ? { postingAccountId: postingAccountId || null } : {};
  const { toast } = useToast();
  const [tab, setTab] = useState<'invoices' | 'recurring' | 'credits' | 'catalog'>(initialRecurringId ? 'recurring' : 'invoices');
  const [recurringFilter, setRecurringFilter] = useState(initialRecurringId);
  const [statusFilter, setStatusFilter] = useState('');
  const [customerFilter, setCustomerFilter] = useState('');
  const [currencyFilter, setCurrencyFilter] = useState('');
  const [fromDateFilter, setFromDateFilter] = useState('');
  const [toDateFilter, setToDateFilter] = useState('');
  const [period, setPeriod] = useState('');
  const rangeFilters = { from: fromDateFilter, to: toDateFilter, currency: currencyFilter };
  function resetPages() {
    setPage(1);
    setCnPage(1);
    setSelectedInvIds([]);
  }

  const [searchText, setSearchText] = useState('');
  const [invSort, setInvSort] = useState('issueDate:desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [creditSource, setCreditSource] = useState<InvoiceDto | null>(null);
  const [selectedInvoiceId, setSelectedInvoiceId] = useState<string | null>(initialInvoiceId ?? null);
  const [previewDoc, setPreviewDoc] = useState<{ title: string; htmlUrl: string; pdfUrl: string; filename: string } | null>(null);
  const [editingInvoice, setEditingInvoice] = useState<InvoiceDto | null>(null);
  const [editingRecurring, setEditingRecurring] = useState<RecurringInvoiceDto | null>(null);
  const [manageId, setManageId] = useState<string | null>(null);
  const [historyRecurringId, setHistoryRecurringId] = useState<string | null>(null);
  const [editingCreditNote, setEditingCreditNote] = useState<CreditNoteDto | null>(null);
  const [sendTarget, setSendTarget] = useState<{
    docType: 'invoice' | 'credit_note';
    docId: string;
    docNumber: string;
    customerId: string;
    customerName: string;
    amountFormatted: string;
    dueDate?: string;
    publicToken: string;
  } | null>(null);
  const [viewPayment, setViewPayment] = useState<PaymentDto | null>(null);

  // Credit Notes filter & sort state
  const [cnStatusFilter, setCnStatusFilter] = useState('');
  const [cnSearchText, setCnSearchText] = useState('');
  const [cnSort, setCnSort] = useState('issueDate:desc');
  const [cnPage, setCnPage] = useState(1);

  // Modals
  const [showNewInvoice, setShowNewInvoice] = useState(false);
  const [showLivePreview, setShowLivePreview] = useState(() => window.matchMedia('(min-width: 801px)').matches);
  const [selectedInvIds, setSelectedInvIds] = useState<string[]>([]);
  const [showLumpSumModal, setShowLumpSumModal] = useState(false);
  const { t } = useLocale();
  const [statementCustomerId, setStatementCustomerId] = useState<string | null>(null);
  const [showNewRecurring, setShowNewRecurring] = useState(false);
  const [showNewCredit, setShowNewCredit] = useState(false);
  const [applyModalCredit, setApplyModalCredit] = useState<CreditNoteDto | null>(null);
  const [refundModalCredit, setRefundModalCredit] = useState<CreditNoteDto | null>(null);
  const [manualPaymentInvoiceId, setManualPaymentInvoiceId] = useState<string | null>(null);
  const payMut = usePaymentMutations();
  const numberingQuery = useBillingNumbering();

  const [invSortBy, invSortDir] = invSort.split(':') as [string, 'asc' | 'desc'];
  const [cnSortBy, cnSortDir] = cnSort.split(':') as [string, 'asc' | 'desc'];
  const invoicesQuery = useInvoices({
    ...rangeFilters,
    ...(statusFilter ? { status: statusFilter } : {}),
    ...(customerFilter ? { customerId: customerFilter } : {}),
    ...(searchText.trim() ? { search: searchText.trim() } : {}),
    sortBy: invSortBy,
    sortDir: invSortDir,
    page,
    pageSize,
  });
  const allInvoicesQuery = useInvoices({ pageSize: 200 });
  const detailQuery = useInvoiceDetail(selectedInvoiceId);
  const recurringQuery = useRecurringInvoices();
  const recurringHistoryQuery = useRecurringHistory(historyRecurringId);
  const creditNotesQuery = useCreditNotes({
    ...rangeFilters,
    ...(cnStatusFilter ? { status: cnStatusFilter } : {}),
    ...(cnSearchText.trim() ? { search: cnSearchText.trim() } : {}),
    sortBy: cnSortBy,
    sortDir: cnSortDir,
    page: cnPage,
    pageSize: 25,
  });

  const customersQuery = useCustomers();
  const taxesQuery = useTaxRates();
  const catalogQuery = useCatalogItems();
  const mut = useBillingMutations();

  const invoices = invoicesQuery.data?.invoices ?? [];
  const allInvoices = allInvoicesQuery.data?.invoices ?? [];
  const schedules = recurringQuery.data?.schedules ?? [];
  const managed = schedules.find(s => s.id === manageId);
  const visibleSchedules = recurringFilter ? schedules.filter(schedule => schedule.id === recurringFilter) : schedules;
  const creditNotes = creditNotesQuery.data?.creditNotes ?? [];
  const customers = customersQuery.data?.customers ?? [];
  const taxes = taxesQuery.data?.taxes ?? [];
  const catalog = catalogQuery.data?.items ?? [];

  // --- Shared Builder State (Invoice / Recurring / Credit Note) ---
  const [customerId, setCustomerId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [currency, setCurrency] = useState(data.workspace.defaultCurrency || 'NGN');
  const [issueDate, setIssueDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [dueDate, setDueDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 14);
    return d.toISOString().slice(0, 10);
  });
  const [templateKey, setTemplateKey] = useState<PdfTemplateKey>('studio_minimal');
  const [allowedPaymentMethods, setAllowedPaymentMethods] = useState<InvoicePaymentMethodKey[]>(['paystack', 'flutterwave', 'offline']);
  const [notes, setNotes] = useState('');
  const [reason, setReason] = useState('');
  const [sourceInvoiceId, setSourceInvoiceId] = useState('');
  const [items, setItems] = useState<EditableLineItem[]>(() => [createBlankLineItem()]);
  const [discountType, setDiscountType] = useState<DiscountType>('none');
  const [discountInput, setDiscountInput] = useState('0');
  const [discountTiming, setDiscountTiming] = useState<DiscountTiming>('before_tax');
  const [adjustmentMajor, setAdjustmentMajor] = useState('0');
  const [selectedTimeIds, setSelectedTimeIds] = useState<string[]>([]);
  const [selectedExpenseIds, setSelectedExpenseIds] = useState<string[]>([]);

  // Recurring-only fields
  const [recTitle, setRecTitle] = useState('');
  const [recFreq, setRecFreq] = useState<RecurringFrequency>('monthly');
  const [recIntervalCount, setRecIntervalCount] = useState(1);
  const [recNextRun, setRecNextRun] = useState(() => new Date().toISOString().slice(0, 10));
  const [recEndDate, setRecEndDate] = useState('');
  const [recMaxOccurrences, setRecMaxOccurrences] = useState('');
  const [recDueDays, setRecDueDays] = useState(14);
  const [recAutoSend, setRecAutoSend] = useState(true);
  const [recTerms, setRecTerms] = useState('');

  // Apply / Refund credit state
  const [allocInvoiceId, setAllocInvoiceId] = useState('');
  const allocationTarget = allInvoices.find(i => i.id === allocInvoiceId);
  const [allocAmountMajor, setAllocAmountMajor] = useState('');
  const [refundAmountMajor, setRefundAmountMajor] = useState('');
  const [refundBank, setRefundBank] = useState('');
  const [refundMode, setRefundMode] = useState('bank_transfer');
  const [refundRef, setRefundRef] = useState('');

  // New Catalog Item state
  const [catName, setCatName] = useState('');
  const [catSku, setCatSku] = useState('');
  const [catUnit, setCatUnit] = useState('unit');
  const [catPrice, setCatPrice] = useState('');
  const [catCategory, setCatCategory] = useState('Services');

  // Fetch unbilled time/expenses for the selected customer (and optional project filter) in New Invoice Builder
  const unbilledQuery = useUnbilledItems(!editingInvoice && showNewInvoice && customerId ? customerId : null, projectId || null);
  const unbilledTime = unbilledQuery.data?.timeEntries ?? [];
  const unbilledExpenses = unbilledQuery.data?.expenses ?? [];
  const unbilledSelectedTotalMinor = useMemo(() => {
    const tSum = unbilledTime.filter(t => selectedTimeIds.includes(t.id)).reduce((s, t) => s + t.amountMinor, 0);
    const eSum = unbilledExpenses.filter(e => selectedExpenseIds.includes(e.id)).reduce((s, e) => s + e.billableAmountMinor, 0);
    return tSum + eSum;
  }, [unbilledTime, unbilledExpenses, selectedTimeIds, selectedExpenseIds]);

  function resetBuilder(prefill?: {
    customerId?: string;
    sourceInvoiceId?: string;
    currency?: string;
    reason?: string;
    templateKey?: PdfTemplateKey;
    items?: EditableLineItem[];
    discountType?: DiscountType;
    discountValue?: number;
    discountTiming?: DiscountTiming;
    adjustmentMinor?: number;
    notes?: string;
  }) {
    const defTaxes = taxes.filter(t => t.isDefault).map(t => t.id);
    const cur = prefill?.currency ?? data.workspace.defaultCurrency ?? 'NGN';
    setPostingAccountId('');
    setEditingInvoice(null);
    setEditingRecurring(null);
    setEditingCreditNote(null);
    setCustomerId(prefill?.customerId ?? customers[0]?.id ?? '');
    setProjectId('');
    setSourceInvoiceId(prefill?.sourceInvoiceId ?? '');
    setCurrency(cur);
    setTemplateKey(prefill?.templateKey ?? 'studio_minimal');
    setAllowedPaymentMethods(['paystack', 'flutterwave', 'offline']);
    setItems(prefill?.items && prefill.items.length > 0 ? prefill.items : [createBlankLineItem(defTaxes)]);
    const dType = prefill?.discountType ?? 'none';
    setDiscountType(dType);
    setDiscountInput(
      dType === 'percent' ? String((prefill?.discountValue ?? 0) / 100) : dType === 'fixed' ? String(fromMinorUnits(prefill?.discountValue ?? 0, cur)) : '0',
    );
    setDiscountTiming(prefill?.discountTiming ?? 'before_tax');
    setAdjustmentMajor(prefill?.adjustmentMinor ? String(fromMinorUnits(prefill.adjustmentMinor, cur)) : '0');
    setNotes(prefill?.notes ?? '');
    setReason(prefill?.reason ?? '');
    setSelectedTimeIds([]);
    setSelectedExpenseIds([]);
  }

  // A Home shortcut opens exactly the normal blank editor, once the default
  // customer and taxes can be populated. Do not reset a manually opened draft.
  const requestedCreate = useRef(!!initialCreate && !initialInvoiceId && !initialRecurringId && can('invoices:read') && can('invoices:write'));
  useEffect(() => {
    if (!requestedCreate.current) return;
    if (showNewInvoice || selectedInvoiceId || showLumpSumModal || tab !== 'invoices' || !can('invoices:write') || !can('invoices:read')) {
      requestedCreate.current = false;
      return;
    }
    if (customersQuery.isPending || taxesQuery.isPending) return;
    requestedCreate.current = false;
    resetBuilder();
    setShowNewInvoice(true);
  }, [customersQuery.isPending, taxesQuery.isPending, showNewInvoice, selectedInvoiceId, showLumpSumModal, tab, can]);

  function openNewRecurringModal() {
    resetBuilder();
    setEditingRecurring(null);
    setRecTitle('');
    setRecFreq('monthly');
    setRecIntervalCount(1);
    setRecNextRun(new Date().toISOString().slice(0, 10));
    setRecEndDate('');
    setRecMaxOccurrences('');
    setRecDueDays(14);
    setRecAutoSend(true);
    setRecTerms('');
    setShowNewRecurring(true);
  }

  function openEditRecurringModal(sc: RecurringInvoiceDto) {
    setEditingRecurring(sc);
    setCustomerId(sc.customerId);
    setProjectId(sc.projectId ?? '');
    setCurrency(sc.currency);
    setTemplateKey(sc.templateKey);
    setPostingAccountId(sc.postingAccountId ?? '');
    setRecTitle(sc.title);
    setRecFreq(sc.frequency);
    setRecIntervalCount(sc.intervalCount || 1);
    setRecNextRun(sc.nextRunDate);
    setRecEndDate(sc.endDate ?? '');
    setRecMaxOccurrences(sc.maxOccurrences ? String(sc.maxOccurrences) : '');
    setRecDueDays(sc.dueDays ?? 14);
    setRecAutoSend(sc.autoSend);
    setNotes(sc.notes ?? '');
    setRecTerms(sc.terms ?? '');
    setItems(
      sc.items.length > 0
        ? sc.items.map(it => ({
            key: Math.random().toString(36).slice(2, 9),
            itemType: it.itemType ?? 'item',
            catalogItemId: it.catalogItemId ?? null,
            name: it.name,
            description: it.description ?? '',
            quantity: String(it.quantity),
            unit: it.unit ?? 'unit',
            unitPriceMajor: String(fromMinorUnits(it.unitPriceMinor, sc.currency)),
            discountPct: String((it.discountBps ?? 0) / 100),
            taxRateIds: it.taxRateIds ?? [],
            isOptional: Boolean(it.isOptional),
            isSelected: it.isSelected !== false,
          }))
        : [createBlankLineItem()],
    );
    setDiscountType(sc.discountType);
    setDiscountInput(
      sc.discountType === 'percent'
        ? String(sc.discountValue / 100)
        : sc.discountType === 'fixed'
          ? String(fromMinorUnits(sc.discountValue, sc.currency))
          : '0',
    );
    setDiscountTiming(sc.discountTiming);
    setAdjustmentMajor(String(fromMinorUnits(sc.adjustmentMinor, sc.currency)));
    setShowNewRecurring(true);
  }

  function openEditCreditNoteModal(cn: CreditNoteDto) {
    setEditingCreditNote(cn);
    setCustomerId(cn.customerId);
    setSourceInvoiceId(cn.sourceInvoiceId ?? '');
    setCurrency(cn.currency);
    setIssueDate(cn.issueDate);
    setTemplateKey(cn.templateKey);
    setPostingAccountId(cn.postingAccountId ?? '');
    setReason(cn.reason ?? '');
    setNotes(cn.notes ?? '');
    setItems(fromLineItemDtos(cn.items, cn.currency));
    setDiscountType(cn.discountType);
    setDiscountInput(
      cn.discountType === 'percent'
        ? String(cn.discountValue / 100)
        : cn.discountType === 'fixed'
          ? String(fromMinorUnits(cn.discountValue, cn.currency))
          : '0',
    );
    setDiscountTiming(cn.discountTiming);
    setAdjustmentMajor(String(fromMinorUnits(cn.adjustmentMinor, cn.currency)));
    setShowNewCredit(true);
  }

  function openEditInvoice(inv: InvoiceDto) {
    setEditingInvoice(inv);
    setCustomerId(inv.customerId);
    setProjectId(inv.projectId ?? '');
    setCurrency(inv.currency);
    setIssueDate(inv.issueDate);
    setDueDate(inv.dueDate);
    setTemplateKey(inv.templateKey);
    setPostingAccountId(inv.postingAccountId ?? '');
    setAllowedPaymentMethods(inv.allowedPaymentMethods ?? ['paystack', 'flutterwave', 'offline']);
    setItems(fromLineItemDtos(inv.items, inv.currency));
    setDiscountType(inv.discountType);
    setDiscountInput(
      inv.discountType === 'percent'
        ? String(inv.discountValue / 100)
        : inv.discountType === 'fixed'
          ? String(fromMinorUnits(inv.discountValue, inv.currency))
          : '0',
    );
    setDiscountTiming(inv.discountTiming);
    setAdjustmentMajor(String(fromMinorUnits(inv.adjustmentMinor, inv.currency)));
    setNotes(inv.notes ?? '');
    setSelectedTimeIds([]);
    setSelectedExpenseIds([]);
    setSelectedInvoiceId(null);
    setShowNewInvoice(true);
  }

  const draft = useEditorDraft(
    showNewInvoice ? (editingInvoice?.id ?? 'new') : null,
    {
      kind: 'invoice',
      version: 1,
      sourceUpdatedAt: editingInvoice?.updatedAt ?? null,
      ...postingChoice,
      customerId,
      projectId,
      currency,
      issueDate,
      dueDate,
      templateKey,
      allowedPaymentMethods,
      notes,
      items,
      discountType,
      discountInput,
      discountTiming,
      adjustmentMajor,
      selectedTimeIds,
      selectedExpenseIds,
    },
    d => {
      setCustomerId(d.customerId);
      setProjectId(d.projectId);
      setCurrency(d.currency);
      setIssueDate(d.issueDate);
      setDueDate(d.dueDate);
      setTemplateKey(d.templateKey);
      if (d.postingAccountId !== undefined && (!editingInvoice || editingInvoice.status === 'draft')) setPostingAccountId(d.postingAccountId ?? '');
      setAllowedPaymentMethods(d.allowedPaymentMethods);
      setNotes(d.notes);
      setItems(d.items);
      setDiscountType(d.discountType);
      setDiscountInput(d.discountInput);
      setDiscountTiming(d.discountTiming);
      setAdjustmentMajor(d.adjustmentMajor);
      setSelectedTimeIds(d.selectedTimeIds);
      setSelectedExpenseIds(d.selectedExpenseIds);
    },
  );
  function closeInvoice() {
    if (!draft.mayClose()) return;
    setShowNewInvoice(false);
    setEditingInvoice(null);
  }
  async function submitInvoice(e: FormEvent) {
    e.preventDefault();
    const parsedItems = toLineItemInputs(items, currency);
    if (!customerId || (parsedItems.length === 0 && selectedTimeIds.length === 0 && selectedExpenseIds.length === 0)) {
      toast('Select a customer and add line items or unbilled time/expenses');
      return;
    }
    const discountValue =
      discountType === 'percent'
        ? Math.round((Number(discountInput) || 0) * 100)
        : discountType === 'fixed'
          ? toMinorUnits(Number(discountInput) || 0, currency)
          : 0;

    if (!(await draft.prepare())) return;
    if (editingInvoice) {
      mut.updateInvoice.mutate(
        {
          id: editingInvoice.id,
          body: {
            projectId: projectId || null,
            issueDate,
            dueDate,
            currency,
            templateKey,
            allowedPaymentMethods,
            discountType,
            discountValue,
            ...postingChoice,
            discountTiming,
            adjustmentMinor: toMinorUnits(Number(adjustmentMajor) || 0, currency),
            notes,
            items: parsedItems,
          },
        },
        {
          onError: draft.resume,
          onSuccess: res => {
            void draft.finish();
            setShowNewInvoice(false);
            setEditingInvoice(null);
            setSelectedInvoiceId(res.invoice.id);
          },
        },
      );
      return;
    }

    mut.createInvoice.mutate(
      {
        customerId,
        projectId: projectId || null,
        issueDate,
        dueDate,
        currency,
        templateKey,
        allowedPaymentMethods,
        discountType,
        discountValue,
        ...postingChoice,
        discountTiming,
        adjustmentMinor: toMinorUnits(Number(adjustmentMajor) || 0, currency),
        notes,
        items: parsedItems,
        importTimeEntryIds: selectedTimeIds,
        importExpenseIds: selectedExpenseIds,
      },
      {
        onError: draft.resume,
        onSuccess: res => {
          void draft.finish();
          setShowNewInvoice(false);
          setSelectedInvoiceId(res.invoice.id);
        },
      },
    );
  }

  function submitRecurring(e: FormEvent) {
    e.preventDefault();
    const parsedItems = toLineItemInputs(items, currency);
    if (!customerId || !recTitle.trim() || parsedItems.length === 0) return;
    const discountValue =
      discountType === 'percent'
        ? Math.round((Number(discountInput) || 0) * 100)
        : discountType === 'fixed'
          ? toMinorUnits(Number(discountInput) || 0, currency)
          : 0;
    const payload = {
      customerId,
      projectId: projectId || null,
      title: recTitle.trim(),
      frequency: recFreq,
      intervalCount: Math.max(1, Number(recIntervalCount) || 1),
      nextRunDate: recNextRun,
      endDate: recEndDate || null,
      maxOccurrences: recMaxOccurrences ? Math.max(1, Number(recMaxOccurrences)) : null,
      dueDays: Math.max(0, Number(recDueDays) || 0),
      autoSend: recAutoSend,
      currency,
      templateKey,
      discountType,
      discountValue,
      ...postingChoice,
      discountTiming,
      adjustmentMinor: toMinorUnits(Number(adjustmentMajor) || 0, currency),
      notes,
      terms: recTerms,
      items: parsedItems,
    };
    if (editingRecurring) {
      mut.updateRecurring.mutate(
        { id: editingRecurring.id, body: payload },
        {
          onSuccess: () => {
            setShowNewRecurring(false);
            setEditingRecurring(null);
          },
        },
      );
      return;
    }
    mut.createRecurring.mutate(payload, { onSuccess: () => setShowNewRecurring(false) });
  }

  function submitCreditNote(e: FormEvent) {
    e.preventDefault();
    const parsedItems = toLineItemInputs(items, currency);
    if (!customerId || parsedItems.length === 0) return;
    const discountValue =
      discountType === 'percent'
        ? Math.round((Number(discountInput) || 0) * 100)
        : discountType === 'fixed'
          ? toMinorUnits(Number(discountInput) || 0, currency)
          : 0;
    if (editingCreditNote) {
      mut.updateCreditNote.mutate(
        {
          id: editingCreditNote.id,
          body: {
            issueDate,
            currency,
            templateKey,
            discountType,
            discountValue,
            ...postingChoice,
            discountTiming,
            adjustmentMinor: toMinorUnits(Number(adjustmentMajor) || 0, currency),
            reason,
            notes,
            items: parsedItems,
          },
        },
        {
          onSuccess: () => {
            setShowNewCredit(false);
            setEditingCreditNote(null);
          },
        },
      );
      return;
    }
    mut.createCreditNote.mutate(
      {
        customerId,
        sourceInvoiceId: sourceInvoiceId || null,
        issueDate,
        currency,
        templateKey,
        discountType,
        discountValue,
        ...postingChoice,
        discountTiming,
        adjustmentMinor: toMinorUnits(Number(adjustmentMajor) || 0, currency),
        reason,
        notes,
        items: parsedItems,
        status: 'open',
      },
      { onSuccess: () => setShowNewCredit(false) },
    );
  }

  function submitApplyCredit(e: FormEvent) {
    e.preventDefault();
    if (!applyModalCredit || !allocInvoiceId) return;
    const amt = statementMinor(allocAmountMajor, applyModalCredit.currency) ?? 0;
    if (amt <= 0) return;
    mut.applyCreditNote.mutate(
      { id: applyModalCredit.id, body: { invoiceId: allocInvoiceId, amountMinor: amt } },
      { onSuccess: () => setApplyModalCredit(null) },
    );
  }

  function submitRefundCredit(e: FormEvent) {
    e.preventDefault();
    if (!refundModalCredit) return;
    const amt = statementMinor(refundAmountMajor, refundModalCredit.currency) ?? 0;
    if (amt <= 0) return;
    mut.refundCreditNote.mutate(
      {
        id: refundModalCredit.id,
        body: {
          amountMinor: amt,
          paymentMode: refundMode,
          bankAccountId: refundMode === 'bank_transfer' ? refundBank || null : null,
          reference: refundRef.trim(),
        },
      },
      { onSuccess: () => setRefundModalCredit(null) },
    );
  }

  function submitCatalogItem(e: FormEvent) {
    e.preventDefault();
    const price = toMinorUnits(Number(catPrice) || 0, data.workspace.defaultCurrency);
    if (!catName.trim()) return;
    mut.createCatalogItem.mutate(
      {
        sku: catSku.trim(),
        name: catName.trim(),
        unit: catUnit.trim() || 'unit',
        unitPriceMinor: price,
        currency: data.workspace.defaultCurrency,
        category: catCategory.trim() || 'Services',
        defaultTaxRateIds: taxes.filter(t => t.isDefault).map(t => t.id),
      },
      {
        onSuccess: () => {
          setCatName('');
          setCatSku('');
          setCatPrice('');
        },
      },
    );
  }

  function copyLink(type: 'invoice' | 'credit-note', token: string) {
    const url = `${window.location.origin}/p/${type}/${token}`;
    const fallback = () => window.prompt('Copy this public link', url);
    if (!navigator.clipboard) {
      fallback();
      return;
    }
    void navigator.clipboard.writeText(url).then(() => toast('Public link copied to clipboard'), fallback);
  }

  const invoiceSummary = Object.entries(invoicesQuery.data?.summary ?? {});
  const creditSummary = Object.entries(creditNotesQuery.data?.summary ?? {});
  const overdueCount = invoiceSummary.reduce((total, [, value]) => total + value.overdueCount, 0);
  const draftCount = invoiceSummary.reduce((total, [, value]) => total + value.draftCount, 0);

  function formatTotals(amounts: Array<[string, number]>): string {
    return amounts.length
      ? amounts
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([currency, minor]) => formatMoney(minor, currency))
          .join(' · ')
      : formatMoney(0, (tab !== 'recurring' && currencyFilter) || data.workspace.defaultCurrency);
  }

  const scheduleTaxes = new Map(taxes.map(t => [t.id, t]));
  const scheduleTotal = (schedule: RecurringInvoiceDto) => scheduleCycleMinor(schedule, scheduleTaxes);

  const activeSchedules = schedules.filter(s => s.status === 'active' && !s.recovery?.suspended);
  const recIn7d = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const dueNext7dCount = activeSchedules.filter(s => s.nextRunDate <= recIn7d).length;
  const recurringMonthlyTotals = new Map<string, number>();
  const mrrDate = new Date().toISOString().slice(0, 10);
  for (const schedule of activeSchedules) {
    if (!contributesToMrr(schedule, mrrDate)) continue;
    const monthly = normalizeToMrrMinor(scheduleTotal(schedule), schedule.frequency, schedule.intervalCount);
    recurringMonthlyTotals.set(schedule.currency, (recurringMonthlyTotals.get(schedule.currency) ?? 0) + monthly);
  }

  const upcomingDatesPreview = useMemo(
    () =>
      computeUpcomingRunDates(recNextRun, recFreq, Math.max(1, Number(recIntervalCount) || 1), {
        endDate: recEndDate || null,
        maxOccurrences: recMaxOccurrences ? Number(recMaxOccurrences) : null,
        occurrencesGenerated: editingRecurring?.occurrencesGenerated ?? 0,
        count: 6,
      }),
    [recNextRun, recFreq, recIntervalCount, recEndDate, recMaxOccurrences, editingRecurring],
  );

  return (
    <div className="page wide">
      {selectedInvoiceId && detailQuery.isError && <p role="alert">This invoice is unavailable. Check your access or refresh the list.</p>}
      <div className="ph">
        <div>
          <h1>Invoices & Credit Notes</h1>
          <p>Numbered invoicing, billable time/expense import, recurring billing, credit allocation, PDFs & public URLs.</p>
        </div>
        <div className="acts">
          {tab === 'invoices' && (
            <>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setStatementCustomerId(customerFilter || customers[0]?.id || '')}>
                <FileCheck2 size={13} /> {t('Statement')}
              </button>
              {can('payments:write') && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowLumpSumModal(true)}>
                  <Layers size={13} /> Lump-Sum Payment
                </button>
              )}
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => mut.checkOverdue.mutate()}>
                <AlertTriangle size={13} /> Check Overdue
              </button>
              <TaxInvoiceButton open={setSelectedInvoiceId} />
              <button
                type="button"
                className="btn btn-primary"
                disabled={!can('invoices:write')}
                onClick={() => {
                  resetBuilder();
                  setShowNewInvoice(true);
                }}
              >
                <Plus size={14} /> New Invoice
              </button>
            </>
          )}
          {tab === 'recurring' && (
            <>
              <button type="button" className="btn btn-secondary btn-sm" disabled={mut.runDueRecurring.isPending} onClick={() => mut.runDueRecurring.mutate()}>
                <RefreshCw size={13} /> Run Due Now
              </button>
              <button type="button" className="btn btn-primary" onClick={openNewRecurringModal}>
                <Plus size={14} /> New Schedule
              </button>
            </>
          )}
          {tab === 'credits' && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                resetBuilder();
                setShowNewCredit(true);
              }}
            >
              <Plus size={14} /> Issue Credit Note
            </button>
          )}
        </div>
      </div>

      {(tab === 'invoices' || tab === 'credits') && (
        <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
          <strong>Issue date</strong>
          <select
            className="input"
            aria-label="Issue period"
            style={{ width: 'auto' }}
            value={period}
            onChange={e => {
              const key = e.target.value;
              setPeriod(key);
              resetPages();
              if (key === 'custom') return;
              const range = issuePeriod(key, localDay(new Date(), data.workspace.timezone));
              setFromDateFilter(range.from);
              setToDateFilter(range.to);
            }}
          >
            {Object.entries(issuePeriods).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
          <DatePicker
            value={fromDateFilter}
            onChange={v => {
              setPeriod('custom');
              setFromDateFilter(v);
              resetPages();
            }}
            placeholder="Issued from…"
            presets="range"
            style={{ width: 148 }}
          />
          <DatePicker
            value={toDateFilter}
            onChange={v => {
              setPeriod('custom');
              setToDateFilter(v);
              resetPages();
            }}
            placeholder="Issued to…"
            presets="range"
            style={{ width: 148 }}
          />
          <select
            className="input"
            aria-label="Currency filter"
            style={{ width: 'auto' }}
            value={currencyFilter}
            onChange={e => {
              setCurrencyFilter(e.target.value);
              resetPages();
            }}
          >
            <option value="">All currencies</option>
            {Object.keys(CURRENCY_META).map(c => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          {fromDateFilter && toDateFilter && fromDateFilter > toDateFilter && <span role="alert">Choose a start date before the end date.</span>}
        </div>
      )}
      {/* Tab-Contextual Summary KPIs */}
      {tab === 'recurring' ? (
        <div className="billing-overview-grid">
          <div className="panel" style={{ padding: 14 }}>
            <div className="faint" style={{ fontSize: 12 }}>
              Active Schedules
            </div>
            <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{activeSchedules.length}</div>
          </div>
          <div className="panel" style={{ padding: 14 }}>
            <div className="faint" style={{ fontSize: 12 }}>
              Est. Monthly Recurring (MRR)
            </div>
            <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4, color: 'var(--green)' }}>
              {taxesQuery.isSuccess ? formatTotals([...recurringMonthlyTotals]) : '—'}
            </div>
          </div>
          <div className="panel" style={{ padding: 14 }}>
            <div className="faint" style={{ fontSize: 12 }}>
              Due Within 7 Days
            </div>
            <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{dueNext7dCount}</div>
          </div>
          <div className="panel" style={{ padding: 14 }}>
            <div className="faint" style={{ fontSize: 12 }}>
              Paused, suspended or completed
            </div>
            <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{schedules.length - activeSchedules.length}</div>
          </div>
        </div>
      ) : tab === 'credits' ? (
        <div className="billing-overview-grid">
          <div className="panel" style={{ padding: 14 }}>
            <div className="faint" style={{ fontSize: 12 }}>
              Total Credits Issued
            </div>
            <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>
              {creditNotesQuery.isSuccess ? formatTotals(creditSummary.map(([currency, totals]) => [currency, totals.issued])) : '—'}
            </div>
          </div>
          <div className="panel" style={{ padding: 14 }}>
            <div className="faint" style={{ fontSize: 12 }}>
              Available Customer Credit
            </div>
            <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4, color: 'var(--accent)' }}>
              {creditNotesQuery.isSuccess ? formatTotals(creditSummary.map(([currency, totals]) => [currency, totals.available])) : '—'}
            </div>
          </div>
          <div className="panel" style={{ padding: 14 }}>
            <div className="faint" style={{ fontSize: 12 }}>
              Applied to Invoices
            </div>
            <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4, color: 'var(--green)' }}>
              {creditNotesQuery.isSuccess ? formatTotals(creditSummary.map(([currency, totals]) => [currency, totals.applied])) : '—'}
            </div>
          </div>
          <div className="panel" style={{ padding: 14 }}>
            <div className="faint" style={{ fontSize: 12 }}>
              Cash Refunded
            </div>
            <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>
              {creditNotesQuery.isSuccess ? formatTotals(creditSummary.map(([currency, totals]) => [currency, totals.refunded])) : '—'}
            </div>
          </div>
        </div>
      ) : (
        <div className="billing-overview-grid">
          <div className="panel" style={{ padding: 14 }}>
            <div className="faint" style={{ fontSize: 12 }}>
              Outstanding AR
            </div>
            <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>
              {invoicesQuery.isSuccess ? formatTotals(invoiceSummary.map(([currency, totals]) => [currency, totals.outstanding])) : '—'}
            </div>
          </div>
          <div className="panel" style={{ padding: 14 }}>
            <div className="faint" style={{ fontSize: 12 }}>
              Overdue ({overdueCount})
            </div>
            <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4, color: overdueCount > 0 ? 'var(--red)' : 'inherit' }}>
              {invoicesQuery.isSuccess ? formatTotals(invoiceSummary.map(([currency, totals]) => [currency, totals.overdue])) : '—'}
            </div>
          </div>
          <div className="panel" style={{ padding: 14 }}>
            <div className="faint" style={{ fontSize: 12 }}>
              Paid (including withholding)
            </div>
            <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4, color: 'var(--green)' }}>
              {invoicesQuery.isSuccess ? formatTotals(invoiceSummary.map(([currency, totals]) => [currency, totals.paid])) : '—'}
            </div>
          </div>
          <div className="panel" style={{ padding: 14 }}>
            <div className="faint" style={{ fontSize: 12 }}>
              Drafts ({draftCount})
            </div>
            <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>
              {invoicesQuery.isSuccess ? formatTotals(invoiceSummary.map(([currency, totals]) => [currency, totals.drafts])) : '—'}
            </div>
          </div>
        </div>
      )}

      <div className="tabs" style={{ marginBottom: 14 }}>
        <button type="button" className={`tab ${tab === 'invoices' ? 'on' : ''}`} onClick={() => setTab('invoices')}>
          <Receipt size={14} /> Invoices ({invoicesQuery.data?.meta?.total ?? invoices.length})
        </button>
        <button type="button" className={`tab ${tab === 'recurring' ? 'on' : ''}`} onClick={() => setTab('recurring')}>
          <RefreshCw size={14} /> Recurring ({schedules.length})
        </button>
        <button type="button" className={`tab ${tab === 'credits' ? 'on' : ''}`} onClick={() => setTab('credits')}>
          <CreditCard size={14} /> Credit Notes ({creditNotesQuery.data?.meta?.total ?? creditNotes.length})
        </button>
        <button type="button" className={`tab ${tab === 'catalog' ? 'on' : ''}`} onClick={() => setTab('catalog')}>
          <Layers size={14} /> Products & Services ({catalog.length})
        </button>
      </div>

      {tab === 'invoices' && (
        <>
          <div className="panel" style={{ padding: 12, marginBottom: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              {(['', 'draft', 'sent', 'viewed', 'partially_paid', 'paid', 'overdue', 'void'] as const).map(st => (
                <button
                  key={st || 'all'}
                  type="button"
                  className={`btn btn-sm ${statusFilter === st ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => {
                    setStatusFilter(st);
                    setPage(1);
                  }}
                >
                  {st ? st.replace('_', ' ') : 'All'}
                </button>
              ))}
              <span className="sp" />
              <a href="/api/v1/data/export/invoices" download className="btn btn-secondary btn-sm">
                <Download size={13} /> CSV
              </a>
            </div>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                className="input"
                style={{ width: 190, height: 32, fontSize: 12.5 }}
                placeholder="Search invoice #, client, or email…"
                value={searchText}
                onChange={e => {
                  setSearchText(e.target.value);
                  setPage(1);
                }}
              />
              <div style={{ width: 220 }}>
                <CustomerSelect
                  customers={customers}
                  value={customerFilter}
                  onChange={val => {
                    setCustomerFilter(val);
                    setPage(1);
                  }}
                  allowClear
                  clearLabel="All customers"
                  placeholder="Filter by customer…"
                />
              </div>
              <span className="sp" />
              <select
                className="input"
                aria-label="Sort invoices"
                style={{ width: 'auto', height: 32, fontSize: 12.5 }}
                value={invSort}
                onChange={e => {
                  setInvSort(e.target.value);
                  setPage(1);
                }}
              >
                <option value="issueDate:desc">Issued: Newest</option>
                <option value="issueDate:asc">Issued: Oldest</option>
                <option value="dueDate:asc">Due Date: Soonest</option>
                <option value="dueDate:desc">Due Date: Latest</option>
                <option value="totalMinor:desc">Total: High → Low</option>
                <option value="totalMinor:asc">Total: Low → High</option>
                <option value="balanceDueMinor:desc">Balance: High → Low</option>
                <option value="invoiceNumber:desc">Invoice # (Desc)</option>
              </select>
            </div>
          </div>

          {selectedInvIds.length > 0 && (
            <div
              className="panel"
              style={{
                padding: '10px 14px',
                marginBottom: 12,
                borderLeft: '3px solid var(--accent)',
                display: 'flex',
                gap: 8,
                flexWrap: 'wrap',
                alignItems: 'center',
              }}
            >
              <strong style={{ fontSize: 13 }}>{selectedInvIds.length} selected</strong>
              {can('invoices:send') && (
                <>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={mut.bulkInvoiceAction.isPending}
                    onClick={() => mut.bulkInvoiceAction.mutate({ ids: selectedInvIds, action: 'send' }, { onSuccess: () => setSelectedInvIds([]) })}
                  >
                    <Send size={12} /> Send Selected
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={mut.bulkInvoiceAction.isPending}
                    onClick={() => mut.bulkInvoiceAction.mutate({ ids: selectedInvIds, action: 'remind' }, { onSuccess: () => setSelectedInvIds([]) })}
                  >
                    <AlertTriangle size={12} /> Send Reminder
                  </button>
                </>
              )}
              {can('invoices:write') && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={mut.bulkInvoiceAction.isPending}
                  onClick={() => mut.bulkInvoiceAction.mutate({ ids: selectedInvIds, action: 'void' }, { onSuccess: () => setSelectedInvIds([]) })}
                >
                  <Ban size={12} /> Void Selected
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  const chosen = invoices.filter(i => selectedInvIds.includes(i.id));
                  if (chosen.length === 0) return;
                  const rows = [
                    ['Invoice #', 'Customer', 'Status', 'Issue Date', 'Due Date', 'Currency', 'Total', 'Balance Due'],
                    ...chosen.map(i => [
                      i.invoiceNumber,
                      i.customerName || '',
                      i.status,
                      i.issueDate,
                      i.dueDate,
                      i.currency,
                      String(fromMinorUnits(i.totalMinor, i.currency)),
                      String(fromMinorUnits(i.balanceDueMinor, i.currency)),
                    ]),
                  ];
                  const csv = buildCsv(rows);
                  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `invoices-${new Date().toISOString().slice(0, 10)}.csv`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
              >
                <Download size={12} /> Export CSV
              </button>
              <span className="sp" />
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelectedInvIds([])}>
                Clear Selection
              </button>
            </div>
          )}

          <section className="panel">
            {invoicesQuery.isPending ? (
              <div className="panel-b muted" role="status">
                Loading invoices…
              </div>
            ) : invoicesQuery.isError ? (
              <div className="panel-b record-labels" role="alert">
                Couldn't load invoices.{' '}
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => void invoicesQuery.refetch()}>
                  Retry
                </button>
              </div>
            ) : invoices.length === 0 ? (
              <EmptyState
                icon={<Receipt size={20} />}
                title="No invoices found"
                text="Create a numbered invoice with multi-tax calculations, unbilled project time/expenses, and live public PDF links."
              />
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="perm-t responsive-record-table" role="table" style={{ minWidth: 860 }}>
                  <thead>
                    <tr role="row">
                      <th style={{ width: 34, paddingLeft: 12 }}>
                        <input
                          type="checkbox"
                          aria-label="Select all invoices"
                          checked={invoices.length > 0 && invoices.every(i => selectedInvIds.includes(i.id))}
                          onChange={e => setSelectedInvIds(e.target.checked ? invoices.map(x => x.id) : [])}
                        />
                      </th>
                      <th style={{ textAlign: 'left' }}>Invoice #</th>
                      <th style={{ textAlign: 'left' }}>Customer</th>
                      <th style={{ textAlign: 'left' }}>Status</th>
                      <th style={{ textAlign: 'left' }}>Due Date</th>
                      <th style={{ textAlign: 'right' }}>Total</th>
                      <th style={{ textAlign: 'right' }}>Balance Due</th>
                      <th style={{ textAlign: 'right', paddingRight: 14 }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                    {invoices.map(inv => (
                      <tr role="row" key={inv.id} style={{ cursor: 'pointer' }} onClick={() => setSelectedInvoiceId(inv.id)}>
                        <td data-label="Selection" role="cell" style={{ paddingLeft: 12 }} onClick={e => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            aria-label={`Select ${inv.invoiceNumber}`}
                            checked={selectedInvIds.includes(inv.id)}
                            onChange={e => setSelectedInvIds(prev => (e.target.checked ? [...prev, inv.id] : prev.filter(id => id !== inv.id)))}
                          />
                        </td>
                        <td className="record-table-title" role="cell" style={{ textAlign: 'left' }}>
                          <strong style={{ fontFamily: 'var(--font-mono)' }}>{inv.invoiceNumber}</strong>
                        </td>
                        <td data-label="Customer" role="cell" style={{ textAlign: 'left' }}>
                          {inv.customerName || 'Customer'}
                        </td>
                        <td data-label="Status" role="cell" style={{ textAlign: 'left' }}>
                          <span className={`badge ${invStatusBadge(inv.status)}`}>{inv.status.replace('_', ' ')}</span>
                        </td>
                        <td data-label="Due date" role="cell" style={{ textAlign: 'left' }} className="muted">
                          {inv.dueDate}
                        </td>
                        <td data-label="Total" role="cell" style={{ textAlign: 'right' }}>
                          {formatMoney(inv.totalMinor, inv.currency)}
                        </td>
                        <td data-label="Balance due" role="cell" style={{ textAlign: 'right', fontWeight: 600 }}>
                          {formatMoney(inv.balanceDueMinor, inv.currency)}
                        </td>
                        <td className="record-table-actions" role="cell" style={{ textAlign: 'right', paddingRight: 14 }} onClick={e => e.stopPropagation()}>
                          <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelectedInvoiceId(inv.id)}>
                              <Eye size={12} /> View
                            </button>
                            {can('invoices:send') && inv.status !== 'void' && inv.status !== 'paid' && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                title="Send invoice with custom recipients & message"
                                onClick={() =>
                                  setSendTarget({
                                    docType: 'invoice',
                                    docId: inv.id,
                                    docNumber: inv.invoiceNumber,
                                    customerId: inv.customerId,
                                    customerName: inv.customerName || 'Customer',
                                    amountFormatted: formatMoney(inv.totalMinor, inv.currency),
                                    dueDate: inv.dueDate,
                                    publicToken: inv.publicToken,
                                  })
                                }
                              >
                                <Send size={12} /> Send
                              </button>
                            )}
                            {!inv.liveTax && can('invoices:write') && inv.status !== 'void' && inv.status !== 'paid' && (
                              <button type="button" className="btn btn-secondary btn-sm" onClick={() => openEditInvoice(inv)}>
                                <Pencil size={12} /> Edit
                              </button>
                            )}
                            <button type="button" className="ibtn ibtn-xs" title="Copy public link" onClick={() => copyLink('invoice', inv.publicToken)}>
                              <Copy size={13} />
                            </button>
                            <a href={`/p/invoice/${inv.publicToken}`} target="_blank" rel="noreferrer" className="ibtn ibtn-xs" title="Open public URL">
                              <ExternalLink size={13} />
                            </a>
                            <button
                              type="button"
                              className="ibtn ibtn-xs"
                              title="Preview / Print PDF"
                              onClick={() =>
                                setPreviewDoc({
                                  title: `Invoice ${inv.invoiceNumber}`,
                                  htmlUrl: `/api/v1/billing/documents/invoice/${inv.id}/html`,
                                  pdfUrl: `/api/v1/billing/documents/invoice/${inv.id}/pdf`,
                                  filename: `${inv.invoiceNumber}.pdf`,
                                })
                              }
                            >
                              <Printer size={13} />
                            </button>
                            <a
                              href={`/api/v1/billing/documents/invoice/${inv.id}/pdf`}
                              target="_blank"
                              rel="noreferrer"
                              className="ibtn ibtn-xs"
                              title="Download PDF"
                            >
                              <Download size={13} />
                            </a>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {invoicesQuery.data?.meta && (
                  <PaginationBar
                    meta={invoicesQuery.data.meta}
                    onPageChange={setPage}
                    onPageSizeChange={sz => {
                      setPageSize(sz);
                      setPage(1);
                    }}
                  />
                )}
              </div>
            )}
          </section>
        </>
      )}

      {managed && <SubscriptionChanges row={managed} close={() => setManageId(null)} />}
      {tab === 'recurring' && !recurringFilter && <Subscriptions currency={data.workspace.defaultCurrency} />}

      {tab === 'recurring' && (
        <section className="panel">
          {recurringFilter && (
            <div className="panel-h">
              <h2>Recurring schedule from report</h2>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRecurringFilter(undefined)}>
                Show all schedules
              </button>
            </div>
          )}
          {recurringQuery.isPending ? (
            <div className="panel-b muted" role="status">
              Loading recurring schedules…
            </div>
          ) : recurringQuery.isError ? (
            <div className="panel-b record-labels" role="alert">
              Couldn't load recurring schedules.{' '}
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void recurringQuery.refetch()}>
                Retry
              </button>
            </div>
          ) : visibleSchedules.length === 0 ? (
            <EmptyState
              icon={<RefreshCw size={20} />}
              title="No recurring billing schedules"
              text="Automate retainers and subscriptions — BullMQ generates numbered invoices on schedule."
            />
          ) : (
            visibleSchedules.map(sc => {
              const perRunTotal = scheduleTotal(sc);
              return (
                <div key={sc.id} className="mini responsive-record">
                  <div className="col record-summary" style={{ gap: 3 }}>
                    <div className="record-labels">
                      <strong>{sc.title}</strong>
                      <span className={`badge ${sc.recovery?.suspended ? 'amber' : sc.status === 'active' ? 'green' : sc.status === 'paused' ? 'amber' : ''}`}>
                        {sc.recovery?.suspended ? 'suspended' : sc.subscriptionState?.canceledOn ? 'canceled' : sc.status}
                      </span>
                      {sc.subscriptionState?.pending && (
                        <span className="badge amber">
                          {sc.subscriptionState.pending.action} on {sc.subscriptionState.pending.effectiveDate}
                        </span>
                      )}
                      {sc.subscriptionPriceId && <span className="badge">Subscription · starts {sc.subscriptionStartDate}</span>}
                      {sc.autoSend && <span className="badge">Auto-send</span>}
                      <span style={{ fontSize: 12.5, fontWeight: 600 }}>{taxesQuery.isSuccess ? formatMoney(perRunTotal, sc.currency) : '—'} / cycle</span>
                    </div>
                    <span className="faint" style={{ fontSize: 12 }}>
                      {sc.recovery && (
                        <span style={{ display: 'block', color: 'var(--amber)' }}>
                          {sc.recovery.invoiceNumber} was due {sc.recovery.dueDate}.{' '}
                          {sc.recovery.suspended
                            ? 'Renewals are on hold until overdue balances clear.'
                            : 'Renewals stop after ' + RENEWAL_GRACE_DAYS + ' days overdue.'}{' '}
                          Open History for payment links.
                        </span>
                      )}
                      {sc.customerName} · {sc.subscriptionPriceId && sc.maxOccurrences === 1 ? 'One term of' : 'Every'}{' '}
                      {billingInterval(sc.frequency, sc.intervalCount)} ·{' '}
                      {sc.status === 'completed' ? (
                        'Complete'
                      ) : (
                        <>
                          {sc.recovery?.suspended ? 'Next run on hold' : 'Next run'}: <strong>{sc.nextRunDate}</strong>
                        </>
                      )}{' '}
                      · Net {sc.dueDays}d · Generated: {sc.occurrencesGenerated}
                      {sc.maxOccurrences ? ` / ${sc.maxOccurrences}` : ''}
                      {sc.endDate ? ` · Ends ${sc.endDate}` : ''}
                    </span>
                  </div>
                  <div className="record-actions">
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setHistoryRecurringId(sc.id)}>
                      <History size={12} /> History ({sc.occurrencesGenerated})
                    </button>
                    {sc.subscriptionPriceId && can('customers:read') && (
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setManageId(sc.id)}>
                        Manage subscription
                      </button>
                    )}
                    {!sc.subscriptionPriceId && (
                      <>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => openEditRecurringModal(sc)}>
                          <Pencil size={12} /> Edit
                        </button>
                        {sc.status !== 'completed' && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={mut.updateRecurring.isPending}
                            onClick={() => mut.updateRecurring.mutate({ id: sc.id, body: { status: sc.status === 'active' ? 'paused' : 'active' } })}
                          >
                            {sc.status === 'active' ? (
                              <>
                                <Pause size={12} /> Pause
                              </>
                            ) : (
                              <>
                                <Play size={12} /> Resume
                              </>
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          className="ibtn ibtn-xs"
                          disabled={mut.deleteRecurring.isPending}
                          onClick={() => {
                            if (window.confirm('Delete this recurring schedule? Previously generated invoices will be kept.'))
                              mut.deleteRecurring.mutate(sc.id);
                          }}
                          title="Delete schedule"
                        >
                          <Trash2 size={13} />
                        </button>
                      </>
                    )}{' '}
                  </div>
                </div>
              );
            })
          )}
        </section>
      )}

      {tab === 'credits' && (
        <>
          <div className="row" style={{ gap: 6, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
            {(['', 'open', 'partially_applied', 'closed', 'void'] as const).map(st => (
              <button
                key={st || 'all'}
                type="button"
                className={`btn btn-sm ${cnStatusFilter === st ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => {
                  setCnStatusFilter(st);
                  setCnPage(1);
                }}
              >
                {st ? st.replace('_', ' ') : 'All'}
              </button>
            ))}
            <span className="sp" />
            <input
              className="input"
              style={{ width: 190, height: 30, fontSize: 12.5 }}
              placeholder="Search credit note # or client…"
              value={cnSearchText}
              onChange={e => {
                setCnSearchText(e.target.value);
                setCnPage(1);
              }}
            />
            <select
              className="input"
              aria-label="Sort credit notes"
              style={{ width: 'auto', height: 30, fontSize: 12.5 }}
              value={cnSort}
              onChange={e => {
                setCnSort(e.target.value);
                setCnPage(1);
              }}
            >
              <option value="issueDate:desc">Issued: Newest</option>
              <option value="issueDate:asc">Issued: Oldest</option>
              <option value="totalMinor:desc">Total: High → Low</option>
              <option value="totalMinor:asc">Total: Low → High</option>
            </select>
          </div>

          <section className="panel">
            {creditNotesQuery.isPending ? (
              <div className="panel-b muted" role="status">
                Loading credit notes…
              </div>
            ) : creditNotesQuery.isError ? (
              <div className="panel-b record-labels" role="alert">
                Couldn't load credit notes.{' '}
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => void creditNotesQuery.refetch()}>
                  Retry
                </button>
              </div>
            ) : creditNotes.length === 0 ? (
              <EmptyState
                icon={<CreditCard size={20} />}
                title="No credit notes issued"
                text="Issue credit notes standalone or from an invoice, then atomically apply credit to open invoices or record refunds."
              />
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="perm-t responsive-record-table" role="table" style={{ minWidth: 800 }}>
                  <thead>
                    <tr role="row">
                      <th style={{ textAlign: 'left', paddingLeft: 14 }}>Credit Note #</th>
                      <th style={{ textAlign: 'left' }}>Customer</th>
                      <th style={{ textAlign: 'left' }}>Status</th>
                      <th style={{ textAlign: 'right' }}>Total</th>
                      <th style={{ textAlign: 'right' }}>Applied / Refunded</th>
                      <th style={{ textAlign: 'right' }}>Remaining</th>
                      <th style={{ textAlign: 'right', paddingRight: 14 }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                    {creditNotes.map(cn => (
                      <tr role="row" key={cn.id}>
                        <td className="record-table-title" role="cell" style={{ textAlign: 'left', paddingLeft: 14 }}>
                          <strong style={{ fontFamily: 'var(--font-mono)' }}>{cn.creditNoteNumber}</strong>
                          <ActivityButton kind="credit-notes" id={cn.id} name={cn.creditNoteNumber} account={cn.postingAccountId} />
                        </td>
                        <td data-label="Customer" role="cell" style={{ textAlign: 'left' }}>
                          {cn.customerName}
                        </td>
                        <td data-label="Status" role="cell" style={{ textAlign: 'left' }}>
                          <span className={`badge ${invStatusBadge(cn.status)}`}>{cn.status.replace('_', ' ')}</span>
                        </td>
                        <td data-label="Total" role="cell" style={{ textAlign: 'right' }}>
                          {formatMoney(cn.totalMinor, cn.currency)}
                        </td>
                        <td data-label="Applied / refunded" role="cell" style={{ textAlign: 'right' }} className="muted">
                          <div>{formatMoney(cn.creditsAppliedMinor + cn.refundedMinor, cn.currency)}</div>
                          {cn.totalMinor > 0 && (
                            <div
                              style={{
                                width: 84,
                                height: 4,
                                borderRadius: 2,
                                background: 'var(--surface-2)',
                                marginLeft: 'auto',
                                marginTop: 3,
                                overflow: 'hidden',
                              }}
                            >
                              <div
                                style={{
                                  width: `${Math.min(100, Math.round(((cn.creditsAppliedMinor + cn.refundedMinor) / cn.totalMinor) * 100))}%`,
                                  height: '100%',
                                  background: 'var(--green)',
                                }}
                              />
                            </div>
                          )}
                        </td>
                        <td data-label="Remaining" role="cell" style={{ textAlign: 'right', fontWeight: 600 }}>
                          {formatMoney(cn.remainingMinor, cn.currency)}
                        </td>
                        <td className="record-table-actions" role="cell" style={{ textAlign: 'right', paddingRight: 14 }}>
                          <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                            <a href={`/p/credit-note/${cn.publicToken}`} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
                              <Eye size={12} /> View
                            </a>
                            {!cn.liveTax && cn.creditsAppliedMinor === 0 && cn.refundedMinor === 0 && cn.status !== 'void' && cn.status !== 'closed' && (
                              <button type="button" className="btn btn-secondary btn-sm" onClick={() => openEditCreditNoteModal(cn)}>
                                <Pencil size={12} /> Edit
                              </button>
                            )}
                            {cn.status === 'draft' && can('credit_notes:write') && (
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={mut.updateCreditNote.isPending}
                                onClick={() => mut.updateCreditNote.mutate({ id: cn.id, body: { status: 'open' } })}
                              >
                                Issue draft
                              </button>
                            )}
                            {cn.status !== 'draft' && cn.status !== 'void' && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() =>
                                  setSendTarget({
                                    docType: 'credit_note',
                                    docId: cn.id,
                                    docNumber: cn.creditNoteNumber,
                                    customerId: cn.customerId,
                                    customerName: cn.customerName || 'Customer',
                                    amountFormatted: formatMoney(cn.totalMinor, cn.currency),
                                    dueDate: cn.issueDate,
                                    publicToken: cn.publicToken,
                                  })
                                }
                              >
                                <Send size={12} /> Send
                              </button>
                            )}
                            <a
                              href={`/api/v1/billing/documents/credit_note/${cn.id}/html`}
                              target="_blank"
                              rel="noreferrer"
                              className="ibtn ibtn-xs"
                              title="Print View"
                            >
                              <Printer size={13} />
                            </a>
                            <a
                              href={`/api/v1/billing/documents/credit_note/${cn.id}/pdf`}
                              target="_blank"
                              rel="noreferrer"
                              className="ibtn ibtn-xs"
                              title="Download PDF"
                            >
                              <Download size={13} />
                            </a>
                            <button type="button" className="ibtn ibtn-xs" title="Copy public link" onClick={() => copyLink('credit-note', cn.publicToken)}>
                              <Copy size={13} />
                            </button>
                            {cn.remainingMinor > 0 && cn.status !== 'draft' && cn.status !== 'void' && (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-primary btn-sm"
                                  onClick={() => {
                                    const openInv = allInvoices.find(
                                      i =>
                                        (!cn.liveTax || i.id === cn.sourceInvoiceId) &&
                                        i.customerId === cn.customerId &&
                                        i.currency === cn.currency &&
                                        i.balanceDueMinor > 0 &&
                                        i.status !== 'void',
                                    );
                                    setAllocInvoiceId(openInv?.id ?? '');
                                    setAllocAmountMajor(String((Math.min(cn.remainingMinor, openInv?.balanceDueMinor ?? cn.remainingMinor) / 100).toFixed(2)));
                                    setApplyModalCredit(cn);
                                  }}
                                >
                                  Apply to Invoice
                                </button>
                                {!cn.liveTax && (
                                  <button
                                    type="button"
                                    className="btn btn-secondary btn-sm"
                                    onClick={() => {
                                      setRefundAmountMajor(String((cn.remainingMinor / 100).toFixed(2)));
                                      setRefundRef('');
                                      setRefundBank('');
                                      setRefundModalCredit(cn);
                                    }}
                                  >
                                    Refund
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {creditNotesQuery.data?.meta && <PaginationBar meta={creditNotesQuery.data.meta} onPageChange={setCnPage} />}
              </div>
            )}
          </section>
        </>
      )}

      {tab === 'catalog' && (
        <div className="col" style={{ gap: 12 }}>
          <form onSubmit={submitCatalogItem} className="panel" style={{ padding: 14 }}>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <input className="input grow" placeholder="Product or service name" value={catName} onChange={e => setCatName(e.target.value)} required />
              <input className="input" style={{ width: 110 }} placeholder="SKU" value={catSku} onChange={e => setCatSku(e.target.value)} />
              <input className="input" style={{ width: 90 }} placeholder="Unit" value={catUnit} onChange={e => setCatUnit(e.target.value)} />
              <input
                type="number"
                step="0.01"
                min="0"
                className="input"
                style={{ width: 120 }}
                placeholder={`Price (${data.workspace.defaultCurrency})`}
                value={catPrice}
                onChange={e => setCatPrice(e.target.value)}
                required
              />
              <input className="input" style={{ width: 120 }} placeholder="Category" value={catCategory} onChange={e => setCatCategory(e.target.value)} />
              <button type="submit" className="btn btn-primary btn-sm">
                <Plus size={13} /> Add Item
              </button>
            </div>
          </form>

          <section className="panel">
            {catalog.map(c => (
              <div key={c.id} className="mini" style={{ padding: '10px 14px' }}>
                <div className="col grow">
                  <strong>
                    {c.name} {c.sku && <code>{c.sku}</code>}
                  </strong>
                  <span className="faint" style={{ fontSize: 12 }}>
                    {c.category} · per {c.unit}
                  </span>
                </div>
                <strong>{formatMoney(c.unitPriceMinor, c.currency)}</strong>
                <button type="button" className="ibtn ibtn-xs" onClick={() => mut.deleteCatalogItem.mutate(c.id)}>
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </section>
        </div>
      )}

      {/* Invoice Detail Modal */}
      {selectedInvoiceId && detailQuery.isSuccess && detailQuery.isFetchedAfterMount && detailQuery.data && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setSelectedInvoiceId(null)} />
          <div className="modal fx-modal" style={{ maxWidth: 760 }}>
            <div className="modal-h">
              <div className="row" style={{ gap: 10 }}>
                <h2 style={{ fontFamily: 'var(--font-mono)' }}>{detailQuery.data.invoice.invoiceNumber}</h2>
                <span className={`badge ${invStatusBadge(detailQuery.data.invoice.status)}`}>{detailQuery.data.invoice.status.replace('_', ' ')}</span>
              </div>
              <button type="button" className="ibtn ibtn-sm" aria-label="Close invoice details" onClick={() => setSelectedInvoiceId(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 14, maxHeight: '72vh', overflowY: 'auto' }}>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => copyLink('invoice', detailQuery.data!.invoice.publicToken)}>
                  <Copy size={13} /> Copy Public URL
                </button>
                <a href={`/p/invoice/${detailQuery.data.invoice.publicToken}`} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
                  <ExternalLink size={13} /> Public Page
                </a>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() =>
                    setPreviewDoc({
                      title: `Invoice ${detailQuery.data!.invoice.invoiceNumber}`,
                      htmlUrl: `/api/v1/billing/documents/invoice/${detailQuery.data!.invoice.id}/html`,
                      pdfUrl: `/api/v1/billing/documents/invoice/${detailQuery.data!.invoice.id}/pdf`,
                      filename: `${detailQuery.data!.invoice.invoiceNumber}.pdf`,
                    })
                  }
                >
                  <Printer size={13} /> Preview &amp; PDF
                </button>
                <a
                  href={`/api/v1/billing/documents/invoice/${detailQuery.data.invoice.id}/pdf`}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-secondary btn-sm"
                >
                  <Download size={13} /> Download PDF
                </a>
                <span className="sp" />
                {!detailQuery.data.invoice.liveTax &&
                  can('invoices:write') &&
                  detailQuery.data.invoice.status !== 'void' &&
                  detailQuery.data.invoice.status !== 'paid' && (
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => openEditInvoice(detailQuery.data!.invoice)}>
                      <Pencil size={13} /> Edit
                    </button>
                  )}
                {can('invoices:send') && detailQuery.data.invoice.status !== 'void' && detailQuery.data.invoice.status !== 'paid' && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      const inv = detailQuery.data!.invoice;
                      setSendTarget({
                        docType: 'invoice',
                        docId: inv.id,
                        docNumber: inv.invoiceNumber,
                        customerId: inv.customerId,
                        customerName: inv.customerName || 'Customer',
                        amountFormatted: formatMoney(inv.totalMinor, inv.currency),
                        dueDate: inv.dueDate,
                        publicToken: inv.publicToken,
                      });
                    }}
                  >
                    <Send size={13} /> Send
                  </button>
                )}
                {!detailQuery.data.invoice.liveTax && (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => mut.duplicateInvoice.mutate(detailQuery.data!.invoice.id)}>
                    Duplicate
                  </button>
                )}
                {can('payments:write') &&
                  !['void', 'draft', 'cancelled'].includes(detailQuery.data.invoice.status) &&
                  detailQuery.data.invoice.balanceDueMinor > 0 && (
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => setManualPaymentInvoiceId(detailQuery.data!.invoice.id)}>
                      <CreditCard size={13} /> Record Payment
                    </button>
                  )}
                {detailQuery.data.invoice.liveTax && (
                  <>
                    <span className="badge green">Tax v{detailQuery.data.invoice.liveTax.rules.version}</span>
                    {can('credit_notes:write') && detailQuery.data.invoice.balanceDueMinor > 0 && (
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setCreditSource(detailQuery.data!.invoice)}>
                        Issue tax credit
                      </button>
                    )}
                  </>
                )}
                {!detailQuery.data.invoice.liveTax && detailQuery.data.invoice.status !== 'void' && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      const inv = detailQuery.data!.invoice;
                      resetBuilder({
                        customerId: inv.customerId,
                        sourceInvoiceId: inv.id,
                        currency: inv.currency,
                        templateKey: inv.templateKey,
                        reason: `Credit adjustment for ${inv.invoiceNumber}`,
                        items: fromLineItemDtos(inv.items, inv.currency),
                        discountType: inv.discountType,
                        discountValue: inv.discountValue,
                        discountTiming: inv.discountTiming,
                        adjustmentMinor: inv.adjustmentMinor,
                      });
                      setSelectedInvoiceId(null);
                      setShowNewCredit(true);
                    }}
                  >
                    Issue Credit Note
                  </button>
                )}
                {detailQuery.data.invoice.status === 'void' && !detailQuery.data.invoice.liveTax && can('invoices:write') && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={mut.unvoidInvoice.isPending}
                    onClick={() => {
                      if (window.confirm('Restore this invoice and its outstanding balance?')) mut.unvoidInvoice.mutate(detailQuery.data!.invoice.id);
                    }}
                  >
                    Unvoid invoice
                  </button>
                )}
                {detailQuery.data.invoice.status === 'void' && can('invoices:delete') && ['owner', 'admin'].includes(session?.user.role.key ?? '') && (
                  <button
                    className="btn btn-secondary btn-sm"
                    disabled={mut.deleteVoidInvoice.isPending}
                    onClick={() => {
                      const inv = detailQuery.data!.invoice;
                      if (
                        window.confirm(
                          'Permanently delete void invoice ' +
                            inv.invoiceNumber +
                            ' and its comments? This cannot be undone. Ledger and audit history will remain.',
                        )
                      )
                        mut.deleteVoidInvoice.mutate(inv.id, {
                          onSuccess: () => {
                            setSelectedInvoiceId(null);
                            resetPages();
                          },
                        });
                    }}
                  >
                    <Trash2 size={13} /> Delete void invoice
                  </button>
                )}
                {detailQuery.data.invoice.status !== 'void' &&
                  detailQuery.data.invoice.amountPaidMinor === 0 &&
                  detailQuery.data.invoice.creditsAppliedMinor === 0 && (
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => mut.voidInvoice.mutate(detailQuery.data!.invoice.id)}>
                      <Ban size={13} /> Void
                    </button>
                  )}
              </div>

              <div className="grid2" style={{ fontSize: 13 }}>
                <div>
                  <span className="muted">Customer:</span> <strong>{detailQuery.data.invoice.customerName}</strong>
                </div>
                <div>
                  <span className="muted">Issued:</span> <strong>{detailQuery.data.invoice.issueDate}</strong> · <span className="muted">Due:</span>{' '}
                  <strong>{detailQuery.data.invoice.dueDate}</strong> · Views: <strong>{detailQuery.data.invoice.viewCount}</strong>
                </div>
              </div>

              <PostingAccount kind="income" value={detailQuery.data.invoice.postingAccountId} />
              <DocumentActivity kind="invoices" id={detailQuery.data.invoice.id} />
              {(detailQuery.data.customerAvailableCreditMinor ?? 0) > 0 &&
                detailQuery.data.invoice.balanceDueMinor > 0 &&
                detailQuery.data.invoice.status !== 'void' &&
                detailQuery.data.availableCreditNotes &&
                detailQuery.data.availableCreditNotes.length > 0 && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      flexWrap: 'wrap',
                      padding: '10px 12px',
                      borderRadius: 8,
                      background: 'rgba(75, 91, 214, 0.08)',
                      border: '1px solid rgba(75, 91, 214, 0.28)',
                      fontSize: 12.5,
                    }}
                  >
                    <div>
                      <strong>Available Customer Credit:</strong>{' '}
                      {formatMoney(detailQuery.data.customerAvailableCreditMinor ?? 0, detailQuery.data.invoice.currency)} across{' '}
                      {detailQuery.data.availableCreditNotes.length} open credit note(s).
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        const firstSummary = detailQuery.data!.availableCreditNotes![0]!;
                        const fullCn = creditNotes.find(c => c.id === firstSummary.id);
                        const inv = detailQuery.data!.invoice;
                        const cnTarget: CreditNoteDto = fullCn ?? {
                          id: firstSummary.id,
                          customerId: inv.customerId,
                          customerName: inv.customerName,
                          sourceInvoiceId: null,
                          creditNoteNumber: firstSummary.creditNoteNumber,
                          publicToken: '',
                          status: 'open',
                          issueDate: inv.issueDate,
                          currency: firstSummary.currency,
                          exchangeRateMicros: 1_000_000,
                          subtotalMinor: firstSummary.remainingMinor,
                          discountType: 'none',
                          discountValue: 0,
                          discountTiming: 'before_tax',
                          discountMinor: 0,
                          taxTotalMinor: 0,
                          adjustmentMinor: 0,
                          totalMinor: firstSummary.remainingMinor,
                          creditsAppliedMinor: 0,
                          refundedMinor: 0,
                          remainingMinor: firstSummary.remainingMinor,
                          taxBreakdown: [],
                          reason: '',
                          notes: '',
                          terms: '',
                          templateKey: inv.templateKey,
                          viewedAt: null,
                          viewCount: 0,
                          pdfVersion: 1,
                          items: [],
                          allocations: [],
                          refunds: [],
                          createdAt: inv.createdAt,
                          updatedAt: inv.updatedAt,
                        };
                        setAllocInvoiceId(inv.id);
                        setAllocAmountMajor(String(fromMinorUnits(Math.min(firstSummary.remainingMinor, inv.balanceDueMinor), firstSummary.currency)));
                        setApplyModalCredit(cnTarget);
                      }}
                    >
                      Apply Credit Now
                    </button>
                  </div>
                )}

              {detailQuery.data.invoice.status !== 'void' && (
                <div className="panel" style={{ padding: '10px 12px', background: 'var(--surface-2)' }}>
                  <div className="row" style={{ gap: 10, flexWrap: 'wrap', fontSize: 12.5 }}>
                    <span className="muted">Allowed payment methods:</span>
                    {INVOICE_PAYMENT_METHOD_KEYS.map(methodKey => {
                      const curMethods = detailQuery.data!.invoice.allowedPaymentMethods ?? ['paystack', 'flutterwave', 'offline'];
                      const enabled = curMethods.includes(methodKey);
                      return (
                        <label key={methodKey} className="row" style={{ gap: 5, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={enabled}
                            onChange={e => {
                              const next = e.target.checked ? Array.from(new Set([...curMethods, methodKey])) : curMethods.filter(m => m !== methodKey);
                              mut.updateInvoice.mutate({ id: detailQuery.data!.invoice.id, body: { allowedPaymentMethods: next } });
                            }}
                          />
                          <span>{methodKey === 'offline' ? 'Offline / Bank Transfer' : methodKey === 'paystack' ? 'Paystack' : 'Flutterwave'}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              <section className="panel">
                {detailQuery.data.invoice.items.map(it =>
                  it.itemType === 'section' ? (
                    <div key={it.id} style={{ padding: '8px 12px', background: 'var(--surface-2)', borderLeft: '3px solid var(--accent)' }}>
                      <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{it.name}</div>
                      {it.description && (
                        <div className="faint" style={{ fontSize: 12 }}>
                          {it.description}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div key={it.id} className="mini" style={{ padding: '8px 12px' }}>
                      <div className="col grow">
                        <strong>{it.name}</strong>
                        {it.description && (
                          <span className="faint" style={{ fontSize: 12 }}>
                            {it.description}
                          </span>
                        )}
                      </div>
                      <span className="muted" style={{ fontSize: 12 }}>
                        {it.quantity} {it.unit} × {formatMoney(it.unitPriceMinor, detailQuery.data!.invoice.currency)}
                      </span>
                      <strong>{formatMoney(it.lineSubtotalMinor, detailQuery.data!.invoice.currency)}</strong>
                    </div>
                  ),
                )}
                <div className="col" style={{ padding: '10px 12px', gap: 4, borderTop: '1px solid var(--divider)', fontSize: 13 }}>
                  <div className="row">
                    <span className="muted">Total</span>
                    <span className="sp" />
                    <strong>{formatMoney(detailQuery.data.invoice.totalMinor, detailQuery.data.invoice.currency)}</strong>
                  </div>
                  {detailQuery.data.invoice.amountPaidMinor > 0 && (
                    <div className="row">
                      <span className="muted">Amount Paid</span>
                      <span className="sp" />
                      <span>-{formatMoney(detailQuery.data.invoice.amountPaidMinor, detailQuery.data.invoice.currency)}</span>
                    </div>
                  )}
                  {detailQuery.data.invoice.creditsAppliedMinor > 0 && (
                    <div className="row">
                      <span className="muted">Credits Applied</span>
                      <span className="sp" />
                      <span>-{formatMoney(detailQuery.data.invoice.creditsAppliedMinor, detailQuery.data.invoice.currency)}</span>
                    </div>
                  )}
                  <div className="row" style={{ fontSize: 15 }}>
                    <strong>Balance Due</strong>
                    <span className="sp" />
                    <strong>{formatMoney(detailQuery.data.invoice.balanceDueMinor, detailQuery.data.invoice.currency)}</strong>
                  </div>
                </div>
              </section>

              {detailQuery.data.payments && detailQuery.data.payments.length > 0 && (
                <section className="panel" style={{ padding: 12 }}>
                  <strong style={{ fontSize: 12.5 }}>Payments & Proof Submissions ({detailQuery.data.payments.length})</strong>
                  <div className="col" style={{ gap: 8, marginTop: 8 }}>
                    {detailQuery.data.payments.map(p => (
                      <div key={p.id} className="row" style={{ gap: 8, fontSize: 12.5, flexWrap: 'wrap' }}>
                        <code style={{ fontSize: 11.5 }}>{p.receiptNumber || p.reference}</code>
                        <span className="badge">{p.provider}</span>
                        <span className={`badge ${paymentStatusBadge(p.status)}`}>{p.status.replace('_', ' ')}</span>
                        <span className="sp" />
                        <strong>{formatMoney(p.amountMinor, p.currency)}</strong>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setViewPayment(p)}>
                          <Eye size={12} /> View
                        </button>
                        {p.proofFileUrl && (
                          <a href={p.proofFileUrl} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
                            <FileCheck2 size={12} /> Proof
                          </a>
                        )}
                        {p.status === 'pending_verification' && (
                          <button type="button" className="btn btn-primary btn-sm" onClick={() => payMut.approvePayment.mutate({ id: p.id })}>
                            <CheckCircle2 size={12} /> Approve
                          </button>
                        )}
                        {p.receiptNumber && (
                          <a href={`/api/v1/payments/${p.id}/receipt/pdf`} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
                            <Download size={12} /> Receipt
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {detailQuery.data.allocations.length > 0 && (
                <section className="panel" style={{ padding: 12 }}>
                  <strong style={{ fontSize: 12.5 }}>Applied Credit Notes</strong>
                  {detailQuery.data.allocations.map(a => (
                    <div key={a.id} className="row" style={{ fontSize: 12.5, marginTop: 6 }}>
                      <code>{a.creditNoteNumber}</code>
                      <span className="sp" />
                      <strong>-{formatMoney(a.amountMinor, detailQuery.data!.invoice.currency)}</strong>
                    </div>
                  ))}
                </section>
              )}

              {detailQuery.data.reminders.length > 0 && (
                <section className="panel" style={{ padding: 12 }}>
                  <strong style={{ fontSize: 12.5 }}>Overdue Reminders ({detailQuery.data.reminders.length})</strong>
                  {detailQuery.data.reminders.map(r => (
                    <div key={r.id} className="row" style={{ fontSize: 12, marginTop: 6 }}>
                      <span>{r.message}</span>
                      <span className="sp" />
                      <span className="badge">{r.status}</span>
                    </div>
                  ))}
                </section>
              )}
            </div>
          </div>
        </div>
      )}

      {creditSource?.liveTax && <TaxDocument source={creditSource} rules={creditSource.liveTax.rules} close={() => setCreditSource(null)} />}
      {/* New / Edit Invoice Modal (Split-Screen Live Preview) */}
      {showNewInvoice && (
        <div className="modal-wrap">
          <div className="scrim" onClick={closeInvoice} />
          <form
            inert={draft.submitting}
            onSubmit={submitInvoice}
            className="modal fx-modal invoice-editor"
            style={{ maxWidth: showLivePreview ? 1260 : 860, width: '96vw' }}
          >
            <div className="modal-h">
              <h2>{editingInvoice ? `Edit Invoice ${editingInvoice.invoiceNumber}` : 'New Invoice'}</h2>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className={`btn btn-sm ${showLivePreview ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setShowLivePreview(v => !v)}>
                  <Layers size={13} /> {showLivePreview ? 'Hide Live Preview' : 'Show Live Preview'}
                </button>
                <button type="button" className="ibtn ibtn-sm" aria-label="Close invoice editor" onClick={closeInvoice}>
                  <X size={15} />
                </button>
              </div>
            </div>
            {draft.panel}
            <div
              className="modal-b"
              style={{
                maxHeight: '75vh',
                overflowY: 'auto',
                display: 'grid',
                gridTemplateColumns: showLivePreview ? 'minmax(0, 1.35fr) minmax(320px, 1fr)' : 'minmax(0, 1fr)',
                gap: 16,
                alignItems: 'start',
              }}
            >
              <div className="col" style={{ gap: 12 }}>
                <div className="grid2" style={{ gap: 10 }}>
                  <div className="field">
                    <label className="label">Customer *</label>
                    <CustomerSelect customers={customers} value={customerId} onChange={val => setCustomerId(val)} disabled={Boolean(editingInvoice)} />
                  </div>
                  <div className="field">
                    <label className="label">Project (optional — import unbilled time/expenses)</label>
                    <SearchableSelect
                      options={data.projects
                        .filter(p => !p.isArchived)
                        .sort((a, b) => {
                          const aMatch = customerId && a.customerId === customerId ? 0 : 1;
                          const bMatch = customerId && b.customerId === customerId ? 0 : 1;
                          return aMatch - bMatch || a.name.localeCompare(b.name);
                        })
                        .map(p => ({
                          value: p.id,
                          label: p.name,
                          subtitle: p.key,
                          badge: customerId && p.customerId === customerId ? 'Client project' : undefined,
                        }))}
                      value={projectId}
                      onChange={setProjectId}
                      allowClear
                      clearLabel="None"
                      placeholder="Search project…"
                      defaultSort="default"
                    />
                  </div>
                  <div className="field">
                    <label className="label">Issue Date</label>
                    <DatePicker value={issueDate} onChange={setIssueDate} required />
                  </div>
                  <div className="field">
                    <label className="label">Due Date</label>
                    <DatePicker value={dueDate} onChange={setDueDate} presets="due" required />
                  </div>
                  <div className="field">
                    <label className="label">Currency</label>
                    <select className="input" value={currency} onChange={e => setCurrency(e.target.value)}>
                      {Object.keys(CURRENCY_META).map(c => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="label">PDF Template</label>
                    <select className="input" value={templateKey} onChange={e => setTemplateKey(e.target.value as PdfTemplateKey)}>
                      {PDF_TEMPLATES.map(t => (
                        <option key={t} value={t}>
                          {t.replace('_', ' ')}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {!editingInvoice && (unbilledTime.length > 0 || unbilledExpenses.length > 0) && (
                  <div className="panel" style={{ padding: 12, background: 'var(--surface-2)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <Clock size={14} style={{ color: 'var(--accent)' }} />
                      <strong style={{ fontSize: 12.5 }}>
                        Unbilled Time &amp; Expenses ({unbilledTime.length} time · {unbilledExpenses.length} expenses)
                      </strong>
                      <span className="sp" />
                      {(selectedTimeIds.length > 0 || selectedExpenseIds.length > 0) && (
                        <span className="badge green">+{formatMoney(unbilledSelectedTotalMinor, currency)} selected</span>
                      )}
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          const allSelected = selectedTimeIds.length === unbilledTime.length && selectedExpenseIds.length === unbilledExpenses.length;
                          if (allSelected) {
                            setSelectedTimeIds([]);
                            setSelectedExpenseIds([]);
                          } else {
                            setSelectedTimeIds(unbilledTime.map(t => t.id));
                            setSelectedExpenseIds(unbilledExpenses.map(ex => ex.id));
                          }
                        }}
                      >
                        {selectedTimeIds.length === unbilledTime.length && selectedExpenseIds.length === unbilledExpenses.length ? 'Clear All' : 'Select All'}
                      </button>
                    </div>
                    <div className="col" style={{ gap: 5, maxHeight: 150, overflowY: 'auto' }}>
                      {unbilledTime.map(te => (
                        <label key={te.id} className="row" style={{ gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={selectedTimeIds.includes(te.id)}
                            onChange={e => setSelectedTimeIds(prev => (e.target.checked ? [...prev, te.id] : prev.filter(id => id !== te.id)))}
                          />
                          <span className="grow">
                            [Time] {te.description} · <span className="muted">{te.projectName}</span> ({te.hours}h)
                          </span>
                          <strong>{formatMoney(te.amountMinor, te.currency)}</strong>
                        </label>
                      ))}
                      {unbilledExpenses.map(ex => (
                        <label key={ex.id} className="row" style={{ gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={selectedExpenseIds.includes(ex.id)}
                            onChange={e => setSelectedExpenseIds(prev => (e.target.checked ? [...prev, ex.id] : prev.filter(id => id !== ex.id)))}
                          />
                          <span className="grow">
                            [Expense] {ex.title}
                            {ex.projectName ? <span className="muted"> · {ex.projectName}</span> : null} ({ex.expenseDate})
                          </span>
                          <strong>{formatMoney(ex.billableAmountMinor, ex.currency)}</strong>
                        </label>
                      ))}
                    </div>
                  </div>
                )}

                <PostingAccount
                  kind="income"
                  value={postingAccountId}
                  onChange={setPostingAccountId}
                  locked={!!editingInvoice && editingInvoice.status !== 'draft'}
                />
                <LineItemsEditor
                  items={items}
                  onChange={setItems}
                  currency={currency}
                  taxes={taxes}
                  catalog={catalog}
                  discountType={discountType}
                  onDiscountTypeChange={setDiscountType}
                  discountInput={discountInput}
                  onDiscountInputChange={setDiscountInput}
                  discountTiming={discountTiming}
                  onDiscountTimingChange={setDiscountTiming}
                  adjustmentMajor={adjustmentMajor}
                  onAdjustmentMajorChange={setAdjustmentMajor}
                />

                <div className="field">
                  <label className="label">Allowed Payment Methods</label>
                  <div className="row" style={{ gap: 14, flexWrap: 'wrap', fontSize: 13 }}>
                    {INVOICE_PAYMENT_METHOD_KEYS.map(methodKey => (
                      <label key={methodKey} className="row" style={{ gap: 6, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={allowedPaymentMethods.includes(methodKey)}
                          onChange={e =>
                            setAllowedPaymentMethods(prev => (e.target.checked ? Array.from(new Set([...prev, methodKey])) : prev.filter(m => m !== methodKey)))
                          }
                        />
                        <span>{methodKey === 'offline' ? 'Offline / Bank Transfer' : methodKey === 'paystack' ? 'Paystack' : 'Flutterwave'}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="field">
                  <label className="label">Notes</label>
                  <textarea className="input" rows={2} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Payment instructions or message…" />
                </div>
              </div>

              {showLivePreview && (
                <div style={{ position: 'sticky', top: 0 }}>
                  <div className="faint" style={{ fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6, fontWeight: 700 }}>
                    Live Client Preview
                  </div>
                  <BillingDocumentLivePreview
                    docKind="INVOICE"
                    documentNumber={editingInvoice?.invoiceNumber}
                    templateKey={templateKey}
                    branding={numberingQuery.data?.branding ?? null}
                    workspaceName={data.workspace.name}
                    customer={customers.find(c => c.id === customerId) ?? null}
                    issueDate={issueDate}
                    secondaryDateLabel="Due Date"
                    secondaryDateValue={dueDate}
                    currency={currency}
                    items={items}
                    taxes={taxes}
                    discountType={discountType}
                    discountInput={discountInput}
                    discountTiming={discountTiming}
                    adjustmentMajor={adjustmentMajor}
                    notes={notes}
                  />
                </div>
              )}
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={closeInvoice}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={draft.blocked || mut.createInvoice.isPending || mut.updateInvoice.isPending}>
                {editingInvoice ? 'Save Changes' : 'Create Invoice'}
              </button>
            </div>
          </form>
        </div>
      )}

      {showLumpSumModal && (
        <LumpSumPaymentModal
          invoices={allInvoicesQuery.data?.invoices ?? invoices}
          defaultCustomerId={customerFilter || undefined}
          onClose={() => setShowLumpSumModal(false)}
        />
      )}

      {statementCustomerId !== null && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setStatementCustomerId(null)} />
          <div className="modal fx-modal" style={{ maxWidth: 980, width: '95vw' }}>
            <div className="modal-h">
              <h2>{t('Customer Account Statement')}</h2>
              <button type="button" className="ibtn ibtn-sm" aria-label={t('Close')} onClick={() => setStatementCustomerId(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 12, maxHeight: '78vh', overflowY: 'auto' }}>
              <div style={{ maxWidth: 340 }}>
                <CustomerSelect customers={customers} value={statementCustomerId} onChange={setStatementCustomerId} />
              </div>
              {statementCustomerId && (
                <CustomerStatementPanel
                  mode="staff"
                  customerId={statementCustomerId}
                  customerName={customers.find(c => c.id === statementCustomerId)?.companyName}
                />
              )}
            </div>
          </div>
        </div>
      )}

      {viewPayment && (
        <PaymentDetailModal
          payment={viewPayment}
          canApprove={can('payments:approve')}
          canRefund={can('payments:refund')}
          onClose={() => setViewPayment(null)}
          onApprove={p => payMut.approvePayment.mutate({ id: p.id }, { onSuccess: () => setViewPayment(null) })}
        />
      )}

      {/* Create / Edit Recurring Modal */}
      {showNewRecurring && (
        <div className="modal-wrap">
          <div
            className="scrim"
            onClick={() => {
              setShowNewRecurring(false);
              setEditingRecurring(null);
            }}
          />
          <form onSubmit={submitRecurring} className="modal fx-modal" style={{ maxWidth: 840 }}>
            <div className="modal-h">
              <h2>{editingRecurring ? `Edit Recurring Schedule — ${editingRecurring.title}` : 'New Recurring Invoice Schedule'}</h2>
              <button
                type="button"
                className="ibtn ibtn-sm"
                onClick={() => {
                  setShowNewRecurring(false);
                  setEditingRecurring(null);
                }}
              >
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 12, maxHeight: '72vh', overflowY: 'auto' }}>
              <div className="grid2" style={{ gap: 10 }}>
                <div className="field">
                  <label className="label">Schedule Title *</label>
                  <input
                    className="input"
                    value={recTitle}
                    onChange={e => setRecTitle(e.target.value)}
                    placeholder="Monthly Retainer — {{month_name}} {{year}}"
                    required
                  />
                </div>
                <div className="field">
                  <label className="label">Customer *</label>
                  <CustomerSelect customers={customers} value={customerId} onChange={setCustomerId} />
                </div>
                <div className="field">
                  <label className="label">Frequency</label>
                  <select className="input" value={recFreq} onChange={e => setRecFreq(e.target.value as RecurringFrequency)}>
                    {RECURRING_FREQUENCIES.map(f => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="label">Repeat Every (interval)</label>
                  <input
                    type="number"
                    min={1}
                    max={52}
                    className="input"
                    value={recIntervalCount}
                    onChange={e => setRecIntervalCount(Math.max(1, Number(e.target.value) || 1))}
                  />
                </div>
                <div className="field">
                  <label className="label">Next Run Date *</label>
                  <DatePicker value={recNextRun} onChange={setRecNextRun} required />
                </div>
                <div className="field">
                  <label className="label">End Date (optional)</label>
                  <DatePicker value={recEndDate} onChange={setRecEndDate} placeholder="No end date" allowClear presets="due" />
                </div>
                <div className="field">
                  <label className="label">Max Occurrences (optional)</label>
                  <input
                    type="number"
                    min={1}
                    className="input"
                    placeholder="Unlimited"
                    value={recMaxOccurrences}
                    onChange={e => setRecMaxOccurrences(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label className="label">Payment Terms (Due Days)</label>
                  <input type="number" min={0} max={365} className="input" value={recDueDays} onChange={e => setRecDueDays(Number(e.target.value) || 0)} />
                </div>
                <div className="field">
                  <label className="label">Currency</label>
                  <select className="input" value={currency} onChange={e => setCurrency(e.target.value)}>
                    {Object.keys(CURRENCY_META).map(c => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="label">PDF Template</label>
                  <select className="input" value={templateKey} onChange={e => setTemplateKey(e.target.value as PdfTemplateKey)}>
                    {PDF_TEMPLATES.map(t => (
                      <option key={t} value={t}>
                        {t.replace('_', ' ')}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <label className="row" style={{ gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
                <input type="checkbox" checked={recAutoSend} onChange={e => setRecAutoSend(e.target.checked)} />
                Automatically mark generated invoices as Sent &amp; email client
              </label>

              {/* Dynamic Placeholders & Upcoming Forecast */}
              <div className="panel" style={{ padding: 10, background: 'var(--surface-2)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap', fontSize: 12 }}>
                  <Sparkles size={13} style={{ color: 'var(--accent)' }} />
                  <strong>Dynamic Billing Tokens:</strong>
                  <span className="muted">Click to append to first line item description:</span>
                </div>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {RECURRING_PLACEHOLDER_TOKENS.map(tok => (
                    <button
                      key={tok.token}
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ fontSize: 11, padding: '2px 8px', height: 24, fontFamily: 'var(--font-mono)' }}
                      title={`${tok.label} — e.g. ${tok.example}`}
                      onClick={() => {
                        setItems(prev => {
                          if (prev.length === 0) return prev;
                          const first = prev[0]!;
                          const sep = first.description.trim() ? ' ' : '';
                          return [{ ...first, description: `${first.description}${sep}${tok.token}` }, ...prev.slice(1)];
                        });
                      }}
                    >
                      {tok.token}
                    </button>
                  ))}
                </div>
                {upcomingDatesPreview.length > 0 && (
                  <div style={{ fontSize: 11.5, color: 'var(--text-2)', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <CalendarClock size={13} />
                    <span>Next runs:</span>
                    {upcomingDatesPreview.map(d => (
                      <span key={d} className="badge" style={{ fontFamily: 'var(--font-mono)' }}>
                        {d}
                      </span>
                    ))}
                    <span className="muted">
                      (Period sample: <strong>{expandRecurringPlaceholders('{{billing_period}}', recNextRun, recFreq, Math.max(1, recIntervalCount))}</strong>)
                    </span>
                  </div>
                )}
              </div>

              <PostingAccount kind="income" value={postingAccountId} onChange={setPostingAccountId} />
              <LineItemsEditor
                items={items}
                onChange={setItems}
                currency={currency}
                taxes={taxes}
                catalog={catalog}
                discountType={discountType}
                onDiscountTypeChange={setDiscountType}
                discountInput={discountInput}
                onDiscountInputChange={setDiscountInput}
                discountTiming={discountTiming}
                onDiscountTimingChange={setDiscountTiming}
                adjustmentMajor={adjustmentMajor}
                onAdjustmentMajorChange={setAdjustmentMajor}
              />

              <div className="grid2" style={{ gap: 10 }}>
                <div className="field">
                  <label className="label">Notes (supports tokens like {'{{billing_period}}'})</label>
                  <textarea className="input" rows={2} value={notes} onChange={e => setNotes(e.target.value)} />
                </div>
                <div className="field">
                  <label className="label">Terms</label>
                  <textarea className="input" rows={2} value={recTerms} onChange={e => setRecTerms(e.target.value)} />
                </div>
              </div>
            </div>
            <div className="modal-f">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setShowNewRecurring(false);
                  setEditingRecurring(null);
                }}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={mut.createRecurring.isPending || mut.updateRecurring.isPending}>
                {editingRecurring ? 'Save Schedule' : 'Create Schedule'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Recurring Schedule History Modal */}
      {historyRecurringId && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setHistoryRecurringId(null)} />
          <div className="modal fx-modal" style={{ maxWidth: 680 }}>
            <div className="modal-h">
              <div>
                <h2>Generated Invoice History</h2>
                {recurringHistoryQuery.data && (
                  <p className="muted" style={{ fontSize: 12, margin: '2px 0 0' }}>
                    {recurringHistoryQuery.data.schedule.title} · {recurringHistoryQuery.data.schedule.customerName}
                  </p>
                )}
              </div>
              <button type="button" className="ibtn ibtn-sm" aria-label="Close recurring invoice history" onClick={() => setHistoryRecurringId(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 12, maxHeight: '70vh', overflowY: 'auto' }}>
              {recurringHistoryQuery.isLoading ? (
                <div className="muted" style={{ padding: 20, textAlign: 'center' }}>
                  Loading generated invoices…
                </div>
              ) : recurringHistoryQuery.data ? (
                <>
                  <div className="grid2" style={{ gap: 10 }}>
                    <div className="panel" style={{ padding: 12, background: 'var(--surface-2)' }}>
                      <div className="faint" style={{ fontSize: 11 }}>
                        Lifetime Billed ({recurringHistoryQuery.data.invoices.length} invoices)
                      </div>
                      <div style={{ fontSize: 18, fontWeight: 700, marginTop: 2 }}>
                        {formatMoney(recurringHistoryQuery.data.totalBilledMinor, recurringHistoryQuery.data.schedule.currency)}
                      </div>
                    </div>
                    <div className="panel" style={{ padding: 12, background: 'var(--surface-2)' }}>
                      <div className="faint" style={{ fontSize: 11 }}>
                        Total Collected
                      </div>
                      <div style={{ fontSize: 18, fontWeight: 700, marginTop: 2, color: 'var(--green)' }}>
                        {formatMoney(recurringHistoryQuery.data.totalCollectedMinor, recurringHistoryQuery.data.schedule.currency)}
                      </div>
                    </div>
                  </div>
                  {recurringHistoryQuery.data.invoices.length === 0 ? (
                    <div className="muted" style={{ padding: 16, textAlign: 'center' }}>
                      No invoices have been generated by this schedule yet.
                    </div>
                  ) : (
                    <section className="panel">
                      {recurringHistoryQuery.data.invoices.map(inv => (
                        <div key={inv.id} className="mini" style={{ padding: '10px 12px', flexWrap: 'wrap' }}>
                          <div className="col grow">
                            <div className="row" style={{ gap: 8 }}>
                              <strong style={{ fontFamily: 'var(--font-mono)' }}>{inv.invoiceNumber}</strong>
                              <span className={`badge ${invStatusBadge(inv.status)}`}>{inv.status.replace('_', ' ')}</span>
                            </div>
                            <span className="faint" style={{ fontSize: 11.5 }}>
                              Issued {inv.issueDate} · Due {inv.dueDate}
                            </span>
                          </div>
                          <strong>{formatMoney(inv.totalMinor, inv.currency)}</strong>
                          {recurringHistoryQuery.data?.schedule.subscriptionPriceId && openTerm(inv) && (
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => copyLink('invoice', inv.publicToken)}>
                              Copy payment link
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => {
                              setHistoryRecurringId(null);
                              setSelectedInvoiceId(inv.id);
                            }}
                          >
                            <Eye size={12} /> Open
                          </button>
                        </div>
                      ))}
                    </section>
                  )}
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {/* New / Edit Credit Note Modal */}
      {showNewCredit && (
        <div className="modal-wrap">
          <div
            className="scrim"
            onClick={() => {
              setShowNewCredit(false);
              setEditingCreditNote(null);
            }}
          />
          <form onSubmit={submitCreditNote} className="modal fx-modal" style={{ maxWidth: 800 }}>
            <div className="modal-h">
              <h2>{editingCreditNote ? `Edit Credit Note ${editingCreditNote.creditNoteNumber}` : 'Issue Credit Note'}</h2>
              <button
                type="button"
                className="ibtn ibtn-sm"
                onClick={() => {
                  setShowNewCredit(false);
                  setEditingCreditNote(null);
                }}
              >
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 12, maxHeight: '72vh', overflowY: 'auto' }}>
              <div className="grid2" style={{ gap: 10 }}>
                <div className="field">
                  <label className="label">Customer *</label>
                  <CustomerSelect customers={customers} value={customerId} onChange={setCustomerId} disabled={Boolean(editingCreditNote)} />
                </div>
                <div className="field">
                  <label className="label">Issue Date</label>
                  <DatePicker value={issueDate} onChange={setIssueDate} required />
                </div>
                <div className="field">
                  <label className="label">Reason</label>
                  <input className="input" value={reason} onChange={e => setReason(e.target.value)} placeholder="Service credit / adjustment" />
                </div>
                <div className="field">
                  <label className="label">Currency</label>
                  <select className="input" value={currency} onChange={e => setCurrency(e.target.value)}>
                    {Object.keys(CURRENCY_META).map(c => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <PostingAccount
                kind="return"
                value={postingAccountId}
                onChange={setPostingAccountId}
                locked={!!editingCreditNote && editingCreditNote.status !== 'draft'}
              />
              <LineItemsEditor
                items={items}
                onChange={setItems}
                currency={currency}
                taxes={taxes}
                catalog={catalog}
                discountType={discountType}
                onDiscountTypeChange={setDiscountType}
                discountInput={discountInput}
                onDiscountInputChange={setDiscountInput}
                discountTiming={discountTiming}
                onDiscountTimingChange={setDiscountTiming}
                adjustmentMajor={adjustmentMajor}
                onAdjustmentMajorChange={setAdjustmentMajor}
              />
              <div className="field">
                <label className="label">Notes</label>
                <textarea className="input" rows={2} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Optional credit note explanation…" />
              </div>
            </div>
            <div className="modal-f">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setShowNewCredit(false);
                  setEditingCreditNote(null);
                }}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={mut.createCreditNote.isPending || mut.updateCreditNote.isPending}>
                {editingCreditNote ? 'Save Credit Note' : 'Issue Credit Note'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Apply Credit to Invoice Modal */}
      {applyModalCredit && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setApplyModalCredit(null)} />
          <form onSubmit={submitApplyCredit} className="modal fx-modal" style={{ maxWidth: 460 }}>
            <div className="modal-h">
              <h2>Apply Credit {applyModalCredit.creditNoteNumber}</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setApplyModalCredit(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 12 }}>
              <div className="muted" style={{ fontSize: 13 }}>
                Available credit: <strong>{formatMoney(applyModalCredit.remainingMinor, applyModalCredit.currency)}</strong>
              </div>
              <div className="field">
                <label className="label">Target Open Invoice</label>
                <SearchableSelect
                  options={allInvoices
                    .filter(
                      (i: InvoiceDto) =>
                        (!applyModalCredit.liveTax || i.id === applyModalCredit.sourceInvoiceId) &&
                        i.customerId === applyModalCredit.customerId &&
                        i.currency === applyModalCredit.currency &&
                        i.balanceDueMinor > 0 &&
                        i.status !== 'void',
                    )
                    .map((i: InvoiceDto) => ({
                      value: i.id,
                      label: i.invoiceNumber,
                      subtitle: `Balance ${formatMoney(i.balanceDueMinor, i.currency)} · Due ${i.dueDate}`,
                      badge: i.status,
                    }))}
                  value={allocInvoiceId}
                  onChange={setAllocInvoiceId}
                  placeholder="Search open invoice…"
                />
              </div>
              <div className="field">
                {allocationTarget && applyModalCredit.currency !== data.workspace.defaultCurrency && (
                  <p className="muted">
                    Rates in {data.workspace.defaultCurrency} per {applyModalCredit.currency} · Invoice {formatFxRate(allocationTarget.exchangeRateMicros)} ·
                    Credit {formatFxRate(applyModalCredit.exchangeRateMicros)}. Any rate difference posts as a realized gain or loss.
                  </p>
                )}
                <label className="label">Amount to Apply ({applyModalCredit.currency})</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  className="input"
                  value={allocAmountMajor}
                  onChange={e => setAllocAmountMajor(e.target.value)}
                  required
                />
              </div>
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setApplyModalCredit(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={mut.applyCreditNote.isPending}>
                Apply Credit
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Refund Credit Modal */}
      {refundModalCredit && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setRefundModalCredit(null)} />
          <form onSubmit={submitRefundCredit} className="modal fx-modal" style={{ maxWidth: 440 }}>
            <div className="modal-h">
              <h2>Record Refund · {refundModalCredit.creditNoteNumber}</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setRefundModalCredit(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 12 }}>
              <div className="field">
                <label className="label">Refund Amount ({refundModalCredit.currency})</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  className="input"
                  value={refundAmountMajor}
                  onChange={e => setRefundAmountMajor(e.target.value)}
                  required
                />
              </div>
              {refundMode === 'bank_transfer' && <BankField value={refundBank} onChange={setRefundBank} />}
              <div className="field">
                <label className="label">Payment Mode</label>
                <select className="input" value={refundMode} onChange={e => setRefundMode(e.target.value)}>
                  <option value="bank_transfer">Bank Transfer</option>
                  <option value="cash">Cash</option>
                  <option value="card">Card</option>
                  <option value="paystack">Paystack</option>
                  <option value="flutterwave">Flutterwave</option>
                </select>
              </div>
              <div className="field">
                <label className="label">Reference</label>
                <input className="input" value={refundRef} onChange={e => setRefundRef(e.target.value)} placeholder="Transfer ref #" />
              </div>
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setRefundModalCredit(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={mut.refundCreditNote.isPending}>
                Record Refund
              </button>
            </div>
          </form>
        </div>
      )}

      {manualPaymentInvoiceId && (
        <ManualPaymentModal
          invoices={detailQuery.data?.invoice.id === manualPaymentInvoiceId ? [detailQuery.data.invoice] : []}
          defaultInvoiceId={manualPaymentInvoiceId}
          onClose={() => setManualPaymentInvoiceId(null)}
        />
      )}
      {previewDoc && (
        <DocumentPreviewModal
          open={Boolean(previewDoc)}
          title={previewDoc.title}
          htmlUrl={previewDoc.htmlUrl}
          pdfUrl={previewDoc.pdfUrl}
          pdfFilename={previewDoc.filename}
          onClose={() => setPreviewDoc(null)}
        />
      )}
      {sendTarget && (
        <SendDocumentModal
          open={Boolean(sendTarget)}
          docType={sendTarget.docType}
          docId={sendTarget.docId}
          docNumber={sendTarget.docNumber}
          customerId={sendTarget.customerId}
          customerName={sendTarget.customerName}
          amountFormatted={sendTarget.amountFormatted}
          dueOrExpiryDate={sendTarget.dueDate}
          publicToken={sendTarget.publicToken}
          sending={sendTarget.docType === 'invoice' ? mut.sendInvoice.isPending : mut.sendCreditNote.isPending}
          onPreviewPdf={() =>
            setPreviewDoc({
              title: `${sendTarget.docType === 'invoice' ? 'Invoice' : 'Credit Note'} ${sendTarget.docNumber}`,
              htmlUrl: `/api/v1/billing/documents/${sendTarget.docType}/${sendTarget.docId}/html`,
              pdfUrl: `/api/v1/billing/documents/${sendTarget.docType}/${sendTarget.docId}/pdf`,
              filename: `${sendTarget.docNumber}.pdf`,
            })
          }
          onClose={() => setSendTarget(null)}
          onSend={(options: SendDocumentOptionsDto) => {
            if (sendTarget.docType === 'invoice') {
              mut.sendInvoice.mutate({ id: sendTarget.docId, options }, { onSuccess: () => setSendTarget(null) });
            } else {
              mut.sendCreditNote.mutate({ id: sendTarget.docId, options }, { onSuccess: () => setSendTarget(null) });
            }
          }}
        />
      )}
    </div>
  );
}
