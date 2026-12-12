import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatMoney,
  liveCreditTax,
  liveInvoiceTax,
  statementMinor,
  taxInvoiceSchema,
  vatTreatments,
  withholdingFor,
  type TaxRules,
  type TaxInvoiceInput,
  type InvoiceDto,
  type CreditNoteDto,
} from '@crm-studio/shared';
import { DatePicker, formatDisplayDate } from '../../components/DatePicker.js';
import { CustomerSelect } from '../../components/CustomerSelect.js';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';

const money = (n: number) => formatMoney(n, 'NGN');
const today = () => new Date().toISOString().slice(0, 10);
const blank = () => ({ name: '', amount: '', treatment: 'exclusive' as TaxInvoiceInput['lines'][number]['treatment'], withhold: false });

export function TaxInvoiceButton({ open }: { open: (id: string) => void }) {
  const { can } = useAuth();
  const query = useQuery({
    queryKey: ['tax-rules'],
    enabled: can('invoices:write') && can('invoices:read'),
    queryFn: () => apiFetch<{ rules: TaxRules | null }>('/api/v1/billing/tax-rules'),
  });
  const [draft, setDraft] = useState<TaxRules | null>(null);
  const rules = query.data?.rules;
  return (
    <>
      {rules && (
        <button className="btn btn-secondary" onClick={() => setDraft(rules)}>
          NGN tax invoice
        </button>
      )}
      {draft && <TaxDocument rules={draft} close={() => setDraft(null)} open={open} />}
    </>
  );
}

export function TaxDocument({ rules, source, close, open }: { rules: TaxRules; source?: InvoiceDto; close: () => void; open?: (id: string) => void }) {
  const [requestId] = useState(() => crypto.randomUUID());
  const [customerId, setCustomerId] = useState('');
  const [issueDate, setIssueDate] = useState(today);
  const [dueDate, setDueDate] = useState(today);
  const [notes, setNotes] = useState('');
  const [percentage, setPercentage] = useState('100');
  const [rows, setRows] = useState([blank()]);
  const { toast } = useToast();
  const client = useQueryClient();
  const creditBps = statementMinor(percentage, 'NGN') ?? 0;
  const input = taxInvoiceSchema.safeParse({
    customerId,
    issueDate,
    dueDate,
    notes,
    requestId,
    version: rules.version,
    lines: rows.map(({ amount, ...line }) => ({ ...line, amountMinor: statementMinor(amount, 'NGN') ?? 0 })),
  });
  const preview = source?.liveTax
    ? creditBps > 0 && creditBps <= 10000
      ? liveCreditTax(source.liveTax, requestId, creditBps)
      : null
    : input.success && issueDate >= rules.effectiveOn
      ? liveInvoiceTax(rules, input.data)
      : null;
  const gross = preview?.lines.reduce((s, l) => s + l.grossMinor, 0) ?? 0;
  const vat = preview?.lines.reduce((s, l) => s + l.vatMinor, 0) ?? 0;
  const withheld = withholdingFor({ liveTax: preview, totalMinor: gross, amountPaidMinor: 0 }, gross);
  const ready = source
    ? gross > 0 && gross <= source.balanceDueMinor && issueDate >= source.issueDate && notes.trim().length > 0
    : gross > 0 && gross > withheld;
  const post = useMutation({
    mutationFn: async () => {
      if (source)
        return apiFetch<{ creditNote: CreditNoteDto }>('/api/v1/billing/tax-credits', {
          method: 'POST',
          body: JSON.stringify({ invoiceId: source.id, issueDate, reason: notes, creditBps, requestId }),
        });
      if (!input.success) throw new Error('Check the invoice fields.');
      return apiFetch<{ invoice: InvoiceDto }>('/api/v1/billing/tax-invoices', { method: 'POST', body: JSON.stringify(input.data) });
    },
    onSuccess: async result => {
      await client.invalidateQueries();
      close();
      if ('invoice' in result) {
        toast(result.invoice.invoiceNumber + ' issued');
        open?.(result.invoice.id);
      } else toast(result.creditNote.creditNoteNumber + ' issued. Apply the credit to ' + source?.invoiceNumber + ' in Credit Notes.');
    },
  });
  return (
    <div className="modal-wrap" style={{ zIndex: 1100 }}>
      <div className="scrim" />
      <form
        className="modal fx-modal"
        role="dialog"
        aria-label={source ? 'Tax credit' : 'NGN tax invoice'}
        style={{ maxWidth: 720, width: '96vw' }}
        onSubmit={e => {
          e.preventDefault();
          if (ready && !post.isPending) post.mutate();
        }}
      >
        <div className="modal-h">
          <h2>{source ? 'Credit for ' + source.invoiceNumber : 'New NGN tax invoice'}</h2>
          <span className="badge green">Version {rules.version}</span>
        </div>
        <div className="modal-b col" style={{ gap: 14 }}>
          <div className="muted">
            {rules.vatCode} {rules.vatBps / 100}% · {rules.whtCode} {rules.whtBps / 100}% · Effective {formatDisplayDate(rules.effectiveOn)}
          </div>
          {!source && (
            <div className="field">
              <span className="label">Customer</span>
              <CustomerSelect value={customerId} onChange={setCustomerId} />
            </div>
          )}
          <div className="grid2" style={{ gap: 12 }}>
            <div className="field">
              <span className="label">Issue date</span>
              <DatePicker value={issueDate} onChange={setIssueDate} required />
            </div>
            {source ? (
              <label className="field">
                <span className="label">Credit (% of original invoice)</span>
                <input className="input" inputMode="decimal" value={percentage} onChange={e => setPercentage(e.target.value)} required />
              </label>
            ) : (
              <div className="field">
                <span className="label">Due date</span>
                <DatePicker value={dueDate} onChange={setDueDate} presets="due" required />
              </div>
            )}
          </div>
          {source ? (
            <p>Outstanding {money(source.balanceDueMinor)}. One proportional credit is allowed. Apply it to this invoice after issue.</p>
          ) : (
            <>
              {rows.map((row, i) => {
                const change = (v: Partial<typeof row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...v } : r)));
                return (
                  <div key={i} className="col" style={{ gap: 8, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
                    <div className="grid2" style={{ gap: 10 }}>
                      <label className="field">
                        <span className="label">Item {i + 1}</span>
                        <input className="input" required maxLength={100} value={row.name} onChange={e => change({ name: e.target.value })} />
                      </label>
                      <label className="field">
                        <span className="label">Amount (NGN)</span>
                        <input className="input" required inputMode="decimal" value={row.amount} onChange={e => change({ amount: e.target.value })} />
                      </label>
                    </div>
                    <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
                      <select
                        aria-label={'VAT treatment ' + (i + 1)}
                        className="input"
                        style={{ width: 'auto' }}
                        value={row.treatment}
                        onChange={e => change({ treatment: e.target.value as typeof row.treatment })}
                      >
                        {Object.entries(vatTreatments).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                      {rules.whtBps > 0 && (
                        <label>
                          <input type="checkbox" checked={row.withhold} onChange={e => change({ withhold: e.target.checked })} /> Withhold on payment
                        </label>
                      )}
                      {rows.length > 1 && (
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
              <div>
                <button type="button" className="btn btn-secondary btn-sm" disabled={rows.length >= 50} onClick={() => setRows([...rows, blank()])}>
                  Add item
                </button>
              </div>
            </>
          )}
          <label className="field">
            <span className="label">{source ? 'Credit reason' : 'Notes (optional)'}</span>
            <textarea className="input" maxLength={source ? 500 : 2000} rows={2} required={!!source} value={notes} onChange={e => setNotes(e.target.value)} />
          </label>
          {preview && (
            <div>
              <div>
                Net {money(gross - vat)} · VAT {money(vat)} · <strong>Total {money(gross)}</strong>
              </div>
              {withheld > 0 && (
                <p>
                  On full payment, record {money(gross - withheld)} by bank transfer and {money(withheld)} withheld.
                </p>
              )}
            </div>
          )}
          {!ready && (
            <small className="muted">
              {source
                ? 'Check the credit, date, balance and reason.'
                : !input.success
                  ? !customerId
                    ? 'Select a customer to calculate totals.'
                    : input.error.issues[0]?.message
                  : 'Check the effective date and net payment.'}
            </small>
          )}
          <small className="muted">Issuing posts the document. Send it separately. Use a credit or void to correct an issued document.</small>
          {post.isError && <div role="alert">{post.error.message}</div>}
        </div>
        <div className="modal-f">
          <button type="button" disabled={post.isPending} className="btn btn-secondary" onClick={close}>
            Cancel
          </button>
          <button type="submit" disabled={!ready || post.isPending} className="btn btn-primary">
            {source ? 'Issue tax credit' : 'Issue tax invoice'}
          </button>
        </div>
      </form>
    </div>
  );
}
