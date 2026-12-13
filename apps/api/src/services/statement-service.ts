import { createLocalization, type RegionalSettings } from '@crm-studio/shared';
import type { PdfCustomerStatementRenderInput } from '@crm-studio/pdf-templates';
import type {
  CreditNoteDto,
  CustomerPaymentDto,
  InvoiceDto,
  PortalBillingBalance,
  CustomerStatementDto,
  CustomerStatementEntryDto,
  PaperSize,
} from '@crm-studio/shared';
import type { BillingStore } from './billing-store.js';
import { daysBetweenIso, todayIso } from './billing-helpers.js';
import type { CrmStore } from './crm-store.js';
import type { PaymentService } from './payment-service.js';
import type { PmStore } from './pm-store.js';

interface StatementOptions {
  fromDate?: string;
  toDate?: string;
  currency?: string;
  regional?: RegionalSettings;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;

function parseValidIsoDate(raw?: string): string | null {
  const candidate = raw?.trim().slice(0, 10) ?? '';
  if (!ISO_DATE_RE.test(candidate)) return null;
  const parsed = new Date(`${candidate}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== candidate) return null;
  return candidate;
}

function defaultFromDate(toDate: string): string {
  const year = toDate.slice(0, 4);
  return `${year}-01-01`;
}

function isPending(payment: CustomerPaymentDto) {
  return payment.status === 'pending' || payment.status === 'pending_verification';
}

export function customerBalances(invoices: InvoiceDto[], payments: CustomerPaymentDto[], credits: CreditNoteDto[]): PortalBillingBalance[] {
  const balances = new Map<string, PortalBillingBalance>();
  function row(currency: string) {
    let value = balances.get(currency);
    if (!value) {
      value = { currency, outstandingMinor: 0, paidMinor: 0, pendingMinor: 0, refundedMinor: 0, availableCreditMinor: 0 };
      balances.set(currency, value);
    }
    return value;
  }
  for (const i of invoices) if (i.status !== 'draft' && i.status !== 'void') row(i.currency).outstandingMinor += i.balanceDueMinor;
  for (const payment of payments) {
    if (isPending(payment)) row(payment.currency).pendingMinor += payment.amountMinor;
    if (!payment.applied) continue;
    row(payment.currency).paidMinor += payment.amountMinor + payment.withheldMinor;
    row(payment.currency).refundedMinor += payment.refundedMinor + (payment.status === 'refunded' ? payment.withheldMinor : 0);
  }
  for (const credit of credits) {
    if (credit.status === 'draft' || credit.status === 'void') continue;
    row(credit.currency).availableCreditMinor += credit.remainingMinor;
    row(credit.currency).refundedMinor += credit.refundedMinor;
  }
  return [...balances.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}

export class StatementService {
  constructor(
    private readonly billingStore: BillingStore,
    private readonly paymentService: PaymentService,
    private readonly crmStore: CrmStore,
    private readonly pmStore: PmStore,
  ) {}

  async buildCustomerStatement(workspaceId: string, customerId: string, opts?: StatementOptions): Promise<CustomerStatementDto | null> {
    const customer = await this.crmStore.getCustomerById(workspaceId, customerId);
    if (!customer) return null;

    const { t, day } = createLocalization(opts?.regional);
    const toDate = parseValidIsoDate(opts?.toDate) ?? (opts?.regional ? day() : todayIso());
    const fromDate = parseValidIsoDate(opts?.fromDate) ?? defaultFromDate(toDate);

    const [invoices, creditNotes] = await Promise.all([
      this.billingStore.listInvoices(workspaceId, { customerId }),
      this.billingStore.listCreditNotes(workspaceId, { customerId }),
    ]);

    const allInvoices = invoices.filter(i => i.status !== 'draft' && (i.status !== 'void' || i.liveTax));
    const allCreditNotes = creditNotes.filter(c => c.status !== 'draft' && (c.status !== 'void' || c.liveTax));
    const allPayments = await this.paymentService.listCustomerPayments(workspaceId, customerId, allInvoices);

    const currencySet = new Set<string>();
    if (customer.currency) currencySet.add(customer.currency.toUpperCase());
    for (const inv of allInvoices) currencySet.add(inv.currency.toUpperCase());
    for (const pay of allPayments) currencySet.add(pay.currency.toUpperCase());
    for (const cn of allCreditNotes) currencySet.add(cn.currency.toUpperCase());
    const availableCurrencies = Array.from(currencySet);
    const requestedCurrency = opts?.currency?.trim().toUpperCase() ?? '';
    const currency = (CURRENCY_RE.test(requestedCurrency) ? requestedCurrency : customer.currency || availableCurrencies[0] || 'NGN').toUpperCase();

    const invs = allInvoices.filter(i => i.currency.toUpperCase() === currency);
    const pays = allPayments.filter(p => p.currency.toUpperCase() === currency);
    const cns = allCreditNotes.filter(c => c.currency.toUpperCase() === currency);
    const pendingMinor = pays
      .filter(p => isPending(p) && p.paymentDate >= fromDate && p.paymentDate.slice(0, 10) <= toDate)
      .reduce((sum, p) => sum + p.amountMinor, 0);

    type RawEvent = Omit<CustomerStatementEntryDto, 'runningBalanceMinor'> & { sortRank: number };
    const events: RawEvent[] = [];

    for (const inv of invs) {
      if (inv.liveTax && inv.voidedAt)
        events.push({
          id: 'void-' + inv.id,
          date: inv.voidedAt.slice(0, 10),
          kind: 'invoice',
          invoiceId: inv.id,
          sortRank: 4,
          reference: inv.invoiceNumber,
          description: t('Invoice reversal'),
          debitMinor: 0,
          creditMinor: inv.totalMinor,
        });
      events.push({
        id: `inv-${inv.id}`,
        date: inv.issueDate.slice(0, 10),
        kind: 'invoice',
        invoiceId: inv.id,
        sortRank: 1,
        reference: inv.invoiceNumber,
        description: t('Invoice {number}', { number: inv.invoiceNumber }),
        dueDate: inv.dueDate,
        status: inv.status,
        debitMinor: inv.totalMinor,
        creditMinor: 0,
      });
    }

    for (const pay of pays) {
      if (!pay.applied) continue;
      const number = pay.invoiceNumber || t('invoice');
      const entry = {
        date: pay.paymentDate.slice(0, 10),
        kind: 'payment' as const,
        sortRank: 2,
        invoiceId: pay.invoiceId,
        paymentId: pay.receiptNumber ? pay.id : undefined,
        reference: pay.receiptNumber || pay.reference,
        status: pay.status,
        debitMinor: 0,
      };
      events.push({
        ...entry,
        id: 'pay-' + pay.id,
        description: t('Payment for {number} ({method})', { number, method: t(pay.method.replace(/_/g, ' ')) }),
        creditMinor: pay.amountMinor,
      });
      if (pay.withheldMinor)
        events.push({
          ...entry,
          id: 'wht-' + pay.id,
          description: t('{code} withheld for {number}', { code: pay.withholdingCode ?? '', number }),
          creditMinor: pay.withheldMinor,
        });
      for (const [index, refund] of pay.refunds.entries()) {
        // Withholding receipts can only be reversed in full.
        events.push({
          ...entry,
          id: `refund-${pay.id}-${index}`,
          kind: 'payment_refund',
          date: refund.date,
          sortRank: 4,
          description: pay.withheldMinor ? t('Bank and withholding reversal') : t('Payment refund for {number}', { number }),
          debitMinor: refund.amountMinor + (index === 0 && pay.status === 'refunded' ? pay.withheldMinor : 0),
          creditMinor: 0,
        });
      }
    }

    for (const cn of cns) {
      if (cn.liveTax && cn.status === 'void')
        events.push({
          id: 'void-' + cn.id,
          date: cn.updatedAt.slice(0, 10),
          kind: 'credit_note',
          creditNoteId: cn.id,
          sortRank: 4,
          reference: cn.creditNoteNumber,
          description: t('Credit reversal'),
          debitMinor: cn.totalMinor,
          creditMinor: 0,
        });
      events.push({
        id: `cn-${cn.id}`,
        date: cn.issueDate.slice(0, 10),
        kind: 'credit_note',
        creditNoteId: cn.id,
        sortRank: 3,
        reference: cn.creditNoteNumber,
        description: cn.reason ? t('Credit Note ({reason})', { reason: cn.reason }) : t('Credit Note {number}', { number: cn.creditNoteNumber }),
        status: cn.status,
        debitMinor: 0,
        creditMinor: cn.totalMinor,
      });
      for (const ref of cn.refunds ?? []) {
        events.push({
          id: `cref-${ref.id}`,
          date: ref.refundDate.slice(0, 10),
          kind: 'credit_refund',
          creditNoteId: cn.id,
          sortRank: 4,
          reference: ref.reference || cn.creditNoteNumber,
          description: t('Refund on {number} ({method})', { number: cn.creditNoteNumber, method: t(ref.paymentMode.replace(/_/g, ' ')) }),
          debitMinor: ref.amountMinor,
          creditMinor: 0,
        });
      }
    }

    events.sort((a, b) => a.date.localeCompare(b.date) || a.sortRank - b.sortRank || a.reference.localeCompare(b.reference));

    let openingBalanceMinor = 0;
    let invoicedMinor = 0;
    let paidMinor = 0;
    let paymentRefundsMinor = 0;
    let creditsIssuedMinor = 0;
    let refundsMinor = 0;
    const entries: CustomerStatementEntryDto[] = [];
    let running = 0;

    for (const ev of events) {
      if (ev.date < fromDate) {
        openingBalanceMinor += ev.debitMinor - ev.creditMinor;
        continue;
      }
      if (ev.date > toDate) continue;

      if (entries.length === 0) {
        running = openingBalanceMinor;
      }
      running += ev.debitMinor - ev.creditMinor;
      if (ev.kind === 'invoice') invoicedMinor += ev.debitMinor - ev.creditMinor;
      else if (ev.kind === 'payment') paidMinor += ev.creditMinor;
      else if (ev.kind === 'payment_refund') paymentRefundsMinor += ev.debitMinor;
      else if (ev.kind === 'credit_note') creditsIssuedMinor += ev.creditMinor - ev.debitMinor;
      else if (ev.kind === 'credit_refund') refundsMinor += ev.debitMinor;

      const { sortRank: _rank, ...entry } = ev;
      entries.push({ ...entry, runningBalanceMinor: running });
    }

    const closingBalanceMinor = entries.length > 0 ? entries[entries.length - 1]!.runningBalanceMinor : openingBalanceMinor;

    // 5-bucket AR aging on open invoices as of toDate
    const aging = {
      currentMinor: 0,
      days1To30Minor: 0,
      days31To60Minor: 0,
      days61To90Minor: 0,
      over90DaysMinor: 0,
      totalOutstandingMinor: 0,
    };

    // Undo later allocations against today's stored balance. This preserves
    // imported opening amounts even when the original receipts aren't available.
    const later = new Map<string, number>();
    const adjust = (id: string, minor: number) => later.set(id, (later.get(id) ?? 0) + minor);
    for (const ev of events) {
      if (ev.invoiceId && ev.date > toDate && ev.kind !== 'invoice') adjust(ev.invoiceId, ev.creditMinor - ev.debitMinor);
    }
    for (const cn of cns)
      for (const allocation of cn.allocations) {
        if (allocation.createdAt.slice(0, 10) > toDate) adjust(allocation.invoiceId, allocation.amountMinor);
      }
    for (const inv of invs) {
      if (inv.issueDate.slice(0, 10) > toDate) continue;
      const due =
        inv.status === 'void' ? (inv.voidedAt && inv.voidedAt.slice(0, 10) > toDate ? inv.totalMinor : 0) : inv.balanceDueMinor + (later.get(inv.id) ?? 0);
      if (due <= 0) continue;
      const daysPast = daysBetweenIso(inv.dueDate.slice(0, 10), toDate);
      aging.totalOutstandingMinor += due;
      if (daysPast <= 0) aging.currentMinor += due;
      else if (daysPast <= 30) aging.days1To30Minor += due;
      else if (daysPast <= 60) aging.days31To60Minor += due;
      else if (daysPast <= 90) aging.days61To90Minor += due;
      else aging.over90DaysMinor += due;
    }

    return {
      customerId: customer.id,
      customerName: customer.companyName,
      customerEmail: customer.email,
      currency,
      availableCurrencies,
      fromDate,
      toDate,
      openingBalanceMinor,
      invoicedMinor,
      paymentsMinor: paidMinor - paymentRefundsMinor,
      paidMinor,
      totalRefundedMinor: paymentRefundsMinor + refundsMinor,
      pendingMinor,
      creditsIssuedMinor,
      refundsMinor,
      closingBalanceMinor,
      aging,
      entries,
      generatedAt: new Date().toISOString(),
    };
  }

  async getStatementRenderInput(
    workspaceId: string,
    customerId: string,
    opts?: StatementOptions,
  ): Promise<{ statement: CustomerStatementDto; renderInput: PdfCustomerStatementRenderInput; paperSize: PaperSize } | null> {
    const [statement, customer, boot, branding, offlineMethods] = await Promise.all([
      this.buildCustomerStatement(workspaceId, customerId, opts),
      this.crmStore.getCustomerById(workspaceId, customerId),
      this.pmStore.getBootstrap(workspaceId, ''),
      this.billingStore.getBillingBranding(workspaceId),
      this.paymentService.listOfflineMethods(workspaceId, { activeOnly: true }),
    ]);
    if (!statement || !customer) return null;

    const currencyAccounts = offlineMethods
      .filter(m => m.currency.toUpperCase() === statement.currency)
      .map(m => ({
        name: m.name,
        methodType: m.methodType,
        currency: m.currency,
        bankName: m.bankName,
        accountName: m.accountName,
        accountNumber: m.accountNumber,
        routingCode: m.routingCode,
        instructions: m.instructions,
      }));

    return {
      statement,
      paperSize: branding.paperSize,
      renderInput: {
        regional: opts?.regional,
        statement,
        paperSize: branding.paperSize,
        workspace: {
          name: boot.workspace.name,
          brandColor: branding.brandColor || boot.workspace.brandColor || '#4b5bd6',
          logoUrl: branding.logoUrl ?? null,
          companyAddress: branding.companyAddress,
          taxId: branding.taxId,
          bankDetails: branding.bankDetails,
          footerText: branding.footerText,
        },
        customer: {
          companyName: customer.companyName,
          email: customer.email,
          phone: customer.phone,
          taxId: customer.taxId,
          billingAddress: customer.billingAddress,
        },
        offlinePaymentAccounts: currencyAccounts,
      },
    };
  }
}
