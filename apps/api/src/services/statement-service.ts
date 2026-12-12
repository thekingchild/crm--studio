import type { PdfCustomerStatementRenderInput } from '@crm-studio/pdf-templates';
import type { CustomerStatementDto, CustomerStatementEntryDto, PaperSize } from '@crm-studio/shared';
import type { BillingStore } from './billing-store.js';
import { daysBetweenIso, todayIso } from './billing-helpers.js';
import type { CrmStore } from './crm-store.js';
import type { PaymentService } from './payment-service.js';
import type { PmStore } from './pm-store.js';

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

export class StatementService {
  constructor(
    private readonly billingStore: BillingStore,
    private readonly paymentService: PaymentService,
    private readonly crmStore: CrmStore,
    private readonly pmStore: PmStore,
  ) {}

  async buildCustomerStatement(
    workspaceId: string,
    customerId: string,
    opts?: { fromDate?: string; toDate?: string; currency?: string },
  ): Promise<CustomerStatementDto | null> {
    const customer = await this.crmStore.getCustomerById(workspaceId, customerId);
    if (!customer) return null;

    const toDate = parseValidIsoDate(opts?.toDate) ?? todayIso();
    const fromDate = parseValidIsoDate(opts?.fromDate) ?? defaultFromDate(toDate);

    const [allInvoices, allPayments, allCreditNotes] = await Promise.all([
      this.billingStore.listInvoices(workspaceId, { customerId }),
      this.paymentService.listPayments(workspaceId, { customerId }),
      this.billingStore.listCreditNotes(workspaceId, { customerId }),
    ]);

    const currencySet = new Set<string>();
    if (customer.currency) currencySet.add(customer.currency.toUpperCase());
    for (const inv of allInvoices) currencySet.add(inv.currency.toUpperCase());
    for (const pay of allPayments) currencySet.add(pay.currency.toUpperCase());
    for (const cn of allCreditNotes) currencySet.add(cn.currency.toUpperCase());
    const availableCurrencies = Array.from(currencySet);
    const requestedCurrency = opts?.currency?.trim().toUpperCase() ?? '';
    const currency = (CURRENCY_RE.test(requestedCurrency) ? requestedCurrency : customer.currency || availableCurrencies[0] || 'NGN').toUpperCase();

    const invs = allInvoices.filter(i => (i.status !== 'void' || i.liveTax) && i.currency.toUpperCase() === currency);
    const pays = allPayments.filter(p => ['succeeded', 'partially_refunded', 'refunded'].includes(p.status) && p.currency.toUpperCase() === currency);
    const cns = allCreditNotes.filter(c => (c.status !== 'void' || c.liveTax) && c.currency.toUpperCase() === currency);

    // Collect ledger events: invoices (debit), payments (credit, net of refunds or separate refund? We track gross payment credit minus refunded if refunded, or track net settled amount; plus credit notes as credits and credit refunds as debits).
    // Standard AR statement:
    // + Invoice total (debit)
    // - Net payment received = amountMinor - refundedMinor (credit)
    // - Credit note issued (credit)
    // + Credit note cash refund (debit, returns unused credit cash to customer -> balance increases toward 0)
    interface RawEvent {
      id: string;
      date: string;
      kind: CustomerStatementEntryDto['kind'];
      sortRank: number;
      reference: string;
      description: string;
      dueDate?: string;
      status?: string;
      debitMinor: number;
      creditMinor: number;
    }

    const events: RawEvent[] = [];

    for (const inv of invs) {
      if (inv.liveTax && inv.voidedAt)
        events.push({
          id: 'void-' + inv.id,
          date: inv.voidedAt.slice(0, 10),
          kind: 'invoice',
          sortRank: 4,
          reference: inv.invoiceNumber,
          description: 'Invoice reversal',
          debitMinor: 0,
          creditMinor: inv.totalMinor,
        });
      events.push({
        id: `inv-${inv.id}`,
        date: inv.issueDate.slice(0, 10),
        kind: 'invoice',
        sortRank: 1,
        reference: inv.invoiceNumber,
        description: `Invoice ${inv.invoiceNumber}`,
        dueDate: inv.dueDate,
        status: inv.status,
        debitMinor: inv.totalMinor,
        creditMinor: 0,
      });
    }

    for (const pay of pays) {
      const wht = pay.metadata.withholding as import('@crm-studio/shared').WithholdingReceipt | undefined;
      if (wht) {
        const entry = {
          date: pay.paymentDate.slice(0, 10),
          kind: 'payment' as const,
          sortRank: 2,
          reference: pay.receiptNumber || pay.reference,
          status: pay.status,
          debitMinor: 0,
        };
        events.push({ ...entry, id: 'bank-' + pay.id, description: 'Bank receipt for ' + pay.invoiceNumber, creditMinor: pay.amountMinor });
        if (wht.withheldMinor)
          events.push({ ...entry, id: 'wht-' + pay.id, description: wht.code + ' withheld for ' + pay.invoiceNumber, creditMinor: wht.withheldMinor });
        if (pay.status === 'refunded' && pay.refundedAt)
          events.push({
            ...entry,
            id: 'reversal-' + pay.id,
            date: pay.refundedAt.slice(0, 10),
            sortRank: 3,
            description: 'Bank and withholding reversal',
            debitMinor: wht.grossMinor,
            creditMinor: 0,
          });
        continue;
      }
      const netPaid = Math.max(0, pay.amountMinor - (pay.refundedMinor ?? 0));
      if (netPaid <= 0) continue;
      events.push({
        id: `pay-${pay.id}`,
        date: pay.paymentDate.slice(0, 10),
        kind: 'payment',
        sortRank: 2,
        reference: pay.receiptNumber || pay.reference,
        description: `Payment${pay.invoiceNumber ? ` for ${pay.invoiceNumber}` : ''} (${pay.method.replace(/_/g, ' ')})`,
        status: pay.status,
        debitMinor: 0,
        creditMinor: netPaid,
      });
    }

    for (const cn of cns) {
      if (cn.liveTax && cn.status === 'void')
        events.push({
          id: 'void-' + cn.id,
          date: cn.updatedAt.slice(0, 10),
          kind: 'credit_note',
          sortRank: 4,
          reference: cn.creditNoteNumber,
          description: 'Credit reversal',
          debitMinor: cn.totalMinor,
          creditMinor: 0,
        });
      events.push({
        id: `cn-${cn.id}`,
        date: cn.issueDate.slice(0, 10),
        kind: 'credit_note',
        sortRank: 3,
        reference: cn.creditNoteNumber,
        description: cn.reason ? `Credit Note (${cn.reason})` : `Credit Note ${cn.creditNoteNumber}`,
        status: cn.status,
        debitMinor: 0,
        creditMinor: cn.totalMinor,
      });
      for (const ref of cn.refunds ?? []) {
        events.push({
          id: `cref-${ref.id}`,
          date: ref.refundDate.slice(0, 10),
          kind: 'credit_refund',
          sortRank: 4,
          reference: ref.reference || cn.creditNoteNumber,
          description: `Refund on ${cn.creditNoteNumber} (${ref.paymentMode.replace(/_/g, ' ')})`,
          debitMinor: ref.amountMinor,
          creditMinor: 0,
        });
      }
    }

    events.sort((a, b) => a.date.localeCompare(b.date) || a.sortRank - b.sortRank || a.reference.localeCompare(b.reference));

    let openingBalanceMinor = 0;
    let invoicedMinor = 0;
    let paymentsMinor = 0;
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
      else if (ev.kind === 'payment') paymentsMinor += ev.creditMinor - ev.debitMinor;
      else if (ev.kind === 'credit_note') creditsIssuedMinor += ev.creditMinor - ev.debitMinor;
      else if (ev.kind === 'credit_refund') refundsMinor += ev.debitMinor;

      entries.push({
        id: ev.id,
        date: ev.date,
        kind: ev.kind,
        reference: ev.reference,
        description: ev.description,
        dueDate: ev.dueDate,
        status: ev.status,
        debitMinor: ev.debitMinor,
        creditMinor: ev.creditMinor,
        runningBalanceMinor: running,
      });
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

    for (const inv of invs) {
      if (inv.balanceDueMinor <= 0) continue;
      if (inv.issueDate.slice(0, 10) > toDate) continue;
      const daysPast = daysBetweenIso(inv.dueDate.slice(0, 10), toDate);
      aging.totalOutstandingMinor += inv.balanceDueMinor;
      if (daysPast <= 0) aging.currentMinor += inv.balanceDueMinor;
      else if (daysPast <= 30) aging.days1To30Minor += inv.balanceDueMinor;
      else if (daysPast <= 60) aging.days31To60Minor += inv.balanceDueMinor;
      else if (daysPast <= 90) aging.days61To90Minor += inv.balanceDueMinor;
      else aging.over90DaysMinor += inv.balanceDueMinor;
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
      paymentsMinor,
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
    opts?: { fromDate?: string; toDate?: string; currency?: string },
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
