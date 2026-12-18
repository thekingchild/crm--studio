import { DocumentActivity } from '../billing/DocumentActivity.js';
import { ArrowRight, CheckCircle2, Clock, Copy, Download, ExternalLink, Eye, FileSpreadsheet, Layers, Pencil, Plus, Printer, Send, X } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  CURRENCY_META,
  PDF_TEMPLATES,
  computeDocumentTotals,
  computeEstimateDepositMinor,
  formatMoney,
  fromMinorUnits,
  toMinorUnits,
  type DiscountTiming,
  type DiscountType,
  type EstimateDepositType,
  type EstimateDto,
  type PdfTemplateKey,
  type WorkspaceBootstrapPayload,
} from '@crm-studio/shared';
import { CustomerSelect } from '../../components/CustomerSelect.js';
import { DatePicker, formatDisplayDate } from '../../components/DatePicker.js';
import { DocumentPreviewModal } from '../../components/DocumentPreviewModal.js';
import { PaginationBar } from '../../components/PaginationBar.js';
import { SearchableSelect } from '../../components/SearchableSelect.js';
import { GuidedEmpty, QueryState, accessReason } from '../../components/InteractionState.js';
import { useAuth } from '../auth/AuthContext.js';
import { useToast } from '../../components/ui.js';
import { buildCsv } from '../../lib/csv.js';
import { useCustomers } from '../crm/useCrm.js';
import { BillingDocumentLivePreview } from './BillingDocumentLivePreview.js';
import { LineItemsEditor, createBlankLineItem, fromLineItemDtos, toLineItemInputs, type EditableLineItem } from './LineItemsEditor.js';
import { SendDocumentModal } from './SendDocumentModal.js';
import { useBillingMutations, useBillingNumbering, useCatalogItems, useEstimateDetail, useEstimates, useTaxRates } from './useBilling.js';

function statusBadgeClass(status: string): string {
  if (status === 'accepted' || status === 'invoiced') return 'green';
  if (status === 'declined' || status === 'expired') return 'red';
  if (status === 'sent' || status === 'viewed') return 'amber';
  return '';
}

interface EstimatesProps {
  data: WorkspaceBootstrapPayload;
  onOpenInvoices?: () => void;
  initialEstimateId?: string;
}

export function EstimatesPage(props: EstimatesProps) {
  const { can } = useAuth();
  if (!can('estimates:read')) {
    return (
      <div className="page">
        <h1>Estimates</h1>
        <p role="alert">Ask a workspace administrator for access to estimates.</p>
      </div>
    );
  }
  return <EstimatesList {...props} />;
}

function EstimatesList({ data, onOpenInvoices, initialEstimateId }: EstimatesProps) {
  const { can } = useAuth();
  const canWrite = can('estimates:write');
  const canReadCustomers = can('customers:read');
  const search = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const editor = useRef<HTMLFormElement>(null);
  const { toast } = useToast();
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [customerFilter, setCustomerFilter] = useState<string>('');
  const [fromDateFilter, setFromDateFilter] = useState<string>('');
  const [toDateFilter, setToDateFilter] = useState<string>('');
  const [searchText, setSearchText] = useState('');
  const [sortOption, setSortOption] = useState('issueDate:desc');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(initialEstimateId ?? null);
  const [previewEst, setPreviewEst] = useState<EstimateDto | null>(null);
  const [sendModalEst, setSendModalEst] = useState<EstimateDto | null>(null);
  const [editingEstimate, setEditingEstimate] = useState<EstimateDto | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [showLivePreview, setShowLivePreview] = useState(true);
  const [selectedEstIds, setSelectedEstIds] = useState<string[]>([]);
  const [convertModalEst, setConvertModalEst] = useState<EstimateDto | null>(null);
  const [convertMode, setConvertMode] = useState<'full' | 'deposit' | 'split'>('full');
  const [convertCreateProject, setConvertCreateProject] = useState(true);

  const [sortBy, sortDir] = sortOption.split(':') as [string, 'asc' | 'desc'];
  const estimatesQuery = useEstimates({
    ...(statusFilter ? { status: statusFilter } : {}),
    ...(customerFilter ? { customerId: customerFilter } : {}),
    ...(searchText.trim() ? { search: searchText.trim() } : {}),
    sortBy,
    sortDir,
    page,
    pageSize: 25,
  });
  const allEstimatesSummaryQuery = useEstimates({ pageSize: 200 });
  const detailQuery = useEstimateDetail(selectedId);
  const customersQuery = useCustomers({ enabled: canReadCustomers });
  const taxesQuery = useTaxRates();
  const catalogQuery = useCatalogItems();
  const numberingQuery = useBillingNumbering();
  const mut = useBillingMutations();

  // New Estimate form state
  const [customerId, setCustomerId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [currency, setCurrency] = useState(data.workspace.defaultCurrency || 'NGN');
  const [issueDate, setIssueDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [expiryDate, setExpiryDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 30);
    return d.toISOString().slice(0, 10);
  });
  const [templateKey, setTemplateKey] = useState<PdfTemplateKey>('studio_minimal');
  const [autoConvert, setAutoConvert] = useState(true);
  const [autoProject, setAutoProject] = useState(false);
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState<EditableLineItem[]>(() => [createBlankLineItem()]);
  const [discountType, setDiscountType] = useState<DiscountType>('none');
  const [discountInput, setDiscountInput] = useState('0');
  const [discountTiming, setDiscountTiming] = useState<DiscountTiming>('before_tax');
  const [adjustmentMajor, setAdjustmentMajor] = useState('0');
  const [depositType, setDepositType] = useState<EstimateDepositType>('none');
  const [depositInput, setDepositInput] = useState('0');

  const loaded = estimatesQuery.isSuccess && Array.isArray(estimatesQuery.data?.estimates);
  const rawEstimates = loaded ? estimatesQuery.data.estimates : [];
  const estimates = useMemo(
    () =>
      rawEstimates.filter(e => {
        if (fromDateFilter && e.issueDate < fromDateFilter) return false;
        if (toDateFilter && e.issueDate > toDateFilter) return false;
        return true;
      }),
    [rawEstimates, fromDateFilter, toDateFilter],
  );
  const customersLoaded = canReadCustomers && customersQuery.isSuccess && Array.isArray(customersQuery.data?.customers);
  const customers = customersLoaded ? customersQuery.data.customers : [];
  const canCreate = canWrite && customers.length > 0;
  const filtered = Boolean(searchText.trim() || statusFilter || customerFilter || fromDateFilter || toDateFilter || page > 1);
  const taxes = taxesQuery.data?.taxes ?? [];
  const catalog = catalogQuery.data?.items ?? [];
  const branding = numberingQuery.data?.branding ?? null;

  const editorTotals = useMemo(() => {
    const taxMap = new Map(taxes.map(t => [t.id, t]));
    const parsed = toLineItemInputs(items, currency);
    const dv =
      discountType === 'percent'
        ? Math.round((Number(discountInput) || 0) * 100)
        : discountType === 'fixed'
          ? toMinorUnits(Number(discountInput) || 0, currency)
          : 0;
    return computeDocumentTotals({
      items: parsed.map(it => ({
        itemType: it.itemType ?? 'item',
        quantity: it.quantity,
        unitPriceMinor: it.unitPriceMinor,
        discountBps: it.discountBps,
        isSelected: it.isSelected,
        taxes: (it.taxRateIds ?? [])
          .map(id => taxMap.get(id))
          .filter((t): t is (typeof taxes)[number] => Boolean(t))
          .map(t => ({
            id: t.id,
            name: t.name,
            rateBps: t.rateBps,
            isCompound: t.taxType === 'compound',
            isWithholding: t.taxType === 'withholding',
          })),
      })),
      discountType,
      discountValue: dv,
      discountTiming,
      adjustmentMinor: toMinorUnits(Number(adjustmentMajor) || 0, currency),
    });
  }, [items, taxes, currency, discountType, discountInput, discountTiming, adjustmentMajor]);

  const previewDepositMinor = useMemo(() => {
    const val =
      depositType === 'percent'
        ? Math.round((Number(depositInput) || 0) * 100)
        : depositType === 'fixed'
          ? toMinorUnits(Number(depositInput) || 0, currency)
          : 0;
    return computeEstimateDepositMinor(editorTotals.totalMinor, depositType, val);
  }, [editorTotals.totalMinor, depositType, depositInput, currency]);

  const summary = allEstimatesSummaryQuery.data?.estimates;
  const summaryList = Array.isArray(summary) ? summary : [];
  const kpiStats = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    const in7d = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const open = summaryList.filter(e => e.status === 'draft' || e.status === 'sent' || e.status === 'viewed');
    const openValueMinor = open.reduce((s, e) => s + e.totalMinor, 0);
    const acceptedOrInvoiced = summaryList.filter(e => e.status === 'accepted' || e.status === 'invoiced');
    const decided = summaryList.filter(e => ['accepted', 'invoiced', 'declined', 'expired'].includes(e.status));
    const acceptanceRate = decided.length > 0 ? Math.round((acceptedOrInvoiced.length / decided.length) * 100) : 0;
    const expiringSoon = open.filter(e => e.expiryDate >= today && e.expiryDate <= in7d);
    const invoicedCount = summaryList.filter(e => e.status === 'invoiced').length;
    return {
      openCount: open.length,
      openValueMinor,
      acceptanceRate,
      acceptedCount: acceptedOrInvoiced.length,
      expiringSoonCount: expiringSoon.length,
      invoicedCount,
    };
  }, [summaryList]);

  function clearFilters() {
    setSearchText('');
    setStatusFilter('');
    setCustomerFilter('');
    setFromDateFilter('');
    setToDateFilter('');
    setPage(1);
    search.current?.focus();
  }

  useLayoutEffect(() => {
    if (showNew) editor.current?.focus();
    else if (opener.current) {
      if (!selectedId) (opener.current.isConnected ? opener.current : search.current)?.focus();
      opener.current = null;
    }
  }, [showNew, selectedId]);

  function openNewModal() {
    opener.current = document.activeElement as HTMLElement;
    const defTaxes = taxes.filter(t => t.isDefault).map(t => t.id);
    setEditingEstimate(null);
    setCustomerId(customers[0]?.id ?? '');
    setProjectId('');
    setItems([createBlankLineItem(defTaxes)]);
    setDiscountType('none');
    setDiscountInput('0');
    setDiscountTiming('before_tax');
    setAdjustmentMajor('0');
    setDepositType('none');
    setDepositInput('0');
    setNotes('');
    setShowNew(true);
  }

  function openEditModal(est: EstimateDto) {
    opener.current = document.activeElement as HTMLElement;
    setEditingEstimate(est);
    setCustomerId(est.customerId);
    setProjectId(est.projectId ?? '');
    setCurrency(est.currency);
    setIssueDate(est.issueDate);
    setExpiryDate(est.expiryDate);
    setTemplateKey(est.templateKey);
    setAutoConvert(est.autoConvertToInvoice);
    setAutoProject(est.autoCreateProject);
    setItems(fromLineItemDtos(est.items, est.currency));
    setDiscountType(est.discountType);
    setDiscountInput(
      est.discountType === 'percent'
        ? String(est.discountValue / 100)
        : est.discountType === 'fixed'
          ? String(fromMinorUnits(est.discountValue, est.currency))
          : '0',
    );
    setDiscountTiming(est.discountTiming);
    setAdjustmentMajor(String(fromMinorUnits(est.adjustmentMinor, est.currency)));
    setDepositType(est.depositType ?? 'none');
    setDepositInput(
      est.depositType === 'percent'
        ? String((est.depositValue ?? 0) / 100)
        : est.depositType === 'fixed'
          ? String(fromMinorUnits(est.depositValue ?? 0, est.currency))
          : '0',
    );
    setNotes(est.notes ?? '');
    setSelectedId(null);
    setShowNew(true);
  }

  function submitEstimate(e: FormEvent) {
    e.preventDefault();
    const parsedItems = toLineItemInputs(items, currency);
    if (!customerId || !parsedItems.some(i => i.itemType !== 'section')) {
      toast('Select a customer and add at least one priced line item');
      return;
    }
    const discountValue =
      discountType === 'percent'
        ? Math.round((Number(discountInput) || 0) * 100)
        : discountType === 'fixed'
          ? toMinorUnits(Number(discountInput) || 0, currency)
          : 0;
    const depositValue =
      depositType === 'percent'
        ? Math.min(10_000, Math.max(0, Math.round((Number(depositInput) || 0) * 100)))
        : depositType === 'fixed'
          ? toMinorUnits(Math.max(0, Number(depositInput) || 0), currency)
          : 0;

    if (editingEstimate) {
      mut.updateEstimate.mutate(
        {
          id: editingEstimate.id,
          body: {
            projectId: projectId || null,
            issueDate,
            expiryDate,
            currency,
            templateKey,
            discountType,
            discountValue,
            discountTiming,
            adjustmentMinor: toMinorUnits(Number(adjustmentMajor) || 0, currency),
            depositType,
            depositValue,
            autoConvertToInvoice: autoConvert,
            autoCreateProject: autoProject,
            notes,
            items: parsedItems,
          },
        },
        {
          onSuccess: res => {
            setShowNew(false);
            setEditingEstimate(null);
            setSelectedId(res.estimate.id);
          },
        },
      );
      return;
    }

    mut.createEstimate.mutate(
      {
        customerId,
        projectId: projectId || null,
        issueDate,
        expiryDate,
        currency,
        templateKey,
        discountType,
        discountValue,
        discountTiming,
        adjustmentMinor: toMinorUnits(Number(adjustmentMajor) || 0, currency),
        depositType,
        depositValue,
        autoConvertToInvoice: autoConvert,
        autoCreateProject: autoProject,
        notes,
        items: parsedItems,
      },
      {
        onSuccess: res => {
          setShowNew(false);
          setSelectedId(res.estimate.id);
        },
      },
    );
  }

  function exportSelectedCsv() {
    const chosen = estimates.filter(e => selectedEstIds.includes(e.id));
    if (chosen.length === 0) return;
    const rows = [
      ['Estimate #', 'Customer', 'Status', 'Issue Date', 'Expiry Date', 'Currency', 'Total', 'Deposit'],
      ...chosen.map(e => [
        e.estimateNumber,
        e.customerName || '',
        e.status,
        e.issueDate,
        e.expiryDate,
        e.currency,
        String(fromMinorUnits(e.totalMinor, e.currency)),
        String(fromMinorUnits(e.depositMinor ?? 0, e.currency)),
      ]),
    ];
    const csv = buildCsv(rows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `estimates-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function copyPublicUrl(est: EstimateDto) {
    const url = `${window.location.origin}/p/estimate/${est.publicToken}`;
    void navigator.clipboard.writeText(url);
    toast('Public estimate link copied to clipboard');
  }

  const denied = accessReason(estimatesQuery.error) ?? accessReason(allEstimatesSummaryQuery.error);
  const deniedMessage = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (denied && document.activeElement === document.body) deniedMessage.current?.focus();
  }, [denied]);
  if (denied)
    return (
      <div className="page">
        <h1>Estimates</h1>
        <p ref={deniedMessage} tabIndex={-1} role="alert">
          Access to estimates is restricted. {denied}
        </p>
      </div>
    );

  function firstEstimate() {
    const icon = <FileSpreadsheet size={20} />;
    if (filtered)
      return (
        <GuidedEmpty
          icon={icon}
          title="No matching estimates on this page"
          text={
            estimatesQuery.data?.meta?.totalPages && estimatesQuery.data.meta.totalPages > 1
              ? 'Try another page or clear the filters to see all estimates.'
              : 'Clear the filters to see all estimates.'
          }
          action={{ label: 'Clear filters', onClick: clearFilters }}
        />
      );
    if (!canWrite) return <GuidedEmpty icon={icon} title="No estimates yet" text="You can view estimates here when your team creates them." />;
    if (!canReadCustomers)
      return <GuidedEmpty icon={icon} title="No estimates yet" text="Ask a workspace administrator for customer access to create an estimate." />;
    if (!customersLoaded) return <GuidedEmpty icon={icon} title="No estimates yet" text="The customer list must load before you can create an estimate." />;
    if (!customers.length)
      return (
        <GuidedEmpty
          icon={icon}
          title="No estimates yet"
          text={
            can('customers:write')
              ? 'Add a customer before creating your first estimate.'
              : 'Ask a team member to add a customer before you create an estimate.'
          }
          action={can('customers:write') ? { label: 'Go to Customers', href: '/customers' } : undefined}
        />
      );
    return (
      <GuidedEmpty
        icon={icon}
        title="No estimates yet"
        text="Choose a customer and add line items to prepare your first quote."
        action={{ label: 'Create first estimate', onClick: openNewModal }}
      />
    );
  }

  return (
    <div className="page wide">
      {selectedId && detailQuery.isError && <p role="alert">This estimate is unavailable. Check your access or refresh the list.</p>}
      <div className="ph">
        <div>
          <h1>Estimates</h1>
          <p>Prepare quotes, track approvals and convert accepted estimates to invoices.</p>
        </div>
        {loaded && canCreate && (
          <div className="acts">
            <button type="button" className="btn btn-primary" onClick={openNewModal}>
              <Plus size={14} /> New Estimate
            </button>
          </div>
        )}
      </div>

      <QueryState label="estimate summary" query={allEstimatesSummaryQuery} valid={Array.isArray(summary)}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10, marginBottom: 14 }}>
          <div className="panel" style={{ padding: '12px 14px' }}>
            <div className="muted" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Open Quote Pipeline
            </div>
            <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{formatMoney(kpiStats.openValueMinor, data.workspace.defaultCurrency)}</div>
            <div className="muted" style={{ fontSize: 11.5 }}>
              {kpiStats.openCount} open estimate(s)
            </div>
          </div>
          <div className="panel" style={{ padding: '12px 14px' }}>
            <div className="muted" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Acceptance Rate
            </div>
            <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4, color: 'var(--green)' }}>{kpiStats.acceptanceRate}%</div>
            <div className="muted" style={{ fontSize: 11.5 }}>
              {kpiStats.acceptedCount} accepted / invoiced
            </div>
          </div>
          <div className="panel" style={{ padding: '12px 14px' }}>
            <div className="muted" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Expiring Within 7 Days
            </div>
            <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4, color: kpiStats.expiringSoonCount > 0 ? 'var(--amber, #d97706)' : 'var(--text-1)' }}>
              {kpiStats.expiringSoonCount}
            </div>
            <div className="muted" style={{ fontSize: 11.5, display: 'flex', alignItems: 'center', gap: 4 }}>
              <Clock size={11} /> Needs follow-up
            </div>
          </div>
          <div className="panel" style={{ padding: '12px 14px' }}>
            <div className="muted" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Converted to Invoices
            </div>
            <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{kpiStats.invoicedCount}</div>
            <div className="muted" style={{ fontSize: 11.5 }}>
              Closed won quotes
            </div>
          </div>
        </div>
      </QueryState>

      {/* Filter & Sort Bar */}
      <div className="panel" style={{ padding: 12, marginBottom: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {(['', 'draft', 'sent', 'viewed', 'accepted', 'invoiced', 'declined', 'expired'] as const).map(st => (
            <button
              aria-pressed={statusFilter === st}
              key={st || 'all'}
              type="button"
              className={`btn btn-sm ${statusFilter === st ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => {
                setStatusFilter(st);
                setPage(1);
              }}
            >
              {st ? st.charAt(0).toUpperCase() + st.slice(1) : 'All'}
            </button>
          ))}
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            className="input"
            style={{ width: 200, height: 32, fontSize: 12.5 }}
            ref={search}
            aria-label="Search estimates"
            placeholder="Estimate #, client or email…"
            value={searchText}
            onChange={e => {
              setSearchText(e.target.value);
              setPage(1);
            }}
          />
          {canReadCustomers && (
            <QueryState label="customers" query={customersQuery} valid={customersLoaded}>
              <div style={{ width: 220, maxWidth: '100%' }}>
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
                  aria-label="Filter by customer"
                />
              </div>
            </QueryState>
          )}
          <DatePicker
            value={fromDateFilter}
            aria-label={fromDateFilter ? `Issued from ${formatDisplayDate(fromDateFilter)}` : 'Issued from'}
            onChange={date => {
              setFromDateFilter(date);
              setPage(1);
            }}
            placeholder="Issued from…"
            presets="range"
            style={{ width: 150, height: 32, fontSize: 12.5 }}
          />
          <DatePicker
            value={toDateFilter}
            aria-label={toDateFilter ? `Issued to ${formatDisplayDate(toDateFilter)}` : 'Issued to'}
            onChange={date => {
              setToDateFilter(date);
              setPage(1);
            }}
            placeholder="Issued to…"
            presets="range"
            style={{ width: 150, height: 32, fontSize: 12.5 }}
          />
          <span className="sp" />
          <select
            className="input"
            aria-label="Sort estimates"
            style={{ width: 'auto', height: 32, fontSize: 12.5 }}
            value={sortOption}
            onChange={e => {
              setSortOption(e.target.value);
              setPage(1);
            }}
          >
            <option value="issueDate:desc">Issued: Newest</option>
            <option value="issueDate:asc">Issued: Oldest</option>
            <option value="expiryDate:asc">Valid Until: Soonest</option>
            <option value="totalMinor:desc">Total: High → Low</option>
            <option value="totalMinor:asc">Total: Low → High</option>
          </select>
        </div>
      </div>

      {/* Bulk Action Bar */}
      {loaded && selectedEstIds.length > 0 && (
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
          <strong style={{ fontSize: 13 }}>{selectedEstIds.length} selected</strong>
          {canWrite && (
            <>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={mut.bulkEstimateAction.isPending}
                onClick={() => mut.bulkEstimateAction.mutate({ ids: selectedEstIds, action: 'send' }, { onSuccess: () => setSelectedEstIds([]) })}
              >
                <Send size={12} /> Send Selected
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={mut.bulkEstimateAction.isPending}
                onClick={() => mut.bulkEstimateAction.mutate({ ids: selectedEstIds, action: 'duplicate' }, { onSuccess: () => setSelectedEstIds([]) })}
              >
                <Copy size={12} /> Duplicate Selected
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={mut.bulkEstimateAction.isPending}
                onClick={() => mut.bulkEstimateAction.mutate({ ids: selectedEstIds, action: 'mark_expired' }, { onSuccess: () => setSelectedEstIds([]) })}
              >
                <Clock size={12} /> Mark Expired
              </button>
            </>
          )}
          <button type="button" className="btn btn-secondary btn-sm" onClick={exportSelectedCsv}>
            <Download size={12} /> Export CSV
          </button>
          <span className="sp" />
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelectedEstIds([])}>
            Clear Selection
          </button>
        </div>
      )}

      <div className="panel">
        <QueryState label="estimates" query={estimatesQuery} valid={loaded}>
          {estimates.length === 0 ? (
            firstEstimate()
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table className="perm-t" style={{ minWidth: 840 }}>
                <thead>
                  <tr>
                    <th style={{ width: 34, paddingLeft: 12 }}>
                      <input
                        type="checkbox"
                        aria-label="Select all estimates"
                        checked={estimates.length > 0 && estimates.every(e => selectedEstIds.includes(e.id))}
                        onChange={e => setSelectedEstIds(e.target.checked ? estimates.map(x => x.id) : [])}
                      />
                    </th>
                    <th style={{ textAlign: 'left' }}>Estimate #</th>
                    <th style={{ textAlign: 'left' }}>Customer</th>
                    <th style={{ textAlign: 'left' }}>Status</th>
                    <th style={{ textAlign: 'left' }}>Valid Until</th>
                    <th style={{ textAlign: 'right' }}>Total</th>
                    <th style={{ textAlign: 'right', paddingRight: 14 }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {estimates.map(est => (
                    <tr key={est.id} style={{ cursor: 'pointer' }} onClick={() => setSelectedId(est.id)}>
                      <td style={{ paddingLeft: 12 }} onClick={e => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`Select ${est.estimateNumber}`}
                          checked={selectedEstIds.includes(est.id)}
                          onChange={e => setSelectedEstIds(prev => (e.target.checked ? [...prev, est.id] : prev.filter(id => id !== est.id)))}
                        />
                      </td>
                      <td style={{ textAlign: 'left' }}>
                        <strong style={{ fontFamily: 'var(--font-mono)' }}>{est.estimateNumber}</strong>
                        {(est.depositMinor ?? 0) > 0 && (
                          <div className="faint" style={{ fontSize: 11 }}>
                            Deposit: {formatMoney(est.depositMinor, est.currency)}
                          </div>
                        )}
                      </td>
                      <td style={{ textAlign: 'left' }}>{est.customerName || 'Customer'}</td>
                      <td style={{ textAlign: 'left' }}>
                        <span className={`badge ${statusBadgeClass(est.status)}`}>{est.status}</span>
                      </td>
                      <td style={{ textAlign: 'left' }} className="muted">
                        {est.expiryDate}
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: 600 }}>{formatMoney(est.totalMinor, est.currency)}</td>
                      <td style={{ textAlign: 'right', paddingRight: 14 }} onClick={e => e.stopPropagation()}>
                        <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelectedId(est.id)}>
                            <Eye size={12} /> View
                          </button>
                          <button type="button" className="ibtn ibtn-xs" title="Preview / Print PDF" onClick={() => setPreviewEst(est)}>
                            <Printer size={13} />
                          </button>
                          {canWrite && (
                            <button type="button" className="ibtn ibtn-xs" title="Duplicate estimate" onClick={() => mut.duplicateEstimate.mutate(est.id)}>
                              <Copy size={13} />
                            </button>
                          )}
                          {canWrite && !est.acceptedAt && est.status !== 'invoiced' && (
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => openEditModal(est)}>
                              <Pencil size={12} /> Edit
                            </button>
                          )}
                          {canWrite && est.status !== 'invoiced' && est.status !== 'declined' && (
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSendModalEst(est)}>
                              <Send size={12} /> Send
                            </button>
                          )}
                          <button type="button" className="ibtn ibtn-xs" title="Copy public link" onClick={() => copyPublicUrl(est)}>
                            <ExternalLink size={13} />
                          </button>
                          {can('invoices:write') && est.status !== 'invoiced' && est.status !== 'declined' && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => {
                                setConvertModalEst(est);
                                setConvertMode((est.depositMinor ?? 0) > 0 ? 'split' : 'full');
                                setConvertCreateProject(est.autoCreateProject);
                              }}
                            >
                              <ArrowRight size={12} /> Convert
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {estimatesQuery.data?.meta && <PaginationBar meta={estimatesQuery.data.meta} onPageChange={setPage} />}
        </QueryState>
      </div>

      {/* Estimate Detail Modal */}
      {selectedId && detailQuery.isSuccess && detailQuery.isFetchedAfterMount && detailQuery.data && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setSelectedId(null)} />
          <div className="modal fx-modal" style={{ maxWidth: 740 }}>
            <div className="modal-h">
              <div className="row" style={{ gap: 10 }}>
                <h2 style={{ fontFamily: 'var(--font-mono)' }}>{detailQuery.data.estimate.estimateNumber}</h2>
                <span className={`badge ${statusBadgeClass(detailQuery.data.estimate.status)}`}>{detailQuery.data.estimate.status}</span>
              </div>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setSelectedId(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 14, maxHeight: '72vh', overflowY: 'auto' }}>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => copyPublicUrl(detailQuery.data!.estimate)}>
                  <Copy size={13} /> Copy Public Link
                </button>
                <a href={`/p/estimate/${detailQuery.data.estimate.publicToken}`} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
                  <ExternalLink size={13} /> Public Page
                </a>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setPreviewEst(detailQuery.data!.estimate)}>
                  <Printer size={13} /> Preview &amp; PDF
                </button>
                <a
                  href={`/api/v1/billing/documents/estimate/${detailQuery.data.estimate.id}/pdf`}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-secondary btn-sm"
                >
                  <Download size={13} /> Download PDF
                </a>
                <span className="sp" />
                {can('estimates:delete') && !detailQuery.data.estimate.acceptedAt && detailQuery.data.estimate.status !== 'invoiced' && (
                  <button
                    className="btn btn-secondary btn-sm"
                    type="button"
                    disabled={mut.deleteEstimate.isPending}
                    onClick={() => {
                      const est = detailQuery.data!.estimate;
                      if (window.confirm('Delete ' + est.estimateNumber + ' and its comments? The shared link will stop working.'))
                        mut.deleteEstimate.mutate(est.id, { onSuccess: () => setSelectedId(null) });
                    }}
                  >
                    Delete estimate
                  </button>
                )}
                {canWrite && !detailQuery.data.estimate.acceptedAt && detailQuery.data.estimate.status !== 'invoiced' && (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => openEditModal(detailQuery.data!.estimate)}>
                    <Pencil size={13} /> Edit
                  </button>
                )}
                {canWrite && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() =>
                      mut.duplicateEstimate.mutate(detailQuery.data!.estimate.id, {
                        onSuccess: res => setSelectedId(res.estimate.id),
                      })
                    }
                  >
                    <Copy size={13} /> Duplicate
                  </button>
                )}
                {canWrite && detailQuery.data.estimate.status !== 'invoiced' && detailQuery.data.estimate.status !== 'declined' && (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSendModalEst(detailQuery.data!.estimate)}>
                    <Send size={13} /> Send Estimate
                  </button>
                )}
                {can('invoices:write') && detailQuery.data.estimate.status !== 'invoiced' && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      const est = detailQuery.data!.estimate;
                      setConvertModalEst(est);
                      setConvertMode((est.depositMinor ?? 0) > 0 ? 'split' : 'full');
                      setConvertCreateProject(true);
                    }}
                  >
                    <ArrowRight size={13} /> Convert to Invoice
                  </button>
                )}
              </div>

              <div className="grid2" style={{ fontSize: 13 }}>
                <div>
                  <span className="muted">Customer:</span> <strong>{detailQuery.data.estimate.customerName}</strong>
                </div>
                <div>
                  <span className="muted">Valid Until:</span> <strong>{detailQuery.data.estimate.expiryDate}</strong> · Views:{' '}
                  <strong>{detailQuery.data.estimate.viewCount}</strong>
                </div>
              </div>

              <DocumentActivity kind="estimates" id={detailQuery.data.estimate.id} />
              {detailQuery.data.estimate.acceptedAt && (
                <div className="panel" style={{ padding: 12, background: 'var(--surface-2)', borderLeft: '3px solid var(--green)' }}>
                  <div className="row" style={{ gap: 6 }}>
                    <CheckCircle2 size={15} style={{ color: 'var(--green)' }} />
                    <strong>Accepted by {detailQuery.data.estimate.acceptedByName}</strong>
                    <span className="faint" style={{ fontSize: 12 }}>
                      ({detailQuery.data.estimate.acceptedByEmail}) · IP {detailQuery.data.estimate.acceptedIp || 'N/A'}
                    </span>
                  </div>
                  <div style={{ marginTop: 4, fontStyle: 'italic' }}>{detailQuery.data.estimate.acceptedSignature}</div>
                </div>
              )}

              <section className="panel">
                {detailQuery.data.estimate.items.map(it =>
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
                    <div key={it.id} className="mini" style={{ padding: '8px 12px', opacity: it.isSelected ? 1 : 0.5 }}>
                      <div className="col grow">
                        <strong>
                          {it.name} {it.isOptional && <span className="badge">Optional</span>}
                        </strong>
                        {it.description && (
                          <span className="faint" style={{ fontSize: 12 }}>
                            {it.description}
                          </span>
                        )}
                      </div>
                      <span className="muted" style={{ fontSize: 12 }}>
                        {it.quantity} {it.unit} × {formatMoney(it.unitPriceMinor, detailQuery.data!.estimate.currency)}
                      </span>
                      <strong>{formatMoney(it.lineSubtotalMinor, detailQuery.data!.estimate.currency)}</strong>
                    </div>
                  ),
                )}
                <div className="row" style={{ padding: '10px 12px', borderTop: '1px solid var(--divider)' }}>
                  <strong>Total</strong>
                  <span className="sp" />
                  <strong>{formatMoney(detailQuery.data.estimate.totalMinor, detailQuery.data.estimate.currency)}</strong>
                </div>
                {(detailQuery.data.estimate.depositMinor ?? 0) > 0 && (
                  <div className="row" style={{ padding: '8px 12px', background: 'var(--surface-2)', fontSize: 12.5 }}>
                    <span className="muted">Deposit Required on Acceptance</span>
                    <span className="sp" />
                    <strong>{formatMoney(detailQuery.data.estimate.depositMinor, detailQuery.data.estimate.currency)}</strong>
                  </div>
                )}
              </section>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Estimate Modal (Split-Screen Live Preview) */}
      {showNew && (
        <div className="modal-wrap">
          <div
            className="scrim"
            onClick={() => {
              setShowNew(false);
              setEditingEstimate(null);
            }}
          />
          <form
            ref={editor}
            tabIndex={-1}
            role="dialog"
            aria-labelledby="estimate-editor-title"
            onSubmit={submitEstimate}
            className="modal fx-modal"
            style={{ maxWidth: showLivePreview ? 1240 : 860, width: '96vw' }}
          >
            <div className="modal-h">
              <h2 id="estimate-editor-title">{editingEstimate ? `Edit Estimate ${editingEstimate.estimateNumber}` : 'New Estimate'}</h2>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className={`btn btn-sm ${showLivePreview ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setShowLivePreview(v => !v)}>
                  <Layers size={13} /> {showLivePreview ? 'Hide Live Preview' : 'Show Live Preview'}
                </button>
                <button
                  type="button"
                  className="ibtn ibtn-sm"
                  aria-label="Close estimate editor"
                  onClick={() => {
                    setShowNew(false);
                    setEditingEstimate(null);
                  }}
                >
                  <X size={15} />
                </button>
              </div>
            </div>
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
                    <CustomerSelect customers={customers} value={customerId} onChange={setCustomerId} disabled={Boolean(editingEstimate)} />
                  </div>
                  <div className="field">
                    <label className="label">Project (optional)</label>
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
                    <label className="label">Expiry Date</label>
                    <DatePicker value={expiryDate} onChange={setExpiryDate} presets="due" required />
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

                {/* Deposit Settings */}
                <div className="panel" style={{ padding: 10, background: 'var(--surface-2)' }}>
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <strong style={{ fontSize: 12.5 }}>Upfront Deposit Requirement</strong>
                    <select
                      className="input"
                      style={{ width: 140, height: 30, fontSize: 12 }}
                      value={depositType}
                      onChange={e => setDepositType(e.target.value as EstimateDepositType)}
                    >
                      <option value="none">No deposit</option>
                      <option value="percent">Percentage (%)</option>
                      <option value="fixed">Fixed ({currency})</option>
                    </select>
                    {depositType !== 'none' && (
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        className="input"
                        style={{ width: 110, height: 30, fontSize: 12 }}
                        placeholder={depositType === 'percent' ? '%' : currency}
                        value={depositInput}
                        onChange={e => setDepositInput(e.target.value)}
                      />
                    )}
                    <span className="sp" />
                    {previewDepositMinor > 0 && <span className="badge green">Deposit on Accept: {formatMoney(previewDepositMinor, currency)}</span>}
                  </div>
                </div>

                <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
                  <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                    <input type="checkbox" checked={autoConvert} onChange={e => setAutoConvert(e.target.checked)} />
                    Auto-convert to Invoice upon client acceptance
                  </label>
                  <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                    <input type="checkbox" checked={autoProject} onChange={e => setAutoProject(e.target.checked)} />
                    Auto-create Project on conversion
                  </label>
                </div>

                <LineItemsEditor
                  items={items}
                  onChange={setItems}
                  currency={currency}
                  taxes={taxes}
                  catalog={catalog}
                  allowOptional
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
                  <label className="label">Client Notes</label>
                  <textarea className="input" rows={2} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Scope summary or delivery notes…" />
                </div>
              </div>

              {showLivePreview && (
                <div style={{ position: 'sticky', top: 0 }}>
                  <div className="faint" style={{ fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6, fontWeight: 700 }}>
                    Live Client Preview
                  </div>
                  <BillingDocumentLivePreview
                    docKind="ESTIMATE"
                    documentNumber={editingEstimate?.estimateNumber}
                    templateKey={templateKey}
                    branding={branding}
                    workspaceName={data.workspace.name}
                    customer={customers.find(c => c.id === customerId) ?? null}
                    issueDate={issueDate}
                    secondaryDateLabel="Valid Until"
                    secondaryDateValue={expiryDate}
                    currency={currency}
                    items={items}
                    taxes={taxes}
                    discountType={discountType}
                    discountInput={discountInput}
                    discountTiming={discountTiming}
                    adjustmentMajor={adjustmentMajor}
                    depositType={depositType}
                    depositInput={depositInput}
                    notes={notes}
                  />
                </div>
              )}
            </div>
            <div className="modal-f">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setShowNew(false);
                  setEditingEstimate(null);
                }}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={mut.createEstimate.isPending || mut.updateEstimate.isPending}>
                {editingEstimate ? 'Save Changes' : 'Create Estimate'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Convert Estimate Modal (Full / Deposit / Split) */}
      {convertModalEst && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setConvertModalEst(null)} />
          <div className="modal fx-modal" style={{ maxWidth: 480 }}>
            <div className="modal-h">
              <h2>Convert {convertModalEst.estimateNumber} to Invoice</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setConvertModalEst(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 12 }}>
              <div className="col" style={{ gap: 8, fontSize: 13 }}>
                <label
                  className="panel row"
                  style={{ padding: 10, gap: 10, cursor: 'pointer', background: convertMode === 'full' ? 'var(--surface-2)' : undefined }}
                >
                  <input type="radio" name="convMode" checked={convertMode === 'full'} onChange={() => setConvertMode('full')} />
                  <div>
                    <strong>Full Invoice</strong>
                    <div className="faint" style={{ fontSize: 12 }}>
                      Convert all selected items ({formatMoney(convertModalEst.totalMinor, convertModalEst.currency)}) into one invoice
                      {(convertModalEst.depositMinor ?? 0) > 0 ? ' with deposit schedule' : ''}.
                    </div>
                  </div>
                </label>
                {(convertModalEst.depositMinor ?? 0) > 0 && convertModalEst.depositMinor < convertModalEst.totalMinor && (
                  <>
                    <label
                      className="panel row"
                      style={{ padding: 10, gap: 10, cursor: 'pointer', background: convertMode === 'deposit' ? 'var(--surface-2)' : undefined }}
                    >
                      <input type="radio" name="convMode" checked={convertMode === 'deposit'} onChange={() => setConvertMode('deposit')} />
                      <div>
                        <strong>Deposit Invoice Only ({formatMoney(convertModalEst.depositMinor, convertModalEst.currency)})</strong>
                        <div className="faint" style={{ fontSize: 12 }}>
                          Issue a single invoice for the upfront deposit milestone.
                        </div>
                      </div>
                    </label>
                    <label
                      className="panel row"
                      style={{ padding: 10, gap: 10, cursor: 'pointer', background: convertMode === 'split' ? 'var(--surface-2)' : undefined }}
                    >
                      <input type="radio" name="convMode" checked={convertMode === 'split'} onChange={() => setConvertMode('split')} />
                      <div>
                        <strong>Split into 2 Invoices (Deposit + Final Balance)</strong>
                        <div className="faint" style={{ fontSize: 12 }}>
                          Deposit {formatMoney(convertModalEst.depositMinor, convertModalEst.currency)} due immediately + Balance{' '}
                          {formatMoney(convertModalEst.totalMinor - convertModalEst.depositMinor, convertModalEst.currency)}.
                        </div>
                      </div>
                    </label>
                  </>
                )}
              </div>
              <label className="row" style={{ gap: 8, fontSize: 13, cursor: 'pointer' }}>
                <input type="checkbox" checked={convertCreateProject} onChange={e => setConvertCreateProject(e.target.checked)} />
                <span>Also create linked Project if none assigned</span>
              </label>
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setConvertModalEst(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={mut.convertEstimate.isPending}
                onClick={() =>
                  mut.convertEstimate.mutate(
                    {
                      id: convertModalEst.id,
                      body: { mode: convertMode, createProject: convertCreateProject },
                    },
                    {
                      onSuccess: () => {
                        setConvertModalEst(null);
                        setSelectedId(null);
                        onOpenInvoices?.();
                      },
                    },
                  )
                }
              >
                <ArrowRight size={14} /> Confirm Conversion
              </button>
            </div>
          </div>
        </div>
      )}
      {previewEst && (
        <DocumentPreviewModal
          open={Boolean(previewEst)}
          title={`Estimate ${previewEst.estimateNumber}`}
          htmlUrl={`/api/v1/billing/documents/estimate/${previewEst.id}/html`}
          pdfUrl={`/api/v1/billing/documents/estimate/${previewEst.id}/pdf`}
          pdfFilename={`${previewEst.estimateNumber}.pdf`}
          onClose={() => setPreviewEst(null)}
        />
      )}
      {sendModalEst && (
        <SendDocumentModal
          open={Boolean(sendModalEst)}
          docType="estimate"
          docId={sendModalEst.id}
          docNumber={sendModalEst.estimateNumber}
          customerId={sendModalEst.customerId}
          customerName={sendModalEst.customerName || 'Customer'}
          amountFormatted={formatMoney(sendModalEst.totalMinor, sendModalEst.currency)}
          dueOrExpiryDate={sendModalEst.expiryDate}
          publicToken={sendModalEst.publicToken}
          sending={mut.sendEstimate.isPending}
          onPreviewPdf={() => setPreviewEst(sendModalEst)}
          onClose={() => setSendModalEst(null)}
          onSend={options => {
            mut.sendEstimate.mutate(
              { id: sendModalEst.id, options },
              {
                onSuccess: () => setSendModalEst(null),
              },
            );
          }}
        />
      )}
    </div>
  );
}
