import { ArrowRight, CheckCircle2, Copy, Download, ExternalLink, Eye, FileSpreadsheet, Pencil, Plus, Printer, Send, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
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
import { DocumentPreviewModal } from '../../components/DocumentPreviewModal.js';
import { PaginationBar } from '../../components/PaginationBar.js';
import { SearchableSelect } from '../../components/SearchableSelect.js';
import { EmptyState, useToast } from '../../components/ui.js';
import { useCustomers } from '../crm/useCrm.js';
import { LineItemsEditor, createBlankLineItem, fromLineItemDtos, toLineItemInputs, type EditableLineItem } from './LineItemsEditor.js';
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
  const [searchText, setSearchText] = useState('');
  const [sortOption, setSortOption] = useState('issueDate:desc');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewEst, setPreviewEst] = useState<EstimateDto | null>(null);
  const [editingEstimate, setEditingEstimate] = useState<EstimateDto | null>(null);
  const [showNew, setShowNew] = useState(false);

  const [sortBy, sortDir] = sortOption.split(':') as [string, 'asc' | 'desc'];
  const estimatesQuery = useEstimates({
    ...(statusFilter ? { status: statusFilter } : {}),
    ...(searchText.trim() ? { search: searchText.trim() } : {}),
    sortBy,
    sortDir,
    page,
    pageSize: 25,
  });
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

  const estimates = estimatesQuery.data?.estimates ?? [];
  const customers = customersQuery.data?.customers ?? [];
  const taxes = taxesQuery.data?.taxes ?? [];
  const catalog = catalogQuery.data?.items ?? [];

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

  const totalValueMinor = estimates.reduce((acc, e) => acc + e.totalMinor, 0);
  const acceptedCount = estimates.filter(e => e.status === 'accepted' || e.status === 'invoiced').length;

  return (
    <div className="page wide">
      <div className="ph">
        <div>
          <h1>Estimates</h1>
          <p>
            {estimates.length} estimates · {acceptedCount} accepted/invoiced · Total value:{' '}
            <strong>{formatMoney(totalValueMinor, data.workspace.defaultCurrency)}</strong>
          </p>
        </div>
        <div className="acts">
          <button type="button" className="btn btn-primary" onClick={openNewModal}>
            <Plus size={14} /> New Estimate
          </button>
        </div>
      </div>

      <div className="row" style={{ gap: 6, marginBottom: 14, flexWrap: 'wrap', alignItems: 'center' }}>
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
        <span className="sp" />
        <input
          className="input"
          style={{ width: 190, height: 30, fontSize: 12.5 }}
          placeholder="Search estimate # or client…"
          value={searchText}
          onChange={e => {
            setSearchText(e.target.value);
            setPage(1);
          }}
        />
        <select
          className="input"
          aria-label="Sort estimates"
          style={{ width: 'auto', height: 30, fontSize: 12.5 }}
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
                {detailQuery.data.estimate.status === 'draft' && (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => mut.sendEstimate.mutate(detailQuery.data!.estimate.id)}>
                    <Send size={13} /> Mark Sent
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
                  <input type="date" className="input" value={issueDate} onChange={e => setIssueDate(e.target.value)} required />
                </div>
                <div className="field">
                  <label className="label">Expiry Date</label>
                  <input type="date" className="input" value={expiryDate} onChange={e => setExpiryDate(e.target.value)} required />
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
    </div>
  );
}
