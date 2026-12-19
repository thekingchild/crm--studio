import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Plus, Trash2 } from 'lucide-react';
import {
  JOURNAL_TYPES,
  formatDocumentNumber,
  getResetPeriodKey,
  isBrokerageControl,
  journalPartyType,
  journalTypeIssue,
  type AccountingAccountDto,
  type AccountingJournalDto,
  type AccountingJournalInput,
  type JournalParty,
  type JournalPartyType,
  type JournalType,
  type Permission,
} from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import { apiFetch } from '../../lib/api.js';
import { useBillingNumbering } from '../billing/useBilling.js';

type Chart = { accounts: AccountingAccountDto[]; currency: string; closedThrough: string | null };
type Props = { chart: Chart; can: (permission: Permission) => boolean; cancel: () => void; saved: (id: string) => void };
const blank = () => ({ key: crypto.randomUUID(), accountId: '', partyId: '', debit: '', credit: '', foreign: '' });
type Row = ReturnType<typeof blank>;

function PartyPicker({
  type,
  allowed,
  index,
  value,
  select,
}: {
  type: JournalPartyType;
  allowed: boolean;
  index: number;
  value: string;
  select: (id: string) => void;
}) {
  const { data, isError, isPending } = useQuery({
    queryKey: ['accounting', 'journal-parties', type],
    queryFn: () => apiFetch<{ parties: JournalParty[] }>('/api/v1/accounting/journal-parties/' + type),
    enabled: allowed,
  });
  const label = type === 'customer' ? 'Customer' : 'Supplier';
  if (!allowed) return <span className="err">{label} read access required</span>;
  if (isError)
    return (
      <span role="alert" className="err">
        Could not load {type}s
      </span>
    );
  return (
    <label className="field">
      <span className="label">{label} *</span>
      <select className="input" aria-label={label + ' ' + index} value={value} onChange={e => select(e.target.value)} required>
        <option value="">{isPending ? 'Loading…' : data?.parties.length ? 'Select ' + type : 'No available ' + type + 's'}</option>
        {data?.parties.map(p => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function JournalEditor({ chart, can, cancel, saved }: Props) {
  const { day, decimal, parseMoney, money } = useLocale();
  const client = useQueryClient();
  const [requestId] = useState(() => crypto.randomUUID());
  const [type, setType] = useState<JournalType>('journal');
  const [date, setDate] = useState(() => day());
  const [referenceDate, setReferenceDate] = useState('');
  const [rows, setRows] = useState(() => [blank(), blank()]);
  const { currency } = chart;
  const accounts = chart.accounts.filter(a => !a.archived && !a.isGroup && !isBrokerageControl(a.systemKey));
  const byId = new Map(accounts.map(a => [a.id, a]));
  const series = useBillingNumbering().data?.configs.find(c => c.documentType === 'journal');
  const posting = new Date(date + 'T00:00:00Z');
  const period = series && date && getResetPeriodKey(series.resetCycle, posting);
  const preview =
    series && date && !series.mode.startsWith('random') && !(series.mode === 'custom' && series.customPattern.includes('{RAND'))
      ? formatDocumentNumber(series, {
          date: posting,
          sequenceNumber: period && series.lastResetPeriod && period > series.lastResetPeriod ? 1 : series.nextSequence,
        })
      : 'Assigned on save';
  const draft = useMutation({
    mutationFn: (input: AccountingJournalInput) =>
      apiFetch<{ journal: AccountingJournalDto }>('/api/v1/accounting/journals', { method: 'POST', body: JSON.stringify(input) }),
    onSuccess: ({ journal }) => {
      void client.invalidateQueries({ queryKey: ['accounting'] });
      void client.invalidateQueries({ queryKey: ['billing', 'numbering'] });
      saved(journal.id);
    },
  });
  function update(key: string, patch: Partial<Row>) {
    setRows(old => old.map(row => (row.key === key ? { ...row, ...patch } : row)));
  }
  const amount = (raw: string, code = currency) => (raw ? (parseMoney(raw, code) ?? NaN) : 0);
  const lines = rows.map(row => {
    const account = byId.get(row.accountId);
    const partyType = journalPartyType(account?.systemKey);
    const fx = account?.currency && account.currency !== currency ? account.currency : undefined;
    return {
      accountId: row.accountId,
      debitMinor: amount(row.debit),
      creditMinor: amount(row.credit),
      ...(partyType ? { partyType, partyId: row.partyId } : {}),
      ...(fx ? { transactionCurrency: fx, transactionMinor: amount(row.foreign, fx) } : {}),
    };
  });
  const debit = lines.reduce((n, l) => n + l.debitMinor, 0);
  const credit = lines.reduce((n, l) => n + l.creditMinor, 0);
  const difference = debit - credit;
  const validTotals = Number.isSafeInteger(debit) && Number.isSafeInteger(credit);
  const complete = lines.every(
    l =>
      byId.has(l.accountId) &&
      (!l.partyType || l.partyId) &&
      (l.transactionMinor === undefined || l.transactionMinor > 0) &&
      (l.debitMinor > 0 || l.creditMinor > 0) &&
      l.debitMinor >= 0 &&
      l.creditMinor >= 0,
  );
  const balanced = validTotals && debit > 0 && difference === 0 && lines.every(l => l.debitMinor >= 0 && l.creditMinor >= 0);
  const issue =
    chart.closedThrough && date && date <= chart.closedThrough
      ? 'This period is closed through ' + chart.closedThrough + '.'
      : !validTotals
        ? 'Check the amount format, currency precision and total.'
        : lines.every(l => byId.has(l.accountId))
          ? journalTypeIssue(
              type,
              lines.map(line => ({ ...byId.get(line.accountId)!, ...line })),
            )
          : undefined;
  const bank = type === 'bank';
  const hasParty = lines.some(line => line.partyType);
  return (
    <form
      className="accounting-editor journal-editor"
      onSubmit={event => {
        event.preventDefault();
        if (!balanced || !complete || issue || draft.isPending) return;
        const data = new FormData(event.currentTarget);
        draft.mutate({
          requestId,
          entryType: type,
          postingDate: date,
          lines,
          memo: String(data.get('memo')).trim(),
          referenceNumber: String(data.get('reference') || '').trim() || undefined,
          referenceDate: referenceDate || undefined,
          clearanceDate: bank ? String(data.get('clearance') || '') || undefined : undefined,
        });
      }}
    >
      <div className="journal-heading">
        <h2>New journal entry</h2>
        <span className="hint">Draft · {currency}</span>
      </div>
      <div className="journal-fields">
        <label className="field">
          <span className="label">Entry type</span>
          <select className="input" value={type} onChange={e => setType(e.target.value as JournalType)}>
            {Object.entries(JOURNAL_TYPES).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="label">Posting date</span>
          <input type="date" className="input" required value={date} onChange={e => setDate(e.target.value)} />
        </label>
        <label className="field">
          <span className="label">Series preview</span>
          <input className="input" readOnly value={preview} title="The voucher number is reserved when you save the draft." />
        </label>
      </div>
      <div className="journal-heading">
        <h3>Accounting entries</h3>
        <span className="hint">Enter amounts in {currency}</span>
      </div>
      {rows.map((row, i) => {
        const line = lines[i]!;
        const party = line.partyType;
        const fx = line.transactionCurrency;
        const invalid = (raw: string, code = currency) => !!raw && !(amount(raw, code) > 0);
        return (
          <div className="journal-row" key={row.key}>
            <label className="field journal-account">
              <span className="label">Account {i + 1}</span>
              <select className="input" value={row.accountId} required onChange={e => update(row.key, { accountId: e.target.value, partyId: '', foreign: '' })}>
                <option value="">Select account</option>
                {accounts.map(a => (
                  <option key={a.id} value={a.id}>
                    {a.number} · {a.name}
                    {a.currency && a.currency !== currency ? ' (' + a.currency + ')' : ''}
                  </option>
                ))}
              </select>
            </label>
            {party ? (
              <PartyPicker
                type={party}
                allowed={can(party === 'customer' ? 'customers:read' : 'expenses:read')}
                index={i + 1}
                value={row.partyId}
                select={partyId => update(row.key, { partyId })}
              />
            ) : (
              <div className="field journal-no-party">
                <span className="label">Party</span>
                <span className="hint">{row.accountId ? 'Not applicable' : 'Choose an account'}</span>
              </div>
            )}
            {(['debit', 'credit'] as const).map(side => {
              const label = side === 'debit' ? 'Debit' : 'Credit';
              return (
                <label className="field" key={side}>
                  <span className="label">{label}</span>
                  <input
                    className="input accounting-amount"
                    aria-label={label + ' ' + (i + 1)}
                    inputMode="decimal"
                    maxLength={30}
                    placeholder={decimal(0, currency)}
                    aria-invalid={invalid(row[side])}
                    value={row[side]}
                    onBlur={() => {
                      const value = amount(row[side]);
                      if (value > 0) update(row.key, { [side]: decimal(value, currency, true) });
                    }}
                    onChange={e => {
                      const value = e.target.value;
                      update(row.key, { [side]: value, ...(value ? { [side === 'debit' ? 'credit' : 'debit']: '' } : {}) });
                    }}
                  />
                </label>
              );
            })}
            <button
              className="ibtn journal-remove"
              type="button"
              aria-label={'Remove line ' + (i + 1)}
              disabled={rows.length <= 2}
              onClick={() => setRows(rows.filter(r => r.key !== row.key))}
            >
              <Trash2 size={15} />
            </button>
            {fx && (
              <label className="field journal-fx">
                <span className="label">Amount in {fx}</span>
                <input
                  className="input"
                  inputMode="decimal"
                  required
                  maxLength={30}
                  value={row.foreign}
                  aria-invalid={invalid(row.foreign, fx)}
                  onChange={e => update(row.key, { foreign: e.target.value })}
                />
              </label>
            )}
            {validTotals && difference !== 0 && !row.debit && !row.credit && (
              <button
                className="accounting-link journal-fill"
                type="button"
                onClick={() =>
                  update(row.key, difference > 0 ? { credit: decimal(difference, currency, true) } : { debit: decimal(-difference, currency, true) })
                }
              >
                Fill {difference > 0 ? 'credit' : 'debit'} {money(Math.abs(difference), currency)}
              </button>
            )}
          </div>
        );
      })}
      <div className="journal-heading">
        <button type="button" className="btn btn-secondary btn-sm" disabled={rows.length >= 200} onClick={() => setRows([...rows, blank()])}>
          <Plus size={14} /> Add line
        </button>
        <div className="journal-totals" aria-live="polite">
          <span>
            Debit <strong>{validTotals ? money(debit, currency) : '—'}</strong>
          </span>
          <span>
            Credit <strong>{validTotals ? money(credit, currency) : '—'}</strong>
          </span>
          {balanced ? (
            <strong className="journal-balanced">
              <CheckCircle2 size={15} /> Balanced
            </strong>
          ) : (
            <span>
              Difference <strong>{validTotals ? money(Math.abs(difference), currency) : '—'}</strong>
            </span>
          )}
        </div>
      </div>
      {hasParty && <p className="hint">Party adjustments appear in the ledger. Use payments and credit notes to settle invoices or apply credits.</p>}
      <div className="journal-fields">
        <label className="field">
          <span className="label">Reference number{bank ? ' *' : ''}</span>
          <input className="input" name="reference" maxLength={120} required={bank} pattern={bank ? '.*\\S.*' : undefined} />
        </label>
        <label className="field">
          <span className="label">Reference date{bank ? ' *' : ''}</span>
          <input className="input" type="date" value={referenceDate} required={bank} onChange={e => setReferenceDate(e.target.value)} />
        </label>
        {bank && (
          <label className="field">
            <span className="label">Clearance date</span>
            <input className="input" type="date" name="clearance" min={referenceDate} />
          </label>
        )}
      </div>
      <label className="field">
        <span className="label">Memo</span>
        <input className="input" name="memo" maxLength={500} placeholder="What is this entry for?" />
      </label>
      {(issue || draft.isError) && (
        <p role="alert" className="err">
          {issue || draft.error?.message}
        </p>
      )}
      <div className="journal-heading">
        <span className="hint">Only posted entries affect balances.</span>
        <div className="accounting-actions">
          <button type="button" className="btn btn-secondary" onClick={cancel} disabled={draft.isPending}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={draft.isPending || !balanced || !complete || !!issue}>
            Save draft
          </button>
        </div>
      </div>
    </form>
  );
}
