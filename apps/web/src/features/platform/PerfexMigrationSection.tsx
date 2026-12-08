import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Database, FileCode2, Play, Search, Sparkles, Upload } from 'lucide-react';
import { useState, type ChangeEvent, type FormEvent } from 'react';
import { formatMoney, type MigrationJobDto, type PerfexSourceType } from '@crm-studio/shared';
import { EmptyState, useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { queryKeys } from '../../lib/queryKeys.js';
import { useAuth } from '../auth/AuthContext.js';

export function PerfexMigrationSection() {
  const { can } = useAuth();
  const canRun = can('migrations:run');
  const { toast } = useToast();
  const qc = useQueryClient();

  const [sourceType, setSourceType] = useState<PerfexSourceType>('sql_dump');
  const [tablePrefix, setTablePrefix] = useState('tbl');
  const [sqlContent, setSqlContent] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [uploadsZipFile, setUploadsZipFile] = useState<File | null>(null);
  const [uploadsZipName, setUploadsZipName] = useState<string | null>(null);

  // MySQL read-only fields
  const [mysqlHost, setMysqlHost] = useState('127.0.0.1');
  const [mysqlPort, setMysqlPort] = useState(3306);
  const [mysqlUser, setMysqlUser] = useState('perfex_ro');
  const [mysqlPassword, setMysqlPassword] = useState('');
  const [mysqlDatabase, setMysqlDatabase] = useState('perfex_crm');

  const [activeJob, setActiveJob] = useState<MigrationJobDto | null>(null);

  const jobsQuery = useQuery({
    queryKey: ['migrations', 'jobs'],
    queryFn: () => apiFetch<{ jobs: MigrationJobDto[] }>('/api/v1/migrations/jobs'),
    enabled: canRun,
  });

  const loadSampleMut = useMutation({
    mutationFn: () => apiFetch<{ fileName: string; sqlContent: string }>('/api/v1/migrations/perfex/sample'),
    onSuccess: res => {
      setSourceType('sql_dump');
      setFileName(res.fileName);
      setSqlContent(res.sqlContent);
      toast('Loaded 19-table sample PerfexCRM SQL export');
    },
  });

  function buildRequestBody(): BodyInit {
    if (sourceType === 'mysql') {
      return JSON.stringify({
        sourceType: 'mysql' as const,
        mysql: {
          host: mysqlHost,
          port: mysqlPort,
          user: mysqlUser,
          password: mysqlPassword,
          database: mysqlDatabase,
          tablePrefix,
        },
      });
    }
    // Use multipart/form-data when a binary uploads ZIP is attached to avoid browser Base64 memory bloat
    if (uploadsZipFile) {
      const form = new FormData();
      form.append('sqlFile', new Blob([sqlContent], { type: 'text/plain' }), fileName || 'perfex-export.sql');
      form.append('uploadsZip', uploadsZipFile, uploadsZipFile.name);
      if (tablePrefix) form.append('tablePrefix', tablePrefix);
      return form;
    }
    return JSON.stringify({
      sourceType: 'sql_dump' as const,
      sqlContent,
      tablePrefix,
      fileName,
    });
  }

  const dryRunMut = useMutation({
    mutationFn: () =>
      apiFetch<{ job: MigrationJobDto }>('/api/v1/migrations/perfex/dry-run', {
        method: 'POST',
        body: buildRequestBody(),
      }),
    onSuccess: res => {
      setActiveJob(res.job);
      void qc.invalidateQueries({ queryKey: ['migrations', 'jobs'] });
      toast(`Dry-run complete: ${res.job.sourceSummary.totalSourceRows} rows detected across ${res.job.tables.length} tables`);
    },
    onError: err => toast(err instanceof Error ? err.message : 'Dry-run failed'),
  });

  const runMut = useMutation({
    mutationFn: () =>
      apiFetch<{ job: MigrationJobDto }>('/api/v1/migrations/perfex/run', {
        method: 'POST',
        body: buildRequestBody(),
      }),
    onSuccess: res => {
      setActiveJob(res.job);
      void qc.invalidateQueries({ queryKey: queryKeys.migrations.jobs });
      void qc.invalidateQueries({ queryKey: queryKeys.workspace.bootstrap });
      void qc.invalidateQueries({ queryKey: queryKeys.crm.customers });
      void qc.invalidateQueries({ queryKey: queryKeys.billing.all });
      toast(
        res.job.reconciliation?.parityPassed
          ? 'PerfexCRM migration completed with 100% financial balance parity!'
          : 'PerfexCRM migration finished — inspect reconciliation details',
      );
    },
    onError: err => toast(err instanceof Error ? err.message : 'Migration failed'),
  });

  async function onSqlFileSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setSqlContent(await file.text());
  }

  function onZipFileSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadsZipName(file.name);
    setUploadsZipFile(file);
  }

  function handleDryRun(e: FormEvent) {
    e.preventDefault();
    dryRunMut.mutate();
  }

  if (!canRun) {
    return (
      <>
        <h1>PerfexCRM Migration</h1>
        <p className="lead">You need the `migrations:run` permission to import legacy PerfexCRM data.</p>
      </>
    );
  }

  const displayedJob = activeJob ?? jobsQuery.data?.jobs[0] ?? null;

  return (
    <>
      <div className="row" style={{ alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <h1>PerfexCRM Migration Wizard</h1>
          <p className="lead">Idempotent 19-table import with verbatim legacy invoice numbers, counter fast-forward, and automated Financial Reconciliation.</p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => loadSampleMut.mutate()} disabled={loadSampleMut.isPending}>
          <Sparkles size={13} /> Load Sample SQL
        </button>
      </div>

      <div className="tabs" style={{ marginBottom: 18 }}>
        <button type="button" className={`tab ${sourceType === 'sql_dump' ? 'on' : ''}`} onClick={() => setSourceType('sql_dump')}>
          <FileCode2 size={13} /> SQL Dump + Uploads ZIP
        </button>
        <button type="button" className={`tab ${sourceType === 'mysql' ? 'on' : ''}`} onClick={() => setSourceType('mysql')}>
          <Database size={13} /> Read-Only MySQL Connection
        </button>
      </div>

      <div className="stack">
        <section className="panel">
          <div className="panel-h">
            <h2>1. Configure Source</h2>
          </div>
          <form onSubmit={handleDryRun} className="panel-b col" style={{ gap: 14 }}>
            {sourceType === 'sql_dump' ? (
              <>
                <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
                  <div className="field" style={{ flex: 1, minWidth: 220 }}>
                    <label className="label">PerfexCRM .sql dump file</label>
                    <input type="file" accept=".sql,.txt" className="input" onChange={e => void onSqlFileSelected(e)} />
                    {fileName && (
                      <span className="faint" style={{ fontSize: 12 }}>
                        Loaded: {fileName} ({sqlContent.length.toLocaleString()} bytes)
                      </span>
                    )}
                  </div>
                  <div className="field" style={{ flex: 1, minWidth: 220 }}>
                    <label className="label">Optional uploads/ ZIP archive</label>
                    <input type="file" accept=".zip" className="input" onChange={e => void onZipFileSelected(e)} />
                    {uploadsZipName && (
                      <span className="faint" style={{ fontSize: 12 }}>
                        <Upload size={11} /> {uploadsZipName}
                      </span>
                    )}
                  </div>
                </div>
                <div className="field">
                  <label className="label">Or paste SQL dump content directly</label>
                  <textarea
                    className="input"
                    rows={5}
                    style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}
                    placeholder="INSERT INTO `tblclients` (...) VALUES (...);"
                    value={sqlContent}
                    onChange={e => setSqlContent(e.target.value)}
                  />
                </div>
              </>
            ) : (
              <div className="col" style={{ gap: 10 }}>
                <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                  <div className="field" style={{ flex: 2, minWidth: 200 }}>
                    <label className="label">MySQL Host</label>
                    <input className="input" value={mysqlHost} onChange={e => setMysqlHost(e.target.value)} required />
                  </div>
                  <div className="field" style={{ width: 110 }}>
                    <label className="label">Port</label>
                    <input type="number" className="input" value={mysqlPort} onChange={e => setMysqlPort(Number(e.target.value))} />
                  </div>
                  <div className="field" style={{ flex: 1, minWidth: 160 }}>
                    <label className="label">Database</label>
                    <input className="input" value={mysqlDatabase} onChange={e => setMysqlDatabase(e.target.value)} required />
                  </div>
                </div>
                <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                  <div className="field" style={{ flex: 1 }}>
                    <label className="label">Read-Only Username</label>
                    <input className="input" value={mysqlUser} onChange={e => setMysqlUser(e.target.value)} required />
                  </div>
                  <div className="field" style={{ flex: 1 }}>
                    <label className="label">Password</label>
                    <input type="password" className="input" value={mysqlPassword} onChange={e => setMysqlPassword(e.target.value)} />
                  </div>
                </div>
              </div>
            )}

            <div className="row" style={{ gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <div className="field" style={{ width: 160 }}>
                <label className="label">Table Prefix</label>
                <input className="input" value={tablePrefix} onChange={e => setTablePrefix(e.target.value)} placeholder="tbl" />
              </div>
              <button type="submit" className="btn btn-secondary" disabled={dryRunMut.isPending || (sourceType === 'sql_dump' && !sqlContent.trim())}>
                <Search size={14} /> {dryRunMut.isPending ? 'Analyzing...' : '2. Run Dry-Run Preview'}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => runMut.mutate()}
                disabled={runMut.isPending || (sourceType === 'sql_dump' && !sqlContent.trim())}
              >
                <Play size={14} /> {runMut.isPending ? 'Importing...' : '3. Execute Idempotent Import'}
              </button>
            </div>
          </form>
        </section>

        {displayedJob && (
          <section className="panel">
            <div className="panel-h">
              <h2>{displayedJob.dryRun ? 'Dry-Run Preview Report' : 'Migration & Financial Reconciliation Report'}</h2>
              <span className={`badge ${displayedJob.status === 'completed' ? 'green' : displayedJob.status === 'failed' ? 'red' : 'amber'}`}>
                {displayedJob.dryRun ? 'Dry Run' : displayedJob.status}
              </span>
            </div>
            <div className="panel-b col" style={{ gap: 16 }}>
              {displayedJob.errorMessage && (
                <div className="row" style={{ gap: 8, color: 'var(--red)' }}>
                  <AlertTriangle size={15} /> {displayedJob.errorMessage}
                </div>
              )}

              {displayedJob.reconciliation && (
                <div className="col" style={{ gap: 10 }}>
                  <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                    {displayedJob.reconciliation.parityPassed ? (
                      <span className="badge green">
                        <CheckCircle2 size={12} /> 100% Financial Balance Parity Verified (0 discrepancy)
                      </span>
                    ) : (
                      <span className="badge red">
                        <AlertTriangle size={12} /> Discrepancy detected: {displayedJob.reconciliation.totalDiscrepancyMinor} minor units
                      </span>
                    )}
                    {Object.keys(displayedJob.reconciliation.countersFastForwarded).length > 0 && (
                      <span className="faint" style={{ fontSize: 12 }}>
                        Counters fast-forwarded:{' '}
                        {Object.entries(displayedJob.reconciliation.countersFastForwarded)
                          .map(([k, v]) => `${k}→${v}`)
                          .join(', ')}
                      </span>
                    )}
                  </div>

                  <div style={{ overflowX: 'auto' }}>
                    <table className="perm-t">
                      <thead>
                        <tr>
                          <th style={{ paddingLeft: 10 }}>Currency</th>
                          <th>Source Invoiced</th>
                          <th>Imported Invoiced</th>
                          <th>Source Paid</th>
                          <th>Imported Paid</th>
                          <th>Source AR Balance</th>
                          <th>Imported AR Balance</th>
                          <th>Parity</th>
                        </tr>
                      </thead>
                      <tbody>
                        {displayedJob.reconciliation.byCurrency.map(row => (
                          <tr key={row.currency}>
                            <td style={{ paddingLeft: 10, fontWeight: 600 }}>{row.currency}</td>
                            <td>{formatMoney(row.sourceInvoicedMinor, row.currency)}</td>
                            <td>{formatMoney(row.importedInvoicedMinor, row.currency)}</td>
                            <td>{formatMoney(row.sourcePaidMinor, row.currency)}</td>
                            <td>{formatMoney(row.importedPaidMinor, row.currency)}</td>
                            <td>{formatMoney(row.sourceBalanceDueMinor, row.currency)}</td>
                            <td>{formatMoney(row.importedBalanceDueMinor, row.currency)}</td>
                            <td>
                              <span className={`badge ${row.parityPassed ? 'green' : 'red'}`}>{row.parityPassed ? '100% Match' : 'Mismatch'}</span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {displayedJob.tables.length > 0 && (
                <div style={{ overflowX: 'auto' }}>
                  <table className="perm-t">
                    <thead>
                      <tr>
                        <th style={{ paddingLeft: 10 }}>Perfex Table</th>
                        <th>Detected Rows</th>
                        <th>Imported</th>
                        <th>Skipped (Already Mapped)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {displayedJob.tables.map(t => (
                        <tr key={t.sourceTable}>
                          <td style={{ paddingLeft: 10 }}>
                            <code>{t.sourceTable}</code>
                          </td>
                          <td>{t.detectedRows}</td>
                          <td>{t.importedRows}</td>
                          <td>{t.skippedRows}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        )}

        <section className="panel" style={{ overflowX: 'auto' }}>
          <div className="panel-h">
            <h2>Migration History</h2>
          </div>
          {(jobsQuery.data?.jobs.length ?? 0) === 0 ? (
            <EmptyState
              icon={<Database size={20} />}
              title="No migrations run yet"
              text="Upload a PerfexCRM SQL dump or connect via read-only MySQL to preview and import."
            />
          ) : (
            <table className="perm-t">
              <thead>
                <tr>
                  <th style={{ paddingLeft: 14 }}>Mode</th>
                  <th>Source</th>
                  <th>Tables</th>
                  <th>Parity</th>
                  <th>Timestamp</th>
                </tr>
              </thead>
              <tbody>
                {jobsQuery.data?.jobs.map(j => (
                  <tr key={j.id} style={{ cursor: 'pointer' }} onClick={() => setActiveJob(j)}>
                    <td style={{ paddingLeft: 14 }}>{j.dryRun ? 'Dry Run' : 'Live Import'}</td>
                    <td>{j.sourceSummary.fileName || j.sourceType}</td>
                    <td>{j.tables.length}</td>
                    <td>
                      {j.reconciliation ? (
                        <span className={`badge ${j.reconciliation.parityPassed ? 'green' : 'red'}`}>
                          {j.reconciliation.parityPassed ? '100% Parity' : 'Check'}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="faint" style={{ fontSize: 12 }}>
                      {new Date(j.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </>
  );
}
