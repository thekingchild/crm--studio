import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Copy,
  CreditCard,
  Download,
  ExternalLink,
  Eye,
  FileCheck2,
  Layers,
  Pause,
  Pencil,
  Play,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  CURRENCY_META,
  INVOICE_PAYMENT_METHOD_KEYS,
  PDF_TEMPLATES,
  RECURRING_FREQUENCIES,
  formatMoney,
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
  type WorkspaceBootstrapPayload,
} from '@crm-studio/shared';
import { CustomerSelect } from '../../components/CustomerSelect.js';
import { DocumentPreviewModal } from '../../components/DocumentPreviewModal.js';
import { PaginationBar } from '../../components/PaginationBar.js';
import { SearchableSelect } from '../../components/SearchableSelect.js';
import { EmptyState, useToast } from '../../components/ui.js';
import { useAuth } from '../auth/AuthContext.js';
import { useCustomers, useProjectFinancials } from '../crm/useCrm.js';
import { ManualPaymentModal, PaymentDetailModal, paymentStatusBadge } from '../payments/PaymentsPage.js';
import { usePaymentMutations } from '../payments/usePayments.js';
import { LineItemsEditor, createBlankLineItem, fromLineItemDtos, toLineItemInputs, type EditableLineItem } from './LineItemsEditor.js';
import { useBillingMutations, useCatalogItems, useCreditNotes, useInvoiceDetail, useInvoices, useRecurringInvoices, useTaxRates } from './useBilling.js';

function invStatusBadge(status: string): string {
  if (status === 'paid' || status === 'closed') return 'green';
  if (status === 'overdue' || status === 'void') return 'red';
  if (status === 'partially_paid' || status === 'partially_applied' || status === 'sent' || status === 'viewed') return 'amber';
  return '';
}

export function InvoicesPage({ data, initialInvoiceId }: { data: WorkspaceBootstrapPayload; initialInvoiceId?: string }) {
  const { can } = useAuth();
  const { toast } = useToast();
  const [tab, setTab] = useState<'invoices' | 'recurring' | 'credits' | 'catalog'>('invoices');
  const [statusFilter, setStatusFilter] = useState('');
  const [searchText, setSearchText] = useState('');
  const [invSort, setInvSort] = useState('issueDate:desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [selectedInvoiceId, setSelectedInvoiceId] = useState<string | null>(initialInvoiceId ?? null);
  const [previewDoc, setPreviewDoc] = useState<{ title: string; htmlUrl: string; pdfUrl: string; filename: string } | null>(null);
  const [editingInvoice, setEditingInvoice] = useState<InvoiceDto | null>(null);
  const [viewPayment, setViewPayment] = useState<PaymentDto | null>(null);

  // Credit Notes filter & sort state
  const [cnStatusFilter, setCnStatusFilter] = useState('');
  const [cnSearchText, setCnSearchText] = useState('');
  const [cnSort, setCnSort] = useState('issueDate:desc');
  const [cnPage, setCnPage] = useState(1);

  // Modals
  const [showNewInvoice, setShowNewInvoice] = useState(false);
  const [showNewRecurring, setShowNewRecurring] = useState(false);
  const [showNewCredit, setShowNewCredit] = useState(false);
  const [applyModalCredit, setApplyModalCredit] = useState<CreditNoteDto | null>(null);
  const [refundModalCredit, setRefundModalCredit] = useState<CreditNoteDto | null>(null);
  const [manualPaymentInvoiceId, setManualPaymentInvoiceId] = useState<string | null>(null);
  const payMut = usePaymentMutations();

  const [invSortBy, invSortDir] = invSort.split(':') as [string, 'asc' | 'desc'];
  const [cnSortBy, cnSortDir] = cnSort.split(':') as [string, 'asc' | 'desc'];
  const invoicesQuery = useInvoices({
    ...(statusFilter ? { status: statusFilter } : {}),
    ...(searchText.trim() ? { search: searchText.trim() } : {}),
    sortBy: invSortBy,
    sortDir: invSortDir,
    page,
    pageSize,
  });
  const allInvoicesQuery = useInvoices();
  const detailQuery = useInvoiceDetail(selectedInvoiceId);
  const recurringQuery = useRecurringInvoices();
  const creditNotesQuery = useCreditNotes({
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
  const [recNextRun, setRecNextRun] = useState(() => new Date().toISOString().slice(0, 10));
  const [recAutoSend, setRecAutoSend] = useState(true);

  // Apply / Refund credit state
  const [allocInvoiceId, setAllocInvoiceId] = useState('');
  const [allocAmountMajor, setAllocAmountMajor] = useState('');
  const [refundAmountMajor, setRefundAmountMajor] = useState('');
  const [refundMode, setRefundMode] = useState('bank_transfer');
  const [refundRef, setRefundRef] = useState('');

  // New Catalog Item state
  const [catName, setCatName] = useState('');
  const [catSku, setCatSku] = useState('');
  const [catUnit, setCatUnit] = useState('unit');
  const [catPrice, setCatPrice] = useState('');
  const [catCategory, setCatCategory] = useState('Services');

  // Fetch unbilled time/expenses when a project is chosen in Invoice Builder
  const projFinQuery = useProjectFinancials(projectId || '');
  const unbilledTime = projFinQuery.data?.summary.unbilledTimeEntries ?? [];
  const unbilledExpenses = projFinQuery.data?.summary.unbilledExpenses ?? [];

  function resetBuilder(prefill?: { customerId?: string; sourceInvoiceId?: string; currency?: string }) {
    const defTaxes = taxes.filter(t => t.isDefault).map(t => t.id);
    setEditingInvoice(null);
    setCustomerId(prefill?.customerId ?? customers[0]?.id ?? '');
    setProjectId('');
    setSourceInvoiceId(prefill?.sourceInvoiceId ?? '');
    setCurrency(prefill?.currency ?? data.workspace.defaultCurrency ?? 'NGN');
    setAllowedPaymentMethods(['paystack', 'flutterwave', 'offline']);
    setItems([createBlankLineItem(defTaxes)]);
    setDiscountType('none');
    setDiscountInput('0');
    setDiscountTiming('before_tax');
    setAdjustmentMajor('0');
    setNotes('');
    setReason('');
    setSelectedTimeIds([]);
    setSelectedExpenseIds([]);
  }

  function openEditInvoice(inv: InvoiceDto) {
    setEditingInvoice(inv);
    setCustomerId(inv.customerId);
    setProjectId(inv.projectId ?? '');
    setCurrency(inv.currency);
    setIssueDate(inv.issueDate);
    setDueDate(inv.dueDate);
    setTemplateKey(inv.templateKey);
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

  function submitInvoice(e: FormEvent) {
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
            discountTiming,
            adjustmentMinor: toMinorUnits(Number(adjustmentMajor) || 0, currency),
            notes,
            items: parsedItems,
          },
        },
        {
          onSuccess: res => {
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
        discountTiming,
        adjustmentMinor: toMinorUnits(Number(adjustmentMajor) || 0, currency),
        notes,
        items: parsedItems,
        importTimeEntryIds: selectedTimeIds,
        importExpenseIds: selectedExpenseIds,
      },
      {
        onSuccess: res => {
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
    mut.createRecurring.mutate(
      {
        customerId,
        title: recTitle.trim(),
        frequency: recFreq,
        nextRunDate: recNextRun,
        autoSend: recAutoSend,
        currency,
        templateKey,
        notes,
        items: parsedItems,
      },
      { onSuccess: () => setShowNewRecurring(false) },
    );
  }

  function submitCreditNote(e: FormEvent) {
    e.preventDefault();
    const parsedItems = toLineItemInputs(items, currency);
    if (!customerId || parsedItems.length === 0) return;
    mut.createCreditNote.mutate(
      {
        customerId,
        sourceInvoiceId: sourceInvoiceId || null,
        issueDate,
        currency,
        templateKey,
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
    const amt = toMinorUnits(Number(allocAmountMajor) || 0, applyModalCredit.currency);
    if (amt <= 0) return;
    mut.applyCreditNote.mutate(
      { id: applyModalCredit.id, body: { invoiceId: allocInvoiceId, amountMinor: amt } },
      { onSuccess: () => setApplyModalCredit(null) },
    );
  }

  function submitRefundCredit(e: FormEvent) {
    e.preventDefault();
    if (!refundModalCredit) return;
    const amt = toMinorUnits(Number(refundAmountMajor) || 0, refundModalCredit.currency);
    if (amt <= 0) return;
    mut.refundCreditNote.mutate(
      { id: refundModalCredit.id, body: { amountMinor: amt, paymentMode: refundMode, reference: refundRef.trim() } },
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
    void navigator.clipboard.writeText(`${window.location.origin}/p/${type}/${token}`);
    toast('Public link copied to clipboard');
  }

  const totalInvoiced = allInvoices.filter(i => i.status !== 'void').reduce((s, i) => s + i.totalMinor, 0);
  const totalOutstanding = allInvoices.filter(i => i.status !== 'void').reduce((s, i) => s + i.balanceDueMinor, 0);
  const overdueCount = allInvoices.filter(i => i.status === 'overdue').length;
  const openCreditMinor = creditNotes.filter(c => c.status !== 'void').reduce((s, c) => s + c.remainingMinor, 0);

  return (
    <div className="page wide">
      <div className="ph">
        <div>
          <h1>Invoices & Credit Notes</h1>
          <p>Numbered invoicing, billable time/expense import, recurring billing, credit allocation, PDFs & public URLs.</p>
        </div>
        <div className="acts">
          {tab === 'invoices' && (
            <>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => mut.checkOverdue.mutate()}>
                <AlertTriangle size={13} /> Check Overdue
              </button>
              <button
                type="button"
                className="btn btn-primary"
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
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => mut.runDueRecurring.mutate()}>
                <RefreshCw size={13} /> Run Due Now
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  resetBuilder();
                  setRecTitle('');
                  setShowNewRecurring(true);
                }}
              >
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

      {/* Summary KPIs */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 16 }}>
        <div className="panel" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 12 }}>
            Total Invoiced
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{formatMoney(totalInvoiced, data.workspace.defaultCurrency)}</div>
        </div>
        <div className="panel" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 12 }}>
            Balance Due
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{formatMoney(totalOutstanding, data.workspace.defaultCurrency)}</div>
        </div>
        <div className="panel" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 12 }}>
            Overdue Invoices
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4, color: overdueCount > 0 ? 'var(--red)' : 'inherit' }}>{overdueCount}</div>
        </div>
        <div className="panel" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 12 }}>
            Available Customer Credits
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{formatMoney(openCreditMinor, data.workspace.defaultCurrency)}</div>
        </div>
      </div>

      <div className="tabs" style={{ marginBottom: 14 }}>
        <button type="button" className={`tab ${tab === 'invoices' ? 'on' : ''}`} onClick={() => setTab('invoices')}>
          <Receipt size={14} /> Invoices ({allInvoices.length})
        </button>
        <button type="button" className={`tab ${tab === 'recurring' ? 'on' : ''}`} onClick={() => setTab('recurring')}>
          <RefreshCw size={14} /> Recurring ({schedules.length})
        </button>
        <button type="button" className={`tab ${tab === 'credits' ? 'on' : ''}`} onClick={() => setTab('credits')}>
          <CreditCard size={14} /> Credit Notes ({creditNotes.length})
        </button>
        <button type="button" className={`tab ${tab === 'catalog' ? 'on' : ''}`} onClick={() => setTab('catalog')}>
          <Layers size={14} /> Products & Services ({catalog.length})
        </button>
      </div>

      {tab === 'invoices' && (
        <>
          <div className="row" style={{ gap: 6, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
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
            <input
              className="input"
              style={{ width: 190, height: 30, fontSize: 12.5 }}
              placeholder="Search invoice # or client…"
              value={searchText}
              onChange={e => {
                setSearchText(e.target.value);
                setPage(1);
              }}
            />
            <select
              className="input"
              aria-label="Sort invoices"
              style={{ width: 'auto', height: 30, fontSize: 12.5 }}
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
            <a href="/api/v1/data/export/invoices" download className="btn btn-secondary btn-sm">
              <Download size={13} /> CSV
            </a>
          </div>

          <section className="panel">
            {invoices.length === 0 ? (
              <EmptyState
                icon={<Receipt size={20} />}
                title="No invoices found"
                text="Create a numbered invoice with multi-tax calculations, unbilled project time/expenses, and live public PDF links."
              />
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="perm-t" style={{ minWidth: 820 }}>
                  <thead>
                    <tr>
                      <th style={{ textAlign: 'left', paddingLeft: 14 }}>Invoice #</th>
                      <th style={{ textAlign: 'left' }}>Customer</th>
                      <th style={{ textAlign: 'left' }}>Status</th>
                      <th style={{ textAlign: 'left' }}>Due Date</th>
                      <th style={{ textAlign: 'right' }}>Total</th>
                      <th style={{ textAlign: 'right' }}>Balance Due</th>
                      <th style={{ textAlign: 'right', paddingRight: 14 }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {invoices.map(inv => (
                      <tr key={inv.id} style={{ cursor: 'pointer' }} onClick={() => setSelectedInvoiceId(inv.id)}>
                        <td style={{ textAlign: 'left', paddingLeft: 14 }}>
                          <strong style={{ fontFamily: 'var(--font-mono)' }}>{inv.invoiceNumber}</strong>
                        </td>
                        <td style={{ textAlign: 'left' }}>{inv.customerName || 'Customer'}</td>
                        <td style={{ textAlign: 'left' }}>
                          <span className={`badge ${invStatusBadge(inv.status)}`}>{inv.status.replace('_', ' ')}</span>
                        </td>
                        <td style={{ textAlign: 'left' }} className="muted">
                          {inv.dueDate}
                        </td>
                        <td style={{ textAlign: 'right' }}>{formatMoney(inv.totalMinor, inv.currency)}</td>
                        <td style={{ textAlign: 'right', fontWeight: 600 }}>{formatMoney(inv.balanceDueMinor, inv.currency)}</td>
                        <td style={{ textAlign: 'right', paddingRight: 14 }} onClick={e => e.stopPropagation()}>
                          <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelectedInvoiceId(inv.id)}>
                              <Eye size={12} /> View
                            </button>
                            {can('invoices:write') && inv.status !== 'void' && inv.status !== 'paid' && (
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

      {tab === 'recurring' && (
        <section className="panel">
          {schedules.length === 0 ? (
            <EmptyState
              icon={<RefreshCw size={20} />}
              title="No recurring billing schedules"
              text="Automate retainers and subscriptions — BullMQ generates numbered invoices on schedule."
            />
          ) : (
            schedules.map(sc => (
              <div key={sc.id} className="mini" style={{ padding: '12px 14px' }}>
                <div className="col grow">
                  <strong>{sc.title}</strong>
                  <span className="faint" style={{ fontSize: 12 }}>
                    {sc.customerName} · Every {sc.intervalCount} {sc.frequency} · Next run: <strong>{sc.nextRunDate}</strong> · Generated:{' '}
                    {sc.occurrencesGenerated}
                  </span>
                </div>
                <span className={`badge ${sc.status === 'active' ? 'green' : sc.status === 'paused' ? 'amber' : ''}`}>{sc.status}</span>
                {sc.status !== 'completed' && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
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
                <button type="button" className="ibtn ibtn-xs" onClick={() => mut.deleteRecurring.mutate(sc.id)}>
                  <Trash2 size={13} />
                </button>
              </div>
            ))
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
            {creditNotes.length === 0 ? (
              <EmptyState
                icon={<CreditCard size={20} />}
                title="No credit notes issued"
                text="Issue credit notes standalone or from an invoice, then atomically apply credit to open invoices or record refunds."
              />
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="perm-t" style={{ minWidth: 800 }}>
                  <thead>
                    <tr>
                      <th style={{ textAlign: 'left', paddingLeft: 14 }}>Credit Note #</th>
                      <th style={{ textAlign: 'left' }}>Customer</th>
                      <th style={{ textAlign: 'left' }}>Status</th>
                      <th style={{ textAlign: 'right' }}>Total</th>
                      <th style={{ textAlign: 'right' }}>Applied / Refunded</th>
                      <th style={{ textAlign: 'right' }}>Remaining</th>
                      <th style={{ textAlign: 'right', paddingRight: 14 }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {creditNotes.map(cn => (
                      <tr key={cn.id}>
                        <td style={{ textAlign: 'left', paddingLeft: 14 }}>
                          <strong style={{ fontFamily: 'var(--font-mono)' }}>{cn.creditNoteNumber}</strong>
                        </td>
                        <td style={{ textAlign: 'left' }}>{cn.customerName}</td>
                        <td style={{ textAlign: 'left' }}>
                          <span className={`badge ${invStatusBadge(cn.status)}`}>{cn.status.replace('_', ' ')}</span>
                        </td>
                        <td style={{ textAlign: 'right' }}>{formatMoney(cn.totalMinor, cn.currency)}</td>
                        <td style={{ textAlign: 'right' }} className="muted">
                          {formatMoney(cn.creditsAppliedMinor + cn.refundedMinor, cn.currency)}
                        </td>
                        <td style={{ textAlign: 'right', fontWeight: 600 }}>{formatMoney(cn.remainingMinor, cn.currency)}</td>
                        <td style={{ textAlign: 'right', paddingRight: 14 }}>
                          <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                            <a href={`/p/credit-note/${cn.publicToken}`} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
                              <Eye size={12} /> View
                            </a>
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
                            {cn.remainingMinor > 0 && cn.status !== 'void' && (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-primary btn-sm"
                                  onClick={() => {
                                    const openInv = allInvoices.find(
                                      i => i.customerId === cn.customerId && i.currency === cn.currency && i.balanceDueMinor > 0 && i.status !== 'void',
                                    );
                                    setAllocInvoiceId(openInv?.id ?? '');
                                    setAllocAmountMajor(String((Math.min(cn.remainingMinor, openInv?.balanceDueMinor ?? cn.remainingMinor) / 100).toFixed(2)));
                                    setApplyModalCredit(cn);
                                  }}
                                >
                                  Apply to Invoice
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => {
                                    setRefundAmountMajor(String((cn.remainingMinor / 100).toFixed(2)));
                                    setRefundRef('');
                                    setRefundModalCredit(cn);
                                  }}
                                >
                                  Refund
                                </button>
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
      {selectedInvoiceId && detailQuery.data && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setSelectedInvoiceId(null)} />
          <div className="modal fx-modal" style={{ maxWidth: 760 }}>
            <div className="modal-h">
              <div className="row" style={{ gap: 10 }}>
                <h2 style={{ fontFamily: 'var(--font-mono)' }}>{detailQuery.data.invoice.invoiceNumber}</h2>
                <span className={`badge ${invStatusBadge(detailQuery.data.invoice.status)}`}>{detailQuery.data.invoice.status.replace('_', ' ')}</span>
              </div>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setSelectedInvoiceId(null)}>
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
                {can('invoices:write') && detailQuery.data.invoice.status !== 'void' && detailQuery.data.invoice.status !== 'paid' && (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => openEditInvoice(detailQuery.data!.invoice)}>
                    <Pencil size={13} /> Edit
                  </button>
                )}
                {detailQuery.data.invoice.status === 'draft' && (
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => mut.sendInvoice.mutate(detailQuery.data!.invoice.id)}>
                    <Send size={13} /> Send
                  </button>
                )}
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => mut.duplicateInvoice.mutate(detailQuery.data!.invoice.id)}>
                  Duplicate
                </button>
                {detailQuery.data.invoice.status !== 'void' && detailQuery.data.invoice.balanceDueMinor > 0 && (
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => setManualPaymentInvoiceId(detailQuery.data!.invoice.id)}>
                    <CreditCard size={13} /> Record Payment
                  </button>
                )}
                {detailQuery.data.invoice.status !== 'void' && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      const inv = detailQuery.data!.invoice;
                      resetBuilder({ customerId: inv.customerId, sourceInvoiceId: inv.id, currency: inv.currency });
                      setSelectedInvoiceId(null);
                      setShowNewCredit(true);
                    }}
                  >
                    Issue Credit Note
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
                {detailQuery.data.invoice.items.map(it => (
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
                ))}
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

      {/* New / Edit Invoice Modal */}
      {showNewInvoice && (
        <div className="modal-wrap">
          <div
            className="scrim"
            onClick={() => {
              setShowNewInvoice(false);
              setEditingInvoice(null);
            }}
          />
          <form onSubmit={submitInvoice} className="modal fx-modal" style={{ maxWidth: 840 }}>
            <div className="modal-h">
              <h2>{editingInvoice ? `Edit Invoice ${editingInvoice.invoiceNumber}` : 'New Invoice'}</h2>
              <button
                type="button"
                className="ibtn ibtn-sm"
                onClick={() => {
                  setShowNewInvoice(false);
                  setEditingInvoice(null);
                }}
              >
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 12, maxHeight: '72vh', overflowY: 'auto' }}>
              <div className="grid2" style={{ gap: 10 }}>
                <div className="field">
                  <label className="label">Customer *</label>
                  <CustomerSelect
                    customers={customers}
                    value={customerId}
                    onChange={val => setCustomerId(val)}
                    disabled={Boolean(editingInvoice)}
                  />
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
                  <input type="date" className="input" value={issueDate} onChange={e => setIssueDate(e.target.value)} required />
                </div>
                <div className="field">
                  <label className="label">Due Date</label>
                  <input type="date" className="input" value={dueDate} onChange={e => setDueDate(e.target.value)} required />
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

              {(unbilledTime.length > 0 || unbilledExpenses.length > 0) && (
                <div className="panel" style={{ padding: 12, background: 'var(--surface-2)' }}>
                  <strong style={{ fontSize: 12.5 }}>Import Unbilled Project Time & Expenses</strong>
                  <div className="col" style={{ gap: 4, marginTop: 6 }}>
                    {unbilledTime.map(te => (
                      <label key={te.id} className="row" style={{ gap: 8, fontSize: 12.5 }}>
                        <input
                          type="checkbox"
                          checked={selectedTimeIds.includes(te.id)}
                          onChange={e => setSelectedTimeIds(prev => (e.target.checked ? [...prev, te.id] : prev.filter(id => id !== te.id)))}
                        />
                        <span>
                          [Time] {te.description || 'Work session'} ({te.durationMinutes} mins)
                        </span>
                      </label>
                    ))}
                    {unbilledExpenses.map(ex => (
                      <label key={ex.id} className="row" style={{ gap: 8, fontSize: 12.5 }}>
                        <input
                          type="checkbox"
                          checked={selectedExpenseIds.includes(ex.id)}
                          onChange={e => setSelectedExpenseIds(prev => (e.target.checked ? [...prev, ex.id] : prev.filter(id => id !== ex.id)))}
                        />
                        <span>
                          [Expense] {ex.title} ({formatMoney(ex.amountMinor, ex.currency)})
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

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
            <div className="modal-f">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setShowNewInvoice(false);
                  setEditingInvoice(null);
                }}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={mut.createInvoice.isPending || mut.updateInvoice.isPending}>
                {editingInvoice ? 'Save Changes' : 'Create Invoice'}
              </button>
            </div>
          </form>
        </div>
      )}

      {viewPayment && (
        <PaymentDetailModal
          payment={viewPayment}
          canWrite={can('payments:write')}
          onClose={() => setViewPayment(null)}
          onApprove={p => payMut.approvePayment.mutate({ id: p.id }, { onSuccess: () => setViewPayment(null) })}
        />
      )}

      {/* New Recurring Modal */}
      {showNewRecurring && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setShowNewRecurring(false)} />
          <form onSubmit={submitRecurring} className="modal fx-modal" style={{ maxWidth: 800 }}>
            <div className="modal-h">
              <h2>New Recurring Invoice Schedule</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setShowNewRecurring(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 12, maxHeight: '72vh', overflowY: 'auto' }}>
              <div className="grid2" style={{ gap: 10 }}>
                <div className="field">
                  <label className="label">Schedule Title</label>
                  <input className="input" value={recTitle} onChange={e => setRecTitle(e.target.value)} placeholder="Monthly Retainer" required />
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
                  <label className="label">Next Run Date</label>
                  <input type="date" className="input" value={recNextRun} onChange={e => setRecNextRun(e.target.value)} required />
                </div>
              </div>
              <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                <input type="checkbox" checked={recAutoSend} onChange={e => setRecAutoSend(e.target.checked)} />
                Automatically mark generated invoices as Sent
              </label>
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
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setShowNewRecurring(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={mut.createRecurring.isPending}>
                Create Schedule
              </button>
            </div>
          </form>
        </div>
      )}

      {/* New Credit Note Modal */}
      {showNewCredit && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setShowNewCredit(false)} />
          <form onSubmit={submitCreditNote} className="modal fx-modal" style={{ maxWidth: 800 }}>
            <div className="modal-h">
              <h2>Issue Credit Note</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setShowNewCredit(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 12, maxHeight: '72vh', overflowY: 'auto' }}>
              <div className="grid2" style={{ gap: 10 }}>
                <div className="field">
                  <label className="label">Customer *</label>
                  <CustomerSelect customers={customers} value={customerId} onChange={setCustomerId} />
                </div>
                <div className="field">
                  <label className="label">Reason</label>
                  <input className="input" value={reason} onChange={e => setReason(e.target.value)} placeholder="Service credit / adjustment" />
                </div>
              </div>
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
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setShowNewCredit(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={mut.createCreditNote.isPending}>
                Issue Credit Note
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
        <ManualPaymentModal invoices={allInvoices} defaultInvoiceId={manualPaymentInvoiceId} onClose={() => setManualPaymentInvoiceId(null)} />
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
    </div>
  );
}
