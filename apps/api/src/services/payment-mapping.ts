import { sql } from '@crm-studio/db';
import { mappedRole, type PaymentMapping, type PaymentRoutes, type OfflinePaymentMethodDto } from '@crm-studio/shared';
import type { AccountingState, AccountingEvent } from './accounting-store.js';

export class MappingError extends Error {}
export function bankAccount(state: Pick<AccountingState, 'accounts' | 'settings'>, id: string) {
  const a = state.accounts.get(id);
  return (
    !!a &&
    !a.isGroup &&
    !a.archived &&
    a.accountClass === 'asset' &&
    (!a.currency || a.currency === state.settings?.currency) &&
    (a.systemKey === 'bank' || mappedRole(state.settings?.channelMap, id) === 'bank')
  );
}
export function routing(state: AccountingState): PaymentRoutes {
  const stored = state.settings?.channelMap;
  if (stored) return stored.routes;
  const system = (key: string) => {
    const id = [...state.accounts.values()].find(a => a.systemKey === key)?.id;
    if (!id) throw new MappingError('Missing system account for ' + key);
    return id;
  };
  const bankId = system('bank');
  const gateway = { bankId, clearingId: system('clearing'), feeId: system('fee') };
  return { bankId, offline: {}, paystack: gateway, flutterwave: gateway };
}
export function setRouting(
  state: AccountingState,
  input: Pick<PaymentMapping, 'revision' | 'routes' | 'reason'>,
  methods: OfflinePaymentMethodDto[],
  actor: string,
  mappedAssetAccount: (state: AccountingState, id: string) => boolean,
) {
  const settings = state.settings!;
  const previous = settings.channelMap;
  if ((previous?.revision ?? 0) !== input.revision) throw new MappingError('Mappings changed. Reload before saving.');
  const routes = input.routes;
  const banks = new Set(previous?.bankIds),
    clearing = new Set(previous?.clearingIds),
    fees = new Set(previous?.feeIds);
  const verify = (id: string, key: 'bank' | 'clearing' | 'fee') => {
    const a = state.accounts.get(id);
    if (
      !a ||
      a.archived ||
      a.isGroup ||
      a.accountClass !== (key === 'fee' ? 'expense' : 'asset') ||
      (a.systemKey && a.systemKey !== key) ||
      (a.currency && a.currency !== settings.currency) ||
      mappedAssetAccount(state, id)
    )
      throw new MappingError('Select an active ' + key + ' posting account in the ledger currency. Fixed asset accounts cannot be used.');
    (key === 'bank' ? banks : key === 'clearing' ? clearing : fees).add(id);
  };
  verify(routes.bankId, 'bank');
  for (const [id, account] of Object.entries(routes.offline)) {
    const method = methods.find(m => m.id === id);
    if (!method || method.methodType === 'cash') throw new MappingError('Choose a bank or mobile channel from this workspace.');
    if (!method.isActive && previous?.routes.offline[id] !== account)
      throw new MappingError('Reactivate this payment method before changing its bank account.');
    verify(account, 'bank');
  }
  for (const g of [routes.paystack, routes.flutterwave]) {
    verify(g.bankId, 'bank');
    verify(g.clearingId, 'clearing');
    verify(g.feeId, 'fee');
  }
  if ([...banks].some(id => clearing.has(id))) throw new MappingError('Bank and clearing accounts must stay separate, including earlier mappings.');
  const channelMap: PaymentMapping = {
    ...input,
    revision: input.revision + 1,
    actor,
    updatedAt: new Date().toISOString(),
    bankIds: [...banks],
    clearingIds: [...clearing],
    feeIds: [...fees],
  };
  state.settings = { ...settings, channelMap };
  return channelMap;
}

// Freeze the route when a source event is captured, before the posting queue runs.
// PostgreSQL captures the same fields in migration 0042.
export function routeEvent(state: AccountingState, event: AccountingEvent, channel?: string) {
  const routes = state.settings?.channelMap?.routes;
  const gateway = channel === 'paystack' || channel === 'flutterwave' ? routes?.[channel] : undefined;
  const prior = event.sourceType === 'payment' ? [...state.events.values()].find(e => e.sourceType === 'payment' && e.sourceId === event.sourceId) : undefined;
  for (const effect of event.effects) {
    if (!['bank', 'clearing', 'fee'].includes(effect.account)) continue;
    const original = prior?.effects.find(l => l.account === effect.account);
    const id = prior
      ? original?.ledgerId
      : (effect.ledgerId ??
        (effect.account === 'bank' ? (routes?.offline[channel ?? ''] ?? routes?.bankId) : effect.account === 'fee' ? gateway?.feeId : gateway?.clearingId));
    if (id) effect.ledgerId = id;
    const bank = prior ? original?.settlementBankId : gateway?.bankId;
    if (effect.account === 'clearing' && bank) effect.settlementBankId = bank;
  }
}

export async function validPaymentBank(
  source: import('@crm-studio/db').DbClient | import('./accounting-store.js').AccountingStore | undefined,
  workspaceId: string,
  bankId: string | undefined | null,
  method: string,
) {
  if (!bankId) return true;
  if (method !== 'bank_transfer' || !source) return false;
  if ('read' in source) return bankAccount(await source.read(workspaceId, 'configuration'), bankId);
  const [row] = await source.execute<{
    ok: boolean;
  }>(sql`select exists(select 1 from accounting_accounts a join accounting_settings s on s.workspace_id=a.workspace_id
 where a.workspace_id=${workspaceId}::uuid and a.id=${bankId}::uuid and not a.archived and not a.is_group and a.account_class='asset' and (a.currency is null or a.currency=s.currency)
 and (a.system_key='bank' or (s.channel_map->'bankIds') ? a.id::text)) as ok`);
  return row?.ok === true;
}
