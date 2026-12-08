import { CheckCircle2, Download, ExternalLink, MessageSquare, Printer, XCircle } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import {
  computeDocumentTotals,
  formatMoney,
  type BillingDocType,
  type PublicCreditNotePayload,
  type PublicDocumentPayload,
  type PublicEstimatePayload,
  type PublicInvoicePayload,
} from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';

export function PublicDocumentPage({ docType, token }: { docType: BillingDocType; token: string }) {
  const [payload, setPayload] = useState<PublicDocumentPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Estimate acceptance / decline state
  const [selectedOptionalIds, setSelectedOptionalIds] = useState<string[]>([]);
  const [signerName, setSignerName] = useState('');
  const [signerEmail, setSignerEmail] = useState('');
  const [signatureData, setSignatureData] = useState('');
  const [declineReason, setDeclineReason] = useState('');
  const [showDecline, setShowDecline] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionBanner, setActionBanner] = useState<{ kind: 'success' | 'error'; text: string; invoiceToken?: string } | null>(null);

  // Comment state
  const [cName, setCName] = useState('');
  const [cEmail, setCEmail] = useState('');
  const [cBody, setCBody] = useState('');

  const apiSegment = docType === 'credit_note' ? 'credit-note' : docType;

  async function load(track = true) {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<PublicDocumentPayload>(`/api/v1/public/${apiSegment}/${token}${track ? '' : '?track=0'}`);
      setPayload(data);
      if (data.documentType === 'estimate') {
        setSelectedOptionalIds(data.estimate.items.filter(i => i.isOptional && i.isSelected).map(i => i.id));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Document not found');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load(true);
  }, [docType, token]);

  async function handleAcceptEstimate(e: FormEvent) {
    e.preventDefault();
    if (!signerName.trim() || !signerEmail.trim() || !signatureData.trim()) return;
    setActionBusy(true);
    setActionBanner(null);
    try {
      const res = await apiFetch<{
        estimate: PublicEstimatePayload['estimate'];
        convertedInvoice: PublicInvoicePayload['invoice'] | null;
      }>(`/api/v1/public/estimate/${token}/accept`, {
        method: 'POST',
        body: JSON.stringify({
          signerName: signerName.trim(),
          signerEmail: signerEmail.trim(),
          signatureData: signatureData.trim(),
          selectedOptionalItemIds: selectedOptionalIds,
        }),
      });
      setActionBanner({
        kind: 'success',
        text: res.convertedInvoice
          ? `Estimate accepted and automatically converted to Invoice ${res.convertedInvoice.invoiceNumber}!`
          : 'Estimate accepted! Thank you for signing.',
        invoiceToken: res.convertedInvoice?.publicToken,
      });
      await load(false);
    } catch (err) {
      setActionBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Unable to accept estimate' });
    } finally {
      setActionBusy(false);
    }
  }

  async function handleDeclineEstimate(e: FormEvent) {
    e.preventDefault();
    setActionBusy(true);
    try {
      await apiFetch(`/api/v1/public/estimate/${token}/decline`, {
        method: 'POST',
        body: JSON.stringify({ reason: declineReason.trim() }),
      });
      setShowDecline(false);
      setActionBanner({ kind: 'success', text: 'Your response has been recorded.' });
      await load(false);
    } catch (err) {
      setActionBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Unable to decline estimate' });
    } finally {
      setActionBusy(false);
    }
  }

  async function submitComment(e: FormEvent) {
    e.preventDefault();
    if (!cName.trim() || !cBody.trim()) return;
    try {
      await apiFetch(`/api/v1/public/${apiSegment}/${token}/comments`, {
        method: 'POST',
        body: JSON.stringify({ authorName: cName.trim(), authorEmail: cEmail.trim(), body: cBody.trim() }),
      });
      setCBody('');
      await load(false);
    } catch (err) {
      setActionBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Unable to post comment' });
    }
  }

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: 'var(--bg)' }}>
        <span className="muted">Loading document…</span>
      </div>
    );
  }

  if (error || !payload) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: 'var(--bg)', padding: 24 }}>
        <div className="panel" style={{ padding: 28, maxWidth: 420, textAlign: 'center' }}>
          <h2 style={{ marginTop: 0 }}>Document Unavailable</h2>
          <p className="muted">{error || 'This link may have expired or been removed.'}</p>
        </div>
      </div>
    );
  }

  const { workspace, customer, comments, pdfUrl, htmlUrl } = payload;
  const docKind = payload.documentType === 'invoice' ? 'INVOICE' : payload.documentType === 'estimate' ? 'ESTIMATE' : 'CREDIT NOTE';
  const doc = payload.documentType === 'invoice' ? payload.invoice : payload.documentType === 'estimate' ? payload.estimate : payload.creditNote;
  const docNumber =
    payload.documentType === 'invoice'
      ? payload.invoice.invoiceNumber
      : payload.documentType === 'estimate'
        ? payload.estimate.estimateNumber
        : payload.creditNote.creditNoteNumber;

  // Live recalculated totals for estimates if optional add-ons are toggled before acceptance
  const estimateCanAct = payload.documentType === 'estimate' && !['accepted', 'invoiced', 'declined', 'expired'].includes(payload.estimate.status);

  const liveTotals =
    payload.documentType === 'estimate' && estimateCanAct
      ? computeDocumentTotals({
          items: payload.estimate.items.map(it => ({
            quantity: it.quantity,
            unitPriceMinor: it.unitPriceMinor,
            discountBps: it.discountBps,
            taxes: it.taxes,
            isSelected: it.isOptional ? selectedOptionalIds.includes(it.id) : true,
          })),
          discountType: payload.estimate.discountType,
          discountValue: payload.estimate.discountValue,
          discountTiming: payload.estimate.discountTiming,
          adjustmentMinor: payload.estimate.adjustmentMinor,
        })
      : {
          subtotalMinor: doc.subtotalMinor,
          discountMinor: doc.discountMinor,
          taxTotalMinor: doc.taxTotalMinor,
          adjustmentMinor: doc.adjustmentMinor,
          totalMinor: doc.totalMinor,
          taxBreakdown: doc.taxBreakdown,
        };

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg)', padding: '24px 16px 64px' }}>
      <div style={{ maxWidth: 860, margin: '0 auto' }} className="col">
        {/* Top Action Bar */}
        <div className="row" style={{ gap: 10, marginBottom: 16, flexWrap: 'wrap' }}>
          <div className="row" style={{ gap: 10 }}>
            {workspace.logoUrl && <img src={workspace.logoUrl} alt={workspace.name} style={{ height: 28, borderRadius: 4 }} />}
            <strong style={{ fontSize: 15 }}>{workspace.name}</strong>
          </div>
          <span className="sp" />
          <a href={htmlUrl} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
            <Printer size={14} /> Print View
          </a>
          <a href={pdfUrl} target="_blank" rel="noreferrer" className="btn btn-primary btn-sm">
            <Download size={14} /> Download PDF
          </a>
        </div>

        {actionBanner && (
          <div
            className="panel"
            style={{
              padding: '12px 16px',
              marginBottom: 14,
              borderLeft: `3px solid ${actionBanner.kind === 'success' ? 'var(--green)' : 'var(--red)'}`,
            }}
          >
            <div className="row" style={{ gap: 10 }}>
              <strong>{actionBanner.text}</strong>
              {actionBanner.invoiceToken && (
                <a href={`/p/invoice/${actionBanner.invoiceToken}`} className="btn btn-primary btn-sm" style={{ marginLeft: 'auto' }}>
                  <ExternalLink size={13} /> View Invoice
                </a>
              )}
            </div>
          </div>
        )}

        {/* Branded Document Card */}
        <article className="panel" style={{ overflow: 'hidden', marginBottom: 20 }}>
          <div style={{ height: 5, background: workspace.brandColor || 'var(--accent)' }} />
          <div style={{ padding: 28 }}>
            <div className="row" style={{ alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
              <div>
                <div className="faint" style={{ fontSize: 11, letterSpacing: '0.08em', textTransform: 'uppercase', fontWeight: 600 }}>
                  From
                </div>
                <div style={{ fontSize: 17, fontWeight: 700, marginTop: 2 }}>{workspace.name}</div>
                {workspace.companyAddress && (
                  <div className="muted" style={{ fontSize: 12.5, whiteSpace: 'pre-line', marginTop: 4 }}>
                    {workspace.companyAddress}
                  </div>
                )}
                {workspace.taxId && (
                  <div className="muted" style={{ fontSize: 12 }}>
                    Tax ID: {workspace.taxId}
                  </div>
                )}
              </div>
              <span className="sp" />
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 22, fontWeight: 700, color: workspace.brandColor || 'var(--accent)' }}>{docKind}</div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 14, fontWeight: 600, marginTop: 2 }}>{docNumber}</div>
                <div style={{ marginTop: 8 }}>
                  <span
                    className={`badge ${doc.status === 'paid' || doc.status === 'accepted' ? 'green' : doc.status === 'overdue' || doc.status === 'declined' ? 'red' : ''}`}
                  >
                    {doc.status.replace('_', ' ')}
                  </span>
                </div>
              </div>
            </div>

            <div className="grid2" style={{ gap: 16, marginTop: 22, paddingTop: 18, borderTop: '1px solid var(--divider)' }}>
              <div>
                <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 600 }}>
                  Bill To
                </div>
                <div style={{ fontWeight: 600, fontSize: 14, marginTop: 4 }}>{customer.companyName}</div>
                {customer.email && (
                  <div className="muted" style={{ fontSize: 12.5 }}>
                    {customer.email}
                  </div>
                )}
                {customer.phone && (
                  <div className="muted" style={{ fontSize: 12.5 }}>
                    {customer.phone}
                  </div>
                )}
                {customer.taxId && (
                  <div className="muted" style={{ fontSize: 12 }}>
                    VAT / TIN: {customer.taxId}
                  </div>
                )}
              </div>
              <div style={{ textAlign: 'right', fontSize: 13 }}>
                <div>
                  <span className="muted">Issue Date:</span> <strong>{doc.issueDate}</strong>
                </div>
                {payload.documentType === 'invoice' && (
                  <div>
                    <span className="muted">Due Date:</span> <strong>{payload.invoice.dueDate}</strong>
                  </div>
                )}
                {payload.documentType === 'estimate' && (
                  <div>
                    <span className="muted">Valid Until:</span> <strong>{payload.estimate.expiryDate}</strong>
                  </div>
                )}
                <div>
                  <span className="muted">Currency:</span> <strong>{doc.currency}</strong>
                </div>
              </div>
            </div>

            {/* Line Items */}
            <div style={{ overflowX: 'auto', marginTop: 22 }}>
              <table className="perm-t" style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left', paddingLeft: 8 }}>Item & Description</th>
                    <th style={{ textAlign: 'right' }}>Qty</th>
                    <th style={{ textAlign: 'right' }}>Unit Price</th>
                    <th style={{ textAlign: 'right', paddingRight: 8 }}>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {doc.items.map(it => {
                    const isOpt = payload.documentType === 'estimate' && it.isOptional;
                    const checked = !isOpt || (estimateCanAct ? selectedOptionalIds.includes(it.id) : it.isSelected);
                    return (
                      <tr key={it.id} style={{ opacity: checked ? 1 : 0.48 }}>
                        <td style={{ textAlign: 'left', paddingLeft: 8 }}>
                          <div className="row" style={{ gap: 8 }}>
                            {isOpt && estimateCanAct && (
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={e => setSelectedOptionalIds(prev => (e.target.checked ? [...prev, it.id] : prev.filter(id => id !== it.id)))}
                              />
                            )}
                            <div>
                              <strong>{it.name}</strong> {isOpt && <span className="badge">Optional Add-On</span>}
                              {it.description && (
                                <div className="muted" style={{ fontSize: 12 }}>
                                  {it.description}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          {it.quantity} {it.unit}
                        </td>
                        <td style={{ textAlign: 'right' }}>{formatMoney(it.unitPriceMinor, doc.currency)}</td>
                        <td style={{ textAlign: 'right', paddingRight: 8, fontWeight: 600 }}>{formatMoney(it.lineSubtotalMinor, doc.currency)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Totals & Bank Info */}
            <div className="grid2" style={{ gap: 20, marginTop: 22, alignItems: 'start' }}>
              <div className="col" style={{ gap: 12 }}>
                {workspace.bankDetails && (
                  <div className="panel" style={{ padding: 12, background: 'var(--surface-2)' }}>
                    <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 600, marginBottom: 4 }}>
                      Bank Transfer / Payment Details
                    </div>
                    <pre style={{ margin: 0, fontFamily: 'inherit', fontSize: 12.5, whiteSpace: 'pre-wrap' }}>{workspace.bankDetails}</pre>
                  </div>
                )}
                {payload.documentType === 'invoice' && payload.invoice.paymentSchedule.length > 0 && (
                  <div className="panel" style={{ padding: 12, background: 'var(--surface-2)' }}>
                    <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 600, marginBottom: 6 }}>
                      Payment Schedule
                    </div>
                    {payload.invoice.paymentSchedule.map((s, idx) => (
                      <div key={s.id ?? idx} className="row" style={{ fontSize: 12.5, padding: '3px 0' }}>
                        <span>
                          {s.label} · {s.dueDate}
                        </span>
                        <span className="sp" />
                        <strong>{formatMoney(s.amountMinor, doc.currency)}</strong>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="col" style={{ gap: 6, fontSize: 13 }}>
                <div className="row">
                  <span className="muted">Subtotal</span>
                  <span className="sp" />
                  <span>{formatMoney(liveTotals.subtotalMinor, doc.currency)}</span>
                </div>
                {liveTotals.discountMinor > 0 && (
                  <div className="row">
                    <span className="muted">Discount</span>
                    <span className="sp" />
                    <span>-{formatMoney(liveTotals.discountMinor, doc.currency)}</span>
                  </div>
                )}
                {liveTotals.taxBreakdown.map(tb => (
                  <div key={`${tb.name}-${tb.rateBps}`} className="row">
                    <span className="muted">
                      {tb.name}
                      {tb.isWithholding ? ' (WHT)' : ''}
                    </span>
                    <span className="sp" />
                    <span>{formatMoney(tb.amountMinor, doc.currency)}</span>
                  </div>
                ))}
                {liveTotals.adjustmentMinor !== 0 && (
                  <div className="row">
                    <span className="muted">Adjustment</span>
                    <span className="sp" />
                    <span>{formatMoney(liveTotals.adjustmentMinor, doc.currency)}</span>
                  </div>
                )}
                <div className="row" style={{ borderTop: '1px solid var(--divider)', paddingTop: 8, marginTop: 4, fontSize: 15 }}>
                  <strong>Total</strong>
                  <span className="sp" />
                  <strong>{formatMoney(liveTotals.totalMinor, doc.currency)}</strong>
                </div>
                {payload.documentType === 'invoice' && (
                  <>
                    {payload.invoice.creditsAppliedMinor > 0 && (
                      <div className="row">
                        <span className="muted">Credits Applied</span>
                        <span className="sp" />
                        <span>-{formatMoney(payload.invoice.creditsAppliedMinor, doc.currency)}</span>
                      </div>
                    )}
                    <div
                      className="row"
                      style={{
                        padding: '10px 12px',
                        borderRadius: 6,
                        background: 'var(--surface-2)',
                        borderLeft: `3px solid ${workspace.brandColor || 'var(--accent)'}`,
                        marginTop: 6,
                        fontSize: 15,
                      }}
                    >
                      <strong>Balance Due</strong>
                      <span className="sp" />
                      <strong>{formatMoney(payload.invoice.balanceDueMinor, doc.currency)}</strong>
                    </div>
                  </>
                )}
                {payload.documentType === 'credit_note' && (
                  <div className="row" style={{ padding: '10px 12px', borderRadius: 6, background: 'var(--surface-2)', marginTop: 6 }}>
                    <strong>Remaining Credit</strong>
                    <span className="sp" />
                    <strong>{formatMoney((payload as PublicCreditNotePayload).creditNote.remainingMinor, doc.currency)}</strong>
                  </div>
                )}
              </div>
            </div>

            {(doc.notes || doc.terms) && (
              <div className="col" style={{ gap: 10, marginTop: 22, paddingTop: 16, borderTop: '1px solid var(--divider)', fontSize: 12.5 }}>
                {doc.notes && (
                  <div>
                    <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 600 }}>
                      Notes
                    </div>
                    <div style={{ whiteSpace: 'pre-line', marginTop: 2 }}>{doc.notes}</div>
                  </div>
                )}
                {doc.terms && (
                  <div>
                    <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 600 }}>
                      Terms & Conditions
                    </div>
                    <div className="muted" style={{ whiteSpace: 'pre-line', marginTop: 2 }}>
                      {doc.terms}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Estimate Acceptance / E-Signature Block */}
            {payload.documentType === 'estimate' && payload.estimate.acceptedAt && (
              <div className="panel" style={{ padding: 14, marginTop: 20, background: 'var(--surface-2)', borderLeft: '3px solid var(--green)' }}>
                <div className="row" style={{ gap: 8 }}>
                  <CheckCircle2 size={16} style={{ color: 'var(--green)' }} />
                  <strong>Accepted & Signed by {payload.estimate.acceptedByName}</strong>
                  <span className="faint" style={{ fontSize: 12 }}>
                    ({payload.estimate.acceptedByEmail}) · {new Date(payload.estimate.acceptedAt).toLocaleString()}
                  </span>
                </div>
                <div style={{ marginTop: 6, fontStyle: 'italic', fontSize: 18 }}>{payload.estimate.acceptedSignature}</div>
              </div>
            )}

            {estimateCanAct && (
              <div className="panel" style={{ padding: 16, marginTop: 22, background: 'var(--surface-2)' }}>
                <div className="row" style={{ marginBottom: 10 }}>
                  <strong>Accept & Sign Estimate</strong>
                  <span className="sp" />
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowDecline(v => !v)}>
                    <XCircle size={13} /> Decline
                  </button>
                </div>

                {showDecline ? (
                  <form onSubmit={handleDeclineEstimate} className="col" style={{ gap: 10 }}>
                    <textarea
                      className="input"
                      rows={2}
                      placeholder="Optional reason for declining…"
                      value={declineReason}
                      onChange={e => setDeclineReason(e.target.value)}
                    />
                    <div className="row" style={{ gap: 8 }}>
                      <button type="submit" className="btn btn-primary btn-sm" disabled={actionBusy}>
                        Confirm Decline
                      </button>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowDecline(false)}>
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : (
                  <form onSubmit={handleAcceptEstimate} className="col" style={{ gap: 10 }}>
                    <div className="grid2" style={{ gap: 10 }}>
                      <input className="input" placeholder="Your full name" value={signerName} onChange={e => setSignerName(e.target.value)} required />
                      <input
                        type="email"
                        className="input"
                        placeholder="Your email address"
                        value={signerEmail}
                        onChange={e => setSignerEmail(e.target.value)}
                        required
                      />
                    </div>
                    <input
                      className="input"
                      placeholder="Type your signature (e.g. Chidi Okafor)"
                      value={signatureData}
                      onChange={e => setSignatureData(e.target.value)}
                      style={{ fontStyle: 'italic' }}
                      required
                    />
                    <div className="row" style={{ gap: 10 }}>
                      <button type="submit" className="btn btn-primary" disabled={actionBusy}>
                        <CheckCircle2 size={14} /> Accept & Sign ({formatMoney(liveTotals.totalMinor, doc.currency)})
                      </button>
                      <span className="faint" style={{ fontSize: 12 }}>
                        IP address & timestamp recorded for audit verification.
                      </span>
                    </div>
                  </form>
                )}
              </div>
            )}
          </div>
        </article>

        {/* Client Comments / Questions */}
        <section className="panel" style={{ padding: 18 }}>
          <div className="row" style={{ gap: 8, marginBottom: 12 }}>
            <MessageSquare size={15} />
            <strong>Questions & Comments ({comments.length})</strong>
          </div>
          <div className="col" style={{ gap: 8, marginBottom: 14 }}>
            {comments.length === 0 ? (
              <span className="muted" style={{ fontSize: 13 }}>
                Have a question about this document? Leave a message below.
              </span>
            ) : (
              comments.map(cm => (
                <div key={cm.id} className="panel" style={{ padding: '10px 12px', background: 'var(--surface-2)' }}>
                  <div className="row" style={{ gap: 8, fontSize: 12 }}>
                    <strong>{cm.authorName}</strong>
                    <span className="badge">{cm.authorType}</span>
                    <span className="sp" />
                    <span className="faint">{new Date(cm.createdAt).toLocaleString()}</span>
                  </div>
                  <div style={{ marginTop: 4, fontSize: 13, whiteSpace: 'pre-line' }}>{cm.body}</div>
                </div>
              ))
            )}
          </div>

          <form onSubmit={submitComment} className="col" style={{ gap: 8 }}>
            <div className="grid2" style={{ gap: 8 }}>
              <input className="input" placeholder="Your name" value={cName} onChange={e => setCName(e.target.value)} required />
              <input type="email" className="input" placeholder="Email (optional)" value={cEmail} onChange={e => setCEmail(e.target.value)} />
            </div>
            <textarea className="input" rows={2} placeholder="Write a comment or question…" value={cBody} onChange={e => setCBody(e.target.value)} required />
            <div>
              <button type="submit" className="btn btn-secondary btn-sm">
                Post Comment
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}
