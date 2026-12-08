import { CheckCircle2, CreditCard, Download, ExternalLink, FileCheck2, Plus, RotateCcw, X, XCircle } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  formatMoney,
  fromMinorUnits,
  toMinorUnits,
  type InvoiceDto,
  type PaymentDto,
  type PaymentMethod,
  type WorkspaceBootstrapPayload,
} from '@crm-studio/shared';
import { EmptyState } from '../../components/ui.js';
import { useAuth } from '../auth/AuthContext.js';
import { useInvoices } from '../billing/useBilling.js';
import { useOfflinePaymentMethods, usePaymentMutations, usePayments } from './usePayments.js';

export function paymentStatusBadge(status: string): string {
  if (status === 'succeeded') return 'green';
  if (status === 'pending_verification' || status === 'partially_refunded' || status === 'pending') return 'amber';
  if (status === 'failed' || status === 'rejected' || status === 'refunded') return 'red';
  return '';
}

export function ManualPaymentModal({ invoices, defaultInvoiceId, onClose }: { invoices: InvoiceDto[]; defaultInvoiceId?: string; onClose: () => void }) {
  const payableInvoices = invoices.filter(i => i.status !== 'void' && i.balanceDueMinor > 0);
  const initialInv = payableInvoices.find(i => i.id === defaultInvoiceId) ?? payableInvoices[0];

  const [invoiceId, setInvoiceId] = useState(initialInv?.id ?? '');
  const selectedInv = payableInvoices.find(i => i.id === invoiceId);
  const currency = selectedInv?.currency ?? 'NGN';

  const offlineQuery = useOfflinePaymentMethods(currency);
  const mut = usePaymentMutations();

  const [method, setMethod] = useState<PaymentMethod>('bank_transfer');
  const [offlineMethodId, setOfflineMethodId] = useState('');
  const [amountMajor, setAmountMajor] = useState(() => (initialInv ? String(fromMinorUnits(initialInv.balanceDueMinor, initialInv.currency)) : ''));
  const [paymentDate, setPaymentDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');

  function handleSelectInvoice(nextId: string) {
    setInvoiceId(nextId);
    const inv = payableInvoices.find(i => i.id === nextId);
    if (inv) {
      setAmountMajor(String(fromMinorUnits(inv.balanceDueMinor, inv.currency)));
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!invoiceId || !selectedInv) return;
    const amt = toMinorUnits(Number(amountMajor) || 0, selectedInv.currency);
    if (amt <= 0) return;
    mut.recordManualPayment.mutate(
      {
        invoiceId,
        offlineMethodId: offlineMethodId || null,
        method,
        amountMinor: amt,
        paymentDate,
        reference: reference.trim(),
        notes: notes.trim(),
      },
      { onSuccess: onClose },
    );
  }

  return (
    <div className="modal-wrap">
      <div className="scrim" onClick={onClose} />
      <form onSubmit={submit} className="modal fx-modal" style={{ maxWidth: 520 }}>
        <div className="modal-h">
          <h2>Record Manual Payment</h2>
          <button type="button" className="ibtn ibtn-sm" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
        <div className="modal-b col" style={{ gap: 12 }}>
          <div className="field">
            <label className="label">Invoice</label>
            <select className="input" value={invoiceId} onChange={e => handleSelectInvoice(e.target.value)} required>
              {payableInvoices.length === 0 && <option value="">No open invoices with balance due</option>}
              {payableInvoices.map(inv => (
                <option key={inv.id} value={inv.id}>
                  {inv.invoiceNumber} — {inv.customerName} (Due: {formatMoney(inv.balanceDueMinor, inv.currency)})
                </option>
              ))}
            </select>
          </div>
          <div className="grid2" style={{ gap: 10 }}>
            <div className="field">
              <label className="label">Payment Method</label>
              <select className="input" value={method} onChange={e => setMethod(e.target.value as PaymentMethod)}>
                <option value="bank_transfer">Bank Transfer</option>
                <option value="cash">Cash</option>
                <option value="cheque">Cheque</option>
                <option value="mobile_money">Mobile Money</option>
                <option value="other">Other</option>
              </select>
            </div>
            <div className="field">
              <label className="label">Account / Channel (optional)</label>
              <select className="input" value={offlineMethodId} onChange={e => setOfflineMethodId(e.target.value)}>
                <option value="">None / General</option>
                {(offlineQuery.data?.methods ?? []).map(m => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.currency})
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="label">Amount ({currency})</label>
              <input type="number" step="any" min="0.01" className="input" value={amountMajor} onChange={e => setAmountMajor(e.target.value)} required />
            </div>
            <div className="field">
              <label className="label">Payment Date</label>
              <input type="date" className="input" value={paymentDate} onChange={e => setPaymentDate(e.target.value)} required />
            </div>
          </div>
          <div className="field">
            <label className="label">Transaction Reference / Narration</label>
            <input className="input" placeholder="e.g. NIP-8849201 or Receipt #12" value={reference} onChange={e => setReference(e.target.value)} />
          </div>
          <div className="field">
            <label className="label">Notes (optional)</label>
            <textarea className="input" rows={2} value={notes} onChange={e => setNotes(e.target.value)} />
          </div>
        </div>
        <div className="modal-f">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={mut.recordManualPayment.isPending || !invoiceId}>
            <CheckCircle2 size={14} /> Record & Issue Receipt
          </button>
        </div>
      </form>
    </div>
  );
}

export function PaymentsPage({ data }: { data: WorkspaceBootstrapPayload }) {
  const { can } = useAuth();
  const canWrite = can('payments:write');
  const [statusFilter, setStatusFilter] = useState('');
  const [showManual, setShowManual] = useState(false);
  const [rejectTarget, setRejectTarget] = useState<PaymentDto | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [refundTarget, setRefundTarget] = useState<PaymentDto | null>(null);
  const [refundAmountMajor, setRefundAmountMajor] = useState('');
  const [refundReason, setRefundReason] = useState('');

  const allPaymentsQuery = usePayments();
  const filteredQuery = usePayments(statusFilter ? { status: statusFilter } : undefined);
  const invoicesQuery = useInvoices();
  const mut = usePaymentMutations();

  const allPayments = allPaymentsQuery.data?.payments ?? [];
  const payments = filteredQuery.data?.payments ?? [];
  const invoices = invoicesQuery.data?.invoices ?? [];

  const totalCollected = allPayments
    .filter(p => ['succeeded', 'partially_refunded', 'refunded'].includes(p.status))
    .reduce((sum, p) => sum + Math.max(0, p.amountMinor - p.refundedMinor), 0);
  const pendingCount = allPayments.filter(p => p.status === 'pending_verification').length;
  const totalRefunded = allPayments.reduce((sum, p) => sum + p.refundedMinor, 0);
  const onlineCount = allPayments.filter(p => (p.provider === 'paystack' || p.provider === 'flutterwave') && p.status === 'succeeded').length;

  function submitReject(e: FormEvent) {
    e.preventDefault();
    if (!rejectTarget || !rejectReason.trim()) return;
    mut.rejectPayment.mutate(
      { id: rejectTarget.id, reason: rejectReason.trim() },
      {
        onSuccess: () => {
          setRejectTarget(null);
          setRejectReason('');
        },
      },
    );
  }

  function submitRefund(e: FormEvent) {
    e.preventDefault();
    if (!refundTarget) return;
    const amt = toMinorUnits(Number(refundAmountMajor) || 0, refundTarget.currency);
    if (amt <= 0) return;
    mut.refundPayment.mutate(
      { id: refundTarget.id, amountMinor: amt, reason: refundReason.trim() },
      {
        onSuccess: () => {
          setRefundTarget(null);
          setRefundReason('');
        },
      },
    );
  }

  return (
    <div className="page wide">
      <div className="ph">
        <div>
          <h1>Payments Ledger</h1>
          <p>Immutable online (Paystack & Flutterwave) and offline payments, proof-of-payment verification, refunds, and PDF receipts.</p>
        </div>
        <div className="acts">
          {canWrite && (
            <button type="button" className="btn btn-primary" onClick={() => setShowManual(true)}>
              <Plus size={14} /> Record Manual Payment
            </button>
          )}
        </div>
      </div>

      {/* KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 16 }}>
        <div className="panel" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 12 }}>
            Net Collected
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{formatMoney(totalCollected, data.workspace.defaultCurrency)}</div>
        </div>
        <div className="panel" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 12 }}>
            Pending Proof Verification
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4, color: pendingCount > 0 ? 'var(--amber)' : 'inherit' }}>{pendingCount}</div>
        </div>
        <div className="panel" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 12 }}>
            Online Gateway Settlements
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{onlineCount}</div>
        </div>
        <div className="panel" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 12 }}>
            Total Refunded
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{formatMoney(totalRefunded, data.workspace.defaultCurrency)}</div>
        </div>
      </div>

      {/* Status Filter Pills */}
      <div className="row" style={{ gap: 6, marginBottom: 12, flexWrap: 'wrap' }}>
        {(['', 'pending_verification', 'succeeded', 'partially_refunded', 'refunded', 'rejected', 'failed', 'pending'] as const).map(st => (
          <button
            key={st || 'all'}
            type="button"
            className={`btn btn-sm ${statusFilter === st ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setStatusFilter(st)}
          >
            {st ? st.replace('_', ' ') : `All (${allPayments.length})`}
            {st === 'pending_verification' && pendingCount > 0 ? ` (${pendingCount})` : ''}
          </button>
        ))}
      </div>

      {/* Ledger Table */}
      <section className="panel">
        {payments.length === 0 ? (
          <EmptyState
            icon={<CreditCard size={20} />}
            title="No payments recorded yet"
            text="Enable Paystack or Flutterwave in Settings → Payments & WhatsApp, or record manual & offline proof payments."
          />
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="perm-t" style={{ minWidth: 920 }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', paddingLeft: 14 }}>Receipt / Ref</th>
                  <th style={{ textAlign: 'left' }}>Invoice & Customer</th>
                  <th style={{ textAlign: 'left' }}>Channel</th>
                  <th style={{ textAlign: 'left' }}>Status</th>
                  <th style={{ textAlign: 'left' }}>Date</th>
                  <th style={{ textAlign: 'right' }}>Amount</th>
                  <th style={{ textAlign: 'right', paddingRight: 14 }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {payments.map(p => {
                  const refundable = p.amountMinor - p.refundedMinor;
                  return (
                    <tr key={p.id}>
                      <td style={{ textAlign: 'left', paddingLeft: 14 }}>
                        <div className="col">
                          <strong style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>{p.receiptNumber || '—'}</strong>
                          <span className="faint" style={{ fontSize: 11.5, fontFamily: 'var(--font-mono)' }}>
                            {p.reference}
                          </span>
                        </div>
                      </td>
                      <td style={{ textAlign: 'left' }}>
                        <div className="col">
                          <strong>{p.invoiceNumber || p.invoiceId.slice(0, 8)}</strong>
                          <span className="faint" style={{ fontSize: 12 }}>
                            {p.customerName || p.payerName}
                          </span>
                        </div>
                      </td>
                      <td style={{ textAlign: 'left' }}>
                        <span className="badge">{p.provider}</span>{' '}
                        <span className="muted" style={{ fontSize: 12 }}>
                          {p.method.replace('_', ' ')}
                        </span>
                      </td>
                      <td style={{ textAlign: 'left' }}>
                        <span className={`badge ${paymentStatusBadge(p.status)}`}>{p.status.replace('_', ' ')}</span>
                        {p.rejectionReason && (
                          <div className="faint" style={{ fontSize: 11, marginTop: 2 }}>
                            {p.rejectionReason}
                          </div>
                        )}
                      </td>
                      <td style={{ textAlign: 'left' }} className="muted">
                        {p.paymentDate}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div className="col" style={{ alignItems: 'flex-end' }}>
                          <strong>{formatMoney(p.amountMinor, p.currency)}</strong>
                          {p.refundedMinor > 0 && (
                            <span className="faint" style={{ fontSize: 11 }}>
                              Refunded: -{formatMoney(p.refundedMinor, p.currency)}
                            </span>
                          )}
                        </div>
                      </td>
                      <td style={{ textAlign: 'right', paddingRight: 14 }}>
                        <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                          {p.proofFileUrl && (
                            <a href={p.proofFileUrl} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm" title="View uploaded proof">
                              <FileCheck2 size={12} /> Proof
                            </a>
                          )}
                          {p.status === 'pending_verification' && canWrite && (
                            <>
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={mut.approvePayment.isPending}
                                onClick={() => mut.approvePayment.mutate({ id: p.id })}
                              >
                                <CheckCircle2 size={12} /> Approve
                              </button>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => {
                                  setRejectReason('');
                                  setRejectTarget(p);
                                }}
                              >
                                <XCircle size={12} /> Reject
                              </button>
                            </>
                          )}
                          {p.receiptNumber && ['succeeded', 'partially_refunded', 'refunded'].includes(p.status) && (
                            <>
                              <a
                                href={`/api/v1/payments/${p.id}/receipt/html`}
                                target="_blank"
                                rel="noreferrer"
                                className="ibtn ibtn-xs"
                                title="View Receipt HTML"
                              >
                                <ExternalLink size={13} />
                              </a>
                              <a
                                href={`/api/v1/payments/${p.id}/receipt/pdf`}
                                target="_blank"
                                rel="noreferrer"
                                className="ibtn ibtn-xs"
                                title="Download Receipt PDF"
                              >
                                <Download size={13} />
                              </a>
                            </>
                          )}
                          {canWrite && ['succeeded', 'partially_refunded'].includes(p.status) && refundable > 0 && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => {
                                setRefundTarget(p);
                                setRefundAmountMajor(String(fromMinorUnits(refundable, p.currency)));
                                setRefundReason('');
                              }}
                            >
                              <RotateCcw size={12} /> Refund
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
      </section>

      {showManual && <ManualPaymentModal invoices={invoices} onClose={() => setShowManual(false)} />}

      {/* Reject Offline Proof Modal */}
      {rejectTarget && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setRejectTarget(null)} />
          <form onSubmit={submitReject} className="modal fx-modal" style={{ maxWidth: 440 }}>
            <div className="modal-h">
              <h2>Reject Payment Proof</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setRejectTarget(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 10 }}>
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                Reject reported payment of <strong>{formatMoney(rejectTarget.amountMinor, rejectTarget.currency)}</strong> (Ref:{' '}
                <code>{rejectTarget.reference}</code>).
              </p>
              <div className="field">
                <label className="label">Reason for rejection</label>
                <textarea
                  className="input"
                  rows={3}
                  placeholder="e.g. Transfer not received in bank statement / amount mismatch"
                  value={rejectReason}
                  onChange={e => setRejectReason(e.target.value)}
                  required
                  autoFocus
                />
              </div>
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setRejectTarget(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={mut.rejectPayment.isPending}>
                Confirm Rejection
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Refund Payment Modal */}
      {refundTarget && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setRefundTarget(null)} />
          <form onSubmit={submitRefund} className="modal fx-modal" style={{ maxWidth: 440 }}>
            <div className="modal-h">
              <h2>Refund Payment</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setRefundTarget(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 10 }}>
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                Issue a full or partial refund via <strong>{refundTarget.provider}</strong> for <code>{refundTarget.reference}</code>.
              </p>
              <div className="field">
                <label className="label">Refund Amount ({refundTarget.currency})</label>
                <input
                  type="number"
                  step="any"
                  min="0.01"
                  className="input"
                  value={refundAmountMajor}
                  onChange={e => setRefundAmountMajor(e.target.value)}
                  required
                />
              </div>
              <div className="field">
                <label className="label">Reason (optional)</label>
                <input className="input" placeholder="Duplicate charge / client request" value={refundReason} onChange={e => setRefundReason(e.target.value)} />
              </div>
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setRefundTarget(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={mut.refundPayment.isPending}>
                <RotateCcw size={13} /> Process Refund
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
