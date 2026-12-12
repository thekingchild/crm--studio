import { createHash, randomUUID } from 'node:crypto';
import { fxMinor, formatFxRate, type FxPosition, type FxMovement, type FxPreview, type FxQuery, type AccountingLineDto } from '@crm-studio/shared';
import type { AccountingEvent, AccountingState, JournalRecord } from './accounting-store.js';

export class FxError extends Error {}
function safe(value: bigint | number) {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new FxError('Exchange amount exceeds the supported range.');
  return n;
}
type Effect = AccountingEvent['effects'][number];
function translated(effect: Effect, rate: string | null, currency: string, base: string) {
  if (!rate || !/^\d+$/.test(rate) || BigInt(rate) <= 0n) throw new FxError('Missing booked exchange rate for ' + currency);
  const convert = (n: string) => fxMinor(BigInt(n), BigInt(rate), currency, base);
  if (effect.balanceBefore !== undefined && effect.balanceAfter !== undefined) {
    return safe(convert(effect.balanceAfter) - convert(effect.balanceBefore));
  }
  return safe(convert(effect.amount));
}

// Release each document at its own booked rate. Measure the rate difference
// on the settling leg's balance interval, which unwinds exactly on a refund.
export function translateEvent(event: AccountingEvent, base: string) {
  const control = event.effects.find(e => e.account === 'receivable' || e.account === 'payable');
  const booked = control?.rateMicros ?? event.exchangeRateMicros;
  let realizedMinor = 0;
  const legs = event.effects.map(effect => {
    const rate = effect.rateMicros ?? event.exchangeRateMicros;
    const amount = safe(BigInt(effect.amount));
    if (
      effect.balanceBefore !== undefined &&
      effect.balanceAfter !== undefined &&
      BigInt(effect.balanceAfter) - BigInt(effect.balanceBefore) !== BigInt(effect.amount)
    )
      throw new FxError('Source balance change does not match its posting amount');
    const value = base === event.currency ? amount : translated(effect, rate, event.currency, base);
    if (base !== event.currency && control && rate !== booked && ['customerCredit', 'cash', 'bank'].includes(effect.account)) {
      realizedMinor = safe(realizedMinor + value - translated(effect, booked, event.currency, base));
    }
    return { effect, amount, value, rate };
  });
  return { legs, realizedMinor };
}

export function fxAccount(state: AccountingState, workspaceId: string, key: 'realizedFx' | 'unrealizedFx') {
  const existing = [...state.accounts.values()].find(row => row.systemKey === key);
  if (existing) return existing.id;
  const id = randomUUID();
  const realized = key === 'realizedFx';
  const numbers = new Set([...state.accounts.values()].map(a => a.number));
  let number = realized ? 4300 : 4301;
  while (numbers.has(String(number))) number++;
  const parent = [...state.accounts.values()].find(a => a.accountClass === 'income' && a.isGroup && !a.parentId && !a.archived);
  state.accounts.set(id, {
    id,
    workspaceId,
    systemKey: key,
    number: String(number),
    name: (realized ? 'Realized' : 'Unrealized') + ' exchange gain or loss',
    accountClass: 'income',
    currency: null,
    archived: false,
    isGroup: false,
    parentId: parent?.id ?? null,
  });
  return id;
}

export function previewFx(state: AccountingState, query: FxQuery, base: string): FxPreview {
  const { through, currency, rateMicros } = query;
  if (currency === base) throw new FxError('Select a foreign currency.');
  const positions = new Map<string, FxPosition>();
  const movements: FxMovement[] = [];
  const history: FxPreview['history'] = [];
  const digest = createHash('sha256');
  const accounts = new Map([...state.accounts.values()].map(a => [a.systemKey, a]));
  for (const key of ['receivable', 'customerCredit', 'payable', 'reimbursement']) {
    const a = accounts.get(key);
    if (a)
      positions.set(a.id, {
        accountId: a.id,
        account: a.number + ' · ' + a.name,
        nativeMinor: 0,
        bookedMinor: 0,
        previousMinor: 0,
        targetMinor: 0,
        adjustmentMinor: 0,
      });
  }
  // Native amounts include movements which rounded to zero in the base ledger.
  const events = [...state.events.values()]
    .filter(e => e.currency === currency && (e.effectivePostingDate ?? e.postingDate) <= through)
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const e of events) {
    if (!e.processedAt) throw new FxError('Resolve pending postings for ' + currency + ' before revaluation.');
    digest.update(e.id);
    const { legs, realizedMinor } = translateEvent(e, base);
    for (const { effect, amount } of legs) {
      const row = positions.get(accounts.get(effect.account)?.id ?? '');
      if (row) row.nativeMinor = safe(row.nativeMinor + amount);
    }
    const control = legs.find(l => l.effect.account === 'receivable' || l.effect.account === 'payable');
    const settlement = legs.find(l => ['cash', 'bank', 'clearing', 'customerCredit'].includes(l.effect.account));
    if (control && settlement) {
      const rounding = state.journals.get(e.id)?.lines.find(l => l.accountId === accounts.get('rounding')?.id);
      movements.push({
        id: e.id,
        date: e.effectivePostingDate ?? e.postingDate,
        voucher: e.voucher,
        nativeMinor: -control.amount,
        bookedRateMicros: safe(Number(control.rate)),
        settlementRateMicros: safe(Number(settlement.rate)),
        controlMinor: -control.value,
        settlementMinor: settlement.value,
        realizedMinor,
        roundingMinor: rounding ? rounding.debitMinor - rounding.creditMinor : 0,
      });
    }
  }
  for (const j of state.journals.values()) {
    if (j.status !== 'posted' || j.postingDate > through) continue;
    const source = state.events.get(j.id);
    const valuation = j.lines.some(l => l.revaluation?.currency === currency);
    if (valuation) history.push({ id: j.id, date: j.postingDate, voucher: j.voucher, memo: j.memo });
    for (const line of j.lines) {
      const row = positions.get(line.accountId);
      if (!row) continue;
      const value = line.debitMinor - line.creditMinor;
      if (line.revaluation?.currency === currency) row.previousMinor = safe(row.previousMinor + value);
      else if (source?.currency === currency) row.bookedMinor = safe(row.bookedMinor + value);
    }
  }
  const rows = [...positions.values()].filter(row => row.nativeMinor || row.bookedMinor || row.previousMinor);
  for (const row of rows) {
    row.targetMinor = safe(fxMinor(BigInt(row.nativeMinor), BigInt(rateMicros), currency, base));
    row.adjustmentMinor = safe(BigInt(row.targetMinor) - BigInt(row.bookedMinor) - BigInt(row.previousMinor));
  }
  const closedThrough = state.settings?.closedThrough ?? null;
  const newest = (a: { date: string; id: string }, b: { date: string; id: string }) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id);
  history.sort(newest);
  const token = digest.update(JSON.stringify([through, currency, rateMicros, base, closedThrough, rows, history])).digest('hex');
  return {
    ...query,
    base,
    closedThrough,
    positions: rows,
    movements: movements.sort(newest).slice(0, 100),
    history,
    token,
    reversalDate: new Date(Date.parse(through) + 86400000).toISOString().slice(0, 10),
  };
}

export function revaluationPair(state: AccountingState, ws: string, actor: string, preview: FxPreview, reason: string) {
  const { positions, base, currency, rateMicros, through, reversalDate } = preview;
  const changes = positions.filter(r => r.adjustmentMinor);
  if (!changes.length) throw new FxError('There is no adjustment to post.');
  const offset = fxAccount(state, ws, 'unrealizedFx');
  const line = (accountId: string, amount: number): AccountingLineDto => ({ accountId, debitMinor: Math.max(amount, 0), creditMinor: Math.max(-amount, 0) });
  const lines = changes.flatMap(r => [
    {
      ...line(r.accountId, r.adjustmentMinor),
      revaluation: { currency, rateMicros, nativeMinor: r.nativeMinor, carryingMinor: safe(r.bookedMinor + r.previousMinor) },
    },
    line(offset, -r.adjustmentMinor),
  ]);
  const id = randomUUID(),
    reverse = randomUUID(),
    at = new Date().toISOString();
  const memo = currency + ' at ' + formatFxRate(rateMicros) + ' ' + base + ' · ' + reason;
  const journal: JournalRecord = {
    id,
    requestId: id,
    workspaceId: ws,
    currency: base,
    postingDate: through,
    voucher: 'FX-' + currency + '-' + through + '-' + id.slice(0, 8),
    status: 'posted',
    sourceType: 'fx_revaluation',
    sourceId: id,
    reversalOfId: null,
    createdById: actor,
    postedById: actor,
    createdAt: at,
    postedAt: at,
    memo,
    lines,
  };
  const reversal: JournalRecord = {
    ...journal,
    id: reverse,
    requestId: reverse,
    postingDate: reversalDate,
    sourceType: 'fx_reversal',
    voucher: 'REV-' + journal.voucher,
    reversalOfId: id,
    memo: 'Reverse ' + memo,
    lines: lines.map(l => ({ ...l, debitMinor: l.creditMinor, creditMinor: l.debitMinor })),
  };
  return { journal, reversal };
}
