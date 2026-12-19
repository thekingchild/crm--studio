import { validDocumentAccount } from './document-posting.js';
import { journalPartyType, journalTypeIssue, type JournalPartyType, isBrokerageControl, mappedRole, type PaymentRoutes } from '@crm-studio/shared';
import { routing, setRouting, bankAccount } from './payment-mapping.js';
import type { PaymentRepository } from './payment-repo.js';
import { assetRegister, linkedAcquisition, mappedAssetAccount, previewAsset, recordAsset } from './fixed-assets.js';
import type { AssetCommand, AssetPost, AssetPreview } from '@crm-studio/shared';
import { FxError, fxAccount, translateEvent, previewFx, revaluationPair } from './foreign-exchange.js';
import { randomUUID } from 'node:crypto';
import { periodStatus } from './period-close.js';
import { periodBlocker, type PeriodCommand, type PeriodDecision, type FxQuery, type FxPost } from '@crm-studio/shared';
import type {
  AccountingAccountDto,
  AccountingAccountInput,
  AccountingJournalDto,
  AccountingJournalInput,
  AccountingLedgerDto,
  AccountingLedgerFilter,
  AccountingLedgerRow,
  AccountingLineDto,
  AccountingReportDto,
  AccountingReportType,
} from '@crm-studio/shared';
import type { BillingStore } from './billing-store.js';
import type { CrmStore } from './crm-store.js';
import { AccountingLedgerQueryError, AccountingPeriodPendingError, LEDGER_EXPORT_LIMIT, LEDGER_PAGE_SIZE } from './accounting-store.js';
import type { AccountingEvent, AccountingLoad, AccountingState, AccountingStore, AccountRecord, JournalRecord } from './accounting-store.js';

type AccountClass = AccountingAccountInput['accountClass'];

const starterChart: ReadonlyArray<readonly [string, string, AccountClass, string | null, string?]> = [
  ['1000', 'Assets', 'asset', null],
  ['1100', 'Cash in Hand', 'asset', '1000'],
  ['1110', 'Cash', 'asset', '1100', 'cash'],
  ['1200', 'Bank Accounts', 'asset', '1000'],
  ['1201', 'Operating Bank', 'asset', '1200', 'bank'],
  ['1220', 'Payment Clearing', 'asset', '1200', 'clearing'],
  ['1300', 'Accounts Receivable', 'asset', '1000', 'receivable'],
  ['1400', 'Stock Assets', 'asset', '1000'],
  ['1410', 'Stock in Hand', 'asset', '1400'],
  ['1500', 'Tax Assets', 'asset', '1000'],
  ['1510', 'Recoverable Tax', 'asset', '1500', 'taxReceivable'],
  ['1600', 'Loans and Advances', 'asset', '1000'],
  ['1610', 'Employee Advances', 'asset', '1600'],
  ['1650', 'Securities and Deposits', 'asset', '1000'],
  ['1651', 'Security Deposits', 'asset', '1650'],
  ['1700', 'Fixed Assets', 'asset', '1000'],
  ['1705', 'Motor Vehicles', 'asset', '1700'],
  ['1740', 'Office Equipment', 'asset', '1700'],
  ['1780', 'Accumulated Depreciation', 'asset', '1700'],
  ['2000', 'Liabilities', 'liability', null],
  ['2100', 'Current Liabilities', 'liability', '2000'],
  ['2110', 'Accounts Payable', 'liability', '2100', 'payable'],
  ['2120', 'Tax Payable', 'liability', '2100', 'taxPayable'],
  ['2130', 'Customer Credits', 'liability', '2100', 'customerCredit'],
  ['2140', 'Staff Reimbursements Payable', 'liability', '2100', 'reimbursement'],
  ['3000', 'Equity', 'equity', null],
  ['3100', 'Opening Balance Equity', 'equity', '3000', 'openingEquity'],
  ['4000', 'Income', 'income', null],
  ['4100', 'Sales Revenue', 'income', '4000', 'revenue'],
  ['4200', 'Sales Returns and Credits', 'income', '4000', 'return'],
  ['5000', 'Expenses', 'expense', null],
  ['5100', 'Operating Expenses', 'expense', '5000'],
  ['5110', 'General Expenses', 'expense', '5100', 'expense'],
  ['5120', 'Payment Processing Fees', 'expense', '5100', 'fee'],
  ['5130', 'Foreign Exchange Rounding', 'expense', '5100', 'rounding'],
];

export class AccountingError extends Error {
  constructor(
    public readonly status: 400 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

function add(a: number, b: number) {
  const value = a + b;
  if (!Number.isSafeInteger(value)) throw new AccountingError(409, 'Balance exceeds the supported minor-unit range');
  return value;
}

export function journalTotals(lines: readonly Pick<AccountingLineDto, 'debitMinor' | 'creditMinor'>[]) {
  return lines.reduce(
    (total, line) => ({
      debitMinor: add(total.debitMinor, line.debitMinor),
      creditMinor: add(total.creditMinor, line.creditMinor),
    }),
    { debitMinor: 0, creditMinor: 0 },
  );
}

function initialize(state: AccountingState, workspaceId: string, currency: string) {
  if (state.settings) return state.settings;
  state.settings = { workspaceId, currency, closedThrough: null, channelMap: null, statementPresets: [] };
  const ids = new Map<string, string>();
  const groups = new Set(starterChart.map(row => row[3]));
  for (const [number, name, accountClass, parent, systemKey] of starterChart) {
    const id = randomUUID();
    state.accounts.set(id, {
      id,
      workspaceId,
      number,
      name,
      accountClass,
      parentId: parent ? ids.get(parent)! : null,
      isGroup: groups.has(number),
      currency: null,
      archived: false,
      systemKey: systemKey ?? null,
    });
    ids.set(number, id);
  }
  return state.settings;
}

function accountDto(
  { workspaceId: _workspaceId, ...account }: AccountRecord,
  balanceMinor = 0,
  currencyBalanceMinor: number | null = null,
): AccountingAccountDto {
  return { ...account, balanceMinor, currencyBalanceMinor };
}

function journalDto({ workspaceId: _workspaceId, ...journal }: JournalRecord): AccountingJournalDto {
  return journal;
}

function postingAccounts(state: AccountingState, accountId?: string): Set<string> {
  if (!accountId) return new Set(state.accounts.keys());
  if (!state.accounts.has(accountId)) throw new AccountingError(404, 'Account not found');
  const descendants = new Set([accountId]);
  const children = new Map<string, string[]>();
  for (const account of state.accounts.values()) {
    if (account.parentId) {
      const current = children.get(account.parentId) ?? [];
      current.push(account.id);
      children.set(account.parentId, current);
    }
  }
  for (const parent of descendants) {
    for (const id of children.get(parent) ?? []) descendants.add(id);
  }
  return descendants;
}

export function validateLines(state: AccountingState, lines: AccountingLineDto[], currency: string, allowArchived = false, brokerage = false) {
  for (const line of lines) {
    const account = state.accounts.get(line.accountId);
    if (!account || account.isGroup || (account.archived && !allowArchived)) throw new AccountingError(400, 'Each line must use an active posting account');
    if (!brokerage && isBrokerageControl(account.systemKey)) throw new AccountingError(409, 'This control is reserved for brokerage postings.');
    if (line.debitMinor > 0 === line.creditMinor > 0) throw new AccountingError(400, 'Enter either a debit or credit on each line');
    if (Boolean(line.transactionCurrency) !== (line.transactionMinor !== undefined) || line.transactionMinor === 0) {
      throw new AccountingError(400, 'Enter both transaction currency and a positive amount');
    }
    if (account.currency && account.currency !== currency && account.currency !== line.transactionCurrency) {
      throw new AccountingError(400, 'The transaction currency must match the account currency');
    }
  }
  const { debitMinor, creditMinor } = journalTotals(lines);
  if (debitMinor <= 0 || debitMinor !== creditMinor) throw new AccountingError(400, 'Journal debits must equal journal credits');
}

function manualJournalLines(
  state: AccountingState,
  input: Pick<AccountingJournalDto, 'entryType' | 'referenceNumber' | 'referenceDate' | 'clearanceDate' | 'lines'>,
  currency: string,
) {
  validateLines(state, input.lines, currency);
  if (input.entryType === 'bank' && (!input.referenceDate || !input.referenceNumber))
    throw new AccountingError(400, 'Enter the bank reference number and date.');
  if (input.clearanceDate && (input.entryType !== 'bank' || !input.referenceDate || input.clearanceDate < input.referenceDate))
    throw new AccountingError(400, 'Bank clearance cannot precede the reference date.');
  const rows = input.lines.map(line => {
    const account = state.accounts.get(line.accountId)!;
    return { ...account, channelRole: mappedRole(state.settings?.channelMap, account.id), debitMinor: line.debitMinor, creditMinor: line.creditMinor };
  });
  const issue = journalTypeIssue(input.entryType ?? 'journal', rows);
  if (issue) throw new AccountingError(400, issue);
  return input.lines.map((line, i) => {
    const type = journalPartyType(rows[i]!.systemKey);
    if (!type) {
      if (line.partyType || line.partyId) throw new AccountingError(400, 'Line ' + (i + 1) + ' cannot have a party.');
      return line;
    }
    const name = state.partyNames?.get(type + ':' + line.partyId);
    if (line.partyType !== type || !line.partyId || !name) throw new AccountingError(400, 'Choose an active ' + type + ' for line ' + (i + 1) + '.');
    return { ...line, partyName: name };
  });
}

export function assertOpen(state: AccountingState, postingDate: string) {
  if (state.settings?.closedThrough && postingDate <= state.settings.closedThrough) {
    throw new AccountingError(409, 'The posting date belongs to a closed period');
  }
}

function postedJournals(state: AccountingState, to: string) {
  return [...state.journals.values()]
    .filter(row => row.status === 'posted' && row.postingDate <= to)
    .sort(
      (a, b) => a.postingDate.localeCompare(b.postingDate) || new Date(a.postedAt!).getTime() - new Date(b.postedAt!).getTime() || a.id.localeCompare(b.id),
    );
}

export interface AccountingWorkspace {
  id: string;
  defaultCurrency: string;
}

export class AccountingService {
  constructor(
    private readonly store: AccountingStore,
    private readonly billing?: Pick<BillingStore, 'listInvoices'>,
    private readonly crm?: Pick<CrmStore, 'listExpenses'>,
    private readonly channels?: Pick<PaymentRepository, 'listOfflineMethods'>,
    private readonly brokerageKey?: string,
  ) {}

  private async snapshot(workspace: AccountingWorkspace, mode: AccountingLoad = 'full') {
    const state = await this.store.read(workspace.id, mode);
    if (state.settings && ![...state.events.values()].some(event => !event.processedAt && !event.error)) return state;
    await this.processEvents(workspace);
    return this.store.read(workspace.id, mode);
  }

  async processEvents(workspace: AccountingWorkspace, retry = false) {
    return this.store.change(
      workspace.id,
      state => {
        const settings = initialize(state, workspace.id, workspace.defaultCurrency);
        let posted = 0;
        let failed = 0;
        for (const event of state.events.values()) {
          if (event.processedAt || (event.error && !retry)) continue;
          try {
            const effectivePostingDate = this.postEvent(state, settings.currency, event);
            state.events.set(event.id, { ...event, error: null, effectivePostingDate, processedAt: new Date().toISOString() });
            posted++;
          } catch (error) {
            if (!(error instanceof AccountingError || error instanceof FxError)) throw error;
            state.events.set(event.id, { ...event, error: error.message });
            failed++;
          }
        }
        return { posted, failed };
      },
      'posting',
    );
  }

  private postEvent(state: AccountingState, currency: string, event: AccountingEvent) {
    const existing = state.journals.get(event.id);
    if (existing) return existing.postingDate;
    const closedThrough = state.settings?.closedThrough;
    // Late source transactions are posted in the first open period. Keep the original date in the journal memo.
    const postingDate =
      closedThrough && event.postingDate <= closedThrough ? new Date(Date.parse(closedThrough) + 86_400_000).toISOString().slice(0, 10) : event.postingDate;
    const { legs, realizedMinor } = translateEvent(event, currency);
    const mappings = new Map([...state.accounts.values()].flatMap(row => (row.systemKey ? [[row.systemKey, row.id] as const] : [])));
    const lines: AccountingLineDto[] = [];
    let originalBalance = 0n;
    let baseBalance = 0;
    for (const { effect, amount, value: converted } of legs) {
      originalBalance += BigInt(amount);
      const accountId = effect.ledgerId ?? (effect.account.startsWith('tax:') ? effect.account.slice(4) : mappings.get(effect.account));
      if (
        effect.ledgerId &&
        !(
          ((effect.account === 'revenue' && event.sourceType === 'invoice') ||
            (effect.account === 'return' && event.sourceType === 'credit_note') ||
            (effect.account === 'expense' && event.sourceType === 'expense')) &&
          validDocumentAccount(state, effect.ledgerId, effect.account === 'expense' ? 'expense' : 'income')
        ) &&
        mappedRole(state.settings?.channelMap, effect.ledgerId) !== effect.account &&
        state.accounts.get(effect.ledgerId)?.systemKey !== effect.account
      )
        throw new AccountingError(409, 'The captured payment account does not match its ledger role.');
      if (!accountId) throw new AccountingError(409, `Missing posting account for ${effect.account}`);
      if (!converted) continue;
      baseBalance = add(baseBalance, converted);
      lines.push({
        accountId,
        ...(effect.account === 'clearing' ? { channelRole: 'clearing' as const, settlementBankId: effect.settlementBankId ?? mappings.get('bank') } : {}),
        debitMinor: Math.max(0, converted),
        creditMinor: Math.max(0, -converted),
        ...(event.currency === currency ? {} : { transactionCurrency: event.currency, transactionMinor: Math.abs(amount) }),
      });
    }
    if (originalBalance !== 0n) throw new AccountingError(409, 'Source transaction did not balance');
    if (realizedMinor) {
      lines.push({
        accountId: fxAccount(state, event.workspaceId, 'realizedFx'),
        debitMinor: Math.max(-realizedMinor, 0),
        creditMinor: Math.max(realizedMinor, 0),
      });
      baseBalance = add(baseBalance, -realizedMinor);
    }
    if (!lines.length) return postingDate;
    if (baseBalance) {
      const rounding = mappings.get('rounding');
      if (!rounding) throw new AccountingError(409, 'Missing currency rounding account');
      lines.push({ accountId: rounding, debitMinor: Math.max(0, -baseBalance), creditMinor: Math.max(0, baseBalance) });
    }
    validateLines(state, lines, currency);
    state.journals.set(event.id, {
      id: event.id,
      requestId: event.id,
      workspaceId: event.workspaceId,
      currency,
      voucher: event.voucher,
      postingDate,
      status: 'posted',
      sourceType: event.sourceType,
      sourceId: event.sourceId,
      reversalOfId: null,
      memo: postingDate === event.postingDate ? 'Automatic posting' : `Automatic posting from ${event.postingDate} (closed period)`,
      lines,
      createdById: null,
      postedById: null,
      createdAt: event.createdAt,
      postedAt: event.createdAt,
    });
    return postingDate;
  }

  async pendingPostings(workspace: AccountingWorkspace) {
    const state = await this.snapshot(workspace, 'configuration');
    return [...state.events.values()]
      .filter(e => !e.processedAt)
      .map(({ id, sourceType, sourceId, postingDate, voucher, error }) => ({
        id,
        sourceType,
        sourceId,
        postingDate,
        voucher,
        error,
      }));
  }

  async paymentMapping(ws: AccountingWorkspace) {
    const state = await this.snapshot(ws, 'configuration');
    const map = state.settings!.channelMap;
    return { routes: routing(state), revision: map?.revision ?? 0, reason: map?.reason, updatedAt: map?.updatedAt };
  }
  async paymentBanks(ws: AccountingWorkspace) {
    const state = await this.snapshot(ws, 'configuration');
    const defaultId = routing(state).bankId;
    return { defaultId, banks: [...state.accounts.values()].filter(a => bankAccount(state, a.id)).map(({ id, number, name }) => ({ id, number, name })) };
  }
  async updatePaymentMapping(ws: AccountingWorkspace, input: { revision: number; routes: PaymentRoutes; reason: string }, actor: string) {
    const methods = (await this.channels?.listOfflineMethods(ws.id)) ?? [];
    return this.store.change(
      ws.id,
      state => {
        initialize(state, ws.id, ws.defaultCurrency);
        if ([input.routes.paystack.feeId, input.routes.flutterwave.feeId].some(id => state.documentAccountIds?.has(id)))
          throw new AccountingError(409, 'Choose a fee account that is not used on a document.');
        return setRouting(state, input, methods, actor, mappedAssetAccount);
      },
      'accountUsage',
    );
  }
  async fixedAssets(ws: AccountingWorkspace) {
    return assetRegister(await this.snapshot(ws, 'assets'));
  }

  private validateAsset(state: AccountingState, command: AssetCommand, preview: AssetPreview) {
    if (command.action === 'acquire') assertOpen(state, command.acquiredOn);
    if (command.action === 'reverse' && !preview.entries.length) {
      const first = state.assetEvents?.find(e => e.assetId === command.assetId && e.revision === 1);
      if (first?.command.action === 'acquire') assertOpen(state, first.command.acquiredOn);
    }
    for (const entry of preview.entries) {
      assertOpen(state, entry.postingDate);
      validateLines(state, entry.lines, state.settings!.currency, entry.kind === 'reversal');
    }
  }

  async previewAsset(ws: AccountingWorkspace, input: AssetCommand) {
    const state = await this.snapshot(ws, 'assets');
    const preview = previewAsset(state, input);
    this.validateAsset(state, input, preview);
    return preview;
  }

  postAsset(ws: AccountingWorkspace, user: { id: string; name: string }, input: AssetPost) {
    return this.store.change(
      ws.id,
      state => {
        initialize(state, ws.id, ws.defaultCurrency);
        return recordAsset(state, user, input, preview => this.validateAsset(state, input.command, preview));
      },
      'assets',
    );
  }

  async fxPreview(ws: AccountingWorkspace, input: FxQuery) {
    const state = await this.store.read(ws.id, { fx: input });
    return previewFx(state, input, state.settings?.currency ?? ws.defaultCurrency);
  }
  async revalue(ws: AccountingWorkspace, actor: string, input: FxPost) {
    const { token, reason, ...query } = input;
    return this.store.change(
      ws.id,
      state => {
        const settings = initialize(state, ws.id, ws.defaultCurrency);
        assertOpen(state, input.through);
        const preview = previewFx(state, query, settings.currency);
        if (preview.token !== token) throw new AccountingError(409, 'The foreign balance changed. Preview it again.');
        const pair = revaluationPair(state, ws.id, actor, preview, reason);
        for (const j of [pair.journal, pair.reversal]) {
          validateLines(state, j.lines, settings.currency);
          state.journals.set(j.id, j);
        }
        return { journal: journalDto(pair.journal), reversal: journalDto(pair.reversal) };
      },
      { fx: query },
    );
  }

  async initializeTaxAccounts(ws: AccountingWorkspace) {
    const currency = await this.store.change(ws.id, state => initialize(state, ws.id, ws.defaultCurrency).currency, 'configuration');
    if (currency !== 'NGN') throw new AccountingError(409, 'Live Nigerian tax requires an NGN ledger');
  }

  // Work on the read snapshot only. A sample must never drain the posting queue.
  async taxReviewChart(workspace: AccountingWorkspace) {
    const state = await this.store.read(workspace.id, 'configuration');
    initialize(state, workspace.id, workspace.defaultCurrency);
    const rows = [...state.accounts.values()].filter(a => !a.archived && !a.isGroup && (!a.currency || a.currency === 'NGN'));
    function system(key: string) {
      const row = rows.find(a => a.systemKey === key);
      if (!row) throw new AccountingError(409, 'The chart needs an active NGN-compatible ' + key + ' account.');
      return row.number;
    }
    const options = (kind: string, key: string) =>
      rows.filter(a => a.accountClass === kind && (!a.systemKey || a.systemKey === key)).map(({ id, number, name }) => ({ id, number, name }));
    return {
      vat: options('liability', 'taxPayable'),
      wht: options('asset', 'taxReceivable'),
      controls: { receivable: system('receivable'), bank: system('bank'), returns: system('return'), revenue: system('revenue') },
    };
  }

  async chart(workspace: AccountingWorkspace, asOf: string) {
    const state = await this.snapshot(workspace, this.store.queryBalances ? 'configuration' : 'full');
    const currency = state.settings!.currency;
    const balances = new Map<string, number>();
    const nativeBalances = new Map<string, number>();
    const sums = this.store.queryBalances
      ? (await this.store.queryBalances(workspace.id, asOf, asOf, false)).map(row => ({
          accountId: row.accountId,
          base: add(row.openingMinor, row.movementMinor),
          native: row.transactionMinor,
          transactionCurrency: row.transactionCurrency,
        }))
      : postedJournals(state, asOf).flatMap(journal =>
          journal.lines.map(line => ({
            accountId: line.accountId,
            base: line.debitMinor - line.creditMinor,
            native: (line.debitMinor ? 1 : -1) * (line.transactionMinor ?? 0),
            transactionCurrency: line.transactionCurrency,
          })),
        );
    for (const sum of sums) {
      const account = state.accounts.get(sum.accountId);
      if (account?.currency && account.currency !== currency && sum.transactionCurrency === account.currency) {
        nativeBalances.set(account.id, add(nativeBalances.get(account.id) ?? 0, sum.native));
      }
      let cursor = account;
      const ancestry = new Set<string>();
      while (cursor && !ancestry.has(cursor.id)) {
        ancestry.add(cursor.id);
        balances.set(cursor.id, add(balances.get(cursor.id) ?? 0, sum.base));
        cursor = cursor.parentId ? state.accounts.get(cursor.parentId) : undefined;
      }
    }
    const accounts = [...state.accounts.values()].sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));
    return {
      accounts: accounts.map(row => ({
        ...accountDto(row, balances.get(row.id) ?? 0, row.currency && row.currency !== currency ? (nativeBalances.get(row.id) ?? 0) : null),
        channelRole: mappedRole(state.settings?.channelMap, row.id),
      })),
      currency,
      closedThrough: state.settings!.closedThrough,
    };
  }

  async saveAccount(workspace: AccountingWorkspace, input: AccountingAccountInput, id?: string) {
    const mapped = id && (await this.store.taxAccountIds(workspace.id)).has(id);
    return this.store.change(
      workspace.id,
      state => {
        initialize(state, workspace.id, workspace.defaultCurrency);
        const existing = id ? state.accounts.get(id) : undefined;
        if (id && !existing) throw new AccountingError(404, 'Account not found');
        const parent = input.parentId ? state.accounts.get(input.parentId) : undefined;
        if (input.parentId && (!parent?.isGroup || parent.archived || parent.accountClass !== input.accountClass)) {
          throw new AccountingError(400, 'Choose an active group in the same account class');
        }
        if (existing && parent && postingAccounts(state, existing.id).has(parent.id))
          throw new AccountingError(400, 'An account cannot be moved into its own group');
        if ([...state.accounts.values()].some(row => row.id !== id && row.number === input.number))
          throw new AccountingError(409, 'Account number already exists');
        if (input.isGroup && input.currency) throw new AccountingError(400, 'Group accounts use the workspace currency');
        if (existing) {
          if (
            state.documentAccountIds?.has(existing.id) &&
            (input.archived || input.isGroup || input.accountClass !== existing.accountClass || input.currency !== existing.currency)
          )
            throw new AccountingError(409, 'Preserve accounts selected on financial documents.');
          if (isBrokerageControl(existing.systemKey)) throw new AccountingError(409, 'Brokerage controls cannot be edited directly.');
          if (
            mappedAssetAccount(state, existing.id) &&
            (input.archived || input.isGroup || input.accountClass !== existing.accountClass || input.currency !== existing.currency)
          )
            throw new AccountingError(409, 'Keep the posting accounts used by the asset register active.');
          if (
            mappedRole(state.settings?.channelMap, existing.id) &&
            (input.archived ||
              input.isGroup ||
              input.currency !== existing.currency ||
              input.accountClass !== existing.accountClass ||
              existing.parentId !== input.parentId)
          )
            throw new AccountingError(409, 'Preserve the account used by payment mappings.');
          const hasChildren = [...state.accounts.values()].some(row => row.parentId === id);
          if (existing.parentId !== input.parentId) {
            const subtree = postingAccounts(state, existing.id);
            const posted = state.accountUsage
              ? [...subtree].some(accountId => state.accountUsage!.get(accountId))
              : [...state.journals.values()].some(row => row.status === 'posted' && row.lines.some(line => subtree.has(line.accountId)));
            if (posted) {
              throw new AccountingError(409, 'A group or account with posted activity cannot be moved');
            }
          }
          const used = state.accountUsage?.has(existing.id) ?? [...state.journals.values()].some(row => row.lines.some(line => line.accountId === id));
          if (hasChildren && (!input.isGroup || input.archived || existing.accountClass !== input.accountClass)) {
            throw new AccountingError(409, 'This group has child accounts');
          }
          if ((existing.systemKey || used) && (input.isGroup || input.accountClass !== existing.accountClass || input.currency !== existing.currency)) {
            throw new AccountingError(409, 'The posting type, class and currency of a used or system account are fixed');
          }
          if (
            mapped &&
            (input.archived ||
              input.isGroup ||
              input.number !== existing.number ||
              input.accountClass !== existing.accountClass ||
              input.currency !== existing.currency)
          )
            throw new AccountingError(409, 'Keep the original account and number for existing tax documents.');
          if (existing.systemKey && input.archived) throw new AccountingError(409, 'This account is used by automatic posting');
        }
        const row: AccountRecord = { ...input, id: id ?? randomUUID(), workspaceId: workspace.id, systemKey: existing?.systemKey ?? null };
        state.accounts.set(row.id, row);
        return accountDto(row);
      },
      id ? 'accountUsage' : 'configuration',
    );
  }

  async deleteAccount(workspace: AccountingWorkspace, id: string) {
    if ((await this.store.taxAccountIds(workspace.id)).has(id)) throw new AccountingError(409, 'This account is mapped to a tax document.');
    return this.store.change(
      workspace.id,
      state => {
        if (state.documentAccountIds?.has(id)) throw new AccountingError(409, 'This account is selected on financial documents.');
        const account = state.accounts.get(id);
        if (!account) throw new AccountingError(404, 'Account not found');
        if (
          mappedRole(state.settings?.channelMap, id) ||
          mappedAssetAccount(state, id) ||
          account.systemKey ||
          [...state.accounts.values()].some(row => row.parentId === id) ||
          (state.accountUsage?.has(id) ?? [...state.journals.values()].some(row => row.lines.some(line => line.accountId === id)))
        ) {
          throw new AccountingError(409, 'Only unused accounts without children or system mappings can be deleted');
        }
        state.accounts.delete(id);
      },
      'accountUsage',
    );
  }

  async journals(workspace: AccountingWorkspace, page: number) {
    if (this.store.queryJournalPage) {
      await this.snapshot(workspace, 'configuration');
      const result = await this.store.queryJournalPage(workspace.id, page);
      return { journals: result.rows.map(journalDto), total: result.total };
    }
    const state = await this.snapshot(workspace);
    const rows = [...state.journals.values()].sort((a, b) => b.postingDate.localeCompare(a.postingDate) || b.id.localeCompare(a.id));
    return { journals: rows.slice((page - 1) * LEDGER_PAGE_SIZE, page * LEDGER_PAGE_SIZE).map(journalDto), total: rows.length };
  }

  async journal(workspace: AccountingWorkspace, id: string) {
    const state = await this.snapshot(workspace, { journalId: id });
    const journal = state.journals.get(id);
    if (!journal) throw new AccountingError(404, 'Journal not found');
    return journalDto(journal);
  }

  journalParties(workspace: AccountingWorkspace, type: JournalPartyType) {
    return this.store.journalParties(workspace.id, type);
  }

  async draft(workspace: AccountingWorkspace, actorId: string, input: AccountingJournalInput, permissions: readonly string[] = []) {
    for (const { partyType } of input.lines) {
      if (partyType && !permissions.includes(partyType === 'customer' ? 'customers:read' : 'expenses:read'))
        throw new AccountingError(403, 'You do not have access to this party type.');
    }
    return this.store.change(
      workspace.id,
      state => {
        const settings = initialize(state, workspace.id, workspace.defaultCurrency);
        const prior = [...state.journals.values()].find(row => row.requestId === input.requestId);
        if (prior) {
          const matches =
            prior.sourceType === 'journal' &&
            prior.createdById === actorId &&
            prior.postingDate === input.postingDate &&
            prior.memo === input.memo &&
            (prior.entryType ?? 'journal') === (input.entryType ?? 'journal') &&
            (prior.referenceNumber ?? undefined) === input.referenceNumber &&
            (prior.referenceDate ?? undefined) === input.referenceDate &&
            (prior.clearanceDate ?? undefined) === input.clearanceDate &&
            prior.lines.every((line, i) => {
              const next = input.lines[i];
              return (
                next &&
                line.accountId === next.accountId &&
                line.partyType === next.partyType &&
                line.partyId === next.partyId &&
                line.debitMinor === next.debitMinor &&
                line.creditMinor === next.creditMinor &&
                line.transactionCurrency === next.transactionCurrency &&
                line.transactionMinor === next.transactionMinor
              );
            }) &&
            prior.lines.length === input.lines.length;
          if (!matches) throw new AccountingError(409, 'Request ID is already in use');
          return journalDto(prior);
        }
        assertOpen(state, input.postingDate);
        const lines = manualJournalLines(state, input, settings.currency);
        if (!state.nextVoucher) throw new AccountingError(409, 'Journal number unavailable.');
        const id = randomUUID();
        const journal: JournalRecord = {
          ...input,
          id,
          workspaceId: workspace.id,
          currency: settings.currency,
          status: 'draft',
          voucher: state.nextVoucher,
          entryType: input.entryType ?? 'journal',
          lines,
          sourceType: 'journal',
          sourceId: null,
          reversalOfId: null,
          createdById: actorId,
          createdAt: new Date().toISOString(),
          postedAt: null,
          postedById: null,
        };
        state.journals.set(id, journal);
        return journalDto(journal);
      },
      { requestId: input.requestId, postingDate: input.postingDate, lines: input.lines },
    );
  }

  post(workspace: AccountingWorkspace, actorId: string, id: string) {
    return this.store.change(
      workspace.id,
      state => {
        const existing = state.journals.get(id);
        if (!existing) throw new AccountingError(404, 'Journal not found');
        if (existing.status === 'posted') return journalDto(existing);
        assertOpen(state, existing.postingDate);
        // Existing pre-upgrade drafts have no entry type or party fields.
        if (existing.entryType) manualJournalLines(state, existing, existing.currency);
        else validateLines(state, existing.lines, existing.currency);
        const journal: JournalRecord = { ...existing, status: 'posted', postedAt: new Date().toISOString(), postedById: actorId };
        state.journals.set(journal.id, journal);
        return journalDto(journal);
      },
      { journalId: id, post: true },
    );
  }

  reverse(workspace: AccountingWorkspace, actorId: string, id: string, postingDate: string, reason: string) {
    return this.store.change(
      workspace.id,
      state => {
        const original = state.journals.get(id);
        if (!original || original.status !== 'posted') throw new AccountingError(404, 'Posted journal not found');
        if (linkedAcquisition(state, id)) throw new AccountingError(409, 'Reverse the registration in Fixed assets before reversing this purchase.');
        if (!['journal', 'gateway_transfer'].includes(original.sourceType) || original.reversalOfId)
          throw new AccountingError(409, 'Reverse this entry through its originating transaction');
        const existing = [...state.journals.values()].find(row => row.reversalOfId === id);
        if (existing) {
          if (existing.postingDate !== postingDate || existing.memo !== reason) throw new AccountingError(409, 'Journal already reversed');
          return journalDto(existing);
        }
        if (postingDate < original.postingDate) throw new AccountingError(400, 'Reversal date must be on or after the posting date');
        assertOpen(state, postingDate);
        const newId = randomUUID();
        const now = new Date().toISOString();
        const journal: JournalRecord = {
          ...original,
          id: newId,
          requestId: randomUUID(),
          reversalOfId: id,
          postingDate,
          memo: reason,
          sourceType: 'reversal',
          sourceId: id,
          voucher: `REV-${newId.toUpperCase()}`,
          createdAt: now,
          postedAt: now,
          createdById: actorId,
          postedById: actorId,
          lines: original.lines.map(line => ({ ...line, debitMinor: line.creditMinor, creditMinor: line.debitMinor })),
        };
        state.journals.set(journal.id, journal);
        return journalDto(journal);
      },
      { journalId: id, includeReversal: true },
    );
  }

  async periods(workspace: AccountingWorkspace) {
    return periodStatus(await this.store.read(workspace.id, { period: true, currency: workspace.defaultCurrency }));
  }

  async periodSnapshot(workspace: AccountingWorkspace, savedRevision: number) {
    const state = await this.store.read(workspace.id, { period: true, currency: workspace.defaultCurrency, savedRevision });
    const snapshot = state.periodReview?.snapshot;
    if (!snapshot) throw new AccountingError(404, 'Closing snapshot not found');
    return snapshot;
  }

  async previewPeriod(workspace: AccountingWorkspace, through: string, checkBank: boolean) {
    const state = await this.store.read(workspace.id, {
      period: true,
      currency: workspace.defaultCurrency,
      through,
      checkBank,
      brokerageKey: this.brokerageKey,
    });
    const status = periodStatus(state);
    if (status.closedThrough && through <= status.closedThrough) throw new AccountingError(409, 'Choose a date after the current lock.');
    return { revision: status.revision, snapshot: state.periodReview!.snapshot! };
  }

  async decidePeriod(workspace: AccountingWorkspace, actor: { id: string; name: string }, input: PeriodCommand) {
    try {
      return await this.store.change(
        workspace.id,
        state => {
          const existing = initialize(state, workspace.id, workspace.defaultCurrency);
          const { history, revision, closedThrough, reopenTo } = periodStatus(state);
          if (input.revision !== revision) throw new AccountingError(409, 'The period lock changed. Refresh and review the new boundary.');
          const { through, reason, action } = input;
          const snapshot = state.periodReview!.snapshot ?? null;
          if (input.action === 'close') {
            if (!snapshot || (closedThrough && input.through <= closedThrough)) throw new AccountingError(409, 'Choose a date after the current lock.');
            if (snapshot.token !== input.token) throw new AccountingError(409, 'The books changed. Run the checklist again.');
            if (snapshot.issues.some(i => i.kind === 'brokerage')) throw new AccountingError(409, 'Reconcile the client and office books before closing.');
            if (snapshot.issues.some(i => i.kind === 'posting')) throw new AccountingPeriodPendingError();
            if (snapshot.debitMinor !== snapshot.creditMinor || snapshot.issues.some(periodBlocker))
              throw new AccountingError(409, 'Resolve drafts and imbalances before closing.');
            if (snapshot.issues.length && !input.exceptionNote) throw new AccountingError(400, 'Record the review and follow-up for outstanding exceptions.');
          } else if (!closedThrough || through !== reopenTo) {
            throw new AccountingError(409, 'Reopen the latest closed period first.');
          }
          const decision: PeriodDecision = {
            revision: revision + 1,
            action,
            through,
            previous: closedThrough,
            reason,
            actorId: actor.id,
            actorName: actor.name,
            at: new Date().toISOString(),
            exceptionNote: input.action === 'close' && snapshot?.issues.length ? input.exceptionNote : '',
            reopenedRevision: action === 'reopen' ? (history.find(d => d.action === 'close' && d.through === closedThrough)?.revision ?? null) : null,
          };
          state.periodWrite = { decision, snapshot };
          state.settings = { ...existing, closedThrough: through };
          return { settings: { workspaceId: workspace.id, currency: existing.currency, closedThrough: through }, decision };
        },
        {
          period: true,
          currency: workspace.defaultCurrency,
          brokerageKey: this.brokerageKey,
          ...(input.action === 'close' ? { through: input.through, checkBank: input.checkBank } : {}),
        },
      );
    } catch (error) {
      if (error instanceof AccountingPeriodPendingError) throw new AccountingError(409, 'Post pending source transactions before closing this period');
      throw error;
    }
  }

  async paymentPostings(workspace: AccountingWorkspace, id: string) {
    const entries = await this.sourceJournals(workspace, 'payment', id);
    const { accounts } = await this.store.read(workspace.id, 'configuration');
    return entries
      .filter(j => j.status === 'posted')
      .map(({ id, voucher, currency, postingDate, lines }) => ({
        id,
        voucher,
        currency,
        postingDate,
        lines: lines.map(({ accountId, debitMinor, creditMinor }) => {
          const account = accounts.get(accountId);
          return { account: account ? account.number + ' · ' + account.name : accountId, debitMinor, creditMinor };
        }),
      }));
  }

  async sourceJournals(workspace: AccountingWorkspace, sourceType: string, sourceId: string) {
    if (this.store.querySourceJournals) {
      await this.snapshot(workspace, 'configuration');
      return (await this.store.querySourceJournals(workspace.id, sourceType, sourceId)).map(journalDto);
    }
    const state = await this.snapshot(workspace);
    return [...state.journals.values()].filter(row => row.sourceType === sourceType && row.sourceId === sourceId).map(journalDto);
  }

  async report(workspace: AccountingWorkspace, type: AccountingReportType, from: string, to: string): Promise<AccountingReportDto> {
    if (from > to) throw new AccountingError(400, 'Start date must be on or before end date');
    const aging = type === 'receivables_aging' || type === 'payables_aging';
    const state = await this.snapshot(workspace, this.store.queryBalances || aging ? 'configuration' : 'full');
    const currency = state.settings!.currency;
    const report: AccountingReportDto = { type, currency, from, to, rows: [] };
    if (aging) {
      const age = (dueDate: string) => {
        const days = (Date.parse(to) - Date.parse(dueDate)) / 86_400_000;
        return days <= 0 ? 'Current' : days <= 30 ? '1–30 days' : days <= 60 ? '31–60 days' : days <= 90 ? '61–90 days' : '91+ days';
      };
      if (type === 'receivables_aging' && to !== new Date().toISOString().slice(0, 10)) {
        throw new AccountingError(400, 'Receivables aging uses current outstanding invoice balances. Choose today as the report end date.');
      }
      if (this.store.queryAging) {
        const balances = await this.store.queryAging(workspace.id, to, type);
        report.rows.push(...balances.map(({ dueDate, ...row }) => ({ ...row, section: age(dueDate), accountId: null })));
      } else if (type === 'receivables_aging') {
        const invoices = (await this.billing?.listInvoices(workspace.id)) ?? [];
        for (const invoice of invoices) {
          if (invoice.status === 'draft' || invoice.status === 'void' || invoice.balanceDueMinor <= 0 || invoice.issueDate > to) continue;
          report.rows.push({
            section: age(invoice.dueDate),
            accountId: null,
            label: `${invoice.invoiceNumber} · ${invoice.customerName}`,
            amountMinor: invoice.balanceDueMinor,
            currency: invoice.currency,
          });
        }
      } else {
        const expenses = (await this.crm?.listExpenses(workspace.id, { status: 'approved' })) ?? [];
        for (const expense of expenses) {
          if (expense.paymentMode !== 'accounts_payable' || expense.expenseDate > to || !expense.dueOn) continue;
          const paidMinor = (expense.vendorPayments ?? [])
            .filter(payment => payment.postingDate <= to)
            .reduce((sum, payment) => add(sum, payment.amountMinor), 0);
          const outstanding = expense.amountMinor - paidMinor;
          if (outstanding > 0)
            report.rows.push({
              section: age(expense.dueOn),
              accountId: null,
              label: `${expense.vendor} · ${expense.reference || expense.title}`,
              amountMinor: outstanding,
              currency: expense.currency,
            });
        }
      }
      const buckets = ['Current', '1–30 days', '31–60 days', '61–90 days', '91+ days'];
      report.rows.sort((a, b) => buckets.indexOf(a.section) - buckets.indexOf(b.section) || a.label.localeCompare(b.label));
      return report;
    }
    const flows = new Map<string, number>();
    const opening = new Map<string, number>();
    const totals = await this.store.queryBalances?.(workspace.id, from, to, type === 'cash_flow');
    const journals = totals ? [] : postedJournals(state, to);
    for (const row of totals ?? []) {
      flows.set(row.accountId, add(flows.get(row.accountId) ?? 0, row.movementMinor));
      opening.set(row.accountId, add(opening.get(row.accountId) ?? 0, row.openingMinor));
    }
    for (const journal of journals) {
      const sums = journal.postingDate < from ? opening : flows;
      for (const line of journal.lines) {
        sums.set(line.accountId, add(sums.get(line.accountId) ?? 0, line.debitMinor - line.creditMinor));
      }
    }
    const movement = (id: string) => flows.get(id) ?? 0;
    const closing = (id: string) => add(opening.get(id) ?? 0, movement(id));
    const accounts = [...state.accounts.values()].filter(row => !row.isGroup).sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));
    const pushAccount = (account: AccountRecord, amountMinor: number) =>
      report.rows.push({
        section: account.accountClass,
        accountId: account.id,
        label: `${account.number} ${account.name}`,
        amountMinor,
        ...(type === 'trial_balance' ? { debitMinor: Math.max(0, amountMinor), creditMinor: Math.max(0, -amountMinor) } : {}),
      });
    const summary = (section: string, label: string, amountMinor: number) => report.rows.push({ section, label, amountMinor, accountId: null });
    if (type === 'trial_balance') {
      for (const account of accounts) pushAccount(account, closing(account.id));
      report.rows.push({
        section: 'total',
        label: 'Trial balance totals',
        accountId: null,
        debitMinor: report.rows.reduce((sum, row) => add(sum, row.debitMinor ?? 0), 0),
        creditMinor: report.rows.reduce((sum, row) => add(sum, row.creditMinor ?? 0), 0),
        amountMinor: report.rows.reduce((sum, row) => add(sum, row.amountMinor), 0),
      });
      return report;
    }
    if (type === 'profit_loss' || type === 'balance_sheet') {
      let earnings = 0;
      let assets = 0;
      let liabilitiesAndEquity = 0;
      for (const account of accounts) {
        const operations = account.accountClass === 'income' || account.accountClass === 'expense';
        const amount = type === 'profit_loss' ? movement(account.id) : closing(account.id);
        if (operations) earnings = add(earnings, -amount);
        if (type === 'profit_loss' && operations) pushAccount(account, account.accountClass === 'income' ? -amount : amount);
        if (type === 'balance_sheet' && !operations) {
          const signed = account.accountClass === 'asset' ? amount : -amount;
          pushAccount(account, signed);
          if (account.accountClass === 'asset') assets = add(assets, signed);
          else liabilitiesAndEquity = add(liabilitiesAndEquity, signed);
        }
      }
      if (type === 'balance_sheet') {
        summary('equity', 'Cumulative earnings', earnings);
        summary('total', 'Total assets', assets);
        summary('total', 'Total liabilities and equity', add(liabilitiesAndEquity, earnings));
      } else summary('total', 'Net income', earnings);
      return report;
    }
    if (type === 'tax_summary') {
      const mapped = await this.store.taxAccountIds(workspace.id);
      for (const account of accounts.filter(
        row =>
          row.systemKey === 'taxPayable' ||
          row.systemKey === 'taxReceivable' ||
          row.systemKey === 'brokerage:vatPayable' ||
          row.systemKey === 'brokerage:withholdingRecoverable' ||
          mapped.has(row.id),
      )) {
        pushAccount(account, account.accountClass === 'liability' ? -movement(account.id) : movement(account.id));
      }
      return report;
    }
    const cashAccounts = new Set<string>();
    for (const account of accounts.filter(row => row.systemKey === 'cash' || row.systemKey === 'bank')) {
      for (const id of postingAccounts(state, account.parentId ?? account.id)) {
        const member = state.accounts.get(id);
        if (!member?.isGroup && member?.systemKey !== 'clearing') cashAccounts.add(id);
      }
    }
    for (const id of state.settings?.channelMap?.bankIds ?? []) cashAccounts.add(id);
    for (const id of state.settings?.channelMap?.clearingIds ?? []) cashAccounts.delete(id);
    let cashOpening = 0;
    let cashClosing = 0;
    for (const id of cashAccounts) {
      cashOpening = add(cashOpening, opening.get(id) ?? 0);
      cashClosing = add(cashClosing, closing(id));
    }
    const cashMovements = new Map<string, number>();
    for (const row of totals ?? []) {
      if (row.sourceType && cashAccounts.has(row.accountId) && row.movementMinor) {
        cashMovements.set(row.sourceType, add(cashMovements.get(row.sourceType) ?? 0, row.movementMinor));
      }
    }
    for (const journal of journals) {
      if (journal.postingDate < from) continue;
      const amount = journal.lines.filter(line => cashAccounts.has(line.accountId)).reduce((total, line) => add(total, line.debitMinor - line.creditMinor), 0);
      if (amount) cashMovements.set(journal.sourceType, add(cashMovements.get(journal.sourceType) ?? 0, amount));
    }
    summary('balance', 'Opening cash', cashOpening);
    for (const [source, amount] of cashMovements) summary('movement', source.replaceAll('_', ' '), amount);
    summary('total', 'Net cash movement', add(cashClosing, -cashOpening));
    summary('balance', 'Closing cash', cashClosing);
    return report;
  }

  async ledger(workspace: AccountingWorkspace, filters: AccountingLedgerFilter, allRows = false): Promise<AccountingLedgerDto> {
    if (filters.from > filters.to) throw new AccountingError(400, 'Start date must be on or before end date');
    const state = await this.snapshot(workspace, this.store.queryLedger ? 'configuration' : 'full');
    const accounts = postingAccounts(state, filters.accountId);
    if (this.store.queryLedger) {
      try {
        return await this.store.queryLedger(workspace.id, state.settings!.currency, accounts, filters, allRows);
      } catch (error) {
        if (error instanceof AccountingLedgerQueryError) throw new AccountingError(409, error.message);
        throw error;
      }
    }
    return memoryLedger(state, accounts, filters, allRows);
  }
}

export function memoryLedger(state: AccountingState, accounts: Set<string>, filters: AccountingLedgerFilter, allRows: boolean): AccountingLedgerDto {
  const voucher = filters.voucher?.toLowerCase();
  let openingMinor = 0;
  let debitMinor = 0;
  let creditMinor = 0;
  let filteredDebitMinor = 0;
  let filteredCreditMinor = 0;
  let totalRows = 0;
  const rows: AccountingLedgerRow[] = [];
  for (const journal of postedJournals(state, filters.to)) {
    for (const [index, line] of journal.lines.entries()) {
      if (!accounts.has(line.accountId)) continue;
      if (journal.postingDate < filters.from) {
        openingMinor = add(openingMinor, line.debitMinor - line.creditMinor);
        continue;
      }
      debitMinor = add(debitMinor, line.debitMinor);
      creditMinor = add(creditMinor, line.creditMinor);
      if ((voucher && !journal.voucher.toLowerCase().includes(voucher)) || (filters.sourceType && journal.sourceType !== filters.sourceType)) continue;
      filteredDebitMinor = add(filteredDebitMinor, line.debitMinor);
      filteredCreditMinor = add(filteredCreditMinor, line.creditMinor);
      totalRows++;
      if (allRows && totalRows > LEDGER_EXPORT_LIMIT) {
        throw new AccountingError(409, 'Select an account or reduce the date range to export up to 10,000 ledger lines.');
      }
      if (!allRows && (totalRows <= (filters.page - 1) * LEDGER_PAGE_SIZE || rows.length >= LEDGER_PAGE_SIZE)) continue;
      const account = state.accounts.get(line.accountId);
      rows.push({
        ...line,
        id: `${journal.id}:${index}`,
        journalId: journal.id,
        postingDate: journal.postingDate,
        accountNumber: account?.number ?? '',
        accountName: account?.name ?? '',
        balanceMinor: add(openingMinor, debitMinor - creditMinor),
        voucher: journal.voucher,
        sourceType: journal.sourceType,
        sourceId: journal.sourceId,
        memo: journal.memo,
        offsetAccounts: [
          ...new Set(
            journal.lines
              .filter(other => Boolean(other.debitMinor) !== Boolean(line.debitMinor))
              .map(other => state.accounts.get(other.accountId)?.number ?? ''),
          ),
        ],
      });
    }
  }
  return {
    currency: state.settings!.currency,
    openingMinor,
    debitMinor,
    creditMinor,
    closingMinor: add(openingMinor, debitMinor - creditMinor),
    filteredDebitMinor,
    filteredCreditMinor,
    totalRows,
    page: filters.page,
    pageSize: LEDGER_PAGE_SIZE,
    rows,
  };
}
