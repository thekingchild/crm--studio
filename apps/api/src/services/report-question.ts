import { CURRENCY_META, customReportSchema, type CollectionMeasure, type CustomReportQuery } from '@crm-studio/shared';

const day = 86400000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const monthNames = [
  'january janvier',
  'february fevrier',
  'march mars',
  'april avril',
  'may mai',
  'june juin',
  'july juillet',
  'august aout',
  'september septembre',
  'october octobre',
  'november novembre',
  'december decembre',
];
const measures: [CollectionMeasure, RegExp][] = [
  ['average_days', /\b(?:average days to pay|average days to payment|delai moyen de paiement)\b/g],
  ['settled', /\b(?:invoices paid in full|fully paid invoices|paid in full|factures integralement payees)\b/g],
  ['excluded', /\b(?:excluded invoices|excluded|factures exclues)\b/g],
  ['outstanding', /\b(?:outstanding|open|unpaid|impayes)(?: at day 30| after 30 days| a 30 jours)?\b/g],
  ['invoiced', /\b(?:bill|billed|invoiced|amount invoiced|facture|montant facture)\b/g],
  ['collected', /\b(?:net collected|collections|collected|collect|encaissements|encaisse)\b/g],
  ['invoices', /\b(?:invoice count|number of invoices|invoices|factures)\b/g],
];

function monthRange(year: number, month: number) {
  return { from: iso(Date.UTC(year, month, 1)), to: iso(Date.UTC(year, month + 1, 0)) };
}

// Consume only recognized phrases. Leftover words (including unknown filters)
// invalidate the whole plan so a narrower question never runs as a wider report.
export function planQuestion(question: string, today: string): { query: CustomReportQuery } | { error: string } {
  const customers: string[] = [];
  let text = question
    .replace(/\b(?:for|pour)\s+(?:(?:customer|client)\s+)?"([^"\n]{1,80})"/gi, (_, name: string) => {
      customers.push(name.trim());
      return ' ';
    })
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[?.]$/, '');
  if (customers.length > 1 || text.includes('"')) return { error: 'Use one customer name in double quotes.' };
  const ranges: CustomReportQuery['range'][] = [];
  text = text
    .replace(/\b(\d{4}-\d{2}-\d{2}) (?:to|through|and|au|et) (\d{4}-\d{2}-\d{2})\b/g, (_, from: string, to: string) => {
      ranges.push({ from, to });
      return ' ';
    })
    .replace(/\b(last month|le mois dernier|last year|last 30 complete dates|les 30 dernieres dates completes)\b/g, phrase => {
      const now = new Date(today);
      const year = now.getUTCFullYear();
      if (phrase === 'last year') ranges.push({ from: year - 1 + '-01-01', to: year - 1 + '-12-31' });
      else if (phrase.includes('30')) ranges.push({ from: iso(+now - 60 * day), to: iso(+now - 31 * day) });
      else ranges.push(monthRange(year, now.getUTCMonth() - 1));
      return ' ';
    })
    .replace(/\b([a-z]+) ((?:19|20)\d{2})\b(?!-)/g, (phrase, word: string, year: string) => {
      const index = monthNames.findIndex(names => names.split(' ').includes(word));
      if (index === -1) return phrase;
      ranges.push(monthRange(Number(year), index));
      return ' ';
    })
    .replace(/(?<!-)\b(?:19|20)\d{2}\b(?!-)/g, year => {
      ranges.push({ from: year + '-01-01', to: year + '-12-31' });
      return ' ';
    });
  if (ranges.length !== 1) return { error: 'Specify one invoice issue period, such as March 2024 or 2024-03-01 to 2024-03-31.' };
  const groups: CustomReportQuery['groupBy'][] = [];
  text = text.replace(/\b(?:by|per|par) (customer|client|month|mois|currency|devise)\b/g, (_, group: string) => {
    groups.push(['customer', 'client'].includes(group) ? 'customer' : ['month', 'mois'].includes(group) ? 'month' : 'currency');
    return ' ';
  });
  if (groups.length > 1) return { error: 'Choose one grouping by customer, month or currency.' };
  let comparison: CustomReportQuery['comparison'] = 'none';
  text = text.replace(/\b(?:compare(?:d)? (?:to|with) |vs |versus |comparer avec )(?:the |la )?(?:previous period|periode precedente)\b/, () => {
    comparison = 'previous';
    return ' ';
  });
  const currencies: string[] = [];
  text = text.replace(/\b[a-z]{3}\b/g, word => {
    if (!Object.hasOwn(CURRENCY_META, word.toUpperCase())) return word;
    currencies.push(word.toUpperCase());
    return ' ';
  });
  if (currencies.length > 1 || /[$£€₦]/.test(text)) return { error: 'Choose one currency code or omit it to report each currency separately.' };
  const selected: CollectionMeasure[] = [];
  for (const [measure, pattern] of measures) {
    text = text.replace(pattern, () => {
      if (!selected.includes(measure)) selected.push(measure);
      return ' ';
    });
  }
  const leftover = text
    .replace(
      /\b(?:show me|show|what was|what were|what is|how much did we|how much was|how many|give me|total|from|to|between|and|for|in|during|the|of|afficher|et|en|du|pour|entre|les)\b/g,
      '',
    )
    .replace(/[\s,]/g, '');
  if (leftover || !selected.length) return { error: 'Use collections measures only. Check the examples for supported filters and wording.' };
  const parsed = customReportSchema.safeParse({
    range: ranges[0],
    measures: selected,
    comparison,
    groupBy: groups[0] ?? 'currency',
    ...(customers.length && { customer: customers[0] }),
    ...(currencies.length && { currency: currencies[0] }),
    sort: { by: 'group', direction: 'asc' },
  });
  if (!parsed.success) return { error: 'Check the customer filter and issue dates.' };
  return { query: parsed.data };
}
