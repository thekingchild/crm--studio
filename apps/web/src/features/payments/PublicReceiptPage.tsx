import { DocumentIntroduction } from '../../components/DocumentIntroduction.js';
import { ArrowLeft, CheckCircle2, Download, ExternalLink, Printer, Receipt } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatMoney, type PublicReceiptPayload } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { toSameOriginApiUrl, workspaceMonogram } from '../../lib/publicUrl.js';

export function PublicReceiptPage({ invoiceToken, paymentId }: { invoiceToken: string; paymentId: string }) {
  const [payload, setPayload] = useState<PublicReceiptPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void apiFetch<PublicReceiptPayload>(`/api/v1/public/invoice/${encodeURIComponent(invoiceToken)}/payments/${encodeURIComponent(paymentId)}/receipt`)
      .then(data => {
        if (active) setPayload(data);
      })
      .catch(err => {
        if (active) setError(err instanceof Error ? err.message : 'Payment receipt not found');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [invoiceToken, paymentId]);

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: 'var(--bg)' }}>
        <span className="muted">Loading payment receipt…</span>
      </div>
    );
  }

  if (error || !payload) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: 'var(--bg)', padding: 20 }}>
        <div className="panel" style={{ padding: 28, maxWidth: 420, textAlign: 'center' }}>
          <h2 style={{ marginTop: 0 }}>Receipt Unavailable</h2>
          <p className="muted">{error || 'This payment receipt link may be invalid or removed.'}</p>
        </div>
      </div>
    );
  }

  const { payment, invoice, workspace, customer } = payload;
  const accent = workspace.brandColor || 'var(--accent)';
  const logoSrc = toSameOriginApiUrl(workspace.logoUrl);
  const fullPrintHref = toSameOriginApiUrl(payload.htmlUrl);
  const pdfHref = toSameOriginApiUrl(payload.pdfUrl);
  const custAddr = [
    customer.billingAddress?.street,
    customer.billingAddress?.city,
    customer.billingAddress?.state,
    customer.billingAddress?.postalCode,
    customer.billingAddress?.country,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <div className="pub-doc-shell" style={{ minHeight: '100vh', background: 'var(--bg)', padding: '18px 14px 64px' }}>
      <style>{`
        .pub-receipt-bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
        .pub-receipt-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-left: auto; }
        .pub-receipt-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; }
        .pub-receipt-hero { display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; }
        @media (max-width: 640px) {
          .pub-doc-shell { padding: 12px 10px 48px !important; }
          .pub-receipt-sheet-body { padding: 18px 16px !important; }
          .pub-receipt-actions { width: 100%; margin-left: 0; }
          .pub-receipt-actions > * { flex: 1 1 auto; justify-content: center; }
          .pub-receipt-head-right { text-align: left !important; }
          .pub-receipt-hero-meta { text-align: left !important; }
        }
        @media print {
          .pub-doc-shell { background: #ffffff !important; padding: 0 !important; }
          .pub-no-print { display: none !important; }
          .pub-doc-sheet { box-shadow: none !important; border: none !important; }
        }
      `}</style>

      <div style={{ maxWidth: 840, margin: '0 auto' }} className="col">
        <DocumentIntroduction
          sender={workspace.name}
          recipient={customer.companyName}
          kind="receipt"
          number={payment.receiptNumber ?? payment.reference}
          status={payment.status}
          amount={formatMoney(payment.amountMinor, payment.currency)}
          date={payment.paymentDate}
        />
        {/* Responsive Sticky Action Bar */}
        <div
          className="pub-receipt-bar pub-no-print"
          style={{
            marginBottom: 16,
            padding: '10px 14px',
            borderRadius: 12,
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            boxShadow: '0 2px 8px rgba(0,0,0,0.04)',
            position: 'sticky',
            top: 10,
            zIndex: 20,
          }}
        >
          <div className="row" style={{ gap: 10, minWidth: 0 }}>
            {logoSrc ? (
              <img src={logoSrc} alt={workspace.name} style={{ maxHeight: 32, maxWidth: 120, objectFit: 'contain', display: 'block' }} />
            ) : (
              <span
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: 7,
                  background: accent,
                  color: '#fff',
                  fontWeight: 700,
                  fontSize: 12,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                {workspaceMonogram(workspace.name)}
              </span>
            )}
            <div style={{ minWidth: 0 }}>
              <strong style={{ fontSize: 14, display: 'block', lineHeight: 1.2 }}>{workspace.name}</strong>
              <span className="faint" style={{ fontSize: 11.5 }}>
                PAYMENT RECEIPT · {payment.receiptNumber || payment.reference}
              </span>
            </div>
          </div>

          <div className="pub-receipt-actions">
            <a href={`/p/invoice/${invoice.publicToken}`} className="btn btn-secondary btn-sm">
              <ArrowLeft size={13} /> View Invoice
            </a>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => window.print()}>
              <Printer size={13} /> Print
            </button>
            <a href={fullPrintHref} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
              <ExternalLink size={13} /> Full Print View
            </a>
            <a href={pdfHref} target="_blank" rel="noreferrer" className="btn btn-primary btn-sm">
              <Download size={13} /> PDF
            </a>
          </div>
        </div>

        {/* Branded Receipt Sheet */}
        <article
          className="panel pub-doc-sheet"
          style={{
            overflow: 'hidden',
            borderRadius: 14,
            boxShadow: '0 10px 30px rgba(15,23,42,0.07)',
          }}
        >
          <div style={{ height: 5, background: accent }} />
          <div className="pub-receipt-sheet-body" style={{ padding: '28px 32px' }}>
            <div className="pub-receipt-head">
              <div>
                {logoSrc && (
                  <div style={{ marginBottom: 10 }}>
                    <img
                      src={logoSrc}
                      alt={workspace.name}
                      style={{ maxHeight: 52, maxWidth: 200, width: 'auto', height: 'auto', objectFit: 'contain', display: 'block' }}
                    />
                  </div>
                )}
                <div style={{ fontSize: 19, fontWeight: 700, letterSpacing: '-0.02em' }}>{workspace.name}</div>
                {workspace.companyAddress && (
                  <div className="muted" style={{ fontSize: 12.5, whiteSpace: 'pre-line', marginTop: 3 }}>
                    {workspace.companyAddress}
                  </div>
                )}
                {workspace.taxId && (
                  <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                    Tax ID: {workspace.taxId}
                  </div>
                )}
              </div>

              <div className="pub-receipt-head-right" style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 22, fontWeight: 800, color: accent, letterSpacing: '-0.02em' }}>PAYMENT RECEIPT</div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 14, fontWeight: 600, marginTop: 2 }}>{payment.receiptNumber || payment.reference}</div>
                <div style={{ marginTop: 8 }}>
                  <span
                    className={`badge ${payment.status === 'succeeded' ? 'green' : payment.status === 'pending_verification' ? 'amber' : 'red'}`}
                    style={{ textTransform: 'uppercase', fontWeight: 700 }}
                  >
                    {payment.status.replace('_', ' ')}
                  </span>
                </div>
              </div>
            </div>

            {/* Amount Received Hero */}
            <div
              className="pub-receipt-hero"
              style={{
                marginTop: 22,
                padding: '18px 20px',
                borderRadius: 12,
                background: payment.status === 'succeeded' ? 'rgba(61, 142, 95, 0.08)' : 'var(--surface-2)',
                border: `1px solid ${payment.status === 'succeeded' ? 'rgba(61, 142, 95, 0.35)' : 'var(--border)'}`,
              }}
            >
              <div>
                <div
                  className="row"
                  style={{ gap: 6, color: 'var(--green)', fontSize: 11, textTransform: 'uppercase', fontWeight: 700, letterSpacing: '0.07em' }}
                >
                  <CheckCircle2 size={14} /> Amount Received
                </div>
                <div style={{ fontSize: 28, fontWeight: 800, marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
                  {formatMoney(payment.amountMinor, payment.currency)}
                </div>
                {!!payment.withheldMinor && (
                  <div>
                    Withheld {formatMoney(payment.withheldMinor, payment.currency)} · Gross{' '}
                    {formatMoney(payment.amountMinor + payment.withheldMinor, payment.currency)} {payment.status === 'refunded' ? '(reversed)' : ''}
                  </div>
                )}
              </div>
              <div className="pub-receipt-hero-meta" style={{ textAlign: 'right', fontSize: 13 }}>
                <div>
                  Paid on <strong>{payment.paymentDate}</strong>
                </div>
                <div className="muted">
                  Channel: <strong style={{ color: 'var(--text)' }}>{payment.method.replace('_', ' ')}</strong> ({payment.provider})
                </div>
                <div className="muted" style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
                  Ref: {payment.reference}
                </div>
              </div>
            </div>

            {/* Parties & Metadata */}
            <div className="grid2" style={{ gap: 16, marginTop: 18 }}>
              <div style={{ padding: 14, borderRadius: 10, background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
                <div className="faint" style={{ fontSize: 10.5, textTransform: 'uppercase', fontWeight: 700 }}>
                  Received From
                </div>
                <div style={{ fontWeight: 700, fontSize: 14.5, marginTop: 4 }}>{customer.companyName}</div>
                {payment.payerName && payment.payerName !== customer.companyName && (
                  <div style={{ fontSize: 12.5, marginTop: 2 }}>Payer: {payment.payerName}</div>
                )}
                {custAddr && (
                  <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
                    {custAddr}
                  </div>
                )}
                {(payment.payerEmail || customer.email) && (
                  <div className="muted" style={{ fontSize: 12.5 }}>
                    {payment.payerEmail || customer.email}
                  </div>
                )}
                {customer.taxId && (
                  <div className="muted" style={{ fontSize: 12 }}>
                    VAT / TIN: {customer.taxId}
                  </div>
                )}
              </div>

              <div style={{ padding: 14, borderRadius: 10, background: 'var(--surface-2)', border: '1px solid var(--border)', fontSize: 13 }}>
                <div className="faint" style={{ fontSize: 10.5, textTransform: 'uppercase', fontWeight: 700, marginBottom: 6 }}>
                  Invoice &amp; Payment Reference
                </div>
                <div className="row" style={{ justifyContent: 'space-between', padding: '2px 0' }}>
                  <span className="muted">Invoice #</span>
                  <a href={`/p/invoice/${invoice.publicToken}`} className="link" style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>
                    {invoice.invoiceNumber}
                  </a>
                </div>
                <div className="row" style={{ justifyContent: 'space-between', padding: '2px 0' }}>
                  <span className="muted">Invoice Total</span>
                  <strong>{formatMoney(invoice.totalMinor, invoice.currency)}</strong>
                </div>
                <div className="row" style={{ justifyContent: 'space-between', padding: '2px 0' }}>
                  <span className="muted">Total Paid to Date</span>
                  <strong>{formatMoney(invoice.amountPaidMinor, invoice.currency)}</strong>
                </div>
                <div className="row" style={{ justifyContent: 'space-between', padding: '2px 0' }}>
                  <span className="muted">Remaining Balance</span>
                  <strong style={{ color: invoice.balanceDueMinor === 0 ? 'var(--green)' : 'var(--text)' }}>
                    {formatMoney(invoice.balanceDueMinor, invoice.currency)}
                  </strong>
                </div>
                {payment.providerTransactionId && (
                  <div className="row" style={{ justifyContent: 'space-between', padding: '2px 0' }}>
                    <span className="muted">Gateway TXN</span>
                    <code style={{ fontSize: 11.5 }}>{payment.providerTransactionId}</code>
                  </div>
                )}
              </div>
            </div>

            {/* Line Summary Table */}
            <div style={{ overflowX: 'auto', marginTop: 20 }}>
              <table className="perm-t" style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left', paddingLeft: 8 }}>Description</th>
                    <th style={{ textAlign: 'right' }}>Invoice Total</th>
                    <th style={{ textAlign: 'right', paddingRight: 8 }}>Amount Received</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td style={{ textAlign: 'left', paddingLeft: 8 }}>
                      <div className="row" style={{ gap: 8 }}>
                        <Receipt size={14} className="muted" />
                        <div>
                          <strong>Payment for Invoice {invoice.invoiceNumber}</strong>
                          <div className="muted" style={{ fontSize: 12 }}>
                            Settled via {payment.method.replace('_', ' ')} · Ref {payment.reference}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td style={{ textAlign: 'right' }}>{formatMoney(invoice.totalMinor, invoice.currency)}</td>
                    <td style={{ textAlign: 'right', paddingRight: 8, fontWeight: 700 }}>{formatMoney(payment.amountMinor, payment.currency)}</td>
                  </tr>
                </tbody>
              </table>
            </div>

            {payment.notes && (
              <div style={{ marginTop: 18, padding: 12, borderRadius: 8, background: 'var(--surface-2)', fontSize: 12.5 }}>
                <div className="faint" style={{ fontSize: 10.5, textTransform: 'uppercase', fontWeight: 700, marginBottom: 4 }}>
                  Notes
                </div>
                <div style={{ whiteSpace: 'pre-line' }}>{payment.notes}</div>
              </div>
            )}

            <div
              className="row"
              style={{
                marginTop: 24,
                paddingTop: 12,
                borderTop: '1px solid var(--divider)',
                fontSize: 12,
                color: 'var(--text-3)',
                flexWrap: 'wrap',
                gap: 8,
              }}
            >
              <span>{workspace.footerText || 'Thank you for your payment.'}</span>
              <span className="sp" />
              <span>
                {workspace.name} · {payment.receiptNumber || payment.reference}
              </span>
            </div>
          </div>
        </article>
      </div>
    </div>
  );
}
