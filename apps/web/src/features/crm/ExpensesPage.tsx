import { PostingAccount } from '../billing/DocumentActivity.js';
import { useLocale } from '../../components/Localization.js';
import { ReadDocumentButton, DocumentFields, correctedValues, documentsPath, type ReviewState } from './DocumentReview.js';
import { BankField } from '../payments/PaymentMapping.js';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Download, Edit3, FileCheck2, FileSpreadsheet, Paperclip, Plus, Receipt, Repeat, Send, Trash2, Upload, X, XCircle } from 'lucide-react';
import { useMemo, useRef, useState, type FormEvent } from 'react';
import {
  matchesDocument,
  documentConfirmationSchema,
  supplierKey,
  parseFxRate,
  formatFxRate,
  computeExpenseTax,
  EXPENSE_PAYMENT_MODES,
  EXPENSE_RECURRING_FREQUENCIES,
  EXPENSE_STATUSES,
  formatMoney,
  statementMinor,
  getCurrencyDecimals,
  type CustomerDto,
  type ExpenseCategoryDto,
  type ExpenseDto,
  type ExpenseRecurringFrequency,
  type ExpenseStatus,
  type WorkspaceBootstrapPayload,
} from '@crm-studio/shared';
import { CustomFieldsDisplay, CustomFieldsInputs } from '../../components/CustomFields.js';
import { CustomerSelect } from '../../components/CustomerSelect.js';
import { DatePicker, todayIsoLocal } from '../../components/DatePicker.js';
import { SearchableSelect } from '../../components/SearchableSelect.js';
import { EmptyState, useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { queryKeys } from '../../lib/queryKeys.js';
import { ExpenseDetails } from './ExpenseDetails.js';
import { STATUS_META, PAYMENT_LABELS, ViewExpenseButton } from './expenseUi.js';
import { ExpenseApprovals, expenseAmount, useExpenseInbox } from './ExpenseApprovals.js';
import { useAuth } from '../auth/AuthContext.js';

interface ExpenseFormState {
  title: string;
  vendor: string;
  categoryId: string;
  customerId: string;
  projectId: string;
  amount: string;
  currency: string;
  taxName: string;
  taxRatePct: string;
  taxInclusive: boolean;
  expenseDate: string;
  dueOn: string;
  postingAccountId: string;
  bankAccountId: string;
  paymentMode: string;
  reference: string;
  status: ExpenseStatus;
  isBillable: boolean;
  reimbursable: boolean;
  markupPct: string;
  recurringFrequency: string;
  notes: string;
  customFields: Record<string, unknown>;
}

function makeEmptyForm(defaultCurrency: string): ExpenseFormState {
  return {
    title: '',
    vendor: '',
    categoryId: '',
    customerId: '',
    projectId: '',
    amount: '',
    currency: defaultCurrency,
    taxName: 'VAT',
    taxRatePct: '0',
    taxInclusive: false,
    expenseDate: todayIsoLocal(),
    dueOn: '',
    postingAccountId: '',
    bankAccountId: '',
    paymentMode: 'bank_transfer',
    reference: '',
    status: 'submitted',
    isBillable: false,
    reimbursable: false,
    markupPct: '0',
    recurringFrequency: '',
    notes: '',
    customFields: {},
  };
}

export function ExpensesPage({ data, initialExpenseId }: { data: WorkspaceBootstrapPayload; initialExpenseId?: string }) {
  const { can, session } = useAuth();
  const { toast } = useToast();
  const { t } = useLocale();
  const qc = useQueryClient();
  const canWrite = can('expenses:write');
  const canApprove = can('expenses:approve');
  const canPost = canApprove && can('expenses:write') && can('expenses:read');
  const approvalPolicy = useExpenseInbox(canPost).data?.policy;
  const permitsImmediate = (currency: string, minor: number) =>
    canPost && approvalPolicy && !approvalPolicy.bands.some(b => b.currency === currency.toUpperCase() && minor >= b.fromMinor);
  const canDelete = can('expenses:delete');
  const canReimburse = can('expenses:reimburse');
  const canInvoice = can('invoices:write');
  const defaultCurrency = data.workspace.defaultCurrency || 'NGN';

  // Filters
  const [detailId, setDetailId] = useState<string | null>(null);
  const [inbox, setInbox] = useState(() => (canApprove || can('workspace:manage')) && new URLSearchParams(window.location.search).get('review') === '1');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [billableOnly, setBillableOnly] = useState(false);
  const [sourceExpenseId, setSourceExpenseId] = useState(initialExpenseId);

  // Create / Edit modal state
  const [showForm, setShowForm] = useState(false);
  const [vendorPayment, setVendorPayment] = useState<{ method?: string; expense: ExpenseDto; requestId: string; postingDate: string } | null>(null);
  const [revision, setRevision] = useState<{ approvedAt: string | null; reason: string }>();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<ExpenseFormState>(() => makeEmptyForm(defaultCurrency));
  const [review, setReview] = useState<ReviewState>();
  const [approval, setApproval] = useState<{ form: ExpenseFormState; review: ReviewState; file: File | null }>();
  const [pendingReceiptFile, setPendingReceiptFile] = useState<File | null>(null);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [showCatAdd, setShowCatAdd] = useState(false);
  const rowFileInputRef = useRef<HTMLInputElement>(null);
  const [uploadTargetId, setUploadTargetId] = useState<string | null>(null);

  const expensesQuery = useQuery({
    queryKey: [...queryKeys.crm.expenses, 'list', statusFilter, categoryFilter, billableOnly],
    queryFn: () => {
      const qs = new URLSearchParams();
      if (statusFilter) qs.set('status', statusFilter);
      if (categoryFilter) qs.set('categoryId', categoryFilter);
      if (billableOnly) qs.set('billable', 'true');
      return apiFetch<{ expenses: ExpenseDto[] }>(`/api/v1/expenses${qs.toString() ? `?${qs}` : ''}`);
    },
  });

  const categoriesQuery = useQuery({
    queryKey: ['crm', 'expense-categories'],
    queryFn: () => apiFetch<{ categories: ExpenseCategoryDto[] }>('/api/v1/expense-categories'),
  });

  const customersQuery = useQuery({
    queryKey: queryKeys.crm.customers,
    queryFn: () => apiFetch<{ customers: CustomerDto[] }>('/api/v1/customers'),
  });

  const expenses = expensesQuery.data?.expenses ?? [];
  const corrected = review ? correctedValues(review, form.currency, form.amount, form.taxRatePct) : null;
  const duplicate =
    !!review &&
    expenses.some(e => matchesDocument(e, form.vendor, form.reference, form.expenseDate, form.currency, statementMinor(form.amount, form.currency)));
  const confirmed = !!review && approval?.review === review && approval.form === form && approval.file === pendingReceiptFile;
  function loadDocument(next: ReviewState) {
    const { source } = next;
    const currency = source.currency.value ?? '';
    setEditingId(null);
    setPendingReceiptFile(null);
    setApproval(undefined);
    setReview(next);
    setForm({
      ...makeEmptyForm(defaultCurrency),
      vendor: source.vendor.value ?? '',
      title: source.vendor.value ?? '',
      reference: source.reference.value ?? '',
      expenseDate: source.date.value ?? '',
      currency,
      amount: source.total.value === null ? '' : expenseAmount(source.total.value, currency),
      taxRatePct: source.rateBps === null ? '' : expenseAmount(source.rateBps, 'USD'),
      taxInclusive: true,
      paymentMode: 'other',
      status: 'draft',
    });
    setShowForm(true);
  }
  const categories = categoriesQuery.data?.categories ?? [];
  const customers = customersQuery.data?.customers ?? [];
  const catMap = useMemo(() => new Map(categories.map(c => [c.id, c.name])), [categories]);
  const custMap = useMemo(() => new Map(customers.map(c => [c.id, c.companyName])), [customers]);
  const projMap = useMemo(() => new Map(data.projects.map(p => [p.id, `${p.key} · ${p.name}`])), [data.projects]);

  const filtered = useMemo(() => {
    const records = sourceExpenseId ? expenses.filter(expense => expense.id === sourceExpenseId) : expenses;
    const q = search.trim().toLowerCase();
    if (!q) return records;
    return records.filter(
      e =>
        e.title.toLowerCase().includes(q) ||
        (e.vendor ?? '').toLowerCase().includes(q) ||
        (e.reference ?? '').toLowerCase().includes(q) ||
        (e.notes ?? '').toLowerCase().includes(q) ||
        (e.customerId ? (custMap.get(e.customerId) ?? '').toLowerCase().includes(q) : false),
    );
  }, [expenses, search, custMap, sourceExpenseId]);

  const currencies = [...new Set(expenses.map(e => e.currency))];
  const [selectedCurrency, selectCurrency] = useState(defaultCurrency);
  const summaryCurrency = currencies.includes(selectedCurrency) ? selectedCurrency : (currencies[0] ?? defaultCurrency);
  // Live KPI metrics
  const kpis = useMemo(() => {
    let entries = 0;
    let totalMinor = 0;
    let unbilledMinor = 0;
    let pendingMinor = 0;
    let pendingCount = 0;
    let reimbursableMinor = 0;
    let taxMinor = 0;
    for (const e of expenses) {
      if (e.status === 'rejected' || e.currency !== summaryCurrency) continue;
      entries++;
      totalMinor += e.amountMinor;
      taxMinor += e.taxAmountMinor ?? 0;
      if (e.isBillable && e.customerId && !e.billedInvoiceId && (e.status === 'approved' || e.status === 'reimbursed')) unbilledMinor += e.amountMinor;
      if (e.status === 'submitted') {
        pendingMinor += e.amountMinor;
        pendingCount += 1;
      }
      if (e.reimbursable && e.status === 'approved') reimbursableMinor += e.amountMinor;
    }
    return { entries, totalMinor, unbilledMinor, pendingMinor, pendingCount, reimbursableMinor, taxMinor };
  }, [expenses, summaryCurrency]);

  // Live tax & billable preview for form
  const formPreview = useMemo(() => {
    const rawMinor = statementMinor(form.amount, form.currency) ?? 0;
    const rateBps = Math.round((Number(form.taxRatePct) || 0) * 100);
    const calc = computeExpenseTax(rawMinor, rateBps, form.taxInclusive);
    const markupBps = Math.round((Number(form.markupPct) || 0) * 100);
    const billableTotalMinor = calc.totalMinor + Math.round((calc.totalMinor * markupBps) / 10_000);
    return { ...calc, billableTotalMinor };
  }, [form.amount, form.currency, form.taxRatePct, form.taxInclusive, form.markupPct]);

  async function uploadReceiptFile(expenseId: string, file: File) {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch(`/api/v1/expenses/${expenseId}/receipt`, {
      method: 'POST',
      credentials: 'include',
      body: fd,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || 'Receipt upload failed');
    }
  }

  const saveMut = useMutation({
    mutationFn: async (approveNow: boolean) => {
      const amountMinor = statementMinor(form.amount, form.currency);
      if (amountMinor === null) throw new Error('Enter a valid amount for ' + form.currency);
      if (form.paymentMode === 'accounts_payable' && form.dueOn < form.expenseDate) throw new Error('Choose a payment due date on or after the expense date');
      const submitAfterUpload = !review && !editingId && (pendingReceiptFile || approveNow) && form.status === 'submitted';
      if (amountMinor <= 0) throw new Error('Amount must be greater than zero');
      const payload = {
        title: form.title.trim(),
        vendor: form.vendor.trim(),
        categoryId: form.categoryId || null,
        customerId: form.customerId || null,
        projectId: form.projectId || null,
        amountMinor,
        currency: form.currency.trim().toUpperCase() || defaultCurrency,
        taxName: form.taxName.trim(),
        taxRateBps: Math.round((Number(form.taxRatePct) || 0) * 100),
        taxInclusive: form.taxInclusive,
        expenseDate: form.expenseDate,
        ...(!review && can('accounting:read') && (can('accounting:post') || can('accounting:accounts'))
          ? { postingAccountId: form.postingAccountId || null }
          : {}),
        bankAccountId: form.paymentMode === 'bank_transfer' ? form.bankAccountId || null : null,
        paymentMode: form.paymentMode,
        dueOn: form.paymentMode === 'accounts_payable' ? form.dueOn : null,
        reference: form.reference.trim(),
        status: submitAfterUpload ? 'draft' : form.status,
        isBillable: form.isBillable,
        reimbursable: form.reimbursable,
        markupBps: Math.round((Number(form.markupPct) || 0) * 100),
        recurringFrequency: (form.recurringFrequency || null) as ExpenseRecurringFrequency | null,
        notes: form.notes.trim(),
        customFields: form.customFields,
      };
      let saved: ExpenseDto;
      if (review && corrected) {
        if (!confirmed || duplicate) throw new Error(t('Check the document and confirm the draft.'));
        const input = documentConfirmationSchema.safeParse({
          token: review.source.token,
          confirmed: true,
          lines: corrected.lines,
          taxMinor: corrected.taxMinor,
          expense: { ...payload, taxRateBps: corrected.bps },
        });
        if (!input.success) throw new Error(t('Check the vendor, date, currency, net lines, tax and total.'));
        const res = await apiFetch<{ expense: ExpenseDto }>(documentsPath + '/confirm', { method: 'POST', body: JSON.stringify(input.data) });
        saved = res.expense;
      } else if (editingId) {
        const res = await apiFetch<{ expense: ExpenseDto }>(`/api/v1/expenses/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify({ ...payload, revision: form.status === 'approved' ? revision : undefined }),
        });
        saved = res.expense;
      } else {
        const res = await apiFetch<{ expense: ExpenseDto }>('/api/v1/expenses', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        saved = res.expense;
      }
      if (pendingReceiptFile || submitAfterUpload) {
        try {
          if (pendingReceiptFile) await uploadReceiptFile(saved.id, pendingReceiptFile);
          setPendingReceiptFile(null);
          if (submitAfterUpload) {
            const result = await apiFetch<{ expense: ExpenseDto }>(`/api/v1/expenses/${saved.id}/status`, {
              method: 'POST',
              body: JSON.stringify({ status: 'submitted', approveNow }),
            });
            saved = result.expense;
          }
        } catch (error) {
          setReview(undefined);
          setEditingId(saved.id);
          setForm(f => ({ ...f, status: saved.status, notes: saved.notes }));
          void qc.invalidateQueries({ queryKey: queryKeys.crm.expenses });
          throw new Error('Expense saved as ' + saved.status + '. ' + (error instanceof Error ? error.message : 'Check the receipt and submit again.'));
        }
      }
      return saved;
    },
    onSuccess: saved => {
      void qc.invalidateQueries({ queryKey: queryKeys.crm.expenses });
      void qc.invalidateQueries({ queryKey: ['accounting'] });
      toast(
        saved.status === 'approved'
          ? 'Expense approved and recorded'
          : review
            ? t('Expense draft saved.')
            : editingId && ['submitted', 'approved'].includes(form.status) && saved.status === 'draft'
              ? 'Saved as draft. Submit again for approval.'
              : editingId
                ? 'Expense updated'
                : 'Expense recorded',
      );
      setReview(undefined);
      setApproval(undefined);
      setShowForm(false);
      setEditingId(null);
      setPendingReceiptFile(null);
      setForm(makeEmptyForm(defaultCurrency));
    },
    onError: (err: Error) => toast(err.message),
  });

  const vendorPaymentMutation = useMutation({
    mutationFn: (input: {
      bankAccountId?: string | null;
      settlementRateMicros?: number;
      expenseId: string;
      requestId: string;
      postingDate: string;
      amountMinor: number;
      reference: string;
      method: string;
    }) => {
      const { expenseId, ...payment } = input;
      return apiFetch(`/api/v1/expenses/${expenseId}/vendor-payments`, { method: 'POST', body: JSON.stringify(payment) });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.crm.expenses });
      void qc.invalidateQueries({ queryKey: ['accounting'] });
      setVendorPayment(null);
      toast('Vendor payment recorded');
    },
  });

  const statusMut = useMutation({
    mutationFn: ({ id, status, rejectionReason, approveNow }: { id: string; status: ExpenseStatus; rejectionReason?: string; approveNow?: boolean }) =>
      apiFetch<{ expense: ExpenseDto }>(`/api/v1/expenses/${id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status, rejectionReason, approveNow }),
      }),
    onSuccess: res => {
      void qc.invalidateQueries({ queryKey: queryKeys.crm.expenses });
      void qc.invalidateQueries({ queryKey: ['accounting'] });
      toast(`Expense marked as ${STATUS_META[res.expense.status].label}`);
    },
    onError: (err: Error) => toast(err.message),
  });

  const convertMut = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ invoice: { invoiceNumber: string } }>(`/api/v1/expenses/${id}/convert-to-invoice`, {
        method: 'POST',
        body: JSON.stringify({}),
      }),
    onSuccess: res => {
      void qc.invalidateQueries({ queryKey: queryKeys.crm.expenses });
      toast(`Converted to draft invoice ${res.invoice.invoiceNumber}`);
    },
    onError: (err: Error) => toast(err.message),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/expenses/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.crm.expenses });
      toast('Expense deleted');
    },
    onError: (err: Error) => toast(err.message),
  });

  const addCatMut = useMutation({
    mutationFn: (name: string) => apiFetch('/api/v1/expense-categories', { method: 'POST', body: JSON.stringify({ name }) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['crm', 'expense-categories'] });
      setNewCategoryName('');
      setShowCatAdd(false);
      toast('Expense category added');
    },
    onError: (err: Error) => toast(err.message),
  });

  function openEdit(e: ExpenseDto) {
    setReview(undefined);
    setApproval(undefined);
    setEditingId(e.id);
    setRevision(e.status === 'approved' ? { reason: '', approvedAt: e.approvedAt ?? null } : undefined);
    setPendingReceiptFile(null);
    setForm({
      title: e.title,
      vendor: e.vendor ?? '',
      categoryId: e.categoryId ?? '',
      customerId: e.customerId ?? '',
      projectId: e.projectId ?? '',
      amount: expenseAmount(e.amountMinor - (e.taxInclusive ? 0 : e.taxAmountMinor), e.currency),
      currency: e.currency || defaultCurrency,
      taxName: e.taxName ?? 'VAT',
      taxRatePct: ((e.taxRateBps ?? 0) / 100).toString(),
      taxInclusive: Boolean(e.taxInclusive),
      expenseDate: e.expenseDate,
      postingAccountId: e.postingAccountId ?? '',
      bankAccountId: e.bankAccountId ?? '',
      paymentMode: e.paymentMode || 'bank_transfer',
      dueOn: e.dueOn ?? '',
      reference: e.reference ?? '',
      status: e.status ?? 'submitted',
      isBillable: e.isBillable,
      reimbursable: Boolean(e.reimbursable),
      markupPct: ((e.markupBps ?? 0) / 100).toString(),
      recurringFrequency: e.recurringFrequency ?? '',
      notes: e.notes ?? '',
      customFields: e.customFields ?? {},
    });
    setShowForm(true);
  }

  function exportCsv() {
    const header = [
      'Date',
      'Title',
      'Vendor',
      'Category',
      'Customer',
      'Status',
      'Payment Mode',
      'Currency',
      'Total',
      'Tax',
      'Billable',
      'Reimbursable',
      'Reference',
    ];
    const rows = filtered.map(e => [
      e.expenseDate,
      e.title,
      e.vendor ?? '',
      e.categoryId ? (catMap.get(e.categoryId) ?? '') : '',
      e.customerId ? (custMap.get(e.customerId) ?? '') : '',
      e.status ?? 'submitted',
      e.paymentMode,
      e.currency,
      expenseAmount(e.amountMinor, e.currency),
      ((e.taxAmountMinor ?? 0) / 100).toFixed(2),
      e.isBillable ? 'Yes' : 'No',
      e.reimbursable ? 'Yes' : 'No',
      e.reference ?? '',
    ]);
    const csv = [header, ...rows].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `expenses-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleFormSubmit(ev: FormEvent) {
    ev.preventDefault();
    if (!saveMut.isPending && (!review || (confirmed && corrected?.balanced && !duplicate)))
      saveMut.mutate((ev.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'approve');
  }

  const details = detailId && (
    <ExpenseDetails id={detailId} data={data} categoryNames={catMap} customerNames={custMap} projectNames={projMap} close={() => setDetailId(null)} />
  );
  if (inbox)
    return (
      <>
        <ExpenseApprovals data={data} close={() => setInbox(false)} view={setDetailId} />
        {details}
      </>
    );
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Expense Management</h1>
          <p className="lead">
            Track vendor expenses with reclaimable tax, receipt attachments, approval workflows, staff reimbursements, and 1-click client re-billing.
          </p>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={exportCsv} disabled={filtered.length === 0}>
            <Download size={13} /> Export CSV
          </button>
          {(canApprove || can('workspace:manage')) && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setInbox(true)}>
              Approval inbox
            </button>
          )}
          {canWrite && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowCatAdd(v => !v)}>
              <Plus size={13} /> Category
            </button>
          )}
          {canWrite && can('expenses:read') && !showForm && <ReadDocumentButton loaded={loadDocument} />}
          {canWrite && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                setReview(undefined);
                setApproval(undefined);
                setEditingId(null);
                setPendingReceiptFile(null);
                setForm(makeEmptyForm(defaultCurrency));
                setShowForm(true);
              }}
            >
              <Plus size={14} /> Record Expense
            </button>
          )}
        </div>
      </div>

      {sourceExpenseId && (
        <div className="row" style={{ gap: 10 }}>
          <strong>Expense from report</strong>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSourceExpenseId(undefined)}>
            Show all expenses
          </button>
        </div>
      )}

      {currencies.length > 1 && (
        <label className="row" style={{ gap: 8 }}>
          Summary currency
          <select className="input" style={{ width: 100 }} value={summaryCurrency} onChange={e => selectCurrency(e.target.value)}>
            {currencies.map(c => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
      )}
      {/* KPI Strip */}
      <div className="kpi-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, marginBottom: 14 }}>
        <div className="panel" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 600 }}>
            Total Recorded Spend
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{formatMoney(kpis.totalMinor, summaryCurrency)}</div>
          <div className="faint" style={{ fontSize: 11.5 }}>
            {kpis.entries} entries · {summaryCurrency}
          </div>
        </div>
        <div className="panel" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 600 }}>
            Billable Unbilled
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4, color: 'var(--accent)' }}>{formatMoney(kpis.unbilledMinor, summaryCurrency)}</div>
          <div className="faint" style={{ fontSize: 11.5 }}>
            Ready to invoice
          </div>
        </div>
        <div className="panel" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 600 }}>
            Pending Approval
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4, color: 'var(--amber)' }}>{formatMoney(kpis.pendingMinor, summaryCurrency)}</div>
          <div className="faint" style={{ fontSize: 11.5 }}>
            {kpis.pendingCount} awaiting review
          </div>
        </div>
        <div className="panel" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 600 }}>
            Reimbursable Due
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{formatMoney(kpis.reimbursableMinor, summaryCurrency)}</div>
          <div className="faint" style={{ fontSize: 11.5 }}>
            Staff out-of-pocket
          </div>
        </div>
        <div className="panel" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 600 }}>
            Reclaimable Tax
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4, color: 'var(--green)' }}>{formatMoney(kpis.taxMinor, summaryCurrency)}</div>
          <div className="faint" style={{ fontSize: 11.5 }}>
            Input VAT / GST
          </div>
        </div>
      </div>

      {showCatAdd && (
        <div className="panel" style={{ padding: 12, marginBottom: 12 }}>
          <div className="row" style={{ gap: 8 }}>
            <input
              className="input grow"
              placeholder="New expense category (e.g. Cloud Hosting, Travel, Software Licenses, Subcontractors)"
              value={newCategoryName}
              onChange={e => setNewCategoryName(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!newCategoryName.trim() || addCatMut.isPending}
              onClick={() => addCatMut.mutate(newCategoryName.trim())}
            >
              Add Category
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowCatAdd(false)}>
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {showForm && (
        <form inert={saveMut.isPending} onSubmit={handleFormSubmit} className="panel" style={{ padding: 16, marginBottom: 14 }}>
          <div className="row" style={{ marginBottom: 12 }}>
            <Receipt size={16} />
            <strong>{editingId ? 'Edit Expense' : 'Record New Expense'}</strong>
            <span className="sp" />
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setReview(undefined);
                setApproval(undefined);
                setShowForm(false);
              }}
            >
              <X size={14} /> Close
            </button>
          </div>

          {review && <DocumentFields review={review} update={setReview} />}
          {editingId && form.status === 'approved' && revision && (
            <label className="field">
              <strong>Revision reason</strong>
              <span>Saving reverses the original posting and returns this expense to draft for a new approval.</span>
              <input
                required
                minLength={3}
                maxLength={500}
                className="input"
                value={revision.reason}
                onChange={e => setRevision({ ...revision, reason: e.target.value })}
              />
            </label>
          )}
          {editingId && form.status === 'submitted' && <p>Saving changes returns this expense to draft. Submit it again to restart approval.</p>}
          <div className="grid3" style={{ gap: 10 }}>
            <div className="field">
              <label className="label">Expense Title *</label>
              <input
                className="input"
                required
                placeholder="e.g. AWS Production Hosting — March"
                value={form.title}
                onChange={e => setForm(p => ({ ...p, title: e.target.value }))}
              />
            </div>
            <div className="field">
              <label className="label">Vendor / Merchant</label>
              <input
                className="input"
                required={!!review}
                aria-label="Vendor / Merchant"
                placeholder="e.g. Amazon Web Services, Figma, Emirates"
                value={form.vendor}
                onChange={e => setForm(p => ({ ...p, vendor: e.target.value }))}
              />
            </div>
            <div className="field">
              <label className="label">Category</label>
              <select className="input" value={form.categoryId} onChange={e => setForm(p => ({ ...p, categoryId: e.target.value }))}>
                <option value="">Uncategorized</option>
                {categories.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid3" style={{ gap: 10, marginTop: 10 }}>
            <div className="field">
              <label className="label">Amount and currency *</label>
              <div className="row" style={{ gap: 6 }}>
                <input
                  className="input"
                  aria-label="Expense currency"
                  style={{ width: 78 }}
                  required
                  maxLength={3}
                  pattern="[A-Z]{3}"
                  value={form.currency}
                  onChange={e => setForm(p => ({ ...p, currency: e.target.value.toUpperCase() }))}
                />
                <input
                  type="number"
                  aria-label="Expense amount"
                  step={10 ** -getCurrencyDecimals(form.currency)}
                  min={10 ** -getCurrencyDecimals(form.currency)}
                  className="input"
                  required
                  placeholder="0.00"
                  value={form.amount}
                  onChange={e => setForm(p => ({ ...p, amount: e.target.value }))}
                />
              </div>
            </div>
            <div className="field">
              <label className="label">Tax Rate (%) &amp; Name</label>
              <div className="row" style={{ gap: 6 }}>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max={review ? 50 : 100}
                  required={!!review}
                  aria-label="Tax rate"
                  className="input"
                  style={{ width: 90 }}
                  value={form.taxRatePct}
                  onChange={e => setForm(p => ({ ...p, taxRatePct: e.target.value }))}
                />
                <input className="input grow" placeholder="VAT / GST" value={form.taxName} onChange={e => setForm(p => ({ ...p, taxName: e.target.value }))} />
              </div>
            </div>
            <div className="field">
              <label className="label">Expense Date *</label>
              <DatePicker required value={form.expenseDate} onChange={v => setForm(p => ({ ...p, expenseDate: v }))} />
            </div>
          </div>

          <div
            className="row"
            style={{ gap: 16, flexWrap: 'wrap', marginTop: 8, padding: '8px 12px', background: 'var(--surface-2)', borderRadius: 8, fontSize: 12.5 }}
          >
            <label className="row" style={{ gap: 6 }}>
              <input type="checkbox" disabled={!!review} checked={form.taxInclusive} onChange={e => setForm(p => ({ ...p, taxInclusive: e.target.checked }))} />
              Amount includes tax
            </label>
            <span className="muted">
              Net: <strong>{formatMoney(formPreview.netMinor, form.currency)}</strong>
            </span>
            <span className="muted">
              Tax: <strong>{formatMoney(formPreview.taxAmountMinor, form.currency)}</strong>
            </span>
            <span>
              Total: <strong>{formatMoney(formPreview.totalMinor, form.currency)}</strong>
            </span>
            {form.isBillable && Number(form.markupPct) > 0 && (
              <span style={{ color: 'var(--accent)' }}>
                Client Billable (+{form.markupPct}%): <strong>{formatMoney(formPreview.billableTotalMinor, form.currency)}</strong>
              </span>
            )}
          </div>

          <div className="grid3" style={{ gap: 10, marginTop: 10 }}>
            <div className="field">
              <label className="label">Payment Method</label>
              <select
                aria-label="Payment Method"
                className="input"
                value={form.paymentMode}
                onChange={e => setForm(p => ({ ...p, paymentMode: e.target.value }))}
              >
                {[...EXPENSE_PAYMENT_MODES, 'accounts_payable'].map(m => (
                  <option key={m} value={m}>
                    {PAYMENT_LABELS[m] ?? m}
                  </option>
                ))}
              </select>
            </div>
            {!review && (
              <PostingAccount kind="expense" value={form.postingAccountId} onChange={postingAccountId => setForm(p => ({ ...p, postingAccountId }))} />
            )}
            {form.paymentMode === 'bank_transfer' && <BankField value={form.bankAccountId} onChange={id => setForm(p => ({ ...p, bankAccountId: id }))} />}
            {form.paymentMode === 'accounts_payable' && (
              <label className="field">
                <span className="label">Supplier payment due</span>
                <DatePicker
                  aria-label="Supplier payment due"
                  value={form.dueOn}
                  min={form.expenseDate}
                  required
                  presets="due"
                  onChange={dueOn => setForm(previous => ({ ...previous, dueOn }))}
                />
              </label>
            )}
            <div className="field">
              <label className="label">Receipt / Invoice Ref #</label>
              <input
                className="input"
                placeholder="e.g. REC-2026-081"
                value={form.reference}
                onChange={e => setForm(p => ({ ...p, reference: e.target.value }))}
              />
              {form.paymentMode === 'accounts_payable' &&
                !!form.reference.trim() &&
                expenses.some(
                  b =>
                    b.id !== editingId &&
                    b.status !== 'rejected' &&
                    b.paymentMode === 'accounts_payable' &&
                    supplierKey(b.vendor) === supplierKey(form.vendor) &&
                    supplierKey(b.reference) === supplierKey(form.reference),
                ) && <p role="alert">Possible duplicate supplier invoice. Check existing vendor bills before saving.</p>}
            </div>
            <div className="field">
              <label className="label">Save as</label>
              <select
                className="input"
                disabled={Boolean(editingId || review)}
                value={form.status}
                onChange={e => setForm(p => ({ ...p, status: e.target.value as ExpenseStatus }))}
              >
                {EXPENSE_STATUSES.filter(st => st === 'draft' || st === 'submitted' || st === form.status).map(st => (
                  <option key={st} value={st}>
                    {st === 'submitted' ? 'Submit for review' : STATUS_META[st].label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {!review && (
            <div className="grid3" style={{ gap: 10, marginTop: 10 }}>
              <div className="field">
                <label className="label">Customer (for client billing)</label>
                <CustomerSelect
                  customers={customers}
                  value={form.customerId}
                  onChange={val => setForm(p => ({ ...p, customerId: val }))}
                  allowClear
                  clearLabel="Internal / Workspace Expense"
                  placeholder="Internal / Workspace Expense"
                />
              </div>
              <div className="field">
                <label className="label">Project</label>
                <SearchableSelect
                  options={data.projects
                    .slice()
                    .sort((a, b) => {
                      const aMatch = form.customerId && a.customerId === form.customerId ? 0 : 1;
                      const bMatch = form.customerId && b.customerId === form.customerId ? 0 : 1;
                      return aMatch - bMatch || a.name.localeCompare(b.name);
                    })
                    .map(p => ({
                      value: p.id,
                      label: p.name,
                      subtitle: p.key,
                      badge: form.customerId && p.customerId === form.customerId ? 'Client project' : undefined,
                    }))}
                  value={form.projectId}
                  onChange={val => setForm(p => ({ ...p, projectId: val }))}
                  allowClear
                  clearLabel="No linked project"
                  placeholder="Search project…"
                  defaultSort="default"
                />
              </div>
              <div className="field">
                <label className="label">Recurring Schedule</label>
                <select className="input" value={form.recurringFrequency} onChange={e => setForm(p => ({ ...p, recurringFrequency: e.target.value }))}>
                  <option value="">One-time expense</option>
                  {EXPENSE_RECURRING_FREQUENCIES.map(freq => (
                    <option key={freq} value={freq}>
                      {freq.charAt(0).toUpperCase() + freq.slice(1)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          <div className="row" style={{ gap: 16, flexWrap: 'wrap', marginTop: 10 }}>
            {!review && (
              <label className="row" style={{ gap: 6, fontSize: 13 }}>
                <input type="checkbox" checked={form.isBillable} onChange={e => setForm(p => ({ ...p, isBillable: e.target.checked }))} />
                Billable to Customer
              </label>
            )}
            {form.isBillable && (
              <div className="row" style={{ gap: 6 }}>
                <span className="faint" style={{ fontSize: 12 }}>
                  Markup %:
                </span>
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  max="500"
                  className="input"
                  style={{ width: 84 }}
                  value={form.markupPct}
                  onChange={e => setForm(p => ({ ...p, markupPct: e.target.value }))}
                />
              </div>
            )}
            <label className="row" style={{ gap: 6, fontSize: 13 }}>
              <input type="checkbox" checked={form.reimbursable} onChange={e => setForm(p => ({ ...p, reimbursable: e.target.checked }))} />
              Staff Reimbursable
            </label>
            <label className="row" style={{ gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
              <Upload size={13} />
              <span>{pendingReceiptFile ? `Receipt: ${pendingReceiptFile.name}` : 'Attach Receipt (PDF/PNG/JPG)'}</span>
              <input type="file" accept="image/*,.pdf" style={{ display: 'none' }} onChange={e => setPendingReceiptFile(e.target.files?.[0] ?? null)} />
            </label>
          </div>

          <div className="field" style={{ marginTop: 10 }}>
            <label className="label">Accounting Notes &amp; Justification</label>
            <textarea
              className="input"
              rows={2}
              placeholder="Business purpose, cost center, or approval justification…"
              value={form.notes}
              onChange={e => setForm(p => ({ ...p, notes: e.target.value }))}
            />
          </div>

          <CustomFieldsInputs entityType="expense" values={form.customFields} onChange={cf => setForm(p => ({ ...p, customFields: cf }))} />

          {review && (
            <div className="col" style={{ gap: 8, marginTop: 12 }}>
              {duplicate && <strong role="alert">{t('Possible duplicate. Check existing expenses and vendor bills.')}</strong>}
              {!corrected?.balanced && <strong role="alert">{t('Reconcile the net lines, tax amount, rate and gross total.')}</strong>}
              <label>
                <input
                  type="checkbox"
                  disabled={duplicate || !corrected?.balanced}
                  checked={confirmed}
                  onChange={e => setApproval(e.target.checked ? { form, review, file: pendingReceiptFile } : undefined)}
                />{' '}
                {t('I checked the original, corrected uncertain fields and verified every line.')}
              </label>
            </div>
          )}
          <div className="row" style={{ marginTop: 14 }}>
            <span className="sp" />
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={saveMut.isPending || (!!review && (!confirmed || duplicate || !corrected?.balanced))}
            >
              {saveMut.isPending
                ? 'Saving…'
                : review
                  ? t('Confirm and save draft')
                  : editingId
                    ? 'Save changes'
                    : form.status === 'draft'
                      ? 'Save draft'
                      : 'Submit for review'}
            </button>
            {canPost &&
              !editingId &&
              !review &&
              form.status === 'submitted' &&
              approvalPolicy &&
              (permitsImmediate(form.currency, formPreview.totalMinor) ? (
                <button type="submit" value="approve" disabled={saveMut.isPending} className="btn btn-primary btn-sm">
                  Submit and approve
                </button>
              ) : (
                <span className="hint">This amount requires a separate reviewer.</span>
              ))}
          </div>
        </form>
      )}

      {/* Filter Bar */}
      <div className="panel" style={{ padding: 12, marginBottom: 12 }}>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <input
            className="input grow"
            style={{ minWidth: 200 }}
            placeholder="Search title, vendor, customer, or reference…"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          <select className="input" style={{ width: 155 }} value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
            <option value="">All Statuses</option>
            {EXPENSE_STATUSES.map(st => (
              <option key={st} value={st}>
                {STATUS_META[st].label}
              </option>
            ))}
          </select>
          <select className="input" style={{ width: 170 }} value={categoryFilter} onChange={e => setCategoryFilter(e.target.value)}>
            <option value="">All Categories</option>
            {categories.map(c => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
            <input type="checkbox" checked={billableOnly} onChange={e => setBillableOnly(e.target.checked)} />
            Billable only
          </label>
        </div>
      </div>

      {/* Hidden row receipt uploader */}
      <input
        ref={rowFileInputRef}
        type="file"
        accept="image/*,.pdf"
        style={{ display: 'none' }}
        onChange={async e => {
          const f = e.target.files?.[0];
          const targetId = uploadTargetId;
          e.target.value = '';
          if (!f || !targetId) return;
          try {
            await uploadReceiptFile(targetId, f);
            void qc.invalidateQueries({ queryKey: queryKeys.crm.expenses });
            toast(
              expenses.some(exp => exp.id === targetId && exp.approval && exp.status === 'submitted')
                ? 'Receipt uploaded. Submit the draft again for approval.'
                : 'Receipt uploaded',
            );
          } catch (err) {
            toast(err instanceof Error ? err.message : 'Upload failed');
          }
        }}
      />

      {filtered.length === 0 ? (
        <EmptyState
          icon={<Receipt size={24} />}
          title="No expenses recorded"
          text="Record vendor bills, staff expenses, and client-billable outlays with full tax, receipt, and approval tracking."
        />
      ) : (
        <div className="panel" style={{ overflowX: 'auto' }}>
          <table className="perm-t" style={{ minWidth: 920 }}>
            <thead>
              <tr>
                <th>Date</th>
                <th>Expense &amp; Vendor</th>
                <th>Category / Link</th>
                <th>Status</th>
                <th style={{ textAlign: 'right' }}>Total &amp; Tax</th>
                <th>Receipt</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(exp => {
                const st = exp.status ?? 'submitted';
                const stMeta = STATUS_META[st] ?? STATUS_META.submitted;
                return (
                  <tr key={exp.id}>
                    <td style={{ whiteSpace: 'nowrap', fontSize: 12.5 }}>{exp.expenseDate}</td>
                    <td>
                      <div className="col" style={{ gap: 2 }}>
                        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                          <strong>{exp.title}</strong>
                          {!!exp.purchase?.variances.length && st === 'submitted' && <span className="badge amber">Variance review</span>}
                          {exp.recurringFrequency && (
                            <span className="badge blue" title={`Recurring ${exp.recurringFrequency}`}>
                              <Repeat size={10} /> {exp.recurringFrequency}
                            </span>
                          )}
                          {exp.isBillable && (
                            <span className={`badge ${exp.billedInvoiceId ? 'green' : 'blue'}`}>
                              {exp.billedInvoiceId ? 'Billed' : `Billable${exp.markupBps ? ` +${exp.markupBps / 100}%` : ''}`}
                            </span>
                          )}
                          {exp.reimbursable && <span className="badge amber">Reimbursable</span>}
                        </div>
                        <span className="faint" style={{ fontSize: 11.5 }}>
                          {[exp.vendor, PAYMENT_LABELS[exp.paymentMode] ?? exp.paymentMode, exp.reference && `Ref: ${exp.reference}`]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                        {exp.rejectionReason && <span style={{ fontSize: 11.5, color: 'var(--red)' }}>Rejected: {exp.rejectionReason}</span>}
                        <CustomFieldsDisplay entityType="expense" values={exp.customFields} />
                      </div>
                    </td>
                    <td>
                      <div className="col" style={{ gap: 2, fontSize: 12 }}>
                        <span>{exp.categoryId ? (catMap.get(exp.categoryId) ?? 'Category') : 'Uncategorized'}</span>
                        {exp.customerId && <span className="faint">{custMap.get(exp.customerId) ?? 'Customer'}</span>}
                        {exp.projectId && <span className="faint">{projMap.get(exp.projectId) ?? 'Project'}</span>}
                      </div>
                    </td>
                    <td>
                      <span className={`badge ${stMeta.cls}`}>{stMeta.label}</span>
                      {exp.approval && st === 'submitted' && (
                        <div className="faint">
                          Step {exp.approval.approvedBy.length + 1} of {exp.approval.band.steps.length} · v{exp.approval.version}
                        </div>
                      )}
                    </td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div style={{ fontWeight: 700 }}>{formatMoney(exp.amountMinor, exp.currency)}</div>
                      {(exp.taxAmountMinor ?? 0) > 0 && (
                        <div className="faint" style={{ fontSize: 11 }}>
                          incl. {formatMoney(exp.taxAmountMinor ?? 0, exp.currency)} {exp.taxName || 'Tax'}
                        </div>
                      )}
                    </td>
                    <td>
                      {exp.receiptFileName || exp.receiptUrl ? (
                        <a
                          href={`/api/v1/expenses/${exp.id}/receipt`}
                          target="_blank"
                          rel="noreferrer"
                          className="btn btn-ghost btn-sm"
                          title={exp.receiptFileName || 'Download receipt'}
                        >
                          <Paperclip size={13} /> Receipt
                        </a>
                      ) : canWrite && !(exp.approval && (st === 'approved' || st === 'reimbursed')) ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => {
                            setUploadTargetId(exp.id);
                            rowFileInputRef.current?.click();
                          }}
                        >
                          <Upload size={12} /> Attach
                        </button>
                      ) : (
                        <span className="faint">—</span>
                      )}
                    </td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {Boolean(exp.decisions?.length) && (
                        <details style={{ textAlign: 'left' }}>
                          <summary>Approval history</summary>
                          <ul>
                            {exp.decisions?.map((decision, index) => (
                              <li key={index}>
                                {decision.action === 'step'
                                  ? 'Step approved'
                                  : decision.action === 'delegated'
                                    ? 'Delegated to ' + (data.members.find(m => m.id === decision.delegateId)?.name ?? 'former member')
                                    : decision.action === 'reset'
                                      ? 'Returned to draft'
                                      : STATUS_META[decision.to].label}
                                {decision.policyVersion ? ' · v' + decision.policyVersion : ''}
                                {decision.step ? ' · Step ' + decision.step : ''} · {data.members.find(m => m.id === decision.actorId)?.name ?? 'Former member'}{' '}
                                · {new Date(decision.at).toLocaleString()}
                                {decision.reason ? ` · ${decision.reason}` : ''}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                      <div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                        <ViewExpenseButton onClick={() => setDetailId(exp.id)} />
                        {permitsImmediate(exp.currency, exp.amountMinor) &&
                          !exp.purchase &&
                          (st === 'draft' || st === 'rejected' || (st === 'submitted' && !exp.approval && exp.userId === session?.user.id)) && (
                            <button
                              className="btn btn-primary btn-sm"
                              disabled={statusMut.isPending}
                              onClick={() => statusMut.mutate({ id: exp.id, status: 'submitted', approveNow: true })}
                            >
                              {st === 'submitted' ? 'Approve now' : 'Submit and approve'}
                            </button>
                          )}
                        {canWrite && (st === 'draft' || (!exp.purchase && st === 'rejected')) && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => statusMut.mutate({ id: exp.id, status: 'submitted' })}
                            title="Submit for approval"
                          >
                            <Send size={12} /> Submit
                          </button>
                        )}
                        {canApprove &&
                          !exp.purchase?.variances.length &&
                          !exp.approval &&
                          st === 'submitted' &&
                          session?.user.id !== exp.userId &&
                          session?.user.id !==
                            exp.decisions
                              ?.slice()
                              .reverse()
                              .find(d => d.to === 'submitted')?.actorId && (
                            <>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                style={{ color: 'var(--green)' }}
                                onClick={() => statusMut.mutate({ id: exp.id, status: 'approved' })}
                                title="Approve expense"
                              >
                                <CheckCircle2 size={12} /> Approve
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                style={{ color: 'var(--red)' }}
                                onClick={() => {
                                  const reason = window.prompt('Rejection reason')?.trim();
                                  if (!reason) return;
                                  statusMut.mutate({ id: exp.id, status: 'rejected', rejectionReason: reason });
                                }}
                                title="Reject expense"
                              >
                                <XCircle size={12} />
                              </button>
                            </>
                          )}
                        {canReimburse && st === 'approved' && exp.reimbursable && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => statusMut.mutate({ id: exp.id, status: 'reimbursed' })}
                            title="Mark reimbursed to staff"
                          >
                            <FileCheck2 size={12} /> Reimburse
                          </button>
                        )}
                        {canReimburse &&
                          exp.paymentMode === 'accounts_payable' &&
                          st === 'approved' &&
                          (exp.vendorPayments ?? []).reduce((sum, payment) => sum + payment.amountMinor, 0) < exp.amountMinor && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => {
                                vendorPaymentMutation.reset();
                                const today = todayIsoLocal();
                                setVendorPayment({
                                  expense: exp,
                                  requestId: crypto.randomUUID(),
                                  postingDate: exp.expenseDate > today ? exp.expenseDate : today,
                                });
                              }}
                            >
                              Record vendor payment
                            </button>
                          )}
                        {canInvoice && exp.isBillable && exp.customerId && !exp.billedInvoiceId && (st === 'approved' || st === 'reimbursed') && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={convertMut.isPending}
                            onClick={() => convertMut.mutate(exp.id)}
                            title="Convert to draft customer invoice"
                          >
                            <FileSpreadsheet size={12} /> Invoice
                          </button>
                        )}
                        {canWrite &&
                          !exp.purchase &&
                          (st !== 'approved' || (canPost && !exp.historicalImport && !exp.billedInvoiceId && !exp.vendorPayments?.length)) &&
                          st !== 'reimbursed' && (
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => openEdit(exp)} title="Edit expense">
                              <Edit3 size={13} /> {st === 'approved' ? 'Revise' : ''}
                            </button>
                          )}
                        {canDelete &&
                          !exp.decisions?.some(d => d.revision) &&
                          !exp.purchase &&
                          st !== 'approved' &&
                          st !== 'reimbursed' &&
                          !exp.billedInvoiceId && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              style={{ color: 'var(--red)' }}
                              onClick={() => deleteMut.mutate(exp.id)}
                              title="Delete expense"
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {details}
      {vendorPayment && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setVendorPayment(null)} />
          <form
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label="Record vendor payment"
            onSubmit={event => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              const rate = parseFxRate(String(form.get('settlementRate') ?? ''));
              if (vendorPayment.expense.currency !== defaultCurrency && !rate) {
                toast('Enter a positive rate with up to six decimal places.');
                return;
              }
              vendorPaymentMutation.mutate({
                ...(rate ? { settlementRateMicros: rate } : {}),
                expenseId: vendorPayment.expense.id,
                requestId: vendorPayment.requestId,
                postingDate: vendorPayment.postingDate,
                amountMinor: Number(form.get('amount')),
                bankAccountId: form.get('method') === 'bank_transfer' ? String(form.get('bankAccountId') ?? '') || null : null,
                method: String(form.get('method')),
                reference: String(form.get('reference')),
              });
            }}
          >
            <div className="modal-h">
              <h2>Record vendor payment</h2>
            </div>
            <div className="modal-b col">
              <p>
                {vendorPayment.expense.vendor} · {vendorPayment.expense.title}
              </p>
              <label className="field">
                <span className="label">Amount ({vendorPayment.expense.currency} minor units)</span>
                <input name="amount" className="input" type="number" min="1" step="1" required />
              </label>
              {vendorPayment.expense.currency !== defaultCurrency && (
                <label className="field">
                  <span className="label">
                    Settlement rate ({defaultCurrency} per {vendorPayment.expense.currency})
                  </span>
                  <input name="settlementRate" className="input" inputMode="decimal" required placeholder="Up to 6 decimal places" />
                  {vendorPayment.expense.bookedExchangeRateMicros && (
                    <small>Bill booked at {formatFxRate(vendorPayment.expense.bookedExchangeRateMicros)}</small>
                  )}
                </label>
              )}
              <label className="field">
                <span className="label">Posting date</span>
                <DatePicker
                  aria-label="Posting date"
                  min={vendorPayment.expense.expenseDate}
                  required
                  value={vendorPayment.postingDate}
                  onChange={postingDate => setVendorPayment({ ...vendorPayment, postingDate })}
                />
              </label>
              {vendorPayment.method !== 'cash' && <BankField />}
              <label className="field">
                <span className="label">Payment method</span>
                <select
                  name="method"
                  className="input"
                  value={vendorPayment.method ?? 'bank_transfer'}
                  onChange={e => setVendorPayment({ ...vendorPayment, method: e.target.value })}
                >
                  <option value="bank_transfer">Bank transfer</option>
                  <option value="cash">Cash</option>
                </select>
              </label>
              <label className="field">
                <span className="label">Reference</span>
                <input name="reference" className="input" required maxLength={120} />
              </label>
              {vendorPaymentMutation.isError && <p role="alert">{vendorPaymentMutation.error.message}</p>}
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setVendorPayment(null)}>
                Cancel
              </button>
              <button className="btn btn-primary" disabled={vendorPaymentMutation.isPending}>
                Record payment
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
