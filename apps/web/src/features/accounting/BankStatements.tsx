import { StatementReview } from './StatementReview.js';
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatMoney,
  statementByteLimit,
  workbookByteLimit,
  statementPresetSchema,
  type StatementPreset,
  type StatementMapping,
  statementImportSchema,
  toCsv,
  type AccountingAccountDto,
  type StatementImport,
  type StatementPreview,
  type StatementSummary,
} from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';

const endpoint = '/api/v1/accounting/statements';
type StatementBank = Pick<AccountingAccountDto, 'id' | 'name' | 'number'>;
const headers = ['Date', 'Reference', 'Debit', 'Credit', 'Currency'];

function downloadIssues(rows: { row: number; reason: string; cells?: string[] }[], filename: string) {
  const fields = Math.max(...rows.map(row => row.cells?.length ?? 0));
  const csv = toCsv(
    ['Record', 'Reason', ...Array.from({ length: fields }, (_, i) => 'Field ' + (i + 1))],
    rows.map(row => [row.row, row.reason, ...(row.cells ?? [])]),
  );
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function workbookBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]!);
    reader.onerror = () => reject(Error('Could not read the workbook.'));
    reader.readAsDataURL(file);
  });
}

function mappingFields(form: FormData) {
  return form.get('format') === 'xlsx'
    ? { format: 'xlsx', sheet: form.get('sheet'), dateBasis: form.get('dateBasis') }
    : {
        format: 'csv',
        delimiter: form.get('delimiter'),
        dateFormat: form.get('dateFormat'),
        columns: Object.fromEntries(headers.map(name => [name.toLowerCase(), form.get(name)])),
      };
}

function ImportForm({
  statementPath,
  account,
  currency,
  onImported,
  onReview,
}: {
  account: StatementBank;
  statementPath: string;
  currency: string;
  onImported: (s: StatementSummary) => void;
  onReview: (id: string) => void;
}) {
  const [format, setFormat] = useState<StatementMapping['format']>('csv');
  const [preset, setPreset] = useState<StatementPreset>();
  const mapping = preset?.mapping;
  const csv = mapping?.format === 'csv' ? mapping : undefined;
  const excel = mapping?.format === 'xlsx' ? mapping : undefined;
  const xlsx = format === 'xlsx';
  const client = useQueryClient();
  const presetKey = ['accounting', 'statement-presets'];
  const presets = useQuery({ queryKey: presetKey, queryFn: () => apiFetch<{ presets: StatementPreset[] }>(endpoint + '/presets') });
  const editPreset = useMutation({
    gcTime: 0,
    mutationFn: (change: FormData | string) => {
      if (typeof change === 'string') return apiFetch<{ presets: StatementPreset[] }>(endpoint + '/presets/' + change, { method: 'DELETE' });
      const result = statementPresetSchema.safeParse({ name: change.get('presetName'), mapping: mappingFields(change) });
      if (!result.success) throw Error(result.error.issues[0]?.message);
      return apiFetch<{ presets: StatementPreset[] }>(endpoint + '/presets', { method: 'POST', body: JSON.stringify(result.data) });
    },
    onSuccess: (data, change) => {
      client.setQueryData(presetKey, data);
      setPreset(typeof change === 'string' ? undefined : data.presets.at(-1));
      preview.reset();
      commit.reset();
    },
  });

  const preview = useMutation({
    gcTime: 0,
    mutationFn: async (form: FormData) => {
      const file = form.get('file');
      if (!(file instanceof File) || !file.size || file.size > (xlsx ? workbookByteLimit : statementByteLimit))
        throw Error(xlsx ? 'Select a non-empty XLSX up to 1 MiB.' : 'Select a non-empty CSV up to 512 KiB.');
      const result = statementImportSchema.safeParse({
        ...Object.fromEntries(form),
        accountId: account.id,
        currency,
        ...mappingFields(form),
        ...(xlsx ? { xlsx: await workbookBase64(file) } : { csv: await file.text() }),
      });
      if (!result.success) throw Error(result.error.issues[0]?.message);
      const data = await apiFetch<StatementPreview>(statementPath + '/preview', { method: 'POST', body: JSON.stringify(result.data) });
      return { data, input: result.data };
    },
  });
  const commit = useMutation({
    gcTime: 0,
    mutationFn: (input: StatementImport & { fingerprint: string }) =>
      apiFetch<{ statement: StatementSummary }>(statementPath, { method: 'POST', body: JSON.stringify(input) }),
    onSuccess: result => onImported(result.statement),
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    commit.reset();
    preview.mutate(new FormData(event.currentTarget));
  }
  const result = preview.data?.data;
  const money = (amount: number) => formatMoney(amount, currency);
  return (
    <section className="accounting-editor col">
      <h2>Import a bank statement</h2>
      <p>
        {account.number} · {account.name} ({currency})
      </p>
      <div className="accounting-filters">
        <label className="field">
          <span className="label">File format</span>
          <select
            className="input"
            value={format}
            disabled={commit.isPending || preview.isPending || editPreset.isPending}
            onChange={event => {
              setFormat(event.target.value === 'xlsx' ? 'xlsx' : 'csv');
              setPreset(undefined);
              preview.reset();
              commit.reset();
              editPreset.reset();
            }}
          >
            <option value="csv">CSV</option>
            <option disabled={currency !== 'NGN'} value="xlsx">
              Wallet or Savings XLSX · NGN
            </option>
          </select>
        </label>
        <label className="field">
          <span className="label">Workspace preset</span>
          <select
            className="input"
            value={preset?.id ?? ''}
            disabled={commit.isPending || preview.isPending || editPreset.isPending || !presets.data}
            onChange={event => {
              const next = presets.data?.presets.find(p => p.id === event.target.value);
              setPreset(next);
              setFormat(next?.mapping.format ?? format);
              preview.reset();
              commit.reset();
              editPreset.reset();
            }}
          >
            <option value="">{presets.isPending ? 'Loading…' : 'Custom mapping'}</option>
            {presets.data?.presets.map(p => (
              <option key={p.id} value={p.id} disabled={p.mapping.format === 'xlsx' && currency !== 'NGN'}>
                {p.name} · {p.mapping.format.toUpperCase()}
              </option>
            ))}
          </select>
        </label>
        {preset && (
          <button
            className="btn btn-secondary"
            disabled={commit.isPending || preview.isPending || editPreset.isPending}
            onClick={() => {
              if (window.confirm('Remove this mapping preset for everyone in this workspace?')) editPreset.mutate(preset.id);
            }}
          >
            Delete preset
          </button>
        )}
      </div>
      {presets.error && <p role="alert">Presets unavailable. You can still preview a file.</p>}
      {editPreset.error && <p role="alert">{editPreset.error.message}</p>}
      {editPreset.isSuccess && <p role="status">{preset ? 'Workspace preset saved.' : 'Workspace preset deleted.'}</p>}
      {xlsx ? (
        <p className="muted">
          Select one sheet for the selected bank account. The period, opening balance and closing balance come from the workbook. Use the original NGN export
          with up to 2,000 movements per sheet and 1 MiB total. Importing creates no journals.
        </p>
      ) : (
        <p className="muted">
          Use a UTF-8 CSV with up to 2,000 rows and 512 KiB. Credits add to the balance and debits subtract from it. Use a decimal point without thousands
          separators. Importing creates no journals.
        </p>
      )}
      <form
        onSubmit={submit}
        onChange={() => {
          preview.reset();
          commit.reset();
        }}
      >
        <fieldset className="statement-fields" disabled={preview.isPending || commit.isPending || editPreset.isPending}>
          <input type="hidden" name="format" value={format} />
          <label className="field">
            <span className="label">{xlsx ? 'XLSX workbook' : 'CSV file'}</span>
            <input type="file" key={format} accept={xlsx ? '.xlsx' : '.csv,text/csv'} name="file" required />
          </label>
          {xlsx ? (
            <div className="accounting-filters" key={preset?.id ?? 'xlsx'}>
              <label className="field">
                <span className="label">Account sheet</span>
                <select className="input" name="sheet" defaultValue={excel?.sheet ?? ''} required>
                  <option value="" disabled>
                    Choose a sheet
                  </option>
                  <option value="wallet">Wallet</option>
                  <option value="savings">Savings</option>
                </select>
              </label>
              <label className="field">
                <span className="label">Use date from</span>
                <select className="input" name="dateBasis" defaultValue={excel?.dateBasis ?? 'value'}>
                  <option value="value">Value Date</option>
                  <option value="transaction">Trans. Date</option>
                </select>
              </label>
            </div>
          ) : (
            <>
              <div className="accounting-filters">
                {['from', 'to', 'opening', 'closing'].map((name, i) => (
                  <label key={name} className="field">
                    <span className="label">{['Start date', 'End date', 'Opening balance', 'Closing balance'][i]}</span>
                    <input className="input" type={i < 2 ? 'date' : 'text'} name={name} placeholder={i < 2 ? undefined : '0.00'} required />
                  </label>
                ))}
              </div>
              <details key={preset?.id ?? 'csv'}>
                <summary>CSV format and column names</summary>
                <div className="accounting-filters">
                  <label className="field">
                    <span className="label">Date format</span>
                    <select className="input" name="dateFormat" defaultValue={csv?.dateFormat}>
                      <option>YYYY-MM-DD</option>
                      <option>DD/MM/YYYY</option>
                      <option>MM/DD/YYYY</option>
                    </select>
                  </label>
                  <label className="field">
                    <span className="label">Delimiter</span>
                    <select className="input" name="delimiter" defaultValue={csv?.delimiter}>
                      <option value=",">Comma</option>
                      <option value=";">Semicolon</option>
                      <option value={'\t'}>Tab</option>
                    </select>
                  </label>
                  {headers.map(name => (
                    <label className="field" key={name}>
                      <span className="label">{name} column</span>
                      <input className="input" name={name} defaultValue={csv?.columns[name.toLowerCase() as keyof typeof csv.columns] ?? name} required />
                    </label>
                  ))}
                </div>
              </details>
            </>
          )}
          <details>
            <summary>Save mapping for this workspace</summary>
            <div className="accounting-filters">
              <label className="field">
                <span className="label">Preset name</span>
                <input className="input" name="presetName" maxLength={64} />
              </label>
              <button className="btn btn-secondary" type="button" onClick={event => editPreset.mutate(new FormData(event.currentTarget.form!))}>
                Save preset
              </button>
            </div>
          </details>
          <button className="btn btn-secondary">{preview.isPending ? 'Checking…' : 'Preview statement'}</button>
        </fieldset>
      </form>
      {preview.error && <p role="alert">{preview.error.message}</p>}
      {result && (
        <>
          <p>
            {result.from} – {result.to} · Opening {money(result.openingMinor)} · Closing {money(result.closingMinor)}
          </p>
          <p role="status">
            {result.lines.length} movements · {result.rejected.length} rejected · Calculated closing balance {money(result.calculatedMinor)}
            {!result.rejected.length &&
              result.calculatedMinor !== result.closingMinor &&
              Number.isSafeInteger(result.calculatedMinor - result.closingMinor) && (
                <> · Difference from printed balance {money(result.calculatedMinor - result.closingMinor)}</>
              )}
          </p>
          {result.error && <p role="alert">{result.error}</p>}
          {result.overlap && (
            <div className="accounting-actions">
              <p>
                {result.overlap.repeat ? 'Already imported' : 'Existing statement'} · {result.overlap.from} – {result.overlap.to}
              </p>
              <button className="btn btn-secondary" onClick={() => onReview(result.overlap!.id)}>
                View existing statement
              </button>
            </div>
          )}
          {!!result.issues.length && (
            <details open>
              <summary>Balance and summary issues ({result.issues.length})</summary>
              <button className="btn btn-secondary" onClick={() => downloadIssues(result.issues, 'statement-balance-issues.csv')}>
                Download balance issues
              </button>
              <ul className="statement-preview">
                {result.issues.map(issue => (
                  <li key={issue.row}>
                    Row {issue.row} · {issue.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {!!result.rejected.length && (
            <div>
              <ul>
                {result.rejected.slice(0, 5).map(row => (
                  <li key={row.row}>
                    Record {row.row} · {row.reason}
                  </li>
                ))}
              </ul>
              <button className="btn btn-secondary" onClick={() => downloadIssues(result.rejected, 'rejected-statement-rows.csv')}>
                Download rejected rows
              </button>
            </div>
          )}
          {!!result.lines.length && (
            <div className="accounting-grid statement-preview" tabIndex={0}>
              <table>
                <thead>
                  <tr>
                    <th>Record</th>
                    <th>Date</th>
                    <th>Reference</th>
                    <th className="accounting-amount">Movement ({currency})</th>
                  </tr>
                </thead>
                <tbody>
                  {result.lines.map(line => (
                    <tr key={line.id}>
                      <td>{line.row}</td>
                      <td>{line.date}</td>
                      <td>{line.reference || '—'}</td>
                      <td className="accounting-amount">{money(line.amountMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!result.error && !result.overlap && (
            <div>
              <button
                className="btn btn-primary"
                disabled={commit.isPending}
                onClick={() => commit.mutate({ ...preview.data!.input, fingerprint: result.fingerprint })}
              >
                {commit.isPending ? 'Importing…' : 'Import statement'}
              </button>
            </div>
          )}
          {commit.error && <p role="alert">{commit.error.message}</p>}
        </>
      )}
    </section>
  );
}

export function BankStatements({ accounts, currency, clientBank }: { accounts: AccountingAccountDto[]; currency: string; clientBank?: StatementBank }) {
  const path = clientBank ? '/api/v1/brokerage/statements' : endpoint;
  const scope = clientBank?.id ?? 'accounting';
  const [page, setPage] = useState(1);
  const [review, setReview] = useState<string>();
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState('');
  const client = useQueryClient();
  const list = useQuery({
    queryKey: [scope, 'statements', page],
    gcTime: 0,
    queryFn: () => apiFetch<{ statements: StatementSummary[] }>(path + '?page=' + page),
  });
  const [bankId, setBank] = useState('');
  const banks = clientBank ? [clientBank] : accounts.filter(a => !a.archived && (a.systemKey === 'bank' || a.channelRole === 'bank'));
  const bank = banks.find(a => a.id === bankId) ?? accounts.find(a => a.systemKey === 'bank') ?? banks[0];
  if (!bank) return <p role="alert">The operating bank account is unavailable. Review the chart of accounts.</p>;
  if (review) return <StatementReview scope={scope} path={path} id={review} close={() => setReview(undefined)} />;
  return (
    <>
      <div className="accounting-header">
        <label className="field">
          <span className="label">Statement bank · {currency}</span>
          <select className="input" aria-label="Statement bank" disabled={importing} value={bank.id} onChange={e => setBank(e.target.value)}>
            {banks.map(a => (
              <option key={a.id} value={a.id}>
                {a.number} · {a.name}
              </option>
            ))}
          </select>
        </label>
        <button
          className="btn btn-secondary"
          onClick={() => {
            setImporting(!importing);
            setNotice('');
          }}
        >
          {importing ? 'Close import' : 'Import file'}
        </button>
      </div>
      {importing && (
        <ImportForm
          statementPath={path}
          account={bank}
          onReview={id => {
            setImporting(false);
            setReview(id);
          }}
          currency={currency}
          onImported={statement => {
            setImporting(false);
            setPage(1);
            setNotice('Statement saved for ' + statement.from + ' to ' + statement.to + '.');
            void client.invalidateQueries({ queryKey: [scope, 'statements'] });
            if (clientBank) void client.invalidateQueries({ queryKey: ['client-review'] });
          }}
        />
      )}
      {notice && <p role="status">{notice}</p>}
      {list.isPending && <p role="status">Loading bank statements…</p>}
      {list.error && (
        <p role="alert">
          {list.error.message}{' '}
          <button className="btn btn-secondary" onClick={() => void list.refetch()}>
            Retry
          </button>
        </p>
      )}
      {list.data && (
        <>
          {!list.data.statements.length ? (
            <p>No statements on this page.</p>
          ) : (
            <div className="accounting-grid" tabIndex={0}>
              <table>
                <thead>
                  <tr>
                    <th>Period</th>
                    <th>Bank</th>
                    <th>Source</th>
                    <th>Opening</th>
                    <th>Closing</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.statements.map(item => (
                    <tr key={item.id}>
                      <td>
                        {item.from} – {item.to}
                      </td>
                      <td>{clientBank?.name ?? accounts.find(a => a.id === item.accountId)?.name}</td>
                      <td>{item.source === 'csv' ? 'CSV' : item.source.replace('-', ' · ') + ' date'}</td>
                      <td>{formatMoney(item.openingMinor, item.currency)}</td>
                      <td>{formatMoney(item.closingMinor, item.currency)}</td>
                      <td>{item.status}</td>
                      <td>
                        <button className="btn btn-secondary" onClick={() => setReview(item.id)}>
                          Review
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {(page > 1 || list.data.statements.length === 50) && (
            <div className="accounting-actions">
              <button className="btn btn-secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>
                Previous
              </button>
              <button className="btn btn-secondary" disabled={list.data.statements.length < 50} onClick={() => setPage(page + 1)}>
                Next
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}
