import { mappedRole } from '@crm-studio/shared';
import { bankAccount } from './payment-mapping.js';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  depreciationSchedule,
  planningSum,
  type AssetCommand,
  type AssetEvent,
  type AssetPreview,
  type AssetRegister,
  type AssetEntry,
  type AssetPost,
  type FixedAsset,
  type AccountingLineDto,
} from '@crm-studio/shared';
import type { AccountingState } from './accounting-store.js';

export class AssetError extends Error {}
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new AssetError(message);
}

// Replay the append-only history. A reversal releases just the most recent live action.
export function assetsOf(state: AccountingState): FixedAsset[] {
  const grouped = new Map<string, AssetEvent[]>();
  for (const event of state.assetEvents ?? []) {
    const list = grouped.get(event.assetId) ?? [];
    list.push(event);
    grouped.set(event.assetId, list);
  }
  return [...grouped].map(([id, history]) => {
    const registration = history[0]!.command;
    check(registration.action === 'acquire', 'Missing asset acquisition.');
    const live: AssetEvent[] = [];
    for (const e of history) {
      if (e.command.action === 'reverse') {
        check(live.pop()?.requestId === e.command.targetId, 'Invalid reversal history.');
      } else live.push(e);
    }
    const latest = live.at(-1);
    const disposedOn = latest?.command.action === 'dispose' ? latest.command.date : null;
    const accumulatedMinor = planningSum(...live.map(e => e.depreciationMinor));
    return {
      id,
      registration,
      history,
      status: !latest ? 'reversed' : disposedOn ? 'disposed' : 'active',
      disposedOn,
      accumulatedMinor,
      bookMinor: !latest || disposedOn ? 0 : registration.costMinor - accumulatedMinor,
      lastThrough: latest?.command.action === 'depreciate' ? latest.command.through : null,
      latestId: latest?.requestId ?? null,
    };
  });
}

export function mappedAssetAccount(state: AccountingState, id: string) {
  return assetsOf(state).some(({ registration: a, status }) => status !== 'reversed' && [a.costId, a.accumulatedId, a.expenseId].includes(id));
}
export function linkedAcquisition(state: AccountingState, id: string) {
  return assetsOf(state).some(({ registration: a, status }) => status !== 'reversed' && a.source.kind === 'link' && a.source.journalId === id);
}
export function assetRegister(state: AccountingState): AssetRegister {
  const assets = assetsOf(state).sort((a, b) => a.registration.tag.localeCompare(b.registration.tag));
  const available: AssetRegister['available'] = [];
  const totals = new Map<string, AssetRegister['reconciliation'][number]>();
  const linked = new Set<string>();
  for (const asset of assets) {
    if (asset.status === 'reversed') continue;
    const a = asset.registration;
    if (a.source.kind === 'link') linked.add(a.source.journalId + ':' + a.source.line);
    for (const role of ['cost', 'accumulated'] as const) {
      const accountId = role === 'cost' ? a.costId : a.accumulatedId;
      const t = totals.get(accountId) ?? { accountId, role, registerMinor: 0, ledgerMinor: 0, differenceMinor: 0 };
      if (asset.status === 'active') t.registerMinor = planningSum(t.registerMinor, role === 'cost' ? a.costMinor : asset.accumulatedMinor);
      totals.set(accountId, t);
    }
  }
  const currency = state.settings!.currency;
  const reversed = new Set([...state.journals.values()].map(j => j.reversalOfId));
  for (const j of state.journals.values()) {
    if (j.status !== 'posted') continue;
    j.lines.forEach((l, line) => {
      const t = totals.get(l.accountId);
      if (t) t.ledgerMinor = planningSum(t.ledgerMinor, (t.role === 'cost' ? 1 : -1) * (l.debitMinor - l.creditMinor));
      const account = state.accounts.get(l.accountId);
      if (
        j.sourceType === 'journal' &&
        j.currency === currency &&
        !reversed.has(j.id) &&
        !j.reversalOfId &&
        l.debitMinor > 0 &&
        account?.accountClass === 'asset' &&
        !account.systemKey &&
        !mappedRole(state.settings?.channelMap, l.accountId) &&
        !account.archived &&
        (!account.currency || account.currency === currency) &&
        !linked.has(j.id + ':' + line)
      ) {
        available.push({
          journalId: j.id,
          line,
          accountId: l.accountId,
          costMinor: l.debitMinor,
          postingDate: j.postingDate,
          voucher: j.voucher,
          memo: j.memo,
        });
      }
    });
  }
  for (const row of totals.values()) row.differenceMinor = planningSum(row.ledgerMinor, -row.registerMinor);
  return {
    assets,
    currency,
    closedThrough: state.settings!.closedThrough,
    available: available.sort((a, b) => b.postingDate.localeCompare(a.postingDate)),
    reconciliation: [...totals.values()],
  };
}

function line(accountId: string, amount: number): AccountingLineDto {
  return { accountId, debitMinor: Math.max(0, amount), creditMinor: Math.max(0, -amount) };
}
export function previewAsset(state: AccountingState, command: AssetCommand): AssetPreview {
  const entries: AssetEntry[] = [];
  let depreciationMinor = 0,
    gainMinor: number | null = null;
  let schedule: AssetPreview['schedule'] = [];
  const account = (id: string, kind: string) => {
    const a = state.accounts.get(id);
    check(
      a && a.accountClass === kind && !a.isGroup && !a.archived && (!a.currency || a.currency === state.settings!.currency),
      'Choose active ' + kind + ' posting accounts in the ledger currency.',
    );
    return a;
  };
  function cash(id: string) {
    check(account(id, 'asset').systemKey === 'cash' || bankAccount(state, id), 'Choose Cash or a mapped bank.');
  }
  const assets = assetsOf(state);
  if (command.action === 'acquire') {
    const a = command;
    check(!assets.some(x => x.status !== 'reversed' && x.registration.tag === a.tag), 'This asset tag is already registered.');
    check(a.inService >= a.acquiredOn && a.costMinor > a.residualMinor, 'Service must start on or after acquisition and residual value must be below cost.');
    check(
      !mappedRole(state.settings?.channelMap, a.costId) &&
        !mappedRole(state.settings?.channelMap, a.accumulatedId) &&
        a.costId !== a.accumulatedId &&
        !account(a.costId, 'asset').systemKey &&
        !account(a.accumulatedId, 'asset').systemKey,
      'Choose distinct, non-system cost and accumulated depreciation accounts.',
    );
    check(
      !assets.some(x => x.status !== 'reversed' && (x.registration.costId === a.accumulatedId || x.registration.accumulatedId === a.costId)),
      'Do not mix cost and accumulated depreciation in one account.',
    );
    account(a.expenseId, 'expense');
    const source = a.source;
    if (source.kind === 'link') {
      const candidate = assetRegister(state).available.find(r => r.journalId === source.journalId && r.line === source.line);
      check(
        candidate && candidate.accountId === a.costId && candidate.costMinor === a.costMinor && candidate.postingDate === a.acquiredOn,
        'Choose an unused, unreversed purchase debit matching the date, cost and account.',
      );
    } else {
      cash(source.paymentId);
      entries.push({
        kind: 'acquisition',
        postingDate: a.acquiredOn,
        memo: a.tag + ' · ' + a.evidence,
        reversalOfId: null,
        lines: [line(a.costId, a.costMinor), line(source.paymentId, -a.costMinor)],
      });
    }
    schedule = depreciationSchedule(a);
  } else {
    const asset = assets.find(x => x.id === command.assetId);
    check(asset && asset.history.length === command.revision, 'Asset unavailable or changed. Refresh the register.');
    const a = asset.registration;
    if (command.action === 'reverse') {
      check(command.targetId === asset.latestId, 'Reverse the most recent live action first.');
      const original = asset.history.find(e => e.requestId === command.targetId)!;
      for (const id of [...original.journalIds].reverse()) {
        const j = state.journals.get(id);
        check(j && j.status === 'posted' && j.sourceId === asset.id && !j.reversalOfId, 'Original asset journal unavailable.');
        entries.push({
          kind: 'reversal',
          postingDate: j.postingDate,
          memo: a.tag + ' · ' + command.reason,
          reversalOfId: id,
          lines: j.lines.map(l => line(l.accountId, l.creditMinor - l.debitMinor)),
        });
      }
      depreciationMinor = -original.depreciationMinor;
    } else {
      check(asset.status === 'active', 'Only an active asset can be depreciated or disposed.');
      const through = command.action === 'dispose' ? command.date : command.through;
      check(through >= a.inService && (!asset.lastThrough || through >= asset.lastThrough), 'Choose a date on or after service and the last depreciation run.');
      schedule = depreciationSchedule(a, command.action === 'dispose' ? through : null);
      for (const row of schedule) {
        if (row.date > through || row.date <= (asset.lastThrough ?? '') || !row.chargeMinor) continue;
        depreciationMinor = planningSum(depreciationMinor, row.chargeMinor);
        entries.push({
          kind: 'depreciation',
          postingDate: row.date,
          memo: a.tag + ' · Depreciation · ' + row.date,
          reversalOfId: null,
          lines: [line(a.expenseId, row.chargeMinor), line(a.accumulatedId, -row.chargeMinor)],
        });
      }
      if (command.action === 'dispose') {
        cash(command.cashId);
        account(command.gainId, 'income');
        account(command.lossId, 'expense');
        const accumulated = planningSum(asset.accumulatedMinor, depreciationMinor);
        gainMinor = command.proceedsMinor - (a.costMinor - accumulated);
        const lines = [
          line(a.costId, -a.costMinor),
          line(a.accumulatedId, accumulated),
          line(command.cashId, command.proceedsMinor),
          line(gainMinor > 0 ? command.gainId : command.lossId, -gainMinor),
        ].filter(l => l.debitMinor || l.creditMinor);
        entries.push({ kind: 'disposal', postingDate: through, memo: a.tag + ' · ' + command.reason, reversalOfId: null, lines });
      } else check(entries.length, 'No further depreciation is due through this date.');
    }
  }
  const token = createHash('sha256')
    .update(JSON.stringify([state.settings!.workspaceId, state.settings!.currency, command, entries]))
    .digest('hex');
  return { token, entries, depreciationMinor, gainMinor, schedule };
}

export function recordAsset(state: AccountingState, user: { id: string; name: string }, input: AssetPost, validate: (preview: AssetPreview) => void) {
  const { requestId, command, token } = input;
  const events = (state.assetEvents ??= []);
  const prior = events.find(e => e.requestId === requestId);
  if (prior) {
    check(prior.actorId === user.id && isDeepStrictEqual(prior.command, command), 'This request ID is already in use.');
    return prior;
  }
  const preview = previewAsset(state, command);
  check(preview.token === token, 'This preview no longer matches the request. Preview again.');
  validate(preview);
  const assetId = command.action === 'acquire' ? requestId : command.assetId;
  const recordedAt = new Date().toISOString();
  const { workspaceId, currency } = state.settings!;
  const journalIds = preview.entries.map(e => {
    const id = randomUUID();
    state.journals.set(id, {
      id,
      workspaceId,
      currency,
      requestId: randomUUID(),
      sourceId: assetId,
      sourceType: 'asset_' + e.kind,
      postingDate: e.postingDate,
      memo: e.memo,
      voucher: 'FA-' + id.toUpperCase(),
      reversalOfId: e.reversalOfId,
      createdAt: recordedAt,
      postedAt: recordedAt,
      postedById: user.id,
      createdById: user.id,
      status: 'posted',
      lines: e.lines,
    });
    return id;
  });
  const event: AssetEvent = {
    assetId,
    requestId,
    revision: command.action === 'acquire' ? 1 : command.revision + 1,
    recordedAt,
    actorId: user.id,
    actorName: user.name,
    command,
    journalIds,
    depreciationMinor: preview.depreciationMinor,
  };
  events.push(event);
  return event;
}
