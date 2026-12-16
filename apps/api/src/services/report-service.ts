import type { ServiceActivity } from '@crm-studio/shared';
import { addBalance, agingBucket, emptyAging, reportConverter } from './report-finance.js';
import { subscriptionMovements } from './subscription-revenue.js';
import { todayIso } from './billing-helpers.js';
import type { PdfReportRenderInput } from '@crm-studio/pdf-templates';
import {
  subscriptionRows,
  scheduleCycleMinor,
  normalizeToMrrMinor,
  contributesToMrr,
  convertMinorUnits,
  formatMoney,
  REPORT_LEDGER_METRICS,
  toCsv,
  type ArAgingReportDto,
  customReportRowLimit,
  type CustomReportQuery,
  type CollectionsReportDto,
  type IncomeVsExpensesReportDto,
  type ExpenseDto,
  type InvoiceDto,
  type CreditNoteDto,
  type WithholdingReceipt,
  taxPortion,
  type PaymentDto,
  type ProjectProfitabilityReportDto,
  type ReportDateRange,
  type ReportLedgerDto,
  type ReportLedgerRow,
  type ReportType,
  type RevenueMrrReportDto,
  type SalesPipelineReportDto,
  type TaxSummaryReportDto,
  type TimesheetUtilizationReportDto,
  type TimeEntryDto,
} from '@crm-studio/shared';
import {
  projectCollections,
  type GroupedCollections,
  type GroupedCollection,
  ReportLimitError,
  collectionTable,
  collectionWindows,
  measureInvoice,
  settledPayments,
} from './collections-report.js';
import type { BillingStore } from './billing-store.js';
import type { CrmStore } from './crm-store.js';
import type { EngagementStore } from './engagement-store.js';
import type { PaymentService } from './payment-service.js';
import type { PmStore } from './pm-store.js';

function defaultRange(from?: string, to?: string): ReportDateRange {
  const today = new Date().toISOString().slice(0, 10);
  const yearStart = `${today.slice(0, 4)}-01-01`;
  return {
    from: from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : yearStart,
    to: to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? to : today,
  };
}

function inRange(dateIso: string, range: ReportDateRange): boolean {
  const day = dateIso.slice(0, 10);
  return day >= range.from && day <= range.to;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

type ReportFilters = { from?: string; to?: string; asOfDate?: string; custom?: CustomReportQuery };
type SourceRow = Omit<ReportLedgerRow, 'contribution'>;
type ConvertToReportCurrency = (amount: number, currency?: string | null) => number;

class LedgerCapture {
  readonly rows: ReportLedgerRow[] = [];
  totalOverride?: number;

  constructor(
    readonly metric: string,
    readonly group?: string,
  ) {}

  add(row: SourceRow, values: Record<string, number | undefined>, groups: readonly string[] = []) {
    const contribution = values[this.metric];
    if (contribution === undefined || (this.group && !groups.includes(this.group))) return;
    this.rows.push({ ...row, contribution });
  }

  setTotal(metric: string, amount: number, group?: string) {
    if (metric === this.metric && this.group === group) this.totalOverride = amount;
  }
}

function invoiceSource(invoice: InvoiceDto, originalMinor = invoice.totalMinor): SourceRow {
  return {
    kind: 'invoice',
    id: invoice.id,
    label: invoice.invoiceNumber,
    date: invoice.issueDate,
    status: invoice.status,
    context: invoice.customerName,
    originalCurrency: invoice.currency,
    originalMinor,
  };
}

function paymentSource(payment: PaymentDto): SourceRow {
  return {
    kind: 'payment',
    id: payment.id,
    label: payment.receiptNumber || payment.reference,
    date: payment.paymentDate,
    status: payment.status,
    context: payment.invoiceNumber,
    invoiceId: payment.invoiceId,
    originalMinor: payment.amountMinor,
    originalCurrency: payment.currency,
    refundedMinor: payment.refundedMinor,
  };
}

function expenseSource(expense: ExpenseDto): SourceRow {
  return {
    kind: 'expense',
    id: expense.id,
    label: expense.title,
    date: expense.expenseDate,
    status: expense.status,
    context: expense.vendor,
    originalMinor: expense.amountMinor,
    originalCurrency: expense.currency,
  };
}

function timeSource(entry: TimeEntryDto): SourceRow {
  return {
    kind: 'time',
    id: entry.id,
    label: entry.description || 'Time entry',
    date: entry.startedAt.slice(0, 10),
    projectId: entry.projectId,
    status: entry.isBillable ? 'Billable' : 'Non-billable',
  };
}

export function paymentAmounts(payment: PaymentDto, convert: ConvertToReportCurrency) {
  const gross = convert(payment.amountMinor, payment.currency);
  const refunded = convert(payment.refundedMinor, payment.currency);
  return { gross, refunded, net: gross - refunded };
}

function missingRateNote(missing?: string[]) {
  return missing?.length ? 'Missing exchange rates. Totals exclude ' + missing.join(', ') + '.' : '';
}

function financialCsv(missing: string[] | undefined, columns: string[], rows: Parameters<typeof toCsv>[1]) {
  if (!missing?.length) return toCsv(columns, rows);
  return toCsv(
    [...columns, 'Missing exchange rates'],
    rows.map(row => [...row, missing.join(', ')]),
  );
}

export class ReportService {
  constructor(
    private readonly billingStore: BillingStore,
    private readonly paymentService: PaymentService,
    private readonly crmStore: CrmStore,
    private readonly pmStore: PmStore,
    private readonly engagementStore: EngagementStore,
  ) {}

  async getReportLedger(
    workspaceId: string,
    type: ReportType,
    metric: string,
    group: string | undefined,
    page: number,
    opts: ReportFilters,
  ): Promise<ReportLedgerDto> {
    const capture = new LedgerCapture(metric, group);
    const report = await (async () => {
      switch (type) {
        case 'revenue_mrr':
          return this.getRevenueMrrReport(workspaceId, opts, capture);
        case 'collections': {
          const [period, currency] = group!.split(':');
          const result = await this.collectionGroups(workspaceId, opts, capture);
          return { range: (period === 'current' ? result.current : result.previous) ?? result.range, currency: currency! };
        }
        case 'ar_aging':
          return this.getArAgingReport(workspaceId, opts, capture);
        case 'tax_summary':
          return this.getTaxSummaryReport(workspaceId, opts, capture);
        case 'income_expenses':
          return this.getIncomeVsExpensesReport(workspaceId, opts, capture);
        case 'project_profitability':
          return this.getProjectProfitabilityReport(workspaceId, opts, capture);
        case 'timesheet_utilization':
          return this.getTimesheetUtilizationReport(workspaceId, opts, capture);
        case 'sales_pipeline':
          return this.getSalesPipelineReport(workspaceId, opts, capture);
      }
    })();
    const { unit } = REPORT_LEDGER_METRICS[type][metric]!;
    const rows = capture.rows.sort((a, b) => b.date.localeCompare(a.date) || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
    const pageSize = 50;
    return {
      currency: report.currency,
      ...('range' in report ? { range: report.range } : { asOfDate: report.asOfDate }),
      unit,
      rowUnit: unit === 'percent' ? (type === 'sales_pipeline' ? 'count' : type === 'timesheet_utilization' ? 'minutes' : 'money') : unit,
      total: unit === 'days' && !rows.length ? null : (capture.totalOverride ?? rows.reduce((sum, row) => sum + row.contribution, 0)),
      rowCount: rows.length,
      page,
      pageSize,
      rows: rows.slice((page - 1) * pageSize, page * pageSize),
    };
  }

  private async getWorkspaceInfo(workspaceId: string, missingRates?: Set<string>) {
    const [boot, currencies] = await Promise.all([this.pmStore.getBootstrap(workspaceId, ''), this.billingStore.listCurrencies(workspaceId).catch(() => [])]);
    const currency = (boot.workspace.defaultCurrency || 'NGN').toUpperCase();
    const rateMap = new Map<string, number>();
    for (const c of currencies) {
      if (c.code && c.exchangeRateMicros > 0) {
        rateMap.set(c.code.toUpperCase(), c.exchangeRateMicros);
      }
    }
    const baseRateMicros = rateMap.get(currency) ?? 1_000_000;
    const toBaseMinor = (amountMinor: number, sourceCurrency?: string | null): number => {
      const src = (sourceCurrency || currency).toUpperCase();
      if (src === currency || amountMinor === 0) return amountMinor;
      const srcRate = rateMap.get(src);
      if (!srcRate || srcRate <= 0) return amountMinor;
      return convertMinorUnits(amountMinor, srcRate, baseRateMicros);
    };
    return {
      workspaceName: boot.workspace.name,
      brandColor: boot.workspace.brandColor,
      currency,
      boot,
      rateMap,
      toBaseMinor: missingRates ? reportConverter(currency, rateMap, missingRates) : toBaseMinor,
    };
  }

  async getServiceActivity(workspaceId: string, from: string, to: string): Promise<ServiceActivity> {
    const rows: ServiceActivity['rows'] = [];
    const { currency, totals, missingRates } = await this.getRevenueMrrReport(
      workspaceId,
      { from, to },
      {
        add({ kind, id, label, invoiceId, date }, values) {
          if (kind !== 'invoice' && kind !== 'payment') return;
          const amountMinor = kind === 'invoice' ? values.invoiced : values.collected;
          if (amountMinor !== undefined) rows.push({ kind, id, label, invoiceId, date, amountMinor });
        },
      },
    );
    return { currency, rows, invoicedMinor: totals.invoicedMinor, collectedMinor: totals.netCollectedMinor, missingRates: missingRates ?? [] };
  }

  async subscriptions(workspaceId: string) {
    return subscriptionRows(await this.billingStore.listRecurringInvoices(workspaceId));
  }

  async getRevenueMrrReport(workspaceId: string, opts?: ReportFilters, ledger?: Pick<LedgerCapture, 'add'>): Promise<RevenueMrrReportDto> {
    const range = defaultRange(opts?.from, opts?.to);
    const missingRates = new Set<string>();
    const [{ currency, toBaseMinor, rateMap }, invoices, payments, recurring, taxRates, customers, prices, changes] = await Promise.all([
      this.getWorkspaceInfo(workspaceId, missingRates),
      this.billingStore.listInvoices(workspaceId),
      this.paymentService.listPayments(workspaceId),
      this.billingStore.listRecurringInvoices(workspaceId),
      this.billingStore.listTaxRates(workspaceId),
      this.crmStore.listCustomers(workspaceId),
      this.billingStore.listPrices(workspaceId),
      this.billingStore.subscriptionChangesForReport(workspaceId),
    ]);

    const custMap = new Map(customers.map(c => [c.id, c.companyName]));
    const taxLookup = new Map(taxRates.map(t => [t.id, t]));

    const monthMap = new Map<string, { invoicedMinor: number; collectedMinor: number; refundedMinor: number }>();
    const touchMonth = (month: string) => {
      let entry = monthMap.get(month);
      if (!entry) {
        entry = { invoicedMinor: 0, collectedMinor: 0, refundedMinor: 0 };
        monthMap.set(month, entry);
      }
      return entry;
    };

    let invoicedMinor = 0;
    let invoicesIssuedCount = 0;
    for (const inv of invoices) {
      if (inv.status === 'draft' || inv.status === 'void') continue;
      if (!inRange(inv.issueDate, range)) continue;
      const amt = toBaseMinor(inv.totalMinor, inv.currency);
      invoicedMinor += amt;
      invoicesIssuedCount += 1;
      const month = inv.issueDate.slice(0, 7);
      touchMonth(month).invoicedMinor += amt;
      ledger?.add(invoiceSource(inv), { invoiced: amt }, [`month:${month}`]);
    }

    let collectedMinor = 0;
    let refundedMinor = 0;
    for (const p of payments) {
      if (!['succeeded', 'refunded', 'partially_refunded'].includes(p.status)) continue;
      if (!inRange(p.paymentDate, range)) continue;
      const { gross, refunded, net } = paymentAmounts(p, toBaseMinor);
      const month = p.paymentDate.slice(0, 7);
      collectedMinor += gross;
      refundedMinor += refunded;
      const m = touchMonth(month);
      m.collectedMinor += gross;
      m.refundedMinor += refunded;
      ledger?.add(paymentSource(p), { collected: net, refunds: p.refundedMinor > 0 ? refunded : undefined }, [`month:${month}`]);
    }

    const recurringBreakdown: RevenueMrrReportDto['recurringBreakdown'] = [];
    const current = new Map<string, RevenueMrrReportDto['recurringByCurrency'][number]>();
    const unconverted = new Set<string>();
    let mrrMinor = 0;
    const mrrDate = todayIso();
    for (const rec of recurring) {
      if (!contributesToMrr(rec, mrrDate)) continue;
      const cycleAmountMinor = scheduleCycleMinor(rec, taxLookup);
      const itemMrr = normalizeToMrrMinor(cycleAmountMinor, rec.frequency, rec.intervalCount);
      const original = current.get(rec.currency) ?? { currency: rec.currency, standaloneMinor: 0, subscriptionMinor: 0 };
      if (rec.subscriptionPriceId) original.subscriptionMinor += itemMrr;
      else original.standaloneMinor += itemMrr;
      current.set(rec.currency, original);
      const missing = rec.currency !== currency && !rateMap.has(rec.currency);
      if (missing) unconverted.add(rec.currency);
      const reportMrr = missing ? 0 : toBaseMinor(itemMrr, rec.currency);
      mrrMinor += reportMrr;
      ledger?.add(
        {
          kind: 'recurring',
          id: rec.id,
          label: rec.title,
          date: rec.nextRunDate,
          status: rec.status,
          context: rec.customerName || custMap.get(rec.customerId),
          originalMinor: cycleAmountMinor,
          originalCurrency: rec.currency,
        },
        { mrr: reportMrr, arr: reportMrr * 12 },
        [`schedule:${rec.id}`],
      );
      recurringBreakdown.push({
        id: rec.id,
        title: rec.title,
        customerName: rec.customerName || custMap.get(rec.customerId) || 'Customer',
        frequency: rec.frequency,
        intervalCount: rec.intervalCount,
        cycleAmountMinor,
        mrrMinor: itemMrr,
        reportMrrMinor: reportMrr,
        currency: rec.currency,
        nextRunDate: rec.nextRunDate,
      });
    }

    const monthlySeries = [...monthMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, v]) => ({
        month,
        invoicedMinor: v.invoicedMinor,
        collectedMinor: v.collectedMinor,
        refundedMinor: v.refundedMinor,
        netCollectedMinor: v.collectedMinor - v.refundedMinor,
      }));

    return {
      ...(missingRates.size ? { missingRates: [...missingRates].sort() } : {}),
      range,
      currency,
      totals: {
        invoicedMinor,
        collectedMinor,
        refundedMinor,
        netCollectedMinor: collectedMinor - refundedMinor,
        mrrMinor,
        arrMinor: mrrMinor * 12,
        activeRecurringCount: recurringBreakdown.length,
        invoicesIssuedCount,
      },
      mrrAsOf: mrrDate,
      unconvertedCurrencies: [...unconverted].sort(),
      recurringByCurrency: [...current.values()].sort((a, b) => a.currency.localeCompare(b.currency)),
      subscriptionMovements: subscriptionMovements(recurring, prices, changes, range, mrrDate),
      monthlySeries,
      recurringBreakdown,
    };
  }

  async getCollectionsReport(workspaceId: string, opts: ReportFilters = {}, ledger?: LedgerCapture): Promise<CollectionsReportDto> {
    return this.collectionGroups(workspaceId, opts, ledger);
  }

  async previewCustomReport(workspaceId: string, custom: CustomReportQuery) {
    return projectCollections(await this.collectionGroups(workspaceId, { custom }), custom);
  }

  private async collectionGroups(workspaceId: string, opts: ReportFilters, ledger?: LedgerCapture): Promise<GroupedCollections> {
    const query = opts.custom;
    const windows = collectionWindows(query?.range ?? defaultRange(opts.from, opts.to), new Date().toISOString().slice(0, 10));
    const report: GroupedCollections = { ...windows, rows: [] };
    if (!report.current || !report.previous) return report;
    const [invoices, payments] = await Promise.all([this.billingStore.listInvoices(workspaceId), this.paymentService.listPayments(workspaceId)]);
    const byInvoice = settledPayments(payments);
    const groups = new Map<string, GroupedCollection>();
    let sources = 0;
    for (const invoice of invoices) {
      if (invoice.status === 'draft' || invoice.status === 'void' || invoice.totalMinor <= 0) continue;
      const period = inRange(invoice.issueDate, report.current) ? 'current' : inRange(invoice.issueDate, report.previous) ? 'previous' : null;
      if (!period) continue;
      if (period === 'previous' && query?.comparison === 'none') continue;
      const currency = invoice.currency.toUpperCase();
      if (query?.currency && query.currency !== currency) continue;
      if (query?.customer && !invoice.customerName?.toLowerCase().includes(query.customer.toLowerCase())) continue;
      const paymentsForInvoice = byInvoice.get(invoice.id) ?? [];
      sources += 1 + paymentsForInvoice.length;
      if (query && sources > 50000) throw new ReportLimitError('Over 50,000 invoice and payment records. Narrow the dates or filters.');
      const byCustomer = query?.groupBy === 'customer';
      const byMonth = query?.groupBy === 'month';
      const dimension = byCustomer ? invoice.customerId : byMonth ? invoice.issueDate.slice(0, 7) : '';
      const suffix = currency + (dimension ? ':' + dimension : '');
      // Show only observed months. Currency and customer groups get an empty counterpart.
      const periods = byMonth || query?.comparison === 'none' ? ([period] as const) : (['current', 'previous'] as const);
      for (const key of periods) {
        const id = `${key}:${suffix}`;
        if (!groups.has(id)) {
          if (query && groups.size >= customReportRowLimit)
            throw new ReportLimitError(`Over ${customReportRowLimit} rows. Narrow the dates or filters, or group by currency.`);
          groups.set(id, {
            group: id,
            label: byCustomer ? invoice.customerName || invoice.customerId : byMonth ? dimension : key === 'current' ? 'Selected' : 'Previous',
            period: key,
            currency,
            invoiceCount: 0,
            invoicedMinor: 0,
            collectedMinor: 0,
            outstandingMinor: 0,
            settledCount: 0,
            totalDays: 0,
            averageDays: null,
            excludedCount: 0,
          });
        }
      }
      const group = `${period}:${suffix}`;
      const row = groups.get(group)!;
      const result = measureInvoice(invoice, paymentsForInvoice);
      if ('excluded' in result) {
        row.excludedCount++;
        ledger?.add({ ...invoiceSource(invoice), context: result.excluded }, { excluded: 1 }, [group]);
        continue;
      }
      row.invoiceCount++;
      row.invoicedMinor += invoice.totalMinor;
      row.collectedMinor += result.collected;
      row.outstandingMinor += result.outstanding;
      if (result.days !== null) {
        row.settledCount++;
        row.totalDays += result.days;
        row.averageDays = round2(row.totalDays / row.settledCount);
        ledger?.setTotal('average_days', row.averageDays, group);
      }
      if (ledger) {
        ledger.add(
          invoiceSource(invoice),
          {
            invoices: 1,
            settled: result.days !== null ? 1 : undefined,
            invoiced: invoice.totalMinor,
            outstanding: result.outstanding || undefined,
            average_days: result.days ?? undefined,
          },
          [group],
        );
        for (const payment of result.receipts) ledger.add(paymentSource(payment), { collected: payment.amountMinor - payment.refundedMinor }, [group]);
      }
    }
    report.rows = [...groups.values()].sort((a, b) => a.currency.localeCompare(b.currency) || a.period.localeCompare(b.period));
    return report;
  }

  async getArAgingReport(workspaceId: string, opts?: ReportFilters, ledger?: LedgerCapture): Promise<ArAgingReportDto> {
    const asOfDate = opts?.asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(opts.asOfDate) ? opts.asOfDate : new Date().toISOString().slice(0, 10);
    const asOfMs = Date.parse(`${asOfDate}T00:00:00Z`);

    const missingRates = new Set<string>();
    const [{ currency, toBaseMinor }, invoices, customers] = await Promise.all([
      this.getWorkspaceInfo(workspaceId, missingRates),
      this.billingStore.listInvoices(workspaceId),
      this.crmStore.listCustomers(workspaceId),
    ]);
    const custMap = new Map(customers.map(c => [c.id, c.companyName]));

    const totals = emptyAging();
    const byCustomerMap = new Map<
      string,
      {
        customerId: string;
        customerName: string;
        invoiceCount: number;
        currentMinor: number;
        days1To30Minor: number;
        days31To60Minor: number;
        days61To90Minor: number;
        days90PlusMinor: number;
        totalOutstandingMinor: number;
      }
    >();

    const openInvoices: ArAgingReportDto['invoices'] = [];

    for (const inv of invoices) {
      if (inv.status === 'draft' || inv.status === 'void' || inv.balanceDueMinor <= 0) continue;
      const dueMs = Date.parse(`${inv.dueDate}T00:00:00Z`);
      const daysPastDue = Math.floor((asOfMs - dueMs) / 86_400_000);
      const bucket = agingBucket(daysPastDue);
      const bal = toBaseMinor(inv.balanceDueMinor, inv.currency);
      ledger?.add(invoiceSource(inv, inv.balanceDueMinor), { balance: bal }, [
        `bucket:${bucket}`,
        `customer:${inv.customerId}`,
        `customer:${inv.customerId}:${bucket}`,
      ]);
      addBalance(totals, bucket, bal);

      const customerName = inv.customerName || custMap.get(inv.customerId) || 'Customer';
      let custRow = byCustomerMap.get(inv.customerId);
      if (!custRow) {
        custRow = {
          customerId: inv.customerId,
          customerName,
          invoiceCount: 0,
          currentMinor: 0,
          days1To30Minor: 0,
          days31To60Minor: 0,
          days61To90Minor: 0,
          days90PlusMinor: 0,
          totalOutstandingMinor: 0,
        };
        byCustomerMap.set(inv.customerId, custRow);
      }
      custRow.invoiceCount += 1;
      addBalance(custRow, bucket, bal);

      openInvoices.push({
        invoiceId: inv.id,
        invoiceNumber: inv.invoiceNumber,
        customerId: inv.customerId,
        customerName,
        issueDate: inv.issueDate,
        dueDate: inv.dueDate,
        daysPastDue: Math.max(0, daysPastDue),
        bucket,
        totalMinor: inv.totalMinor,
        balanceDueMinor: inv.balanceDueMinor,
        currency: inv.currency,
        status: inv.status,
      });
    }

    openInvoices.sort((a, b) => b.daysPastDue - a.daysPastDue);
    const byCustomer = [...byCustomerMap.values()].sort((a, b) => b.totalOutstandingMinor - a.totalOutstandingMinor);

    return {
      ...(missingRates.size ? { missingRates: [...missingRates].sort() } : {}),
      asOfDate,
      currency,
      totals,
      byCustomer,
      invoices: openInvoices,
    };
  }

  async getTaxSummaryReport(workspaceId: string, opts?: ReportFilters, ledger?: LedgerCapture): Promise<TaxSummaryReportDto> {
    const range = defaultRange(opts?.from, opts?.to);
    const [{ currency, toBaseMinor }, invoices, taxRates] = await Promise.all([
      this.getWorkspaceInfo(workspaceId),
      this.billingStore.listInvoices(workspaceId),
      this.billingStore.listTaxRates(workspaceId),
    ]);
    const taxCodeMap = new Map(taxRates.map(t => [t.id, t.code]));

    const taxMap = new Map<
      string,
      {
        taxRateId: string;
        name: string;
        code: string;
        taxType: 'standard' | 'compound' | 'withholding';
        rateBps: number;
        taxableMinor: number;
        taxAmountMinor: number;
        invoiceIds: Set<string>;
      }
    >();

    let taxableSalesMinor = 0;
    let standardTaxMinor = 0;
    let withholdingTaxMinor = 0;
    let invoiceCount = 0;

    for (const inv of invoices) {
      if (inv.liveTax || inv.status === 'draft' || inv.status === 'void') continue;
      if (!inRange(inv.issueDate, range)) continue;
      invoiceCount += 1;
      const invTaxable = toBaseMinor(inv.subtotalMinor - inv.discountMinor, inv.currency);
      taxableSalesMinor += invTaxable;
      ledger?.add(invoiceSource(inv, inv.subtotalMinor - inv.discountMinor), { taxable: invTaxable });

      for (const entry of inv.taxBreakdown) {
        const entryAmt = toBaseMinor(entry.amountMinor, inv.currency);
        const taxType: 'standard' | 'compound' | 'withholding' = entry.isWithholding ? 'withholding' : entry.isCompound ? 'compound' : 'standard';
        const key = entry.id || `${entry.name}:${entry.rateBps}:${taxType}`;
        const code =
          (entry.id ? taxCodeMap.get(entry.id) : undefined) ||
          entry.name
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, '')
            .slice(0, 8) ||
          'TAX';
        let agg = taxMap.get(key);
        if (!agg) {
          agg = {
            taxRateId: entry.id || key,
            name: entry.name,
            code,
            taxType,
            rateBps: entry.rateBps,
            taxableMinor: 0,
            taxAmountMinor: 0,
            invoiceIds: new Set<string>(),
          };
          taxMap.set(key, agg);
        }
        agg.taxableMinor += invTaxable;
        agg.taxAmountMinor += entryAmt;
        agg.invoiceIds.add(inv.id);
        ledger?.add(
          invoiceSource(inv, entry.amountMinor),
          {
            vat: entry.isWithholding ? undefined : entryAmt,
            withholding: entry.isWithholding ? Math.abs(entryAmt) : undefined,
            liability: entry.isWithholding ? -Math.abs(entryAmt) : entryAmt,
            rate: entryAmt,
          },
          [`rate:${key}`],
        );
        ledger?.add(invoiceSource(inv, inv.subtotalMinor - inv.discountMinor), { rate_base: invTaxable }, [`rate:${key}`]);

        if (entry.isWithholding) {
          withholdingTaxMinor += Math.abs(entryAmt);
        } else {
          standardTaxMinor += entryAmt;
        }
      }
    }

    // Use the document's frozen classifications. A payment-time tax asset does
    // not reduce the VAT liability or the gross value of the original invoice.
    const live = new Map(invoices.filter(i => i.liveTax).map(i => [i.id, i]));
    const legacyWithholdingMinor = withholdingTaxMinor;
    if (live.size) {
      const [credits, receipts] = await Promise.all([this.billingStore.listCreditNotes(workspaceId), this.paymentService.listPayments(workspaceId)]);
      function record(inv: InvoiceDto, source: SourceRow, code: string, rateBps: number, base: number, tax: number, held: boolean) {
        const version = inv.liveTax!.rules.version;
        const key = 'NGN-v' + version + '-' + code;
        const row = taxMap.get(key) ?? {
          taxRateId: key,
          name: code + ' · v' + version,
          code,
          rateBps,
          taxType: held ? ('withholding' as const) : ('standard' as const),
          taxableMinor: 0,
          taxAmountMinor: 0,
          invoiceIds: new Set<string>(),
        };
        row.taxableMinor += base;
        row.taxAmountMinor += tax;
        row.invoiceIds.add(inv.id);
        taxMap.set(key, row);
        if (held) withholdingTaxMinor += tax;
        else {
          standardTaxMinor += tax;
          if (code !== 'EXEMPT') taxableSalesMinor += base;
        }
        const group = ['rate:' + key];
        ledger?.add({ ...source, originalMinor: base }, { rate_base: base, taxable: !held && code !== 'EXEMPT' ? base : undefined }, group);
        ledger?.add(
          { ...source, originalMinor: tax },
          { rate: tax, vat: held ? undefined : tax, liability: held ? undefined : tax, withholding: held ? tax : undefined },
          group,
        );
      }
      function document(inv: InvoiceDto, doc: InvoiceDto | CreditNoteDto) {
        if (!doc.liveTax) return;
        const credit = 'creditNoteNumber' in doc;
        const reference = credit ? doc.creditNoteNumber : doc.invoiceNumber;
        const reversal = doc.status === 'void' ? (credit ? doc.updatedAt : doc.voidedAt) : null;
        for (const [date, sign] of [
          [doc.issueDate, 1],
          [reversal, -1],
        ] as const) {
          if (!date || !inRange(date, range)) continue;
          const source = { ...invoiceSource(inv), date: date.slice(0, 10), label: reference + (sign === 1 ? '' : ' · reversal'), status: doc.status };
          if (!credit && sign === 1) invoiceCount++;
          for (const line of doc.liveTax.lines) {
            const rate = line.code === doc.liveTax.rules.vatCode ? doc.liveTax.rules.vatBps : 0;
            const factor = credit ? -sign : sign;
            record(inv, source, line.code, rate, factor * line.netMinor, factor * line.vatMinor, false);
          }
        }
      }
      for (const inv of live.values()) document(inv, inv);
      for (const credit of credits) {
        const inv = credit.sourceInvoiceId && live.get(credit.sourceInvoiceId);
        if (inv && credit.liveTax) document(inv, credit);
      }
      for (const payment of receipts) {
        const held = payment.metadata.withholding as WithholdingReceipt | undefined;
        const inv = live.get(payment.invoiceId);
        if (!held || !inv?.liveTax || !['succeeded', 'refunded'].includes(payment.status)) continue;
        const { rules, eligibleMinor } = inv.liveTax;
        const share = (amount: number) => taxPortion(eligibleMinor, amount, rules.rounding, inv.totalMinor);
        const base = share(held.paidBefore + held.grossMinor) - share(held.paidBefore);
        for (const [date, sign] of [
          [payment.paymentDate, 1],
          [payment.refundedAt, -1],
        ] as const) {
          if (!date || !inRange(date, range)) continue;
          record(inv, { ...paymentSource(payment), date: date.slice(0, 10) }, held.code, rules.whtBps, sign * base, sign * held.withheldMinor, true);
        }
      }
    }
    const byTaxRate = [...taxMap.values()]
      .map(v => ({
        taxRateId: v.taxRateId,
        name: v.name,
        code: v.code,
        taxType: v.taxType,
        rateBps: v.rateBps,
        taxableMinor: v.taxableMinor,
        taxAmountMinor: v.taxAmountMinor,
        invoiceCount: v.invoiceIds.size,
      }))
      .sort((a, b) => Math.abs(b.taxAmountMinor) - Math.abs(a.taxAmountMinor));

    return {
      range,
      currency,
      totals: {
        taxableSalesMinor,
        standardTaxMinor,
        withholdingTaxMinor,
        netTaxMinor: standardTaxMinor - legacyWithholdingMinor,
        invoiceCount,
      },
      byTaxRate,
    };
  }

  async getIncomeVsExpensesReport(workspaceId: string, opts?: ReportFilters, ledger?: LedgerCapture): Promise<IncomeVsExpensesReportDto> {
    const range = defaultRange(opts?.from, opts?.to);
    const missingRates = new Set<string>();
    const [{ currency, toBaseMinor }, payments, expenses, categories] = await Promise.all([
      this.getWorkspaceInfo(workspaceId, missingRates),
      this.paymentService.listPayments(workspaceId),
      this.crmStore.listExpenses(workspaceId),
      this.crmStore.listExpenseCategories(workspaceId),
    ]);
    const catMap = new Map(categories.map(c => [c.id, c.name]));

    const monthMap = new Map<string, { incomeMinor: number; expensesMinor: number }>();
    const touch = (month: string) => {
      let row = monthMap.get(month);
      if (!row) {
        row = { incomeMinor: 0, expensesMinor: 0 };
        monthMap.set(month, row);
      }
      return row;
    };

    let incomeMinor = 0;
    for (const p of payments) {
      if (!['succeeded', 'refunded', 'partially_refunded'].includes(p.status)) continue;
      if (!inRange(p.paymentDate, range)) continue;
      const { net } = paymentAmounts(p, toBaseMinor);
      const month = p.paymentDate.slice(0, 7);
      incomeMinor += net;
      touch(month).incomeMinor += net;
      ledger?.add(paymentSource(p), { income: net, profit: net, margin: net }, [`month:${month}`]);
    }

    let expensesMinor = 0;
    let billableExpensesMinor = 0;
    let nonBillableExpensesMinor = 0;
    const byCat = new Map<string, { categoryId: string | null; categoryName: string; totalMinor: number; count: number }>();

    for (const e of expenses) {
      if (!inRange(e.expenseDate, range)) continue;
      const expAmt = toBaseMinor(e.amountMinor, e.currency);
      expensesMinor += expAmt;
      if (e.isBillable) billableExpensesMinor += expAmt;
      else nonBillableExpensesMinor += expAmt;
      touch(e.expenseDate.slice(0, 7)).expensesMinor += expAmt;

      const key = e.categoryId || 'uncategorized';
      ledger?.add(
        expenseSource(e),
        {
          expenses: expAmt,
          billable_expenses: e.isBillable ? expAmt : undefined,
          profit: -expAmt,
          margin: -expAmt,
        },
        [`month:${e.expenseDate.slice(0, 7)}`, `category:${key}`],
      );
      let catAgg = byCat.get(key);
      if (!catAgg) {
        catAgg = {
          categoryId: e.categoryId,
          categoryName: e.categoryId ? catMap.get(e.categoryId) || 'Other' : 'Uncategorized',
          totalMinor: 0,
          count: 0,
        };
        byCat.set(key, catAgg);
      }
      catAgg.totalMinor += expAmt;
      catAgg.count += 1;
    }

    const netProfitMinor = incomeMinor - expensesMinor;
    const profitMarginPct = incomeMinor > 0 ? round2((netProfitMinor / incomeMinor) * 100) : 0;
    ledger?.setTotal('margin', profitMarginPct);

    return {
      ...(missingRates.size ? { missingRates: [...missingRates].sort() } : {}),
      range,
      currency,
      totals: {
        incomeMinor,
        expensesMinor,
        billableExpensesMinor,
        nonBillableExpensesMinor,
        netProfitMinor,
        profitMarginPct,
      },
      monthlySeries: [...monthMap.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([month, v]) => ({
          month,
          incomeMinor: v.incomeMinor,
          expensesMinor: v.expensesMinor,
          netProfitMinor: v.incomeMinor - v.expensesMinor,
        })),
      expensesByCategory: [...byCat.values()].sort((a, b) => b.totalMinor - a.totalMinor),
    };
  }

  async getProjectProfitabilityReport(workspaceId: string, opts?: ReportFilters, ledger?: LedgerCapture): Promise<ProjectProfitabilityReportDto> {
    const range = defaultRange(opts?.from, opts?.to);
    const [{ currency, boot, toBaseMinor }, invoices, payments, timeEntries, expenses, customers] = await Promise.all([
      this.getWorkspaceInfo(workspaceId),
      this.billingStore.listInvoices(workspaceId),
      this.paymentService.listPayments(workspaceId),
      this.crmStore.listTimeEntries(workspaceId),
      this.crmStore.listExpenses(workspaceId),
      this.crmStore.listCustomers(workspaceId),
    ]);

    const custMap = new Map(customers.map(c => [c.id, c.companyName]));
    const invoiceProjectMap = new Map(invoices.map(i => [i.id, i.projectId]));

    const rows: ProjectProfitabilityReportDto['projects'] = [];
    let totalInvoiced = 0;
    let totalCollected = 0;
    let totalLabor = 0;
    let totalExpenses = 0;
    let totalHours = 0;
    let totalProfit = 0;

    for (const proj of boot.projects) {
      const projInvoices = invoices.filter(i => i.projectId === proj.id && i.status !== 'draft' && i.status !== 'void' && inRange(i.issueDate, range));
      const invoicedMinor = projInvoices.reduce((s, i) => s + toBaseMinor(i.totalMinor, i.currency), 0);

      const projPayments = payments.filter(
        p =>
          ['succeeded', 'refunded', 'partially_refunded'].includes(p.status) && invoiceProjectMap.get(p.invoiceId) === proj.id && inRange(p.paymentDate, range),
      );
      const collectedMinor = projPayments.reduce((s, p) => s + paymentAmounts(p, toBaseMinor).net, 0);

      const projTime = timeEntries.filter(t => t.projectId === proj.id && inRange(t.startedAt, range));
      const billableMins = projTime.filter(t => t.isBillable).reduce((s, t) => s + t.durationMinutes, 0);
      const nonBillableMins = projTime.filter(t => !t.isBillable).reduce((s, t) => s + t.durationMinutes, 0);
      const laborValueMinor = projTime.reduce((s, t) => {
        const rate = t.hourlyRateMinor ?? proj.hourlyRateMinor ?? 0;
        const labor = Math.round((t.durationMinutes / 60) * rate);
        ledger?.add(
          timeSource(t),
          {
            hours: t.durationMinutes,
            billable_hours: t.isBillable ? t.durationMinutes : undefined,
            labor,
          },
          [`project:${proj.id}`],
        );
        return s + labor;
      }, 0);

      const projExp = expenses.filter(e => e.projectId === proj.id && inRange(e.expenseDate, range));
      const expensesMinor = projExp.reduce((s, e) => s + toBaseMinor(e.amountMinor, e.currency), 0);

      const revenueBasis = collectedMinor > 0 ? collectedMinor : invoicedMinor;
      const netProfitMinor = revenueBasis - expensesMinor;
      const marginPct = revenueBasis > 0 ? round2((netProfitMinor / revenueBasis) * 100) : 0;

      if (ledger) {
        const group = `project:${proj.id}`;
        for (const invoice of projInvoices) {
          const amount = toBaseMinor(invoice.totalMinor, invoice.currency);
          const revenue = collectedMinor > 0 ? undefined : amount;
          ledger.add(invoiceSource(invoice), { invoiced: amount, profit: revenue, margin: revenue }, [group]);
        }
        for (const payment of projPayments) {
          const { net } = paymentAmounts(payment, toBaseMinor);
          const revenue = collectedMinor > 0 ? net : undefined;
          ledger.add(paymentSource(payment), { collected: net, profit: revenue, margin: revenue }, [group]);
        }
        for (const expense of projExp) {
          const amount = toBaseMinor(expense.amountMinor, expense.currency);
          ledger.add(expenseSource(expense), { expenses: amount, profit: -amount, margin: -amount }, [group]);
        }
        ledger.setTotal('margin', marginPct, group);
      }

      totalInvoiced += invoicedMinor;
      totalCollected += collectedMinor;
      totalLabor += laborValueMinor;
      totalExpenses += expensesMinor;
      totalProfit += netProfitMinor;
      totalHours += (billableMins + nonBillableMins) / 60;

      rows.push({
        projectId: proj.id,
        projectKey: proj.key,
        projectName: proj.name,
        customerName: proj.customerId ? custMap.get(proj.customerId) || '—' : 'Internal',
        billingType: proj.billingType || 'fixed',
        invoicedMinor,
        collectedMinor,
        billableHours: round2(billableMins / 60),
        nonBillableHours: round2(nonBillableMins / 60),
        laborValueMinor,
        expensesMinor,
        netProfitMinor,
        marginPct,
      });
    }

    rows.sort((a, b) => b.netProfitMinor - a.netProfitMinor);
    const totalRevenue = rows.reduce((sum, row) => sum + (row.collectedMinor > 0 ? row.collectedMinor : row.invoicedMinor), 0);
    ledger?.setTotal('margin', totalRevenue > 0 ? round2((totalProfit / totalRevenue) * 100) : 0);

    return {
      range,
      currency,
      totals: {
        invoicedMinor: totalInvoiced,
        collectedMinor: totalCollected,
        laborValueMinor: totalLabor,
        expensesMinor: totalExpenses,
        netProfitMinor: totalProfit,
        totalHours: round2(totalHours),
      },
      projects: rows,
    };
  }

  async getTimesheetUtilizationReport(workspaceId: string, opts?: ReportFilters, ledger?: LedgerCapture): Promise<TimesheetUtilizationReportDto> {
    const range = defaultRange(opts?.from, opts?.to);
    const [{ currency, boot }, timeEntries] = await Promise.all([this.getWorkspaceInfo(workspaceId), this.crmStore.listTimeEntries(workspaceId)]);

    const memberMap = new Map(boot.members.filter(m => m.role.key !== 'owner' && m.status !== 'removed').map(m => [m.id, m]));
    const projectRateMap = new Map(boot.projects.map(p => [p.id, p.hourlyRateMinor ?? 0]));

    const agg = new Map<
      string,
      {
        userId: string;
        memberName: string;
        memberTitle: string;
        billableMins: number;
        nonBillableMins: number;
        billableValueMinor: number;
        unbilledMins: number;
      }
    >();

    for (const entry of timeEntries) {
      if (!inRange(entry.startedAt, range)) continue;
      const member = memberMap.get(entry.userId);
      let row = agg.get(entry.userId);
      if (!row) {
        row = {
          userId: entry.userId,
          memberName: member?.name || 'Team Member',
          memberTitle: member?.title || '',
          billableMins: 0,
          nonBillableMins: 0,
          billableValueMinor: 0,
          unbilledMins: 0,
        };
        agg.set(entry.userId, row);
      }
      let value: number | undefined;
      if (entry.isBillable) {
        row.billableMins += entry.durationMinutes;
        const rate = entry.hourlyRateMinor ?? projectRateMap.get(entry.projectId) ?? 0;
        value = Math.round((entry.durationMinutes / 60) * rate);
        row.billableValueMinor += value;
        if (!entry.billedInvoiceId) row.unbilledMins += entry.durationMinutes;
      } else {
        row.nonBillableMins += entry.durationMinutes;
      }
      ledger?.add(
        timeSource(entry),
        {
          hours: entry.durationMinutes,
          billable_hours: entry.isBillable ? entry.durationMinutes : undefined,
          non_billable_hours: entry.isBillable ? undefined : entry.durationMinutes,
          unbilled_hours: entry.isBillable && !entry.billedInvoiceId ? entry.durationMinutes : undefined,
          billable_value: value,
          utilization: entry.durationMinutes,
        },
        [`member:${entry.userId}`],
      );
    }

    const byMember = [...agg.values()]
      .map(r => {
        const totalMins = r.billableMins + r.nonBillableMins;
        const utilizationPct = totalMins > 0 ? round2((r.billableMins / totalMins) * 100) : 0;
        ledger?.setTotal('utilization', utilizationPct, `member:${r.userId}`);
        return {
          userId: r.userId,
          memberName: r.memberName,
          memberTitle: r.memberTitle,
          totalHours: round2(totalMins / 60),
          billableHours: round2(r.billableMins / 60),
          nonBillableHours: round2(r.nonBillableMins / 60),
          utilizationPct,
          billableValueMinor: r.billableValueMinor,
          unbilledHours: round2(r.unbilledMins / 60),
        };
      })
      .sort((a, b) => b.totalHours - a.totalHours);

    const totals = [...agg.values()].reduce(
      (sum, row) => ({
        billable: sum.billable + row.billableMins,
        nonBillable: sum.nonBillable + row.nonBillableMins,
        unbilled: sum.unbilled + row.unbilledMins,
      }),
      { billable: 0, nonBillable: 0, unbilled: 0 },
    );
    const totalMinutes = totals.billable + totals.nonBillable;
    const utilizationPct = totalMinutes > 0 ? round2((totals.billable / totalMinutes) * 100) : 0;
    ledger?.setTotal('utilization', utilizationPct);
    const billableValueMinor = byMember.reduce((s, m) => s + m.billableValueMinor, 0);

    return {
      range,
      currency,
      totals: {
        totalHours: round2(totalMinutes / 60),
        billableHours: round2(totals.billable / 60),
        nonBillableHours: round2(totals.nonBillable / 60),
        utilizationPct,
        billableValueMinor,
        unbilledHours: round2(totals.unbilled / 60),
      },
      byMember,
    };
  }

  async getSalesPipelineReport(workspaceId: string, opts?: ReportFilters, ledger?: LedgerCapture): Promise<SalesPipelineReportDto> {
    const range = defaultRange(opts?.from, opts?.to);
    const [{ currency, toBaseMinor }, pipeline, proposals, estimates] = await Promise.all([
      this.getWorkspaceInfo(workspaceId),
      this.crmStore.getPipelineBootstrap(workspaceId),
      this.engagementStore.listProposals(workspaceId),
      this.billingStore.listEstimates(workspaceId),
    ]);

    const stageMap = new Map(pipeline.stages.map(s => [s.id, s]));
    const sourceMap = new Map(pipeline.sources.map(s => [s.id, s.name]));
    const scopedLeads = pipeline.leads.filter(l => inRange(l.createdAt, range));

    let openLeads = 0;
    let wonLeads = 0;
    let lostLeads = 0;
    let convertedLeads = 0;
    let totalPipelineValueMinor = 0;
    let weightedPipelineValueMinor = 0;
    let wonValueMinor = 0;

    const stageAgg = new Map<
      string,
      { stageId: string; stageName: string; probability: number; leadCount: number; valueMinor: number; weightedValueMinor: number }
    >();
    for (const s of pipeline.stages) {
      stageAgg.set(s.id, { stageId: s.id, stageName: s.name, probability: s.probability, leadCount: 0, valueMinor: 0, weightedValueMinor: 0 });
    }

    const sourceAgg = new Map<string, { sourceName: string; leadCount: number; wonCount: number; valueMinor: number }>();

    for (const lead of scopedLeads) {
      const stage = stageMap.get(lead.stageId);
      const prob = stage?.probability ?? 20;
      const leadValue = toBaseMinor(lead.valueMinor, lead.currency);
      const weighted = Math.round((leadValue * prob) / 100);

      totalPipelineValueMinor += leadValue;
      weightedPipelineValueMinor += weighted;
      if (lead.status === 'won') {
        wonLeads += 1;
        wonValueMinor += leadValue;
      } else if (lead.status === 'lost') {
        lostLeads += 1;
      } else {
        openLeads += 1;
      }
      if (lead.convertedCustomerId) convertedLeads += 1;

      const sRow = stageAgg.get(lead.stageId);
      if (sRow) {
        sRow.leadCount += 1;
        sRow.valueMinor += leadValue;
        sRow.weightedValueMinor += weighted;
      }

      const srcName = lead.sourceId ? sourceMap.get(lead.sourceId) || 'Other' : 'Direct / Unknown';
      ledger?.add(
        {
          kind: 'lead',
          id: lead.id,
          label: lead.name,
          context: lead.company,
          date: lead.createdAt,
          status: lead.convertedCustomerId ? 'converted' : lead.status,
          originalMinor: lead.valueMinor,
          originalCurrency: lead.currency,
        },
        { leads: 1, pipeline: leadValue, weighted, conversion: 1 },
        [`stage:${lead.stageId}`, `source:${srcName}`],
      );
      let srcRow = sourceAgg.get(srcName);
      if (!srcRow) {
        srcRow = { sourceName: srcName, leadCount: 0, wonCount: 0, valueMinor: 0 };
        sourceAgg.set(srcName, srcRow);
      }
      srcRow.leadCount += 1;
      if (lead.status === 'won' || lead.convertedCustomerId) srcRow.wonCount += 1;
      srcRow.valueMinor += leadValue;
    }

    const proposalsInPeriod = proposals.filter(p => inRange(p.issueDate, range) && p.status !== 'draft');
    const estimatesInPeriod = estimates.filter(e => inRange(e.issueDate, range) && e.status !== 'draft');

    const totalLeads = scopedLeads.length;
    const conversionRatePct = totalLeads > 0 ? round2((Math.max(wonLeads, convertedLeads) / totalLeads) * 100) : 0;
    ledger?.setTotal('conversion', conversionRatePct);
    for (const source of sourceAgg.values()) {
      ledger?.setTotal('conversion', source.leadCount ? round2((source.wonCount / source.leadCount) * 100) : 0, `source:${source.sourceName}`);
    }
    if (ledger) {
      for (const p of proposalsInPeriod) {
        const accepted = p.status === 'accepted' || p.status === 'converted';
        ledger.add(
          { kind: 'proposal', id: p.id, label: p.proposalNumber, date: p.issueDate, status: p.status },
          { proposals: 1 },
          accepted ? ['accepted'] : [],
        );
      }
      for (const e of estimatesInPeriod) {
        const accepted = e.status === 'accepted' || e.status === 'invoiced';
        ledger.add(
          { kind: 'estimate', id: e.id, label: e.estimateNumber, date: e.issueDate, status: e.status },
          { estimates: 1 },
          accepted ? ['accepted'] : [],
        );
      }
    }
    const averageDealMinor = totalLeads > 0 ? Math.round(totalPipelineValueMinor / totalLeads) : 0;

    return {
      range,
      currency,
      totals: {
        totalLeads,
        openLeads,
        wonLeads,
        lostLeads,
        convertedLeads,
        conversionRatePct,
        totalPipelineValueMinor,
        weightedPipelineValueMinor,
        wonValueMinor,
        averageDealMinor,
        proposalsSent: proposalsInPeriod.length,
        proposalsAccepted: proposalsInPeriod.filter(p => p.status === 'accepted' || p.status === 'converted').length,
        estimatesSent: estimatesInPeriod.length,
        estimatesAccepted: estimatesInPeriod.filter(e => e.status === 'accepted' || e.status === 'invoiced').length,
      },
      byStage: [...stageAgg.values()],
      bySource: [...sourceAgg.values()]
        .map(r => ({
          ...r,
          conversionRatePct: r.leadCount > 0 ? round2((r.wonCount / r.leadCount) * 100) : 0,
        }))
        .sort((a, b) => b.valueMinor - a.valueMinor),
    };
  }

  async exportReportCsv(
    workspaceId: string,
    type: ReportType,
    opts?: { from?: string; to?: string; asOfDate?: string },
  ): Promise<{ filename: string; csv: string }> {
    if (type === 'revenue_mrr') {
      const r = await this.getRevenueMrrReport(workspaceId, opts);
      return {
        filename: `revenue_mrr_${r.range.from}_${r.range.to}.csv`,
        csv: financialCsv(
          r.missingRates,
          [
            'Month',
            'Invoiced',
            'Collected',
            'Refunded',
            'Net Collected',
            'Currency',
            'Subscription MRR period',
            'Opening',
            'New',
            'Expansion',
            'Contraction',
            'Suspended',
            'Resumed',
            'Churn',
            'Closing',
          ],
          [
            ...r.monthlySeries.map(m => [
              m.month,
              formatMoney(m.invoicedMinor, r.currency),
              formatMoney(m.collectedMinor, r.currency),
              formatMoney(m.refundedMinor, r.currency),
              formatMoney(m.netCollectedMinor, r.currency),
              r.currency,
              ...Array<string>(9).fill(''),
            ]),
            ...r.subscriptionMovements.map(m => [
              '',
              '',
              '',
              '',
              '',
              m.currency,
              r.range.from + ' to ' + r.range.to,
              ...[m.openingMinor, m.newMinor, m.expansionMinor, m.contractionMinor, m.suspendedMinor, m.resumedMinor, m.churnMinor, m.closingMinor].map(v =>
                formatMoney(v, m.currency),
              ),
            ]),
          ],
        ),
      };
    }

    if (type === 'collections') {
      const report = await this.getCollectionsReport(workspaceId, opts);
      const { columns, rows, coverage } = collectionTable(report);
      return {
        filename: `collections_${report.range.from}_${report.range.to}.csv`,
        csv: toCsv([...columns, 'Observation'], rows.length ? rows.map(row => [...row, coverage]) : [[...columns.map(() => ''), coverage]]),
      };
    }

    if (type === 'ar_aging') {
      const r = await this.getArAgingReport(workspaceId, opts);
      return {
        filename: `ar_aging_${r.asOfDate}.csv`,
        csv: financialCsv(
          r.missingRates,
          ['Customer', 'Invoices', 'Current', '1-30 Days', '31-60 Days', '61-90 Days', '90+ Days', 'Total Outstanding'],
          r.byCustomer.map(c => [
            c.customerName,
            c.invoiceCount,
            formatMoney(c.currentMinor, r.currency),
            formatMoney(c.days1To30Minor, r.currency),
            formatMoney(c.days31To60Minor, r.currency),
            formatMoney(c.days61To90Minor, r.currency),
            formatMoney(c.days90PlusMinor, r.currency),
            formatMoney(c.totalOutstandingMinor, r.currency),
          ]),
        ),
      };
    }

    if (type === 'tax_summary') {
      const r = await this.getTaxSummaryReport(workspaceId, opts);
      return {
        filename: `tax_summary_${r.range.from}_${r.range.to}.csv`,
        csv: toCsv(
          ['Tax Name', 'Code', 'Type', 'Rate %', 'Taxable Base', 'Tax Amount', 'Invoices'],
          r.byTaxRate.map(t => [
            t.name,
            t.code,
            t.taxType,
            (t.rateBps / 100).toFixed(2),
            formatMoney(t.taxableMinor, r.currency),
            formatMoney(t.taxAmountMinor, r.currency),
            t.invoiceCount,
          ]),
        ),
      };
    }

    if (type === 'income_expenses') {
      const r = await this.getIncomeVsExpensesReport(workspaceId, opts);
      return {
        filename: `income_vs_expenses_${r.range.from}_${r.range.to}.csv`,
        csv: financialCsv(
          r.missingRates,
          ['Month', 'Income', 'Expenses', 'Net Profit', 'Currency'],
          r.monthlySeries.map(m => [
            m.month,
            formatMoney(m.incomeMinor, r.currency),
            formatMoney(m.expensesMinor, r.currency),
            formatMoney(m.netProfitMinor, r.currency),
            r.currency,
          ]),
        ),
      };
    }

    if (type === 'project_profitability') {
      const r = await this.getProjectProfitabilityReport(workspaceId, opts);
      return {
        filename: `project_profitability_${r.range.from}_${r.range.to}.csv`,
        csv: toCsv(
          ['Key', 'Project', 'Customer', 'Invoiced', 'Collected', 'Billable Hours', 'Expenses', 'Net Profit', 'Margin %'],
          r.projects.map(p => [
            p.projectKey,
            p.projectName,
            p.customerName,
            formatMoney(p.invoicedMinor, r.currency),
            formatMoney(p.collectedMinor, r.currency),
            p.billableHours,
            formatMoney(p.expensesMinor, r.currency),
            formatMoney(p.netProfitMinor, r.currency),
            `${p.marginPct}%`,
          ]),
        ),
      };
    }

    if (type === 'timesheet_utilization') {
      const r = await this.getTimesheetUtilizationReport(workspaceId, opts);
      return {
        filename: `timesheet_utilization_${r.range.from}_${r.range.to}.csv`,
        csv: toCsv(
          ['Member', 'Title', 'Total Hours', 'Billable Hours', 'Non-Billable Hours', 'Utilization %', 'Unbilled Hours', 'Billable Value'],
          r.byMember.map(m => [
            m.memberName,
            m.memberTitle,
            m.totalHours,
            m.billableHours,
            m.nonBillableHours,
            `${m.utilizationPct}%`,
            m.unbilledHours,
            formatMoney(m.billableValueMinor, r.currency),
          ]),
        ),
      };
    }

    const r = await this.getSalesPipelineReport(workspaceId, opts);
    return {
      filename: `sales_pipeline_${r.range.from}_${r.range.to}.csv`,
      csv: toCsv(
        ['Stage', 'Probability %', 'Leads', 'Pipeline Value', 'Weighted Value'],
        r.byStage.map(s => [
          s.stageName,
          `${s.probability}%`,
          s.leadCount,
          formatMoney(s.valueMinor, r.currency),
          formatMoney(s.weightedValueMinor, r.currency),
        ]),
      ),
    };
  }

  async buildReportPdfInput(
    workspaceId: string,
    type: ReportType,
    opts?: { from?: string; to?: string; asOfDate?: string },
  ): Promise<{ filenameBase: string; input: PdfReportRenderInput }> {
    const ws = await this.getWorkspaceInfo(workspaceId);
    const generatedAt = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';

    if (type === 'revenue_mrr') {
      const r = await this.getRevenueMrrReport(workspaceId, opts);
      return {
        filenameBase: `Revenue_MRR_${r.range.from}_${r.range.to}`,
        input: {
          workspaceName: ws.workspaceName,
          brandColor: ws.brandColor,
          title: 'Revenue & MRR Report',
          subtitle: `Period: ${r.range.from} to ${r.range.to}`,
          generatedAt,
          kpis: [
            { label: 'Net Collected', value: formatMoney(r.totals.netCollectedMinor, r.currency) },
            { label: 'Total Invoiced', value: formatMoney(r.totals.invoicedMinor, r.currency) },
            { label: 'Active MRR', value: formatMoney(r.totals.mrrMinor, r.currency) },
            { label: 'Projected ARR', value: formatMoney(r.totals.arrMinor, r.currency) },
          ],
          footnote: [
            missingRateNote(r.missingRates),
            `Active MRR as of ${r.mrrAsOf}.`,
            r.unconvertedCurrencies.length ? 'Missing MRR rates for ' + r.unconvertedCurrencies.join(', ') : '',
            ...r.subscriptionMovements.map(
              m =>
                `Subscription MRR (${m.currency}) · Opening ${formatMoney(m.openingMinor, m.currency)}, new ${formatMoney(m.newMinor, m.currency)}, expansion ${formatMoney(m.expansionMinor, m.currency)}, contraction ${formatMoney(m.contractionMinor, m.currency)}, suspended ${formatMoney(m.suspendedMinor, m.currency)}, resumed ${formatMoney(m.resumedMinor, m.currency)}, churn ${formatMoney(m.churnMinor, m.currency)}, closing ${formatMoney(m.closingMinor, m.currency)}.`,
            ),
          ]
            .filter(Boolean)
            .join(' '),
          columns: ['Month', 'Invoiced', 'Collected', 'Refunded', 'Net Collected'],
          rows: r.monthlySeries.map(m => [
            m.month,
            formatMoney(m.invoicedMinor, r.currency),
            formatMoney(m.collectedMinor, r.currency),
            formatMoney(m.refundedMinor, r.currency),
            formatMoney(m.netCollectedMinor, r.currency),
          ]),
        },
      };
    }

    if (type === 'collections') {
      const report = await this.getCollectionsReport(workspaceId, opts);
      const { columns, rows, coverage } = collectionTable(report);
      return {
        filenameBase: `Collections_${report.range.from}_${report.range.to}`,
        input: {
          workspaceName: ws.workspaceName,
          brandColor: ws.brandColor,
          generatedAt,
          title: 'Collections by day 30',
          subtitle: `${report.range.from} to ${report.range.to} · ${coverage}`,
          kpis: [],
          columns,
          rows,
          footnote:
            'Net of completed refunds. Average days includes only invoices paid in full by day 30. Excludes credits, withholding and unreconciled receipts.',
        },
      };
    }

    if (type === 'ar_aging') {
      const r = await this.getArAgingReport(workspaceId, opts);
      return {
        filenameBase: `AR_Aging_${r.asOfDate}`,
        input: {
          workspaceName: ws.workspaceName,
          brandColor: ws.brandColor,
          title: 'Accounts Receivable Aging Report',
          subtitle: `As of ${r.asOfDate}`,
          generatedAt,
          footnote: missingRateNote(r.missingRates),
          kpis: [
            { label: 'Total Open AR', value: formatMoney(r.totals.totalOutstandingMinor, r.currency) },
            { label: 'Current', value: formatMoney(r.totals.currentMinor, r.currency) },
            { label: '1–60 Days Overdue', value: formatMoney(r.totals.days1To30Minor + r.totals.days31To60Minor, r.currency) },
            { label: '61+ Days Overdue', value: formatMoney(r.totals.days61To90Minor + r.totals.days90PlusMinor, r.currency) },
          ],
          columns: ['Customer', 'Open Inv', 'Current', '1-30d', '31-60d', '61-90d', '90+d', 'Total Due'],
          rows: r.byCustomer.map(c => [
            c.customerName,
            c.invoiceCount,
            formatMoney(c.currentMinor, r.currency),
            formatMoney(c.days1To30Minor, r.currency),
            formatMoney(c.days31To60Minor, r.currency),
            formatMoney(c.days61To90Minor, r.currency),
            formatMoney(c.days90PlusMinor, r.currency),
            formatMoney(c.totalOutstandingMinor, r.currency),
          ]),
        },
      };
    }

    if (type === 'tax_summary') {
      const r = await this.getTaxSummaryReport(workspaceId, opts);
      return {
        filenameBase: `Tax_Summary_${r.range.from}_${r.range.to}`,
        input: {
          workspaceName: ws.workspaceName,
          brandColor: ws.brandColor,
          title: 'Tax Summary Report (VAT & WHT)',
          subtitle: `Period: ${r.range.from} to ${r.range.to}`,
          generatedAt,
          kpis: [
            { label: 'Taxable Sales', value: formatMoney(r.totals.taxableSalesMinor, r.currency) },
            { label: 'Standard / VAT', value: formatMoney(r.totals.standardTaxMinor, r.currency) },
            { label: 'Withholding (WHT)', value: formatMoney(r.totals.withholdingTaxMinor, r.currency) },
            { label: 'Net Tax Liability', value: formatMoney(r.totals.netTaxMinor, r.currency) },
          ],
          columns: ['Tax', 'Code', 'Type', 'Rate', 'Taxable Base', 'Tax Amount', 'Invoices'],
          rows: r.byTaxRate.map(t => [
            t.name,
            t.code,
            t.taxType.toUpperCase(),
            `${(t.rateBps / 100).toFixed(2)}%`,
            formatMoney(t.taxableMinor, r.currency),
            formatMoney(t.taxAmountMinor, r.currency),
            t.invoiceCount,
          ]),
        },
      };
    }

    if (type === 'income_expenses') {
      const r = await this.getIncomeVsExpensesReport(workspaceId, opts);
      return {
        filenameBase: `Income_vs_Expenses_${r.range.from}_${r.range.to}`,
        input: {
          workspaceName: ws.workspaceName,
          brandColor: ws.brandColor,
          title: 'Income vs. Expenses (Profit & Loss)',
          subtitle: `Period: ${r.range.from} to ${r.range.to}`,
          generatedAt,
          footnote: missingRateNote(r.missingRates),
          kpis: [
            { label: 'Collected Income', value: formatMoney(r.totals.incomeMinor, r.currency) },
            { label: 'Total Expenses', value: formatMoney(r.totals.expensesMinor, r.currency) },
            { label: 'Net Profit', value: formatMoney(r.totals.netProfitMinor, r.currency) },
            { label: 'Profit Margin', value: `${r.totals.profitMarginPct}%` },
          ],
          columns: ['Month', 'Collected Income', 'Expenses', 'Net Profit'],
          rows: r.monthlySeries.map(m => [
            m.month,
            formatMoney(m.incomeMinor, r.currency),
            formatMoney(m.expensesMinor, r.currency),
            formatMoney(m.netProfitMinor, r.currency),
          ]),
        },
      };
    }

    if (type === 'project_profitability') {
      const r = await this.getProjectProfitabilityReport(workspaceId, opts);
      return {
        filenameBase: `Project_Profitability_${r.range.from}_${r.range.to}`,
        input: {
          workspaceName: ws.workspaceName,
          brandColor: ws.brandColor,
          title: 'Project Profitability Report',
          subtitle: `Period: ${r.range.from} to ${r.range.to}`,
          generatedAt,
          kpis: [
            { label: 'Project Invoiced', value: formatMoney(r.totals.invoicedMinor, r.currency) },
            { label: 'Collected', value: formatMoney(r.totals.collectedMinor, r.currency) },
            { label: 'Project Expenses', value: formatMoney(r.totals.expensesMinor, r.currency) },
            { label: 'Net Profit', value: formatMoney(r.totals.netProfitMinor, r.currency) },
          ],
          columns: ['Project', 'Customer', 'Invoiced', 'Collected', 'Billable Hrs', 'Expenses', 'Net Profit', 'Margin'],
          rows: r.projects.map(p => [
            `${p.projectKey} · ${p.projectName}`,
            p.customerName,
            formatMoney(p.invoicedMinor, r.currency),
            formatMoney(p.collectedMinor, r.currency),
            `${p.billableHours}h`,
            formatMoney(p.expensesMinor, r.currency),
            formatMoney(p.netProfitMinor, r.currency),
            `${p.marginPct}%`,
          ]),
        },
      };
    }

    if (type === 'timesheet_utilization') {
      const r = await this.getTimesheetUtilizationReport(workspaceId, opts);
      return {
        filenameBase: `Timesheet_Utilization_${r.range.from}_${r.range.to}`,
        input: {
          workspaceName: ws.workspaceName,
          brandColor: ws.brandColor,
          title: 'Timesheet Utilization Report',
          subtitle: `Period: ${r.range.from} to ${r.range.to}`,
          generatedAt,
          kpis: [
            { label: 'Total Hours', value: `${r.totals.totalHours}h` },
            { label: 'Billable Hours', value: `${r.totals.billableHours}h` },
            { label: 'Utilization', value: `${r.totals.utilizationPct}%` },
            { label: 'Billable Value', value: formatMoney(r.totals.billableValueMinor, r.currency) },
          ],
          columns: ['Team Member', 'Total Hrs', 'Billable Hrs', 'Non-Billable', 'Utilization', 'Unbilled Hrs', 'Billable Value'],
          rows: r.byMember.map(m => [
            m.memberName,
            `${m.totalHours}h`,
            `${m.billableHours}h`,
            `${m.nonBillableHours}h`,
            `${m.utilizationPct}%`,
            `${m.unbilledHours}h`,
            formatMoney(m.billableValueMinor, r.currency),
          ]),
        },
      };
    }

    const r = await this.getSalesPipelineReport(workspaceId, opts);
    return {
      filenameBase: `Sales_Pipeline_${r.range.from}_${r.range.to}`,
      input: {
        workspaceName: ws.workspaceName,
        brandColor: ws.brandColor,
        title: 'Sales Pipeline Conversion Report',
        subtitle: `Period: ${r.range.from} to ${r.range.to}`,
        generatedAt,
        kpis: [
          { label: 'Total Leads', value: String(r.totals.totalLeads) },
          { label: 'Conversion Rate', value: `${r.totals.conversionRatePct}%` },
          { label: 'Pipeline Value', value: formatMoney(r.totals.totalPipelineValueMinor, r.currency) },
          { label: 'Weighted Pipeline', value: formatMoney(r.totals.weightedPipelineValueMinor, r.currency) },
        ],
        columns: ['Stage', 'Probability', 'Leads', 'Pipeline Value', 'Weighted Value'],
        rows: r.byStage.map(s => [
          s.stageName,
          `${s.probability}%`,
          s.leadCount,
          formatMoney(s.valueMinor, r.currency),
          formatMoney(s.weightedValueMinor, r.currency),
        ]),
      },
    };
  }
}
