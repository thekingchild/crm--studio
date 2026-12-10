import { ArrowRight, CheckCircle2, Clock, Copy, Download, ExternalLink, Eye, FileSpreadsheet, Pencil, Plus, Printer, Send, X } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import {
  CURRENCY_META,
  PDF_TEMPLATES,
  formatMoney,
  fromMinorUnits,
  toMinorUnits,
  type DiscountTiming,
  type DiscountType,
  type EstimateDto,
  type PdfTemplateKey,
  type WorkspaceBootstrapPayload,
} from '@crm-studio/shared';
import { CustomerSelect } from '../../components/CustomerSelect.js';
import { DatePicker } from '../../components/DatePicker.js';
import { DocumentPreviewModal } from '../../components/DocumentPreviewModal.js';
import { PaginationBar } from '../../components/PaginationBar.js';
import { SearchableSelect } from '../../components/SearchableSelect.js';
import { EmptyState, useToast } from '../../components/ui.js';
import { useCustomers } from '../crm/useCrm.js';
import { LineItemsEditor, createBlankLineItem, fromLineItemDtos, toLineItemInputs, type EditableLineItem } from './LineItemsEditor.js';
import { SendDocumentModal } from './SendDocumentModal.js';
import { useBillingMutations, useCatalogItems, useEstimateDetail, useEstimates, useTaxRates } from './useBilling.js';

function statusBadgeClass(status: string): string {
  if (status === 'accepted' || status === 'invoiced') return 'green';
  if (status === 'declined' || status === 'expired') return 'red';
  if (status === 'sent' || status === 'viewed') return 'amber';
  return '';
}

export function EstimatesPage({ data, onOpenInvoices }: { data: WorkspaceBootstrapPayload; onOpenInvoices?: () => void }) {
  const { toast } = useToast();
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [customerFilter, setCustomerFilter] = useState<string>('');
  const [fromDateFilter, setFromDateFilter] = useState<string>('');
  const [toDateFilter, setToDateFilter] = useState<string>('');
  const [searchText, setSearchText] = useState('');
  const [sortOption, setSortOption] = useState('issueDate:desc');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewEst, setPreviewEst] = useState<EstimateDto | null>(null);
  const [sendModalEst, setSendModalEst] = useState<EstimateDto | null>(null);
  const [editingEstimate, setEditingEstimate] = useState<EstimateDto | null>(null);
  const [showNew, setShowNew] = useState(false);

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
  const customersQuery = useCustomers();
  const taxesQuery = useTaxRates();
  const catalogQuery = useCatalogItems();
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

  const rawEstimates = estimatesQuery.data?.estimates ?? [];
  const estimates = useMemo(
    () =>
      rawEstimates.filter(e => {
        if (fromDateFilter && e.issueDate < fromDateFilter) return false;
        if (toDateFilter && e.issueDate > toDateFilter) return false;
        return true;
      }),
    [rawEstimates, fromDateFilter, toDateFilter],
  );
  const customers = customersQuery.data?.customers ?? [];
  const taxes = taxesQuery.data?.taxes ?? [];
  const catalog = catalogQuery.data?.items ?? [];

  const summaryList = allEstimatesSummaryQuery.data?.estimates ?? rawEstimates;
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
    return { openCount: open.length, openValueMinor, acceptanceRate, acceptedCount: acceptedOrInvoiced.length, expiringSoonCount: expiringSoon.length, invoicedCount };
  }, [summaryList]);

  function openNewModal() {
    const defTaxes = taxes.filter(t => t.isDefault).map(t => t.id);
    setEditingEstimate(null);
    setCustomerId(customers[0]?.id ?? '');
    setProjectId('');
    setItems([createBlankLineItem(defTaxes)]);
    setDiscountType('none');
    setDiscountInput('0');
    setDiscountTiming('before_tax');
    setAdjustmentMajor('0');
    setNotes('');
    setShowNew(true);
  }

  function openEditModal(est: EstimateDto) {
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
    setNotes(est.notes ?? '');
    setSelectedId(null);
    setShowNew(true);
  }

  function submitEstimate(e: FormEvent) {
    e.preventDefault();
    const parsedItems = toLineItemInputs(items, currency);
    if (!customerId || parsedItems.length === 0) {
      toast('Select a customer and add at least one line item');
      return;
    }
    const discountValue =
      discountType === 'percent'
        ? Math.round((Number(discountInput) || 0) * 100)
        : discountType === 'fixed'
          ? toMinorUnits(Number(discountInput) || 0, currency)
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

  function copyPublicUrl(est: EstimateDto) {
    const url = `${window.location.origin}/p/estimate/${est.publicToken}`;
    void navigator.clipboard.writeText(url);
    toast('Public estimate link copied to clipboard');
  }

  return (
    <div className="page wide">
      <div className="ph">
        <div>
          <h1>Estimates</h1>
          <p>Create branded quotes with optional add-ons, public acceptance e-signatures, and 1-click invoice conversion.</p>
        </div>
        <div className="acts">
          <button type="button" className="btn btn-primary" onClick={openNewModal}>
            <Plus size={14} /> New Estimate
          </button>
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10, marginBottom: 14 }}>
        <div className="panel" style={{ padding: '12px 14px' }}>
          <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Open Quote Pipeline</div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{formatMoney(kpiStats.openValueMinor, data.workspace.defaultCurrency)}</div>
          <div className="muted" style={{ fontSize: 11.5 }}>{kpiStats.openCount} open estimate(s)</div>
        </div>
        <div className="panel" style={{ padding: '12px 14px' }}>
          <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Acceptance Rate</div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4, color: 'var(--green)' }}>{kpiStats.acceptanceRate}%</div>
          <div className="muted" style={{ fontSize: 11.5 }}>{kpiStats.acceptedCount} accepted / invoiced</div>
        </div>
        <div className="panel" style={{ padding: '12px 14px' }}>
          <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Expiring Within 7 Days</div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4, color: kpiStats.expiringSoonCount > 0 ? 'var(--amber, #d97706)' : 'var(--text-1)' }}>
            {kpiStats.expiringSoonCount}
          </div>
          <div className="muted" style={{ fontSize: 11.5, display: 'flex', alignItems: 'center', gap: 4 }}>
            <Clock size={11} /> Needs follow-up
          </div>
        </div>
        <div className="panel" style={{ padding: '12px 14px' }}>
          <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Converted to Invoices</div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{kpiStats.invoicedCount}</div>
          <div className="muted" style={{ fontSize: 11.5 }}>Closed won quotes</div>
        </div>
      </div>

      {/* Filter & Sort Bar */}
      <div className="panel" style={{ padding: 12, marginBottom: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {(['', 'draft', 'sent', 'viewed', 'accepted', 'invoiced', 'declined', 'expired'] as const).map(st => (
            <button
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
            placeholder="Search estimate # or client…"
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
          <DatePicker
            value={fromDateFilter}
            onChange={setFromDateFilter}
            placeholder="Issued from…"
            presets="range"
            style={{ width: 150, height: 32, fontSize: 12.5 }}
          />
          <DatePicker
            value={toDateFilter}
            onChange={setToDateFilter}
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

      <div className="panel">
        {estimates.length === 0 ? (
          <EmptyState
            icon={<FileSpreadsheet size={20} />}
            title="No estimates yet"
            text="Create branded estimates with optional add-ons, public acceptance URLs, e-signatures, and 1-click conversion to invoices."
            action={
              <button type="button" className="btn btn-primary btn-sm" onClick={openNewModal}>
                <Plus size={13} /> Create first estimate
              </button>
            }
          />
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="perm-t" style={{ minWidth: 780 }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', paddingLeft: 14 }}>Estimate #</th>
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
                    <td style={{ textAlign: 'left', paddingLeft: 14 }}>
                      <strong style={{ fontFamily: 'var(--font-mono)' }}>{est.estimateNumber}</strong>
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
                        {est.status !== 'invoiced' && (
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => openEditModal(est)}>
                            <Pencil size={12} /> Edit
                          </button>
                        )}
                        {est.status !== 'invoiced' && est.status !== 'declined' && (
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSendModalEst(est)}>
                            <Send size={12} /> Send
                          </button>
                        )}
                        <button type="button" className="ibtn ibtn-xs" title="Copy public link" onClick={() => copyPublicUrl(est)}>
                          <Copy size={13} />
                        </button>
                        <a href={`/p/estimate/${est.publicToken}`} target="_blank" rel="noreferrer" className="ibtn ibtn-xs" title="Open public page">
                          <ExternalLink size={13} />
                        </a>
                        {est.status !== 'invoiced' && est.status !== 'declined' && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() =>
                              mut.convertEstimate.mutate(
                                { id: est.id, body: { createProject: est.autoCreateProject } },
                                { onSuccess: () => onOpenInvoices?.() },
                              )
                            }
                          >
                            <ArrowRight size={12} /> Convert to Invoice
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {estimatesQuery.data?.meta && <PaginationBar meta={estimatesQuery.data.meta} onPageChange={setPage} />}
          </div>
        )}
      </div>

      {/* Estimate Detail Modal */}
      {selectedId && detailQuery.data && (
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
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setPreviewEst(detailQuery.data!.estimate)}
                >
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
                {detailQuery.data.estimate.status !== 'invoiced' && (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => openEditModal(detailQuery.data!.estimate)}>
                    <Pencil size={13} /> Edit
                  </button>
                )}
                {detailQuery.data.estimate.status !== 'invoiced' && detailQuery.data.estimate.status !== 'declined' && (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSendModalEst(detailQuery.data!.estimate)}>
                    <Send size={13} /> Send Estimate
                  </button>
                )}
                {detailQuery.data.estimate.status !== 'invoiced' && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() =>
                      mut.convertEstimate.mutate(
                        { id: detailQuery.data!.estimate.id, body: { createProject: true } },
                        {
                          onSuccess: () => {
                            setSelectedId(null);
                            onOpenInvoices?.();
                          },
                        },
                      )
                    }
                  >
                    <ArrowRight size={13} /> Convert to Invoice + Project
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
                {detailQuery.data.estimate.items.map(it => (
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
                ))}
                <div className="row" style={{ padding: '10px 12px', borderTop: '1px solid var(--divider)' }}>
                  <strong>Total</strong>
                  <span className="sp" />
                  <strong>{formatMoney(detailQuery.data.estimate.totalMinor, detailQuery.data.estimate.currency)}</strong>
                </div>
              </section>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Estimate Modal */}
      {showNew && (
        <div className="modal-wrap">
          <div
            className="scrim"
            onClick={() => {
              setShowNew(false);
              setEditingEstimate(null);
            }}
          />
          <form onSubmit={submitEstimate} className="modal fx-modal" style={{ maxWidth: 820 }}>
            <div className="modal-h">
              <h2>{editingEstimate ? `Edit Estimate ${editingEstimate.estimateNumber}` : 'New Estimate'}</h2>
              <button
                type="button"
                className="ibtn ibtn-sm"
                onClick={() => {
                  setShowNew(false);
                  setEditingEstimate(null);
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
                    onChange={setCustomerId}
                    disabled={Boolean(editingEstimate)}
                  />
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
