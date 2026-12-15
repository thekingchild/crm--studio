import { issuePeriod, issuePeriods } from '../billing/issue-period.js';
import { correctablePayment } from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import { CheckCircle2, CreditCard, Download, ExternalLink, Eye, FileCheck2, Layers, Plus, Printer, RotateCcw, X, XCircle } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  canonicalDecimal,
  formatMoney,
  formatFxRate,
  parseFxRate,
  fxMinor,
  toCsv,
  statementMinor,
  withholdingFor,
  type WithholdingReceipt,
  fromMinorUnits,
  toMinorUnits,
  type InvoiceDto,
  type PaymentDto,
  type PaymentMethod,
  type WorkspaceBootstrapPayload,
} from '@crm-studio/shared';
import { CustomerSelect } from '../../components/CustomerSelect.js';
import { DatePicker, formatDisplayDate } from '../../components/DatePicker.js';
import { PaginationBar } from '../../components/PaginationBar.js';
import { SearchableSelect } from '../../components/SearchableSelect.js';
import { EmptyState } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import { useInvoices } from '../billing/useBilling.js';
import { useCustomers } from '../crm/useCrm.js';
import { useOfflinePaymentMethods, usePaymentMutations, usePayments } from './usePayments.js';

export function paymentStatusBadge(status: string): string {
  if (status === 'succeeded') return 'green';
  if (status === 'pending_verification' || status === 'partially_refunded' || status === 'pending') return 'amber';
  if (status === 'failed' || status === 'rejected' || status === 'refunded') return 'red';
  return '';
}

export function ManualPaymentModal({ invoices, defaultInvoiceId, onClose }: { invoices: InvoiceDto[]; defaultInvoiceId?: string; onClose: () => void }) {
  const { t, locale, day, date, money, decimal, parseMoney } = useLocale();
  const payableInvoices = invoices.filter(i => !['draft', 'void', 'cancelled'].includes(i.status) && i.balanceDueMinor > 0);
  const initialInv = defaultInvoiceId ? payableInvoices.find(i => i.id === defaultInvoiceId) : payableInvoices[0];

  const [invoiceId, setInvoiceId] = useState(initialInv?.id ?? '');
  const selectedInv = payableInvoices.find(i => i.id === invoiceId);
  const currency = selectedInv?.currency ?? 'NGN';

  const offlineQuery = useOfflinePaymentMethods(currency);
  const mut = usePaymentMutations();

  const [method, setMethod] = useState<PaymentMethod>('bank_transfer');
  const [offlineMethodId, setOfflineMethodId] = useState('');
  const [amountMajor, setAmountMajor] = useState(() => (initialInv ? decimal(initialInv.balanceDueMinor, initialInv.currency) : ''));
  const [paymentDate, setPaymentDate] = useState(() => day());
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');

  const base = useAuth().session?.workspace.defaultCurrency;
  const foreign = !!base && !!selectedInv && currency !== base;
  const [settlementRate, setSettlementRate] = useState('');
  const rate = parseFxRate(canonicalDecimal(settlementRate, locale));
  const taxable = Boolean(selectedInv?.liveTax?.eligibleMinor && selectedInv.liveTax.rules.whtBps);
  const amt = parseMoney(amountMajor, currency) ?? 0;
  const receipt = foreign && rate && amt > 0 ? Number(fxMinor(BigInt(amt), BigInt(rate), currency, base)) : 0;
  const booked = foreign && amt > 0 ? Number(fxMinor(BigInt(amt), BigInt(selectedInv.exchangeRateMicros), currency, base)) : 0;
  const invalidRate = foreign && (!rate || !Number.isSafeInteger(receipt) || !Number.isSafeInteger(booked) || amt <= 0 || amt > selectedInv.balanceDueMinor);
  const withheld = selectedInv ? withholdingFor(selectedInv, amt) : 0;
  const invalidAmount = amt <= 0 || !selectedInv || amt > selectedInv.balanceDueMinor || (taxable && amt <= withheld);
  function handleSelectInvoice(nextId: string) {
    setOfflineMethodId('');
    setInvoiceId(nextId);
    setSettlementRate('');
    const inv = payableInvoices.find(i => i.id === nextId);
    if (inv) {
      setAmountMajor(decimal(inv.balanceDueMinor, inv.currency));
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!invoiceId || invalidRate || invalidAmount) return;
    mut.recordManualPayment.mutate(
      {
        invoiceId,
        offlineMethodId: offlineMethodId || null,
        method: taxable ? 'bank_transfer' : method,
        amountMinor: amt - withheld,
        ...(taxable ? { withheldMinor: withheld } : {}),
        ...(foreign ? { settlementRateMicros: rate } : {}),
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
      <form onSubmit={submit} className="modal fx-modal" style={{ maxWidth: 560 }}>
        <div className="modal-h">
          <h2>{t('Record Manual Payment')}</h2>
          <button type="button" aria-label={t('Close')} className="ibtn ibtn-sm" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
        <div className="modal-b col" style={{ gap: 12 }}>
          <div className="field">
            <span className="label">{t('Invoice')}</span>
            <SearchableSelect
              options={payableInvoices.map(inv => ({
                value: inv.id,
                label: `${inv.invoiceNumber} — ${inv.customerName}`,
                subtitle: t('Balance due: {balance} · Due {date}', { balance: money(inv.balanceDueMinor, inv.currency), date: date(inv.dueDate) }),
                badge: t(inv.status.replaceAll('_', ' ')),
              }))}
              value={invoiceId}
              onChange={handleSelectInvoice}
              aria-label={selectedInv ? undefined : t('Invoice')}
              emptyText={t('No matching records found')}
              placeholder={t(payableInvoices.length === 0 ? 'No open invoices with balance due' : 'Search invoice # or customer…')}
              searchPlaceholder={t('Search by invoice number or customer name…')}
              disabled={payableInvoices.length === 0}
            />
          </div>
          <div className="grid2" style={{ gap: 10 }}>
            <div className="field">
              <label className="label" htmlFor="manual-method">
                {t('Payment Method')}
              </label>
              <select
                id="manual-method"
                className="input"
                value={taxable ? 'bank_transfer' : method}
                disabled={taxable}
                onChange={e => {
                  setMethod(e.target.value as PaymentMethod);
                  setOfflineMethodId('');
                }}
              >
                <option value="bank_transfer">{t('Bank Transfer')}</option>
                <option value="cash">{t('Cash')}</option>
                <option value="cheque">{t('Cheque')}</option>
                <option value="mobile_money">{t('Mobile Money')}</option>
                <option value="other">{t('Other')}</option>
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="manual-account">
                {t('Account / Channel (optional)')}
              </label>
              <select id="manual-account" className="input" value={offlineMethodId} onChange={e => setOfflineMethodId(e.target.value)}>
                <option value="">{t('None / General')}</option>
                {(offlineQuery.data?.methods ?? [])
                  .filter(m => m.isActive && m.methodType === (taxable ? 'bank_transfer' : method))
                  .map(m => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.currency})
                    </option>
                  ))}
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="manual-amount">
                {t(taxable ? 'Gross settlement' : 'Amount')} ({currency})
              </label>
              <input
                id="manual-amount"
                type="text"
                inputMode="decimal"
                className="input"
                value={amountMajor}
                onChange={e => setAmountMajor(e.target.value)}
                required
                aria-invalid={!!amountMajor && invalidAmount}
                aria-describedby="manual-amount-help"
              />
              <small id="manual-amount-help" aria-live="polite">
                {amountMajor && amt <= 0
                  ? t('Enter a positive amount, for example {example}.', { example: decimal(1234, currency) })
                  : amt > 0
                    ? money(amt, currency)
                    : null}
              </small>
            </div>
            <div className="field">
              <label className="label">{t('Payment Date')}</label>
              <DatePicker aria-label={[t('Payment Date'), date(paymentDate)].join(', ')} value={paymentDate} onChange={setPaymentDate} required />
            </div>
          </div>
          {foreign && (
            <div className="field">
              <label>
                <span className="label">{t('Settlement rate ({base} per {currency})', { base, currency })}</span>
                <input
                  className="input"
                  inputMode="decimal"
                  required
                  placeholder={t('Enter actual rate')}
                  value={settlementRate}
                  onChange={e => setSettlementRate(e.target.value)}
                />
              </label>
              <small>
                {t('Invoice booked at {rate} {base} per {currency}. Enter up to six decimal places.', {
                  base,
                  currency,
                  rate: formatFxRate(selectedInv.exchangeRateMicros).replace('.', locale === 'fr-FR' ? ',' : '.'),
                })}
              </small>
              {settlementRate &&
                (invalidRate ? (
                  <small role="alert">{t('Check the settlement rate and amount against the invoice.')}</small>
                ) : (
                  <strong>
                    {t('Receipt')} {money(receipt, base)} · {t(receipt >= booked ? 'Exchange gain' : 'Exchange loss')} {money(Math.abs(receipt - booked), base)}
                  </strong>
                ))}
            </div>
          )}
          {taxable && (
            <div>
              {amt > withheld && amt <= selectedInv!.balanceDueMinor ? (
                <>
                  <strong>
                    {t('Bank receipt')} {money(amt - withheld, currency)}
                  </strong>{' '}
                  · {t('Withheld')} {money(withheld, currency)}
                  <p className="muted">{t('Confirm both amounts. Reversing this receipt will also reverse the withholding.')}</p>
                </>
              ) : (
                <p role="alert">{t('Check the gross amount and invoice balance.')}</p>
              )}
            </div>
          )}
          <div className="field">
            <label className="label" htmlFor="manual-ref">
              {t(taxable ? 'Transaction Reference (required)' : 'Transaction Reference / Narration')}
            </label>
            <input
              className="input"
              id="manual-ref"
              required={taxable}
              placeholder={t('e.g. NIP-8849201 or Receipt #12')}
              value={reference}
              onChange={e => setReference(e.target.value)}
            />
          </div>
          <div className="field">
            <label className="label" htmlFor="manual-notes">
              {t('Notes (optional)')}
            </label>
            <textarea id="manual-notes" className="input" rows={2} value={notes} onChange={e => setNotes(e.target.value)} />
          </div>
        </div>
        <div className="modal-f">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="submit" className="btn btn-primary" disabled={mut.recordManualPayment.isPending || !invoiceId || invalidAmount || invalidRate}>
            <CheckCircle2 size={14} /> {t('Record & Issue Receipt')}
          </button>
        </div>
      </form>
    </div>
  );
}

export function LumpSumPaymentModal({ invoices, defaultCustomerId, onClose }: { invoices: InvoiceDto[]; defaultCustomerId?: string; onClose: () => void }) {
  const { can, session } = useAuth();
  const canIssueCredit = can('credit_notes:write');
  const customersQuery = useCustomers();
  const customers = customersQuery.data?.customers ?? [];
  const payable = invoices.filter(i => !['draft', 'void', 'cancelled'].includes(i.status) && i.balanceDueMinor > 0);
  const initialCustomerId = defaultCustomerId || payable[0]?.customerId || customers[0]?.id || '';

  const [customerId, setCustomerId] = useState(initialCustomerId);
  const customerOpenAll = payable
    .filter(i => i.customerId === customerId)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.createdAt.localeCompare(b.createdAt));

  const currenciesForCustomer = Array.from(new Set(customerOpenAll.map(i => i.currency)));
  const selectedCustObj = customers.find(c => c.id === customerId);
  const [currency, setCurrency] = useState(() => currenciesForCustomer[0] || selectedCustObj?.currency || 'NGN');

  const activeCurrency = currenciesForCustomer.includes(currency) ? currency : currenciesForCustomer[0] || selectedCustObj?.currency || 'NGN';
  const base = session?.workspace.defaultCurrency;
  const foreign = !!base && base !== activeCurrency;
  const [batchRate, setBatchRate] = useState('');
  const rate = parseFxRate(batchRate);
  const openInvoices = customerOpenAll.filter(i => i.currency === activeCurrency);

  const offlineQuery = useOfflinePaymentMethods(activeCurrency);
  const mut = usePaymentMutations();

  const [method, setMethod] = useState<PaymentMethod>('bank_transfer');
  const [offlineMethodId, setOfflineMethodId] = useState('');
  const [totalAmountMajor, setTotalAmountMajor] = useState('');
  const [paymentDate, setPaymentDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [createCreditForOverpayment, setCreateCreditForOverpayment] = useState(false);
  const [allocMajors, setAllocMajors] = useState<Record<string, string>>({});

  function handleCustomerChange(nextId: string) {
    setOfflineMethodId('');
    setCustomerId(nextId);
    setBatchRate('');
    setAllocMajors({});
    setTotalAmountMajor('');
    setCreateCreditForOverpayment(false);
    const nextOpen = payable.filter(i => i.customerId === nextId);
    const nextCust = customers.find(c => c.id === nextId);
    setCurrency(nextOpen[0]?.currency || nextCust?.currency || 'NGN');
  }

  function autoAllocateFifo() {
    let remainingMinor = statementMinor(totalAmountMajor, activeCurrency) ?? 0;
    if (remainingMinor <= 0) {
      remainingMinor = openInvoices.reduce((s, inv) => s + inv.balanceDueMinor, 0);
      setTotalAmountMajor(String(fromMinorUnits(remainingMinor, activeCurrency)));
    }
    const nextMap: Record<string, string> = {};
    for (const inv of openInvoices) {
      if (remainingMinor <= 0) break;
      const take = Math.min(remainingMinor, inv.balanceDueMinor);
      if (take > 0) {
        nextMap[inv.id] = String(fromMinorUnits(take, activeCurrency));
        remainingMinor -= take;
      }
    }
    setAllocMajors(nextMap);
  }

  const totalMinor = Math.max(0, statementMinor(totalAmountMajor, activeCurrency) ?? 0);
  const allocationsMinor = openInvoices
    .map(inv => ({
      invoiceId: inv.id,
      amountMinor: statementMinor(allocMajors[inv.id] ?? '', activeCurrency) ?? 0,
    }))
    .filter(a => a.amountMinor > 0);
  const totalAllocatedMinor = allocationsMinor.reduce((s, a) => s + a.amountMinor, 0);
  const excessMinor = Math.max(0, totalMinor - totalAllocatedMinor);
  const overAllocated = totalAllocatedMinor > totalMinor;
  const invalidAllocations = openInvoices.some(inv => {
    const value = allocMajors[inv.id];
    if (!value) return false;
    const amount = statementMinor(value, activeCurrency);
    return amount === null || amount < 0 || amount > inv.balanceDueMinor;
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!customerId || totalMinor <= 0 || (excessMinor > 0 && !createCreditForOverpayment) || overAllocated || invalidAllocations || (foreign && !rate)) return;
    mut.recordLumpSumPayment.mutate(
      {
        customerId,
        method,
        offlineMethodId: offlineMethodId || null,
        totalAmountMinor: totalMinor,
        currency: activeCurrency,
        ...(foreign && rate ? { settlementRateMicros: rate } : {}),
        paymentDate,
        reference: reference.trim(),
        payerName: selectedCustObj?.companyName || '',
        payerEmail: selectedCustObj?.email || '',
        notes: notes.trim(),
        allocations: allocationsMinor,
        autoAllocateFifo: false,
        createCreditForOverpayment,
      },
      { onSuccess: onClose },
    );
  }

  return (
    <div className="modal-wrap">
      <div className="scrim" onClick={onClose} />
      <form onSubmit={submit} className="modal fx-modal" style={{ maxWidth: 680 }}>
        <div className="modal-h">
          <div className="row" style={{ gap: 8 }}>
            <Layers size={16} />
            <h2>Record Lump-Sum Multi-Invoice Payment</h2>
          </div>
          <button type="button" className="ibtn ibtn-sm" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
        <div className="modal-b col" style={{ gap: 12, maxHeight: '72vh', overflowY: 'auto' }}>
          <div className="grid2" style={{ gap: 10 }}>
            <div className="field">
              <label className="label">Customer *</label>
              <CustomerSelect customers={customers} value={customerId} onChange={handleCustomerChange} />
            </div>
            <div className="field">
              <label className="label">Total Amount Received ({activeCurrency}) *</label>
              <div className="row" style={{ gap: 6 }}>
                <input
                  type="number"
                  step="any"
                  min="0.01"
                  className="input grow"
                  placeholder="0.00"
                  value={totalAmountMajor}
                  onChange={e => setTotalAmountMajor(e.target.value)}
                  required
                />
                {currenciesForCustomer.length > 1 && (
                  <select
                    className="input"
                    style={{ width: 84 }}
                    value={activeCurrency}
                    onChange={e => {
                      setOfflineMethodId('');
                      setCurrency(e.target.value);
                      setBatchRate('');
                      setAllocMajors({});
                      setTotalAmountMajor('');
                      setCreateCreditForOverpayment(false);
                    }}
                  >
                    {currenciesForCustomer.map(c => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>
            <div className="field">
              <label className="label">Payment Method</label>
              <select
                className="input"
                value={method}
                onChange={e => {
                  setMethod(e.target.value as PaymentMethod);
                  setOfflineMethodId('');
                }}
              >
                <option value="bank_transfer">Bank Transfer</option>
                <option value="cash">Cash</option>
                <option value="cheque">Cheque</option>
                <option value="mobile_money">Mobile Money</option>
                <option value="other">Other</option>
              </select>
            </div>
            <div className="field">
              <label className="label">Payment Date</label>
              <DatePicker value={paymentDate} onChange={setPaymentDate} required />
            </div>
            {(offlineQuery.data?.methods.length ?? 0) > 0 && (
              <div className="field">
                <label className="label">Receiving Bank / Account</label>
                <select className="input" value={offlineMethodId} onChange={e => setOfflineMethodId(e.target.value)}>
                  <option value="">Unspecified account</option>
                  {(offlineQuery.data?.methods ?? [])
                    .filter(m => m.isActive && m.methodType === method)
                    .map(m => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.currency})
                      </option>
                    ))}
                </select>
              </div>
            )}
            <div className="field">
              <label className="label">Bank Reference / Receipt #</label>
              <input className="input" placeholder="Auto-generated if blank" value={reference} onChange={e => setReference(e.target.value)} />
            </div>
          </div>

          {foreign && (
            <label className="field">
              <span className="label">
                Settlement rate ({base} per {activeCurrency})
              </span>
              <input
                required
                className="input"
                inputMode="decimal"
                value={batchRate}
                onChange={e => setBatchRate(e.target.value)}
                placeholder="Up to 6 decimal places"
              />
              <small>One receipt rate applies to every allocation and any overpayment credit.</small>
            </label>
          )}
          {invalidAllocations && <p role="alert">Check each allocation’s precision and remaining invoice balance.</p>}
          {/* Open Invoices Allocation Table */}
          <div className="panel" style={{ padding: 12, background: 'var(--surface-2)' }}>
            <div className="row" style={{ gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 12.5 }}>Open Invoices ({openInvoices.length})</strong>
              <span className="sp" />
              <button type="button" className="btn btn-secondary btn-sm" onClick={autoAllocateFifo} disabled={openInvoices.length === 0}>
                Auto-Allocate (Oldest First)
              </button>
            </div>
            {openInvoices.length === 0 ? (
              <div className="muted" style={{ fontSize: 12.5, padding: '8px 0' }}>
                No open invoices in {activeCurrency} for this customer. Total payment can still be recorded as an Overpayment Credit Note.
              </div>
            ) : (
              <div className="col" style={{ gap: 6, maxHeight: 190, overflowY: 'auto' }}>
                {openInvoices.map(inv => (
                  <div key={inv.id} className="row" style={{ gap: 8, fontSize: 12.5, alignItems: 'center' }}>
                    <div className="grow" style={{ minWidth: 0 }}>
                      <strong style={{ fontFamily: 'var(--font-mono)' }}>{inv.invoiceNumber}</strong> <span className="muted">Due {inv.dueDate}</span> · Balance{' '}
                      <strong>{formatMoney(inv.balanceDueMinor, inv.currency)}</strong>
                    </div>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      max={fromMinorUnits(inv.balanceDueMinor, inv.currency)}
                      className="input"
                      style={{ width: 130, height: 30, fontSize: 12.5 }}
                      placeholder="0.00"
                      value={allocMajors[inv.id] ?? ''}
                      onChange={e => setAllocMajors(prev => ({ ...prev, [inv.id]: e.target.value }))}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Live Allocation Breakdown */}
          <div className="panel" style={{ padding: '10px 12px', fontSize: 12.5 }}>
            <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
              <span>
                Received: <strong>{formatMoney(totalMinor, activeCurrency)}</strong>
              </span>
              <span>
                Allocated: <strong style={{ color: overAllocated ? 'var(--red)' : 'var(--green)' }}>{formatMoney(totalAllocatedMinor, activeCurrency)}</strong>
              </span>
              <span>
                Excess / Overpayment: <strong>{formatMoney(excessMinor, activeCurrency)}</strong>
              </span>
            </div>
            {overAllocated && (
              <div style={{ color: 'var(--red)', fontSize: 12, marginTop: 4 }}>
                Allocated amounts exceed total payment received. Reduce one or more allocations.
              </div>
            )}
            {canIssueCredit ? (
              <label className="row" style={{ gap: 6, marginTop: 8, cursor: 'pointer' }}>
                <input type="checkbox" checked={createCreditForOverpayment} onChange={e => setCreateCreditForOverpayment(e.target.checked)} />
                <span>Issue a funded credit note for the unallocated amount ({formatMoney(excessMinor, activeCurrency)})</span>
              </label>
            ) : excessMinor > 0 ? (
              <p className="muted">Allocate the full amount or ask a staff member with credit note permission to record the overpayment.</p>
            ) : null}
          </div>

          <div className="field">
            <label className="label">Notes (optional)</label>
            <input className="input" placeholder="e.g. Q4 consolidated wire settlement" value={notes} onChange={e => setNotes(e.target.value)} />
          </div>
        </div>
        <div className="modal-f">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={
              mut.recordLumpSumPayment.isPending ||
              invalidAllocations ||
              (foreign && !rate) ||
              !customerId ||
              totalMinor <= 0 ||
              overAllocated ||
              (excessMinor > 0 && !createCreditForOverpayment)
            }
          >
            <CheckCircle2 size={14} /> Settle &amp; Issue Receipts
          </button>
        </div>
      </form>
    </div>
  );
}

export function PaymentDetailModal({
  payment,
  canApprove,
  canRefund,
  onClose,
  onApprove,
  onReject,
  onRefund,
  onReconcileRefund,
  onRecordNoTransfer,
  reconcilingRefund,
}: {
  payment: PaymentDto;
  canApprove: boolean;
  canRefund: boolean;
  onClose: () => void;
  onApprove?: (p: PaymentDto) => void;
  onReject?: (p: PaymentDto) => void;
  onRefund?: (p: PaymentDto) => void;
  onReconcileRefund?: (p: PaymentDto, providerRefundId?: string) => void;
  onRecordNoTransfer?: (p: PaymentDto, requestId: string, processorCaseReference: string) => void;
  reconcilingRefund?: boolean;
}) {
  const [viewTab, setViewTab] = useState<'details' | 'receipt'>('details');
  const [receiptHtml, setReceiptHtml] = useState<string>('');
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [providerRefundId, setProviderRefundId] = useState('');
  const [processorCaseReference, setProcessorCaseReference] = useState('');
  const openRefund = payment.unresolvedRefund;
  const { can } = useAuth();
  const showAccounts = can('accounting:read') && can('payments:read') && ['succeeded', 'refunded', 'partially_refunded'].includes(payment.status);
  const postings = useQuery({
    queryKey: ['accounting', 'payment-postings', payment.id, payment.refundedMinor],
    enabled: showAccounts,
    queryFn: () =>
      apiFetch<{ id: string; voucher: string; currency: string; postingDate: string; lines: { account: string; debitMinor: number; creditMinor: number }[] }[]>(
        '/api/v1/accounting/payment-postings/' + payment.id,
      ),
  });
  const processorPayment = payment.provider === 'paystack' || payment.provider === 'flutterwave';
  const hasReceipt = Boolean(payment.receiptNumber && ['succeeded', 'partially_refunded', 'refunded'].includes(payment.status));
  const refundable = Math.max(0, payment.amountMinor - payment.refundedMinor);

  useEffect(() => {
    if (viewTab !== 'receipt' || !hasReceipt) return;
    let cancelled = false;
    setReceiptLoading(true);
    fetch(`/api/v1/payments/${payment.id}/receipt/html`, { credentials: 'include' })
      .then(r => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(html => {
        if (!cancelled) setReceiptHtml(html);
      })
      .catch(() => {
        if (!cancelled) setReceiptHtml('<p style="padding:20px;font-family:sans-serif;color:#b91c1c;">Unable to load receipt preview.</p>');
      })
      .finally(() => {
        if (!cancelled) setReceiptLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [viewTab, hasReceipt, payment.id]);

  return (
    <div className="modal-wrap">
      <div className="scrim" onClick={onClose} />
      <div className="modal fx-modal" style={{ maxWidth: 820, width: '94vw', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}>
        <div className="modal-h">
          <div className="row" style={{ gap: 10 }}>
            <h2 style={{ margin: 0 }}>{payment.receiptNumber ? `Receipt ${payment.receiptNumber}` : `Payment ${payment.reference}`}</h2>
            <span className={`badge ${paymentStatusBadge(payment.status)}`}>{payment.status.replace('_', ' ')}</span>
          </div>
          <button type="button" className="ibtn ibtn-sm" onClick={onClose} aria-label="Close">
            <X size={15} />
          </button>
        </div>

        <div className="row" style={{ gap: 8, padding: '8px 18px', borderBottom: '1px solid var(--divider)', flexWrap: 'wrap' }}>
          <button type="button" className={`btn btn-sm ${viewTab === 'details' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setViewTab('details')}>
            Payment Details
          </button>
          {hasReceipt && (
            <button type="button" className={`btn btn-sm ${viewTab === 'receipt' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setViewTab('receipt')}>
              <Eye size={13} /> Receipt Preview
            </button>
          )}
          <span className="sp" />
          {hasReceipt && (
            <>
              <a href={`/api/v1/payments/${payment.id}/receipt/html`} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
                <Printer size={13} /> Print View
              </a>
              <a href={`/api/v1/payments/${payment.id}/receipt/pdf`} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
                <Download size={13} /> Download PDF
              </a>
            </>
          )}
        </div>

        <div className="modal-b" style={{ overflowY: 'auto', flex: 1 }}>
          {viewTab === 'receipt' && hasReceipt ? (
            receiptLoading ? (
              <div style={{ padding: 32, textAlign: 'center', color: 'var(--text-3)' }}>Loading receipt preview…</div>
            ) : (
              <iframe
                srcDoc={receiptHtml}
                title={`Receipt ${payment.receiptNumber}`}
                style={{ width: '100%', height: 540, border: '1px solid var(--border)', borderRadius: 8, background: '#ffffff' }}
              />
            )
          ) : (
            <div className="col" style={{ gap: 16 }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                  gap: 12,
                  padding: 14,
                  borderRadius: 10,
                  background: 'var(--surface-2)',
                  border: '1px solid var(--border)',
                }}
              >
                <div>
                  <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 700 }}>
                    Payment Principal
                  </div>
                  <div style={{ fontSize: 20, fontWeight: 800, marginTop: 2 }}>{formatMoney(payment.amountMinor, payment.currency)}</div>
                </div>
                <div>
                  <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 700 }}>
                    Payment Date
                  </div>
                  <div style={{ fontSize: 14, fontWeight: 600, marginTop: 4 }}>{payment.paymentDate}</div>
                </div>
                <div>
                  <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 700 }}>
                    Channel &amp; Method
                  </div>
                  <div style={{ fontSize: 13.5, fontWeight: 600, marginTop: 4, textTransform: 'capitalize' }}>
                    {payment.provider} · {payment.method.replace('_', ' ')}
                    {payment.offlineMethodName && ' · ' + payment.offlineMethodName}
                  </div>
                </div>
                {payment.refundedMinor > 0 && (
                  <div>
                    <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 700 }}>
                      Refunded
                    </div>
                    <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--red)', marginTop: 4 }}>
                      -{formatMoney(payment.refundedMinor, payment.currency)}
                    </div>
                  </div>
                )}
              </div>

              <Certificate key={payment.id} payment={payment} />
              <div className="grid2" style={{ gap: 12, fontSize: 13 }}>
                <div style={{ padding: 12, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface-2)' }} className="col">
                  <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 700, marginBottom: 6 }}>
                    Customer &amp; Payer
                  </div>
                  <div>
                    <span className="muted">Customer:</span> <strong>{payment.customerName || '—'}</strong>
                  </div>
                  <div>
                    <span className="muted">Payer Name:</span> <strong>{payment.payerName || '—'}</strong>
                  </div>
                  <div>
                    <span className="muted">Payer Email:</span> <strong>{payment.payerEmail || '—'}</strong>
                  </div>
                  <div>
                    <span className="muted">Invoice #:</span> <code style={{ fontWeight: 600 }}>{payment.invoiceNumber || payment.invoiceId}</code>
                  </div>
                </div>
                <div style={{ padding: 12, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface-2)' }} className="col">
                  <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 700, marginBottom: 6 }}>
                    Transaction Audit
                  </div>
                  <div>
                    <span className="muted">Receipt #:</span> <code>{payment.receiptNumber || 'Not issued'}</code>
                  </div>
                  <div>
                    <span className="muted">Reference:</span> <code>{payment.reference}</code>
                  </div>
                  {payment.providerTransactionId && (
                    <div>
                      <span className="muted">Gateway TXN:</span> <code>{payment.providerTransactionId}</code>
                    </div>
                  )}
                  {payment.gatewayCapture && payment.gatewayCapture.customerFeeMinor > 0 && (
                    <>
                      <div>
                        <span className="muted">Customer charged</span> {formatMoney(payment.gatewayCapture.chargedMinor, payment.currency)}
                      </div>
                      <div>
                        <span className="muted">Customer gateway fee</span> {formatMoney(payment.gatewayCapture.customerFeeMinor, payment.currency)}
                      </div>
                    </>
                  )}
                  {payment.feeMinor > 0 && (
                    <div>
                      <span className="muted">Merchant gateway fee</span> {formatMoney(payment.feeMinor, payment.currency)}
                    </div>
                  )}
                  <div>
                    <span className="muted">Recorded:</span> {new Date(payment.createdAt).toLocaleString()}
                  </div>
                  {payment.verifiedAt && (
                    <div>
                      <span className="muted">Verified:</span> {new Date(payment.verifiedAt).toLocaleString()}
                    </div>
                  )}
                </div>
              </div>

              {showAccounts && (
                <section className="panel col" style={{ padding: 12, gap: 10 }}>
                  <strong>Posted accounts</strong>
                  {postings.isPending ? (
                    <small>Loading entries…</small>
                  ) : postings.error ? (
                    <small role="alert">{postings.error.message}</small>
                  ) : !postings.data.length ? (
                    <small>No posted journal yet.</small>
                  ) : (
                    postings.data.map(entry => (
                      <div key={entry.id}>
                        <small className="muted">
                          {entry.voucher} · {entry.postingDate}
                        </small>
                        {entry.lines.map((line, i) => (
                          <div key={i} className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 4 }}>
                            <span>{line.account}</span>
                            <strong>
                              {line.debitMinor ? 'Debit' : 'Credit'} {formatMoney(line.debitMinor || line.creditMinor, entry.currency)}
                            </strong>
                          </div>
                        ))}
                      </div>
                    ))
                  )}
                </section>
              )}
              {payment.notes && (
                <div style={{ padding: 12, borderRadius: 8, border: '1px solid var(--border)' }}>
                  <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 700, marginBottom: 4 }}>
                    Notes
                  </div>
                  <div style={{ fontSize: 13, whiteSpace: 'pre-line' }}>{payment.notes}</div>
                </div>
              )}

              {payment.rejectionReason && (
                <div style={{ padding: 12, borderRadius: 8, border: '1px solid var(--red)', background: 'var(--red-soft)' }}>
                  <strong style={{ fontSize: 12.5, color: 'var(--red)' }}>Rejection Reason:</strong>
                  <div style={{ fontSize: 13, marginTop: 2 }}>{payment.rejectionReason}</div>
                </div>
              )}

              {payment.proofFileUrl && (
                <div style={{ padding: 12, borderRadius: 8, border: '1px solid var(--border)' }}>
                  <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                    <span className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 700 }}>
                      Payment Proof ({payment.proofFileName || 'Attachment'})
                    </span>
                    <a href={payment.proofFileUrl} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
                      <ExternalLink size={12} /> Open Proof
                    </a>
                  </div>
                  {payment.proofFileMime?.startsWith('image/') && (
                    <img
                      src={payment.proofFileUrl}
                      alt={payment.proofFileName || 'Payment proof'}
                      style={{ maxWidth: '100%', maxHeight: 280, borderRadius: 6, objectFit: 'contain' }}
                    />
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="modal-f">
          {payment.status === 'pending_verification' && canApprove && onApprove && (
            <button type="button" className="btn btn-primary" onClick={() => onApprove(payment)}>
              <CheckCircle2 size={14} /> Approve &amp; Issue Receipt
            </button>
          )}
          {payment.status === 'pending_verification' && canApprove && onReject && (
            <button type="button" className="btn btn-secondary" onClick={() => onReject(payment)}>
              <XCircle size={14} /> Reject Proof
            </button>
          )}
          {payment.metadata.unappliedCapture === true && <span className="muted">Captured funds held as unapplied customer credit</span>}
          {openRefund && (
            <>
              <span className="muted">Refund awaiting confirmation ({formatMoney(openRefund.amountMinor, payment.currency)})</span>
              {canRefund && onReconcileRefund && (
                <>
                  {!openRefund.providerRefundId && (
                    <input
                      aria-label="Processor refund ID"
                      placeholder="Processor refund ID"
                      className="input"
                      inputMode="numeric"
                      value={providerRefundId}
                      onChange={event => setProviderRefundId(event.target.value)}
                    />
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={reconcilingRefund || Boolean(providerRefundId.trim() && !/^\d+$/.test(providerRefundId.trim()))}
                    onClick={() => onReconcileRefund(payment, openRefund.providerRefundId ?? (providerRefundId.trim() || undefined))}
                  >
                    Check Refund Status
                  </button>
                </>
              )}
              {!openRefund.providerRefundId && onRecordNoTransfer && (
                <details>
                  <summary>Record processor-confirmed no transfer</summary>
                  <label>
                    Processor support case
                    <input className="input" value={processorCaseReference} onChange={event => setProcessorCaseReference(event.target.value)} maxLength={128} />
                  </label>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={reconcilingRefund || processorCaseReference.trim().length < 4}
                    onClick={() => onRecordNoTransfer(payment, openRefund.requestId, processorCaseReference.trim())}
                  >
                    Record no transfer
                  </button>
                </details>
              )}
            </>
          )}
          {!openRefund &&
            canRefund &&
            processorPayment &&
            ['succeeded', 'partially_refunded'].includes(payment.status) &&
            refundable > 0 &&
            onReconcileRefund && (
              <details>
                <summary>Reconcile a processor refund</summary>
                <label>
                  Processor refund ID
                  <input className="input" inputMode="numeric" value={providerRefundId} onChange={event => setProviderRefundId(event.target.value)} />
                </label>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={reconcilingRefund || !/^\d+$/.test(providerRefundId.trim())}
                  onClick={() => onReconcileRefund(payment, providerRefundId.trim())}
                >
                  Check Refund Status
                </button>
              </details>
            )}
          {!openRefund && canRefund && ['succeeded', 'partially_refunded'].includes(payment.status) && refundable > 0 && onRefund && (
            <button type="button" className="btn btn-secondary" onClick={() => onRefund(payment)}>
              <RotateCcw size={14} /> Issue Refund
            </button>
          )}
          <span className="sp" />
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

export function PaymentsPage({ data, initialPaymentId }: { data: WorkspaceBootstrapPayload; initialPaymentId?: string }) {
  const { t, money, date, day, parseMoney, decimal } = useLocale();
  const [period, setPeriod] = useState('');
  const [range, setRange] = useState({ from: '', to: '' });
  const [correction, setCorrection] = useState<{ payment: PaymentDto; remove: boolean; amount: string; notes: string; reason: string }>();
  const { can, session } = useAuth();
  const canWrite = can('payments:write');
  const canApprove = can('payments:approve');
  const canRefund = can('payments:refund');
  const [statusFilter, setStatusFilter] = useState('');
  const [searchText, setSearchText] = useState('');
  const [sortOption, setSortOption] = useState('paymentDate:desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [showManual, setShowManual] = useState(false);
  const [showLumpSum, setShowLumpSum] = useState(false);
  const [viewTargetId, setViewTarget] = useState<string | null>(initialPaymentId ?? null);
  const [rejectTarget, setRejectTarget] = useState<PaymentDto | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [refundTarget, setRefundTarget] = useState<PaymentDto | null>(null);
  const [refundAmountMajor, setRefundAmountMajor] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [refundRequestId, setRefundRequestId] = useState('');

  const [sortBy, sortDir] = sortOption.split(':') as [string, 'asc' | 'desc'];
  const allPaymentsQuery = usePayments();
  const filteredQuery = usePayments({
    ...range,
    ...(statusFilter ? { status: statusFilter } : {}),
    ...(searchText.trim() ? { search: searchText.trim() } : {}),
    sortBy,
    sortDir,
    page,
    pageSize,
  });
  const invoicesQuery = useInvoices();
  const mut = usePaymentMutations();

  const allPayments = allPaymentsQuery.data?.payments ?? [];
  const certificates = allPayments.flatMap(p => {
    const held = p.metadata.withholding as WithholdingReceipt | undefined;
    if (!held?.withheldMinor || !['succeeded', 'refunded'].includes(p.status)) return [];
    return [{ p, held, status: p.status === 'refunded' ? 'Reversed' : held.certificate ? 'Recorded' : 'Pending' }];
  });
  function exportCertificates() {
    const csv = toCsv(
      [
        'Payment date',
        'Invoice',
        'Receipt',
        'Reference',
        'Customer',
        'Version',
        'Code',
        'Gross (kobo)',
        'Bank (kobo)',
        'Withheld (kobo)',
        'Status',
        'Certificate',
        'Certificate date',
        'Reversed on',
      ],
      certificates.map(({ p, held, status }) => [
        p.paymentDate,
        p.invoiceNumber,
        p.receiptNumber,
        p.reference,
        p.customerName,
        held.version,
        held.code,
        held.grossMinor,
        p.amountMinor,
        held.withheldMinor,
        status,
        held.certificate?.number,
        held.certificate?.date,
        p.refundedAt?.slice(0, 10),
      ]),
    );
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    link.download = 'NGN-withholding-certificates.csv';
    link.click();
    URL.revokeObjectURL(link.href);
  }
  const listedPayment = allPayments.find(payment => payment.id === viewTargetId);
  const paymentDetail = useQuery({
    queryKey: ['payments', 'detail', viewTargetId],
    queryFn: () => apiFetch<{ payment: PaymentDto }>(`/api/v1/payments/${encodeURIComponent(viewTargetId!)}`),
    enabled: Boolean(viewTargetId) && !listedPayment,
  });
  const viewTarget = listedPayment ?? paymentDetail.data?.payment ?? null;
  const payments = filteredQuery.data?.payments ?? [];
  const invoices = invoicesQuery.data?.invoices ?? [];

  const metrics = filteredQuery.data?.metrics;
  const pendingCount = metrics?.pending ?? 0;
  function metric(key: 'net' | 'refunded') {
    if (!metrics) return '—';
    return metrics.totals.length
      ? metrics.totals.map(row => (
          <div key={row.currency}>
            {money(row[key], row.currency)} <small className="muted">{row.currency}</small>
          </div>
        ))
      : money(0, data.workspace.defaultCurrency);
  }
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
      { id: refundTarget.id, amountMinor: amt, reason: refundReason.trim(), requestId: refundRequestId },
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
          <h1>{t('Payments Ledger')}</h1>
          <p>{t('Review receipts, verify payments and track refunds. Totals use the original payment date and include all matching pages.')}</p>
        </div>
        <div className="acts">
          {certificates.length > 0 && (
            <button className="btn btn-secondary" type="button" onClick={exportCertificates}>
              <Download size={14} /> All WHT certificates CSV ({certificates.filter(c => c.status === 'Pending').length} pending)
            </button>
          )}
          {canWrite && (
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setShowLumpSum(true)}>
                <Layers size={14} /> {t('Lump-Sum Payment')}
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setShowManual(true)}>
                <Plus size={14} /> {t('Record Manual Payment')}
              </button>
            </>
          )}
        </div>
      </div>

      {/* KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 16 }}>
        <div className="panel" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 12 }}>
            {t('Net Collected')}
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{metric('net')}</div>
        </div>
        <div className="panel" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 12 }}>
            {t('Pending Proof Verification')}
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4, color: pendingCount > 0 ? 'var(--amber)' : 'inherit' }}>{metrics?.pending ?? '—'}</div>
        </div>
        <div className="panel" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 12 }}>
            {t('Online Gateway Settlements')}
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{metrics?.online ?? '—'}</div>
        </div>
        <div className="panel" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 12 }}>
            {t('Total Refunded')}
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{metric('refunded')}</div>
        </div>
      </div>

      {/* Status Filter Pills + Search & Sort */}
      <div className="row" style={{ gap: 6, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        {(['', 'pending_verification', 'succeeded', 'partially_refunded', 'refunded', 'rejected', 'failed', 'pending'] as const).map(st => (
          <button
            key={st || 'all'}
            type="button"
            className={`btn btn-sm ${statusFilter === st ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => {
              setStatusFilter(st);
              setPage(1);
            }}
          >
            {st ? t(st.replace('_', ' ')) : t('All')}
            {st === 'pending_verification' && pendingCount > 0 ? ` (${pendingCount})` : ''}
          </button>
        ))}
        <span className="sp" />
        <select
          className="input"
          aria-label="Payment dates"
          style={{ width: 'auto' }}
          value={period}
          onChange={e => {
            setPeriod(e.target.value);
            setRange(issuePeriod(e.target.value, day()));
            setPage(1);
          }}
        >
          {Object.entries(issuePeriods).map(([k, v]) => (
            <option key={k} value={k}>
              {t(v)}
            </option>
          ))}
        </select>
        {period === 'custom' && (
          <>
            <DatePicker
              aria-label="From payment date"
              value={range.from}
              onChange={from => {
                setRange({ ...range, from });
                setPage(1);
              }}
            />{' '}
            –{' '}
            <DatePicker
              aria-label="Through payment date"
              value={range.to}
              onChange={to => {
                setRange({ ...range, to });
                setPage(1);
              }}
            />
          </>
        )}
        <input
          className="input"
          style={{ width: 190, height: 30, fontSize: 12.5 }}
          placeholder={t('Search receipt, ref, client, or email…')}
          value={searchText}
          onChange={e => {
            setSearchText(e.target.value);
            setPage(1);
          }}
        />
        <select
          className="input"
          aria-label="Sort payments"
          style={{ width: 'auto', height: 30, fontSize: 12.5 }}
          value={sortOption}
          onChange={e => {
            setSortOption(e.target.value);
            setPage(1);
          }}
        >
          <option value="paymentDate:desc">{t('Date: Newest')}</option>
          <option value="paymentDate:asc">{t('Date: Oldest')}</option>
          <option value="amountMinor:desc">{t('Amount: High → Low')}</option>
          <option value="customerName:asc">Customer A–Z</option>
          <option value="customerName:desc">Customer Z–A</option>
          <option value="receiptNumber:desc">Receipt number ↓</option>
          <option value="receiptNumber:asc">Receipt number ↑</option>
          <option value="amountMinor:asc">{t('Amount: Low → High')}</option>
        </select>
      </div>

      {/* Ledger Table */}
      <section className="panel">
        {filteredQuery.isPending ? (
          <p>Loading payments…</p>
        ) : filteredQuery.error ? (
          <p role="alert">{filteredQuery.error.message}</p>
        ) : payments.length === 0 ? (
          <EmptyState
            icon={<CreditCard size={20} />}
            title={t('No matching payments')}
            text={t('Try a different date range or clear the search and status filters.')}
          />
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="perm-t" style={{ minWidth: 920 }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', paddingLeft: 14 }}>{t('Receipt / Ref')}</th>
                  <th style={{ textAlign: 'left' }}>{t('Invoice & Customer')}</th>
                  <th style={{ textAlign: 'left' }}>{t('Channel')}</th>
                  <th style={{ textAlign: 'left' }}>{t('Status')}</th>
                  <th style={{ textAlign: 'left' }}>{t('Date')}</th>
                  <th style={{ textAlign: 'right' }}>{t('Amount')}</th>
                  <th style={{ textAlign: 'right', paddingRight: 14 }}>{t('Actions')}</th>
                </tr>
              </thead>
              <tbody>
                {payments.map(p => {
                  const wht = p.metadata.withholding as WithholdingReceipt | undefined;
                  const refundable = p.amountMinor - p.refundedMinor;
                  return (
                    <tr key={p.id}>
                      <td style={{ textAlign: 'left', paddingLeft: 14 }}>
                        <div className="col">
                          <strong style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>{p.receiptNumber || '—'}</strong>
                          <span className="faint" style={{ fontSize: 11.5, fontFamily: 'var(--font-mono)' }}>
                            {p.reference}
                          </span>
                          {!!wht?.withheldMinor && (
                            <small>
                              {wht.code} · {p.status === 'refunded' ? 'Reversed' : wht.certificate ? 'Certificate recorded' : 'Certificate pending'}
                            </small>
                          )}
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
                          {t(p.method.replace('_', ' '))}
                        </span>
                      </td>
                      <td style={{ textAlign: 'left' }}>
                        <span className={`badge ${paymentStatusBadge(p.status)}`}>{t(p.status.replace('_', ' '))}</span>
                        {p.rejectionReason && (
                          <div className="faint" style={{ fontSize: 11, marginTop: 2 }}>
                            {p.rejectionReason}
                          </div>
                        )}
                      </td>
                      <td style={{ textAlign: 'left' }} className="muted">
                        {date(p.paymentDate)}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div className="col" style={{ alignItems: 'flex-end' }}>
                          <strong>{money(p.amountMinor, p.currency)}</strong>
                          {p.refundedMinor > 0 && (
                            <span className="faint" style={{ fontSize: 11 }}>
                              {t('Refunded')}: -{money(p.refundedMinor, p.currency)}
                            </span>
                          )}
                        </div>
                      </td>
                      <td style={{ textAlign: 'right', paddingRight: 14 }}>
                        <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setViewTarget(p.id)} title="View payment & receipt">
                            <Eye size={12} /> View
                          </button>
                          {correctablePayment(p) &&
                            [false, true].map(
                              remove =>
                                can(remove ? 'payments:delete' : 'payments:edit') && (
                                  <button
                                    key={String(remove)}
                                    className="btn btn-secondary btn-sm"
                                    type="button"
                                    onClick={() =>
                                      setCorrection({ payment: p, remove, amount: decimal(p.amountMinor, p.currency), notes: p.notes, reason: '' })
                                    }
                                  >
                                    {remove ? 'Delete' : 'Edit'}
                                  </button>
                                ),
                            )}
                          {p.proofFileUrl && (
                            <a href={p.proofFileUrl} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm" title="View uploaded proof">
                              <FileCheck2 size={12} /> Proof
                            </a>
                          )}
                          {p.status === 'pending_verification' && canApprove && (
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
                          {canRefund && !p.unresolvedRefund && ['succeeded', 'partially_refunded'].includes(p.status) && refundable > 0 && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => {
                                setRefundTarget(p);
                                setRefundRequestId(crypto.randomUUID());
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
            {filteredQuery.data?.meta && (
              <PaginationBar
                meta={filteredQuery.data.meta}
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

      {correction && (
        <div className="modal-wrap">
          <div className="scrim" />
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="correction-title"
            className="modal"
            style={{ maxWidth: 500 }}
            onSubmit={e => {
              e.preventDefault();
              const amountMinor = parseMoney(correction.amount, correction.payment.currency) ?? 0;
              mut.correctPayment.mutate({ ...correction, amountMinor }, { onSuccess: () => setCorrection(undefined) });
            }}
          >
            <div className="modal-h">
              <h2 id="correction-title">
                {correction.remove ? 'Delete' : 'Edit'} {correction.payment.receiptNumber}
              </h2>
            </div>
            <div className="modal-b col" style={{ gap: 12 }}>
              <strong>
                {correction.payment.customerName} · {correction.payment.invoiceNumber} · {money(correction.payment.amountMinor, correction.payment.currency)}
              </strong>
              {correction.remove ? (
                <p>Deleting the receipt restores this amount to the invoice balance. No money will be sent to the customer.</p>
              ) : (
                <>
                  <label className="field">
                    Correct amount ({correction.payment.currency})
                    <input
                      required
                      className="input"
                      inputMode="decimal"
                      value={correction.amount}
                      onChange={e => setCorrection({ ...correction, amount: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    Notes
                    <textarea
                      className="input"
                      maxLength={2000}
                      value={correction.notes}
                      onChange={e => setCorrection({ ...correction, notes: e.target.value })}
                    />
                  </label>
                </>
              )}
              <label className="field">
                Reason for correction
                <input
                  className="input"
                  required
                  minLength={3}
                  maxLength={500}
                  value={correction.reason}
                  onChange={e => setCorrection({ ...correction, reason: e.target.value })}
                />
              </label>
            </div>
            <div className="modal-f">
              <button className="btn btn-secondary" type="button" onClick={() => setCorrection(undefined)}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                disabled={
                  mut.correctPayment.isPending ||
                  correction.reason.trim().length < 3 ||
                  (!correction.remove && !(Number(parseMoney(correction.amount, correction.payment.currency)) > 0))
                }
              >
                {correction.remove ? 'Delete payment' : 'Save correction'}
              </button>
            </div>
          </form>
        </div>
      )}
      {showManual && <ManualPaymentModal invoices={invoices} onClose={() => setShowManual(false)} />}
      {showLumpSum && <LumpSumPaymentModal invoices={invoices} onClose={() => setShowLumpSum(false)} />}

      {viewTargetId && !viewTarget && paymentDetail.isError && <p role="alert">{paymentDetail.error.message}</p>}
      {viewTarget && (
        <PaymentDetailModal
          payment={viewTarget}
          canApprove={canApprove}
          canRefund={canRefund}
          onClose={() => setViewTarget(null)}
          onApprove={p => {
            mut.approvePayment.mutate({ id: p.id }, { onSuccess: () => setViewTarget(null) });
          }}
          onReject={p => {
            setViewTarget(null);
            setRejectReason('');
            setRejectTarget(p);
          }}
          reconcilingRefund={mut.reconcileRefund.isPending || mut.recordRefundNoTransfer.isPending}
          onReconcileRefund={(p, providerRefundId) => mut.reconcileRefund.mutate({ id: p.id, providerRefundId })}
          onRecordNoTransfer={
            session?.user.role.key === 'owner'
              ? (p, requestId, processorCaseReference) => {
                  mut.recordRefundNoTransfer.mutate({ id: p.id, requestId, processorCaseReference }, { onSuccess: () => setViewTarget(null) });
                }
              : undefined
          }
          onRefund={p => {
            const rem = Math.max(0, p.amountMinor - p.refundedMinor);
            setViewTarget(null);
            setRefundTarget(p);
            setRefundRequestId(crypto.randomUUID());
            setRefundAmountMajor(String(fromMinorUnits(rem, p.currency)));
            setRefundReason('');
          }}
        />
      )}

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
                {refundTarget.metadata.withholding ? (
                  'Reverse the full bank receipt and its withholding. Record a corrected payment separately.'
                ) : (
                  <>
                    Issue a full or partial refund via <strong>{refundTarget.provider}</strong> for <code>{refundTarget.reference}</code>.
                  </>
                )}
              </p>
              <div className="field">
                <label className="label">Refund Amount ({refundTarget.currency})</label>
                <input
                  type="number"
                  step="any"
                  min="0.01"
                  className="input"
                  readOnly={!!refundTarget.metadata.withholding}
                  value={refundAmountMajor}
                  onChange={e => setRefundAmountMajor(e.target.value)}
                  required
                />
              </div>
              <div className="field">
                <label className="label">Reason {refundTarget.metadata.withholding ? '(required)' : '(optional)'}</label>
                <input
                  className="input"
                  required={!!refundTarget.metadata.withholding}
                  placeholder="Duplicate charge / client request"
                  value={refundReason}
                  onChange={e => setRefundReason(e.target.value)}
                />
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

function Certificate({ payment }: { payment: PaymentDto }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [number, setNumber] = useState('');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const save = useMutation({
    mutationFn: () =>
      apiFetch<{ payment: PaymentDto }>('/api/v1/payments/' + payment.id + '/certificate', { method: 'POST', body: JSON.stringify({ number, date }) }),
    onSuccess: () => qc.invalidateQueries(),
  });
  const wht = (save.data?.payment ?? payment).metadata.withholding as WithholdingReceipt | undefined;
  if (!wht?.withheldMinor) return null;
  const certificate = wht.certificate;
  return (
    <section className="col" style={{ gap: 10, padding: 12, borderRadius: 8, border: '1px solid var(--border)' }}>
      <strong>
        {wht.code} · Version {wht.version} {payment.status === 'refunded' ? ' · Reversed' : ''}
      </strong>
      <div>
        Bank {formatMoney(payment.amountMinor, payment.currency)} · Withheld {formatMoney(wht.withheldMinor, payment.currency)} · Gross{' '}
        {formatMoney(wht.grossMinor, payment.currency)}
      </div>
      {certificate ? (
        <div>
          Certificate {certificate.number} · {formatDisplayDate(certificate.date)}
        </div>
      ) : (
        payment.status === 'succeeded' && (
          <>
            <span>Certificate pending</span>
            {can('payments:write') && (
              <form
                className="col"
                style={{ gap: 10 }}
                onSubmit={e => {
                  e.preventDefault();
                  save.mutate();
                }}
              >
                <div className="grid2" style={{ gap: 10 }}>
                  <label className="field">
                    <span className="label">Certificate number</span>
                    <input className="input" required maxLength={100} value={number} onChange={e => setNumber(e.target.value)} />
                  </label>
                  <div className="field">
                    <span className="label">Certificate date</span>
                    <DatePicker value={date} onChange={setDate} required />
                  </div>
                </div>
                <small>Check the number and date before saving. This record is permanent.</small>
                {save.isError && <div role="alert">{save.error.message}</div>}
                <div>
                  <button type="submit" disabled={save.isPending || !number.trim()} className="btn btn-primary btn-sm">
                    Record certificate
                  </button>
                </div>
              </form>
            )}
          </>
        )
      )}
    </section>
  );
}
