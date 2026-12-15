import { PaymentMappingPanel } from '../payments/PaymentMapping.js';
import { useOfflinePaymentMethods } from '../payments/usePayments.js';
import { FixedAssets } from './FixedAssets.js';
import { Budgets } from './Budgets.js';
import { CashForecast } from './CashForecast.js';
import { ForeignExchange } from './ForeignExchange.js';
import { useState, type FormEvent, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, ChevronDown, ChevronRight, Download, Folder, Plus } from 'lucide-react';
import {
  ACCOUNT_CLASSES,
  isBrokerageControl,
  financialYearEnd,
  type FinancialYear,
  formatMoney,
  type AccountingAccountDto,
  type AccountingAccountInput,
  type AccountingJournalDto,
  type AccountingLedgerDto,
  type AccountingReportDto,
  type AccountingReportType,
  type Permission,
} from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useToast } from '../../components/ui.js';
import { PeriodClose } from './PeriodClose.js';
import { TaxReview } from './TaxReview.js';
import { GatewaySettlements } from './GatewaySettlements.js';
import { BankStatements } from './BankStatements.js';
import './accounting.css';

type Chart = { accounts: AccountingAccountDto[]; currency: string; closedThrough: string | null };
type Navigate = (route: string, params?: Record<string, string>) => void;

function localDate() {
  return new Date().toLocaleDateString('sv-SE');
}

function signedBalance(minor: number, currency: string) {
  return minor ? `${formatMoney(Math.abs(minor), currency)} ${minor > 0 ? 'Dr' : 'Cr'}` : formatMoney(0, currency);
}

function ChartTree({
  chart,
  asOf,
  go,
  edit,
  addChild,
  canManage,
}: {
  chart: Chart;
  asOf: string;
  go: Navigate;
  edit: (row: AccountingAccountDto) => void;
  addChild: (row: AccountingAccountDto) => void;
  canManage: boolean;
}) {
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [search, setSearch] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const children = new Map<string | null, AccountingAccountDto[]>();
  for (const account of chart.accounts) {
    if (account.archived && !showArchived) continue;
    const siblings = children.get(account.parentId) ?? [];
    siblings.push(account);
    children.set(account.parentId, siblings);
  }
  const match = search.toLowerCase().trim();
  const displayed = new Set<string>();
  if (match) {
    const byId = new Map(chart.accounts.map(row => [row.id, row]));
    for (const row of chart.accounts) {
      if (!`${row.number} ${row.name}`.toLowerCase().includes(match)) continue;
      let current: AccountingAccountDto | undefined = row;
      while (current && !displayed.has(current.id)) {
        displayed.add(current.id);
        current = current.parentId ? byId.get(current.parentId) : undefined;
      }
    }
  }
  function renderRows(parentId: string | null, depth: number): ReactElement[] {
    const output = [];
    for (const row of children.get(parentId) ?? []) {
      if (match && !displayed.has(row.id)) continue;
      const expanded = Boolean(match || !collapsed.has(row.id));
      output.push(
        <tr key={row.id} className={row.isGroup ? 'accounting-group' : ''}>
          <td>
            <div className="accounting-account-name" style={{ paddingInlineStart: Math.min(depth, 12) * 20 }}>
              {row.isGroup ? (
                <button
                  type="button"
                  className="ibtn"
                  aria-expanded={expanded}
                  aria-label={`${expanded ? 'Collapse' : 'Expand'} ${row.name}`}
                  onClick={() =>
                    setCollapsed(previous => {
                      const next = new Set(previous);
                      if (next.has(row.id)) next.delete(row.id);
                      else next.add(row.id);
                      return next;
                    })
                  }
                >
                  {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                </button>
              ) : (
                <span className="accounting-leaf" aria-hidden />
              )}
              {row.isGroup && <Folder size={15} aria-hidden />}
              <span>
                <span className="accounting-code">{row.number}</span> {row.name}
                {row.channelRole && <small className="muted"> · Payment {row.channelRole}</small>}
                {row.archived && <small className="muted"> · Archived</small>}
              </span>
            </div>
          </td>
          <td className="accounting-amount">
            {row.currency && row.currencyBalanceMinor !== null && <small className="muted">{signedBalance(row.currencyBalanceMinor, row.currency)} · </small>}
            {signedBalance(row.balanceMinor, chart.currency)}
          </td>
          <td>
            <div className="accounting-actions">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => go('accounting', { tab: 'ledger', accountId: row.id, to: asOf })}>
                View Ledger
              </button>
              {canManage && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => edit(row)}>
                  Edit
                </button>
              )}
              {canManage && row.isGroup && !row.archived && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => addChild(row)}>
                  Add Child
                </button>
              )}
            </div>
          </td>
        </tr>,
      );
      if (row.isGroup && expanded) output.push(...renderRows(row.id, depth + 1));
    }
    return output;
  }
  const rows = renderRows(null, 0);
  return (
    <>
      <div className="accounting-filters">
        <label className="field">
          <span className="label">Search accounts</span>
          <input className="input" value={search} onChange={event => setSearch(event.target.value)} placeholder="Number or name" />
        </label>
        <label className="row">
          <input type="checkbox" checked={showArchived} onChange={event => setShowArchived(event.target.checked)} /> Show archived
        </label>
      </div>
      <div className="accounting-grid">
        <table>
          <thead>
            <tr>
              <th>Account</th>
              <th className="accounting-amount">Balance ({chart.currency})</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.length ? (
              rows
            ) : (
              <tr>
                <td colSpan={3}>No matching accounts.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

function AccountForm({
  data,
  settings,
  onClose,
}: {
  data: Partial<AccountingAccountInput> & { id?: string; systemKey?: string | null };
  settings: Chart;
  onClose: () => void;
}) {
  const [accountClass, setClass] = useState(data.accountClass ?? 'asset');
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (input: AccountingAccountInput) =>
      apiFetch(data.id ? `/api/v1/accounting/accounts/${data.id}` : '/api/v1/accounting/accounts', {
        method: data.id ? 'PUT' : 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['accounting'] });
      onClose();
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    save.mutate({
      number: String(form.get('number')),
      name: String(form.get('name')),
      accountClass,
      parentId: String(form.get('parentId') || '') || null,
      isGroup: data.systemKey ? false : form.get('isGroup') === 'on',
      currency: String(form.get('currency') || '') || null,
      archived: form.get('archived') === 'on',
    });
  }
  return (
    <div className="modal-wrap">
      <div className="scrim" onClick={onClose} />
      <form className="modal" aria-modal="true" role="dialog" aria-label={data.id ? 'Edit account' : 'Add account'} onSubmit={submit}>
        <div className="modal-h">
          <h2>{data.id ? 'Edit account' : 'Add account'}</h2>
        </div>
        <div className="modal-b col">
          <label className="field">
            <span className="label">Account number</span>
            <input name="number" className="input" defaultValue={data.number} required maxLength={32} />
          </label>
          <label className="field">
            <span className="label">Name</span>
            <input name="name" className="input" defaultValue={data.name} required maxLength={140} />
          </label>
          <label className="field">
            <span className="label">Account class</span>
            <select className="input" value={accountClass} onChange={event => setClass(event.target.value as AccountingAccountInput['accountClass'])}>
              {ACCOUNT_CLASSES.map(value => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="label">Parent group</span>
            <select key={accountClass} name="parentId" className="input" defaultValue={data.accountClass === accountClass ? (data.parentId ?? '') : ''}>
              <option value="">Top level</option>
              {settings.accounts
                .filter(row => row.isGroup && !row.archived && row.accountClass === accountClass && row.id !== data.id)
                .map(row => (
                  <option key={row.id} value={row.id}>
                    {row.number} {row.name}
                  </option>
                ))}
            </select>
          </label>
          <label className="field">
            <span className="label">Account currency</span>
            <input name="currency" className="input" defaultValue={data.currency ?? ''} maxLength={3} placeholder={settings.currency} />
          </label>
          {!data.systemKey && (
            <label className="row">
              <input name="isGroup" type="checkbox" defaultChecked={data.isGroup} /> Group account
            </label>
          )}
          {data.id && !data.systemKey && (
            <label className="row">
              <input name="archived" type="checkbox" defaultChecked={data.archived} /> Archived
            </label>
          )}
          {save.isError && <p role="alert">{save.error.message}</p>}
        </div>
        <div className="modal-f">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={save.isPending}>
            Save account
          </button>
        </div>
      </form>
    </div>
  );
}

function Ledger({ chart, params, go, can }: { chart: Chart; params: Record<string, string>; go: Navigate; can: (permission: Permission) => boolean }) {
  const to = params.to || localDate();
  const from = params.from || `${to.slice(0, 4)}-01-01`;
  const page = Number(params.page || 1);
  const filter = new URLSearchParams({ from, to, page: String(page) });
  for (const key of ['accountId', 'voucher', 'sourceType']) {
    if (params[key]) filter.set(key, params[key]);
  }
  const query = useQuery({
    queryKey: ['accounting', 'ledger', filter.toString()],
    queryFn: ({ signal }) => apiFetch<{ ledger: AccountingLedgerDto }>(`/api/v1/accounting/ledger?${filter.toString()}`, { signal }),
  });
  const ledger = query.data?.ledger;
  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    go('accounting', {
      tab: 'ledger',
      from: String(values.get('from')),
      to: String(values.get('to')),
      accountId: String(values.get('accountId')),
      voucher: String(values.get('voucher')),
      sourceType: String(values.get('sourceType')),
    });
  }
  const currency = ledger?.currency ?? chart.currency;
  const sourceLinks = {
    invoice: ['invoices', 'invoices:read', 'Invoice'],
    payment: ['payments', 'payments:read', 'Payment'],
    expense: ['expenses', 'expenses:read', 'Expense'],
  } as const;
  return (
    <>
      <form className="accounting-filters" key={`${from}/${to}/${params.accountId}/${params.voucher}/${params.sourceType}`} onSubmit={applyFilters}>
        <label className="field">
          <span className="label">From</span>
          <input className="input" name="from" type="date" defaultValue={from} required />
        </label>
        <label className="field">
          <span className="label">Through</span>
          <input className="input" name="to" type="date" defaultValue={to} required />
        </label>
        <label className="field">
          <span className="label">Account or group</span>
          <select className="input" name="accountId" defaultValue={params.accountId || ''}>
            <option value="">All accounts</option>
            {chart.accounts.map(row => (
              <option key={row.id} value={row.id}>
                {row.number} {row.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="label">Voucher</span>
          <input className="input" name="voucher" defaultValue={params.voucher} maxLength={140} />
        </label>
        <label className="field">
          <span className="label">Voucher type</span>
          <select className="input" name="sourceType" defaultValue={params.sourceType || ''}>
            <option value="">All types</option>
            {[
              'journal',
              'reversal',
              'invoice',
              'payment',
              'credit_note',
              'expense',
              'gateway_transfer',
              'asset_acquisition',
              'asset_depreciation',
              'asset_disposal',
              'asset_reversal',
            ].map(type => (
              <option key={type} value={type}>
                {type.replaceAll('_', ' ')}
              </option>
            ))}
          </select>
        </label>
        <button className="btn btn-primary">Apply</button>
        {ledger && (
          <a className="btn btn-secondary" href={`/api/v1/accounting/ledger.csv?${filter.toString()}`}>
            <Download size={15} /> CSV
          </a>
        )}
      </form>
      {query.isPending && <p role="status">Loading ledger…</p>}
      {query.isError && <p role="alert">{query.error.message}</p>}
      {ledger && (
        <>
          <div className="accounting-grid accounting-ledger">
            <table>
              <thead>
                <tr>
                  <th>Posting date</th>
                  <th>Account</th>
                  <th className="accounting-amount">Debit ({currency})</th>
                  <th className="accounting-amount">Credit ({currency})</th>
                  <th className="accounting-amount">Balance ({currency})</th>
                  <th>Voucher type</th>
                  <th>Voucher</th>
                  <th>Offset accounts</th>
                  <th>Memo</th>
                </tr>
              </thead>
              <tbody>
                <tr className="accounting-total">
                  <td />
                  <th scope="row">Opening</th>
                  <td />
                  <td />
                  <td className="accounting-amount">{signedBalance(ledger.openingMinor, currency)}</td>
                  <td colSpan={4} />
                </tr>
                {ledger.rows.map(row => (
                  <tr key={row.id}>
                    <td>{row.postingDate}</td>
                    <td>
                      {row.accountNumber} {row.accountName}
                    </td>
                    <td className="accounting-amount">{formatMoney(row.debitMinor, currency)}</td>
                    <td className="accounting-amount">{formatMoney(row.creditMinor, currency)}</td>
                    <td className="accounting-amount">{signedBalance(row.balanceMinor, currency)}</td>
                    <td>{row.sourceType.replaceAll('_', ' ')}</td>
                    <td>
                      <button
                        className="accounting-link"
                        type="button"
                        title={row.voucher}
                        onClick={() => go('accounting', { ...params, tab: 'ledger', journal: row.journalId })}
                      >
                        {row.voucher}
                      </button>
                      {row.sourceId &&
                        Object.hasOwn(sourceLinks, row.sourceType) &&
                        (() => {
                          const [route, scope, label] = sourceLinks[row.sourceType as keyof typeof sourceLinks];
                          return (
                            can(scope) && (
                              <button className="accounting-link" type="button" onClick={() => go(route, { id: row.sourceId! })}>
                                {label}
                              </button>
                            )
                          );
                        })()}
                    </td>
                    <td>{row.offsetAccounts.join(', ')}</td>
                    <td>{row.memo}</td>
                  </tr>
                ))}
                {ledger.totalRows === 0 && (
                  <tr>
                    <td colSpan={9}>No matching entries in this period.</td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                {(params.voucher || params.sourceType) && (
                  <tr>
                    <td />
                    <th scope="row">Matching movements</th>
                    <td className="accounting-amount">{formatMoney(ledger.filteredDebitMinor, currency)}</td>
                    <td className="accounting-amount">{formatMoney(ledger.filteredCreditMinor, currency)}</td>
                    <td colSpan={5} />
                  </tr>
                )}
                <tr className="accounting-total">
                  <td />
                  <th scope="row">Period totals</th>
                  <td className="accounting-amount">{formatMoney(ledger.debitMinor, currency)}</td>
                  <td className="accounting-amount">{formatMoney(ledger.creditMinor, currency)}</td>
                  <td colSpan={5} />
                </tr>
                <tr className="accounting-total">
                  <td />
                  <th scope="row">Closing</th>
                  <td />
                  <td />
                  <td className="accounting-amount">{signedBalance(ledger.closingMinor, currency)}</td>
                  <td colSpan={4} />
                </tr>
              </tfoot>
            </table>
          </div>
          {ledger.totalRows > ledger.pageSize && (
            <div className="accounting-filters">
              <button className="btn btn-secondary" disabled={page <= 1} onClick={() => go('accounting', { ...params, tab: 'ledger', page: String(page - 1) })}>
                Previous
              </button>
              <span>
                Page {page} of {Math.ceil(ledger.totalRows / ledger.pageSize)}
              </span>
              <button
                className="btn btn-secondary"
                disabled={page * ledger.pageSize >= ledger.totalRows}
                onClick={() => go('accounting', { ...params, tab: 'ledger', page: String(page + 1) })}
              >
                Next
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}

function Journals({ chart, go, canDraft }: { chart: Chart; go: Navigate; canDraft: boolean }) {
  const [lines, setLines] = useState(2);
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ['accounting', 'journals', page],
    queryFn: () => apiFetch<{ journals: AccountingJournalDto[]; total: number }>(`/api/v1/accounting/journals?page=${page}`),
  });
  const draft = useMutation({
    mutationFn: (body: unknown) => apiFetch<{ journal: AccountingJournalDto }>('/api/v1/accounting/journals', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: ({ journal }) => {
      void client.invalidateQueries({ queryKey: ['accounting'] });
      setRequestId(crypto.randomUUID());
      setAdding(false);
      go('accounting', { tab: 'journals', journal: journal.id });
    },
  });
  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    draft.mutate({
      postingDate: data.get('date'),
      memo: data.get('memo'),
      requestId,
      lines: Array.from({ length: lines }, (_, index) => ({
        accountId: data.get(`account${index}`),
        debitMinor: Number(data.get(`debit${index}`)),
        creditMinor: Number(data.get(`credit${index}`)),
      })),
    });
  }
  return (
    <>
      {canDraft && !adding && (
        <button className="btn btn-primary" onClick={() => setAdding(true)}>
          <Plus size={15} /> New journal
        </button>
      )}
      {adding && (
        <form className="accounting-editor col" onSubmit={create}>
          <label className="field">
            <span className="label">Posting date</span>
            <input className="input" name="date" type="date" defaultValue={localDate()} required />
          </label>
          <label className="field">
            <span className="label">Memo</span>
            <input className="input" name="memo" maxLength={500} />
          </label>
          {Array.from({ length: lines }, (_, index) => (
            <div className="accounting-filters" key={index}>
              <label className="field">
                <span className="label">Account {index + 1}</span>
                <select className="input" name={`account${index}`} required>
                  <option value="">Select account</option>
                  {chart.accounts
                    .filter(row => !row.isGroup && !row.archived && !isBrokerageControl(row.systemKey) && (!row.currency || row.currency === chart.currency))
                    .map(row => (
                      <option key={row.id} value={row.id}>
                        {row.number} {row.name}
                      </option>
                    ))}
                </select>
              </label>
              <label className="field">
                <span className="label">Debit (minor units)</span>
                <input className="input" name={`debit${index}`} type="number" min={0} step={1} />
              </label>
              <label className="field">
                <span className="label">Credit (minor units)</span>
                <input className="input" name={`credit${index}`} type="number" min={0} step={1} />
              </label>
            </div>
          ))}
          <div className="accounting-actions">
            <button type="button" className="btn btn-secondary" disabled={lines >= 200} onClick={() => setLines(lines + 1)}>
              Add line
            </button>
            {lines > 2 && (
              <button type="button" className="btn btn-secondary" onClick={() => setLines(lines - 1)}>
                Remove last line
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={() => setAdding(false)}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={draft.isPending}>
              Save draft
            </button>
          </div>
          {draft.isError && <p role="alert">{draft.error.message}</p>}
        </form>
      )}
      {query.isError && <p role="alert">{query.error.message}</p>}
      {query.isPending && <p role="status">Loading journals…</p>}
      {query.data && (
        <div className="accounting-grid">
          <table>
            <thead>
              <tr>
                <th>Posting date</th>
                <th>Voucher</th>
                <th>Memo</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {query.data.journals.map(row => (
                <tr key={row.id}>
                  <td>{row.postingDate}</td>
                  <td>
                    <button className="accounting-link" onClick={() => go('accounting', { tab: 'journals', journal: row.id })}>
                      {row.voucher}
                    </button>
                  </td>
                  <td>{row.memo}</td>
                  <td>{row.status}</td>
                </tr>
              ))}
              {query.data.journals.length === 0 && (
                <tr>
                  <td colSpan={4}>No journal entries.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {query.data && query.data.total > 75 && (
        <div className="accounting-actions">
          <button className="btn btn-secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>
            Previous
          </button>
          <button className="btn btn-secondary" disabled={page * 75 >= query.data.total} onClick={() => setPage(page + 1)}>
            Next
          </button>
        </div>
      )}
    </>
  );
}

function JournalDetail({ id, chart, canPost, onClose }: { id: string; chart: Chart; canPost: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [reverse, setReverse] = useState(false);
  const result = useQuery({
    queryKey: ['accounting', 'journal', id],
    queryFn: () => apiFetch<{ journal: AccountingJournalDto }>(`/api/v1/accounting/journals/${encodeURIComponent(id)}`),
  });
  const journal = result.data?.journal;
  const save = useMutation({
    mutationFn: (input: { action: 'post' | 'reverse'; payload?: unknown }) =>
      apiFetch(`/api/v1/accounting/journals/${encodeURIComponent(id)}/${input.action}`, {
        method: 'POST',
        body: input.payload ? JSON.stringify(input.payload) : undefined,
      }),
    onSuccess: (_, args) => {
      void queryClient.invalidateQueries({ queryKey: ['accounting'] });
      setReverse(false);
      toast(args.action === 'post' ? 'Journal posted' : 'Reversal posted');
    },
  });
  return (
    <div className="modal-wrap">
      <div className="scrim" onClick={onClose} />
      <section aria-modal="true" role="dialog" aria-label="Journal entry" className="modal">
        <div className="modal-h">
          <h2>Journal entry</h2>
        </div>
        <div className="modal-b col">
          {result.isError && <p role="alert">{result.error.message}</p>}
          {result.isPending && <p role="status">Loading journal…</p>}
          {journal && (
            <>
              <p>
                {journal.voucher} · {journal.postingDate} · {journal.status}
              </p>
              <p>{journal.memo}</p>
              <div className="accounting-grid">
                <table>
                  <thead>
                    <tr>
                      <th>Account</th>
                      <th>Debit</th>
                      <th>Credit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {journal.lines.map((line, index) => {
                      const account = chart.accounts.find(row => row.id === line.accountId);
                      return (
                        <tr key={index}>
                          <td>
                            {account?.number} {account?.name}
                            {line.transactionCurrency && line.transactionMinor !== undefined && (
                              <small>
                                {' '}
                                · {line.transactionCurrency} {formatMoney(line.transactionMinor, line.transactionCurrency)}
                              </small>
                            )}
                            {line.revaluation && (
                              <small>
                                {' '}
                                · {formatMoney(line.revaluation.nativeMinor, line.revaluation.currency)} carried at{' '}
                                {formatMoney(line.revaluation.carryingMinor, journal.currency)}
                              </small>
                            )}
                          </td>
                          <td>{formatMoney(line.debitMinor, journal.currency)}</td>
                          <td>{formatMoney(line.creditMinor, journal.currency)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {canPost && journal.status === 'draft' && (
                <button className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate({ action: 'post' })}>
                  Post journal
                </button>
              )}
              {canPost && journal.status === 'posted' && ['journal', 'gateway_transfer'].includes(journal.sourceType) && !reverse && (
                <button className="btn btn-secondary" onClick={() => setReverse(true)}>
                  Reverse journal
                </button>
              )}
              {reverse && (
                <form
                  className="accounting-filters"
                  onSubmit={event => {
                    event.preventDefault();
                    const data = new FormData(event.currentTarget);
                    save.mutate({ action: 'reverse', payload: { postingDate: data.get('date'), reason: data.get('reason') } });
                  }}
                >
                  <label className="field">
                    <span className="label">Reversal date</span>
                    <input className="input" name="date" type="date" defaultValue={localDate()} required />
                  </label>
                  <label className="field">
                    <span className="label">Reason</span>
                    <input className="input" name="reason" maxLength={500} required />
                  </label>
                  <button className="btn btn-primary" disabled={save.isPending}>
                    Post reversal
                  </button>
                </form>
              )}
              {save.isError && <p role="alert">{save.error.message}</p>}
            </>
          )}
        </div>
        <div className="modal-f">
          <button className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </section>
    </div>
  );
}

const REPORT_OPTIONS: Array<[AccountingReportType, string]> = [
  ['trial_balance', 'Trial balance'],
  ['profit_loss', 'Profit and loss'],
  ['balance_sheet', 'Balance sheet'],
  ['cash_flow', 'Cash movements'],
  ['tax_summary', 'Tax summary'],
  ['receivables_aging', 'Receivables aging'],
  ['payables_aging', 'Payables aging'],
];

function FinancialReports({ chart, params, go }: { chart: Chart; params: Record<string, string>; go: Navigate }) {
  const type = REPORT_OPTIONS.find(([id]) => id === params.report)?.[0] ?? 'trial_balance';
  const to = params.to || localDate();
  const from = params.from || `${to.slice(0, 4)}-01-01`;
  const filter = new URLSearchParams({ from, to });
  const results = useQuery({
    queryKey: ['accounting', 'report', type, from, to],
    queryFn: ({ signal }) => apiFetch<{ report: AccountingReportDto }>(`/api/v1/accounting/reports/${type}?${filter.toString()}`, { signal }),
  });
  const currency = results.data?.report.currency ?? chart.currency;
  const trial = type === 'trial_balance';
  const aging = type.endsWith('_aging');
  return (
    <>
      <form
        className="accounting-filters"
        key={`${type}/${from}/${to}`}
        onSubmit={event => {
          event.preventDefault();
          const input = new FormData(event.currentTarget);
          go('accounting', { tab: 'reports', report: String(input.get('report')), from: String(input.get('from')), to: String(input.get('to')) });
        }}
      >
        <label className="field">
          <span className="label">Report</span>
          <select className="input" defaultValue={type} name="report">
            {REPORT_OPTIONS.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="label">From</span>
          <input className="input" type="date" name="from" defaultValue={from} required />
        </label>
        <label className="field">
          <span className="label">Through</span>
          <input className="input" type="date" name="to" defaultValue={to} required />
        </label>
        <button className="btn btn-primary">Apply</button>
      </form>
      {results.isPending && <p role="status">Loading report…</p>}
      {results.isError && <p role="alert">{results.error.message}</p>}
      {results.data && (
        <div className="accounting-grid">
          <table>
            <thead>
              <tr>
                <th>Account or balance</th>
                {aging && <th>Age</th>}
                {trial ? (
                  <>
                    <th className="accounting-amount">Debit ({currency})</th>
                    <th className="accounting-amount">Credit ({currency})</th>
                  </>
                ) : (
                  <th className="accounting-amount">{aging ? 'Outstanding' : `Amount (${currency})`}</th>
                )}
              </tr>
            </thead>
            <tbody>
              {results.data.report.rows.map(row => (
                <tr className={row.section === 'total' ? 'accounting-total' : ''} key={row.accountId ?? row.label}>
                  <td>
                    {row.accountId ? (
                      <button
                        type="button"
                        className="accounting-link accounting-report-account"
                        onClick={() => go('accounting', { tab: 'ledger', accountId: row.accountId!, from, to })}
                      >
                        {row.label}
                      </button>
                    ) : (
                      row.label
                    )}
                  </td>
                  {aging && <td>{row.section}</td>}
                  {trial ? (
                    <>
                      <td className="accounting-amount">{formatMoney(row.debitMinor ?? 0, currency)}</td>
                      <td className="accounting-amount">{formatMoney(row.creditMinor ?? 0, currency)}</td>
                    </>
                  ) : (
                    <td className="accounting-amount">{formatMoney(row.amountMinor, row.currency ?? currency)}</td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function PostingQueue({ canRetry }: { canRetry: boolean }) {
  const queryClient = useQueryClient();
  const result = useQuery({
    queryKey: ['accounting', 'pending-postings'],
    queryFn: () =>
      apiFetch<{ postings: Array<{ id: string; voucher: string; postingDate: string; error: string | null }> }>('/api/v1/accounting/postings/pending'),
  });
  const retry = useMutation({
    mutationFn: () => apiFetch('/api/v1/accounting/postings/retry', { method: 'POST' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['accounting'] });
    },
  });
  if (!result.data?.postings.length) return null;
  return (
    <details className="accounting-editor">
      <summary>{result.data.postings.length} accounting postings pending or requiring attention</summary>
      <ul>
        {result.data.postings.map(row => (
          <li key={row.id}>
            {row.voucher} · {row.postingDate} · {row.error ?? 'Pending'}
          </li>
        ))}
      </ul>
      {canRetry && (
        <button className="btn btn-secondary" disabled={retry.isPending} onClick={() => retry.mutate()}>
          Retry postings
        </button>
      )}
      {retry.isError && <p role="alert">{retry.error.message}</p>}
    </details>
  );
}

function PaymentAccounts({ canSave }: { canSave: boolean }) {
  const methods = useOfflinePaymentMethods();
  if (methods.isPending) return <p>Loading payment channels…</p>;
  if (methods.error) return <p role="alert">{methods.error.message}</p>;
  return <PaymentMappingPanel methods={methods.data.methods} canSave={canSave} />;
}
function YearCalendar({ params, go, manage }: { params: Record<string, string>; go: Navigate; manage: boolean }) {
  const [month, setMonth] = useState(localDate().slice(0, 4) + '-01');
  const [name, setName] = useState('');
  const path = '/api/v1/accounting/financial-years';
  const years = useQuery({ queryKey: ['accounting', 'financial-years'], queryFn: () => apiFetch<{ years: FinancialYear[] }>(path) });
  const add = useMutation({
    mutationFn: () => apiFetch(path, { method: 'POST', body: JSON.stringify({ name, from: month + '-01' }) }),
    onSuccess: () => {
      setName('');
      void years.refetch();
    },
  });
  const list = years.data?.years ?? [];
  function open(tab: string, y: FinancialYear) {
    const { page: _, ...rest } = params;
    go('accounting', { ...rest, tab, from: y.from, to: y.to });
  }
  if (years.error) return <p role="alert">{years.error.message}</p>;
  if (params.tab !== 'years')
    return (
      <div className="accounting-filters">
        <label className="field">
          <span className="label">Financial year</span>
          <select
            className="input"
            value={list.find(y => y.from === params.from && y.to === params.to)?.from ?? ''}
            onChange={e => {
              const y = list.find(y => y.from === e.target.value);
              if (y) open(params.tab!, y);
            }}
          >
            <option value="" disabled>
              Custom dates
            </option>
            {list.map(y => (
              <option value={y.from} key={y.from}>
                {y.name} · {y.from} – {y.to}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn btn-secondary" onClick={() => go('accounting', { tab: 'years' })}>
          Financial calendar
        </button>
      </div>
    );
  return (
    <div className="panel" style={{ padding: 18 }}>
      <h2>Financial years</h2>
      <p>Set a twelve-month reporting period. Choose a year to open the ledger or financial reports. Period close controls posting locks separately.</p>
      {manage && (
        <form
          className="accounting-filters"
          onSubmit={e => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <label className="field">
            Year name
            <input className="input" value={name} maxLength={60} placeholder="FY 2026/27" required onChange={e => setName(e.target.value)} />
          </label>
          <label className="field">
            First month
            <input type="month" min="1900-01" max="9998-12" value={month} className="input" required onChange={e => setMonth(e.target.value)} />
          </label>
          <span>{/^\d{4}-(0[1-9]|1[0-2])$/.test(month) && 'Ends ' + financialYearEnd(month + '-01')}</span>
          <button className="btn btn-primary" disabled={!name.trim() || add.isPending}>
            Create financial year
          </button>
        </form>
      )}
      {add.error && <p role="alert">{add.error.message}</p>}
      {years.isSuccess && !list.length && <p>No financial years yet.</p>}
      {list.map(y => (
        <div key={y.from} className="accounting-filters">
          <strong>{y.name}</strong>
          <span>
            {y.from} – {y.to}
          </span>
          {['ledger', 'reports'].map(t => (
            <button key={t} className="btn btn-secondary" onClick={() => open(t, y)}>
              {t === 'ledger' ? 'General ledger' : 'Financial reports'}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

export function AccountingPage({ params, go, can }: { params: Record<string, string>; go: Navigate; can: (permission: Permission) => boolean }) {
  const [form, setForm] = useState<(Partial<AccountingAccountInput> & { id?: string; systemKey?: string | null }) | null>(null);
  const tab = params.tab || 'chart';
  const needsChart = tab !== 'mapping' && tab !== 'years' && tab !== 'tax' && tab !== 'periods';
  const canBudget = can('projects:read');
  const canForecast = can('invoices:read') && can('expenses:read');
  const canSettle = can('accounting:reconcile') && can('payments:read');
  const asOf = params.to || localDate();
  const chart = useQuery({
    queryKey: ['accounting', 'chart', asOf],
    queryFn: () => apiFetch<Chart>(`/api/v1/accounting/accounts?asOf=${encodeURIComponent(asOf)}`),
    enabled: can('accounting:read') && needsChart,
  });
  if (!can('accounting:read')) return <p role="alert">You do not have permission to view accounting.</p>;
  return (
    <section className="accounting-page">
      <header className="accounting-header">
        <h1>
          <BookOpen size={23} /> Accounting
        </h1>
        {tab === 'chart' && can('accounting:accounts') && (
          <button className="btn btn-primary" onClick={() => setForm({})}>
            <Plus size={15} /> Add account
          </button>
        )}
      </header>
      <nav className="accounting-tabs" aria-label="Accounting">
        {(
          [
            ['chart', 'Chart of Accounts'],
            ...(can('payments:read') ? [['mapping', 'Payment accounts'] as const] : []),
            ['ledger', 'General Ledger'],
            ['journals', 'Journals'],
            ['reports', 'Financial Reports'],
            ['assets', 'Fixed assets'],
            ...(canBudget ? [['budgets', 'Budgets'] as const] : []),
            ...(canForecast ? [['forecast', 'Cash forecast'] as const] : []),
            ['tax', 'Tax & withholding'],
            ['fx', 'Foreign exchange'],
            ['periods', 'Period close'],
            ['years', 'Financial years'],
            ...(canSettle ? [['settlements', 'Settlements'] as const] : []),
            ...(can('accounting:reconcile') ? [['statements', 'Bank reconciliation'] as const] : []),
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            className={`btn ${tab === id ? 'btn-primary' : 'btn-secondary'}`}
            aria-current={tab === id ? 'page' : undefined}
            onClick={() =>
              go('accounting', { tab: id, ...(['ledger', 'reports'].includes(id) && params.from && params.to ? { from: params.from, to: params.to } : {}) })
            }
          >
            {label}
          </button>
        ))}
      </nav>
      {['ledger', 'reports', 'years'].includes(tab) && <YearCalendar params={params} go={go} manage={can('accounting:accounts')} />}
      {tab === 'mapping' && can('payments:read') && <PaymentAccounts canSave={can('workspace:manage') && can('accounting:accounts')} />}
      {tab === 'periods' && <PeriodClose />}
      {tab === 'tax' && <TaxReview canSave={can('accounting:accounts')} />}
      {needsChart && chart.isPending && <p role="status">Loading accounts…</p>}
      {needsChart && chart.isError && <p role="alert">{chart.error.message}</p>}
      {needsChart && chart.data && (
        <>
          <PostingQueue canRetry={can('accounting:post')} />
          {tab === 'chart' && (
            <label className="field accounting-date">
              <span className="label">Balance date</span>
              <input className="input" type="date" value={asOf} onChange={event => go('accounting', { tab, to: event.target.value })} />
            </label>
          )}
          {tab === 'chart' && (
            <ChartTree
              chart={chart.data}
              asOf={asOf}
              go={go}
              edit={setForm}
              addChild={row => setForm({ accountClass: row.accountClass, parentId: row.id })}
              canManage={can('accounting:accounts')}
            />
          )}
          {tab === 'ledger' && <Ledger chart={chart.data} params={params} go={go} can={can} />}
          {tab === 'journals' && <Journals chart={chart.data} go={go} canDraft={can('accounting:draft')} />}
          {tab === 'assets' && (
            <FixedAssets accounts={chart.data.accounts} canPost={can('accounting:post')} view={id => go('accounting', { tab, journal: id })} />
          )}
          {tab === 'fx' && <ForeignExchange base={chart.data.currency} canPost={can('accounting:post')} view={id => go('accounting', { tab, journal: id })} />}
          {tab === 'budgets' &&
            (canBudget ? (
              <Budgets initial={params} base={chart.data.currency} canSave={can('accounting:budgets')} view={id => go('accounting', { tab, journal: id })} />
            ) : (
              <p role="alert">Project access is required.</p>
            ))}
          {tab === 'forecast' &&
            (canForecast ? (
              <CashForecast key={params.days} base={chart.data.currency} initialDays={params.days} />
            ) : (
              <p role="alert">Invoice and expense access is required.</p>
            ))}
          {tab === 'reports' && <FinancialReports chart={chart.data} params={params} go={go} />}
          {tab === 'settlements' &&
            (canSettle ? <GatewaySettlements go={go} id={params.settlement} /> : <p role="alert">You need payment and bank reconciliation access.</p>)}
          {tab === 'statements' &&
            (can('accounting:reconcile') ? (
              <BankStatements accounts={chart.data.accounts} currency={chart.data.currency} />
            ) : (
              <p role="alert">You need bank reconciliation access.</p>
            ))}
          {form && <AccountForm settings={chart.data} data={form} onClose={() => setForm(null)} />}
          {params.journal && (
            <JournalDetail
              id={params.journal!}
              chart={chart.data}
              canPost={can('accounting:post')}
              onClose={() => go('accounting', { ...params, journal: '' })}
            />
          )}
        </>
      )}
    </section>
  );
}
