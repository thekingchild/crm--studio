import { BillingError } from './billing-store.js';
import {
  CURRENCY_META,
  DEFAULT_NUMBERING_CONFIGS,
  computeDocumentTotals,
  formatDocumentNumber,
  type AppliedLineTaxDto,
  type BillingBrandingDto,
  type DocumentLineItemDto,
  type DocumentLineItemInput,
  type DocumentNumberingConfigDto,
  type DocumentType,
  type RecurringFrequency,
  type TaxRateDto,
} from '@crm-studio/shared';

export const DEFAULT_BILLING_BRANDING: BillingBrandingDto = {
  defaultTemplate: 'studio_minimal',
  paperSize: 'A4',
  brandColor: '#4b5bd6',
  logoUrl: null,
  companyAddress: '',
  taxId: '',
  bankDetails: '',
  defaultInvoiceTerms: 'Payment is due within 14 days of issue date.',
  defaultEstimateTerms: 'This estimate is valid until the expiry date shown above.',
  defaultCreditNoteTerms: 'Credit may be applied toward open invoices or refunded upon request.',
  footerText: 'Thank you for your business.',
};

export const DEFAULT_TAX_RATES: Array<{
  name: string;
  code: string;
  rateBps: number;
  taxType: 'standard' | 'compound' | 'withholding';
  isDefault: boolean;
  description: string;
}> = [
  { name: 'VAT 7.5%', code: 'VAT', rateBps: 750, taxType: 'standard', isDefault: true, description: 'Standard Value Added Tax (7.5%)' },
  { name: 'WHT 5%', code: 'WHT', rateBps: 500, taxType: 'withholding', isDefault: false, description: 'Withholding Tax deduction (5%)' },
  { name: 'Zero Rated 0%', code: 'ZERO', rateBps: 0, taxType: 'standard', isDefault: false, description: 'Tax-exempt / export services' },
];

export const DEFAULT_CATALOG_ITEMS = [
  {
    sku: 'SRV-DESIGN',
    name: 'Product & UI/UX Design Sprint',
    description: 'End-to-end interface architecture, design tokens, and interactive prototypes.',
    unit: 'sprint',
    unitPriceMinor: 75_000_000,
    category: 'Design',
  },
  {
    sku: 'SRV-DEV-HR',
    name: 'Full-Stack Engineering Hours',
    description: 'TypeScript, React, API, and database engineering delivery.',
    unit: 'hr',
    unitPriceMinor: 5_000_000,
    category: 'Engineering',
  },
  {
    sku: 'SRV-RETAIN',
    name: 'Monthly Technical Retainer & SLA Support',
    description: 'Ongoing platform maintenance, monitoring, and priority support.',
    unit: 'month',
    unitPriceMinor: 120_000_000,
    category: 'Retainers',
  },
];

export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function addDaysIso(dateIso: string, days: number): string {
  const d = new Date(`${dateIso.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function advanceRecurringDate(dateIso: string, frequency: RecurringFrequency, intervalCount = 1): string {
  const d = new Date(`${dateIso.slice(0, 10)}T00:00:00Z`);
  const step = Math.max(1, intervalCount);
  if (frequency === 'weekly') {
    d.setUTCDate(d.getUTCDate() + 7 * step);
  } else if (frequency === 'biweekly') {
    d.setUTCDate(d.getUTCDate() + 14 * step);
  } else if (frequency === 'monthly') {
    d.setUTCMonth(d.getUTCMonth() + step);
  } else if (frequency === 'quarterly') {
    d.setUTCMonth(d.getUTCMonth() + 3 * step);
  } else {
    d.setUTCFullYear(d.getUTCFullYear() + step);
  }
  return d.toISOString().slice(0, 10);
}

export function daysBetweenIso(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

export function buildNumberingPreview(
  cfg: Pick<DocumentNumberingConfigDto, 'mode' | 'prefix' | 'suffix' | 'padding' | 'randomLength' | 'customPattern' | 'nextSequence'>,
  clientCode = 'ACME',
): string {
  return formatDocumentNumber(
    {
      mode: cfg.mode,
      prefix: cfg.prefix,
      suffix: cfg.suffix,
      padding: cfg.padding,
      randomLength: cfg.randomLength,
      customPattern: cfg.customPattern,
    },
    { sequenceNumber: cfg.nextSequence, clientCode },
  );
}

export function getDefaultCurrenciesForWorkspace(baseCurrency = 'NGN') {
  const base = baseCurrency.toUpperCase();
  const baseDefaults: Array<{ code: string; exchangeRateMicros: number }> = [
    { code: base, exchangeRateMicros: 1_000_000 },
    ...(base !== 'USD' ? [{ code: 'USD', exchangeRateMicros: base === 'NGN' ? 1_600_000_000 : 1_000_000 }] : []),
    ...(base !== 'GBP' ? [{ code: 'GBP', exchangeRateMicros: base === 'NGN' ? 2_020_000_000 : 1_260_000 }] : []),
    ...(base !== 'EUR' ? [{ code: 'EUR', exchangeRateMicros: base === 'NGN' ? 1_730_000_000 : 1_080_000 }] : []),
    ...(base !== 'NGN' ? [{ code: 'NGN', exchangeRateMicros: 625 }] : []),
  ];
  return baseDefaults.map(entry => {
    const meta = CURRENCY_META[entry.code] ?? { symbol: entry.code, decimals: 2, name: entry.code };
    return {
      code: entry.code,
      name: meta.name,
      symbol: meta.symbol,
      decimals: meta.decimals,
      exchangeRateMicros: entry.exchangeRateMicros,
      isBase: entry.code === base,
      isActive: true,
    };
  });
}

export function resolveLineItemsAndTotals(params: {
  liveTax?: import('@crm-studio/shared').LiveTax;
  items: DocumentLineItemInput[];
  taxRates: TaxRateDto[];
  discountType?: 'none' | 'percent' | 'fixed';
  discountValue?: number;
  discountTiming?: 'before_tax' | 'after_tax';
  adjustmentMinor?: number;
  idGenerator: () => string;
}) {
  if (params.liveTax) {
    const { rules, lines } = params.liveTax;
    const taxBreakdown: import('@crm-studio/shared').TaxBreakdownEntry[] = [];
    const lineDtos: DocumentLineItemDto[] = lines.map((line, index) => {
      const { netMinor, vatMinor, grossMinor, treatment, code } = line;
      const rateBps = treatment === 'zero' || treatment === 'exempt' ? 0 : rules.vatBps;
      const tax = { name: code, rateBps, isCompound: false, isWithholding: false };
      const prior = taxBreakdown.find(t => t.name === code);
      if (prior) prior.amountMinor += vatMinor;
      else taxBreakdown.push({ ...tax, amountMinor: vatMinor });
      const description = [
        treatment,
        'Rule v' + rules.version,
        line.withhold && rules.whtBps ? rules.whtCode + ' ' + rules.whtBps / 100 + '% on settlement' : '',
      ]
        .filter(Boolean)
        .join(' · ');
      return {
        id: params.idGenerator(),
        itemType: 'item',
        catalogItemId: null,
        sortOrder: index + 1,
        name: line.name,
        description,
        quantity: 1,
        unit: 'unit',
        unitPriceMinor: netMinor,
        discountBps: 0,
        taxRateIds: [],
        taxes: [tax],
        lineSubtotalMinor: netMinor,
        lineTaxMinor: vatMinor,
        lineTotalMinor: grossMinor,
        isOptional: false,
        isSelected: true,
        sourceTimeEntryId: null,
        sourceExpenseId: null,
      };
    });
    const subtotalMinor = lines.reduce((s, l) => s + l.netMinor, 0);
    const taxTotalMinor = lines.reduce((s, l) => s + l.vatMinor, 0);
    return {
      lineDtos,
      totals: {
        subtotalMinor,
        taxTotalMinor,
        totalMinor: subtotalMinor + taxTotalMinor,
        discountMinor: 0,
        adjustmentMinor: 0,
        taxBreakdown,
        lineTotalsMinor: lines.map(l => l.netMinor),
        lineTaxTotalsMinor: lines.map(l => l.vatMinor),
      },
    };
  }
  const taxMap = new Map(params.taxRates.map(t => [t.id, t]));
  const prepared = params.items.map((item, idx) => {
    const isSection = item.itemType === 'section';
    const appliedTaxes: AppliedLineTaxDto[] = isSection
      ? []
      : (item.taxRateIds ?? [])
          .map(id => taxMap.get(id))
          .filter((t): t is TaxRateDto => Boolean(t))
          .map(t => ({
            id: t.id,
            name: t.name,
            rateBps: t.rateBps,
            isCompound: t.taxType === 'compound',
            isWithholding: t.taxType === 'withholding',
          }));

    return {
      input: item,
      isSection,
      sortOrder: idx + 1,
      appliedTaxes,
    };
  });

  const totals = computeDocumentTotals({
    items: prepared.map(p => ({
      itemType: p.isSection ? 'section' : 'item',
      quantity: p.isSection ? 1 : (p.input.quantity ?? 1),
      unitPriceMinor: p.isSection ? 0 : (p.input.unitPriceMinor ?? 0),
      discountBps: p.isSection ? 0 : (p.input.discountBps ?? 0),
      taxes: p.appliedTaxes,
      isSelected: p.isSection ? false : p.input.isSelected !== false,
    })),
    discountType: params.discountType ?? 'none',
    discountValue: params.discountValue ?? 0,
    discountTiming: params.discountTiming ?? 'before_tax',
    adjustmentMinor: params.adjustmentMinor ?? 0,
  });

  const lineDtos: DocumentLineItemDto[] = prepared.map((p, idx) => {
    const lineSub = p.isSection ? 0 : (totals.lineTotalsMinor[idx] ?? 0);
    const lineTax = p.isSection ? 0 : (totals.lineTaxTotalsMinor[idx] ?? 0);
    return {
      id: params.idGenerator(),
      itemType: p.isSection ? 'section' : 'item',
      catalogItemId: p.isSection ? null : (p.input.catalogItemId ?? null),
      sortOrder: p.sortOrder,
      name: p.input.name,
      description: p.input.description ?? '',
      quantity: p.isSection ? 1 : (p.input.quantity ?? 1),
      unit: p.isSection ? 'section' : (p.input.unit ?? 'unit'),
      unitPriceMinor: p.isSection ? 0 : (p.input.unitPriceMinor ?? 0),
      discountBps: p.isSection ? 0 : (p.input.discountBps ?? 0),
      taxRateIds: p.isSection ? [] : (p.input.taxRateIds ?? []),
      taxes: p.appliedTaxes,
      lineSubtotalMinor: lineSub,
      lineTaxMinor: lineTax,
      lineTotalMinor: lineSub + lineTax,
      isOptional: p.isSection ? false : Boolean(p.input.isOptional),
      isSelected: p.isSection ? true : p.input.isSelected !== false,
      sourceTimeEntryId: p.isSection ? null : (p.input.sourceTimeEntryId ?? null),
      sourceExpenseId: p.isSection ? null : (p.input.sourceExpenseId ?? null),
    };
  });

  return { lineDtos, totals };
}

export function getDefaultNumberingConfig(docType: DocumentType) {
  return DEFAULT_NUMBERING_CONFIGS[docType];
}

export function billableExpensePrice(amountMinor: number, markupBps: number): number {
  const price = Number((BigInt(amountMinor) * (10_000n + BigInt(markupBps)) + 5_000n) / 10_000n);
  if (!Number.isSafeInteger(price)) throw new BillingError(400, 'INVALID_EXPENSE_AMOUNT', 'The billable expense amount exceeds the supported range');
  return price;
}

export function restoreInvoiceState(inv: import('@crm-studio/shared').InvoiceDto) {
  if (inv.status !== 'void' || inv.liveTax || inv.amountPaidMinor || inv.creditsAppliedMinor)
    throw new BillingError(409, 'RESTORE_PROTECTED', 'Only void invoices without live tax, payments or credits can be restored.');
  const status: import('@crm-studio/shared').InvoiceStatus =
    !inv.sentAt && !inv.viewedAt ? 'draft' : inv.dueDate < todayIso() ? 'overdue' : inv.viewedAt ? 'viewed' : 'sent';
  return { status, balanceDueMinor: inv.totalMinor, voidedAt: null, paidAt: null, pdfVersion: inv.pdfVersion + 1 };
}
