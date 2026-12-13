import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Clock, DatabaseBackup, Download, HardDrive, Lock, Play, RefreshCw, ShieldCheck, Trash2, Upload } from 'lucide-react';
import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  BACKUP_FREQUENCIES,
  type BackupDestination,
  type BackupFrequency,
  type BackupRestoreResultDto,
  type BackupRunDto,
  type BackupSettingsDto,
  type BackupValidationResultDto,
} from '@crm-studio/shared';
import { EmptyState, useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { BackupS3Dialog } from './BackupS3Dialog.js';
import { BackupDestinationField } from './BackupDestination.js';
import { useAuth } from '../auth/AuthContext.js';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function BackupRestoreSection() {
  const { can, session } = useAuth();
  const canManage = can('backups:manage');
  const { toast } = useToast();
  const qc = useQueryClient();

  const [tab, setTab] = useState<'backups' | 'schedule' | 'restore'>('backups');

  // Manual backup options
  const [manualIncludeFiles, setManualIncludeFiles] = useState(true);
  const [manualIncludeSecrets, setManualIncludeSecrets] = useState(true);
  const [manualPassphrase, setManualPassphrase] = useState('');

  // Scheduler & retention state
  const [destination, setDestination] = useState<BackupDestination>('default');
  const owner = session?.user.role.key === 'owner';
  const [configure, setConfigure] = useState(false);
  const [connectionVersion, setConnectionVersion] = useState(0);
  const [enabled, setEnabled] = useState(false);
  const [frequency, setFrequency] = useState<BackupFrequency>('daily');
  const [hourUtc, setHourUtc] = useState(2);
  const [dayOfWeek, setDayOfWeek] = useState(0);
  const [dayOfMonth, setDayOfMonth] = useState(1);
  const [includeFiles, setIncludeFiles] = useState(true);
  const [includeSecrets, setIncludeSecrets] = useState(true);
  const [retentionCount, setRetentionCount] = useState(14);
  const [retentionDays, setRetentionDays] = useState(30);
  const [scheduleEdited, setScheduleEdited] = useState(false);
  const [schedPassphrase, setSchedPassphrase] = useState('');

  // Restore state
  const [restoreRun, setRestoreRun] = useState('');
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [validation, setValidation] = useState<BackupValidationResultDto | null>(null);
  const [restoreResult, setRestoreResult] = useState<BackupRestoreResultDto | null>(null);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);

  const backupsQuery = useQuery<{ settings: BackupSettingsDto; runs: BackupRunDto[] }>({
    queryKey: ['platform', 'backups', session?.workspace.id, session?.user.id],
    queryFn: () => apiFetch('/api/v1/backups'),
    enabled: canManage,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    const s = backupsQuery.data?.settings;
    if (!s || scheduleEdited) return;
    setDestination(s.destination ?? 'default');
    setEnabled(s.enabled);
    setFrequency(s.frequency);
    setHourUtc(s.hourUtc);
    setDayOfWeek(s.dayOfWeek);
    setDayOfMonth(s.dayOfMonth);
    setIncludeFiles(s.includeFiles);
    setIncludeSecrets(s.includeSecrets);
    setRetentionCount(s.retentionCount);
    setRetentionDays(s.retentionDays);
  }, [backupsQuery.data?.settings, scheduleEdited]);

  const runBackupMut = useMutation({
    mutationFn: (retryLastRunAt?: string) =>
      apiFetch<{ run: BackupRunDto }>('/api/v1/backups/run', {
        method: 'POST',
        body: JSON.stringify({
          retryLastRunAt,
          includeFiles: manualIncludeFiles,
          includeSecrets: manualIncludeSecrets,
          ...(manualPassphrase.trim() ? { migrationPassphrase: manualPassphrase.trim() } : {}),
        }),
      }),
    onSuccess: res => {
      void qc.invalidateQueries({ queryKey: ['platform', 'backups'] });
      toast(`Backup created (${formatBytes(res.run.sizeBytes)})`);
    },
    onError: err => {
      void qc.invalidateQueries({ queryKey: ['platform', 'backups'] });
      toast(err.message);
    },
  });

  const saveSettingsMut = useMutation({
    mutationFn: () =>
      apiFetch<{ settings: BackupSettingsDto }>('/api/v1/backups/settings', {
        method: 'PUT',
        body: JSON.stringify({
          destination,
          enabled,
          frequency,
          hourUtc,
          dayOfWeek,
          dayOfMonth,
          includeFiles,
          includeSecrets,
          retentionCount,
          retentionDays,
          ...(schedPassphrase.trim() ? { migrationPassphrase: schedPassphrase.trim() } : {}),
        }),
      }),
    onSuccess: async () => {
      setSchedPassphrase('');
      await qc.invalidateQueries({ queryKey: ['platform', 'backups'] });
      setScheduleEdited(false);
      toast('Backup scheduler & retention settings saved');
    },
    onError: err => toast(err instanceof Error ? err.message : 'Unable to save backup settings'),
  });

  const deleteRunMut = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/backups/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['platform', 'backups'] });
      toast('Backup record deleted');
    },
    onError: error => {
      toast(error.message);
      void backupsQuery.refetch();
    },
  });

  const retentionMut = useMutation({
    onError: () => toast('Retention failed. Check storage access and try again.'),
    mutationFn: () => apiFetch<{ deletedCount: number }>('/api/v1/backups/retention/run', { method: 'POST' }),
    onSuccess: res => {
      void qc.invalidateQueries({ queryKey: ['platform', 'backups'] });
      toast(res.deletedCount > 0 ? `Pruned ${res.deletedCount} expired backup(s)` : 'No archives removed. Check for pending deletions.');
    },
  });

  async function archiveRequest<T>(endpoint: 'validate' | 'restore') {
    const migrationPassphrase = restorePassphrase.trim() || undefined;
    if (restoreRun)
      return apiFetch<T>(`/api/v1/backups/${endpoint}?runId=${encodeURIComponent(restoreRun)}`, {
        method: 'POST',
        body: JSON.stringify({ migrationPassphrase }),
      });
    if (!restoreFile) throw new Error('Select a backup archive first');
    const body = new FormData();
    body.append('file', restoreFile);
    if (migrationPassphrase) body.append('migrationPassphrase', migrationPassphrase);
    return apiFetch<T>(`/api/v1/backups/${endpoint}`, { method: 'POST', body });
  }

  const validateMut = useMutation({
    mutationFn: () => archiveRequest<BackupValidationResultDto>('validate'),
    onSuccess: res => {
      setValidation(res);
      setRestoreResult(null);
      toast(res.valid ? 'Archive validated and ready for restore' : 'Validation completed with warnings');
    },
    onError: err => toast(err instanceof Error ? err.message : 'Archive validation failed'),
  });

  const restoreMut = useMutation({
    mutationFn: () => archiveRequest<BackupRestoreResultDto>('restore'),
    onSuccess: res => {
      setRestoreResult(res);
      setConfirmOverwrite(false);
      toast(`Workspace restored (${res.totalRowsRestored} rows, ${res.filesRestored} files)`);
    },
    onError: err => toast(err instanceof Error ? err.message : 'Restore failed'),
  });

  function onFileSelected(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0] ?? null;
    setRestoreRun('');
    setRestoreFile(f);
    setValidation(null);
    setRestoreResult(null);
    setConfirmOverwrite(false);
  }

  function handleSaveSchedule(e: FormEvent) {
    e.preventDefault();
    saveSettingsMut.mutate();
  }

  if (!canManage) {
    return (
      <>
        <h1>Backup &amp; Restore</h1>
        <p className="lead">You need the `backups:manage` permission to manage full system backups.</p>
      </>
    );
  }

  const settings = backupsQuery.data?.settings;
  if (!settings && backupsQuery.isPending) return <p role="status">Loading backup settings and archives…</p>;
  const loadError = (
    <div role="alert" className="panel" style={{ padding: 16 }}>
      Could not refresh backup settings. {settings && 'Showing the last saved settings. '}
      <button type="button" className="btn btn-secondary btn-sm" disabled={backupsQuery.isFetching} onClick={() => void backupsQuery.refetch()}>
        Retry loading
      </button>
    </div>
  );
  if (!settings) return loadError;
  const runs = backupsQuery.data?.runs ?? [];
  const retained = runs.filter(run => run.status === 'completed');
  const pending = runs.filter(run => run.status === 'deleting');
  const retryAt = settings.lastStatus === 'failed' ? settings.lastRunAt : null;
  const previousFailure = settings.previousFailure;
  const unavailable = settings.destination === 's3' && !settings.s3Available;

  return (
    <div className="col" style={{ gap: 16 }}>
      <div>
        <h1>Backup &amp; Restore</h1>
        <p className="lead">
          Create portable, migration-ready workspace archives (database + uploaded files + passphrase-wrapped secrets), automate schedules, and enforce
          retention policies.
        </p>
      </div>

      {backupsQuery.isError && loadError}
      <div className="row" style={{ gap: 16, flexWrap: 'wrap', fontSize: 13 }}>
        <span>
          <strong>Last verified backup</strong> {settings.lastVerifiedAt ? new Date(settings.lastVerifiedAt).toLocaleString() : 'No verification recorded'}
        </span>
        <span>
          <strong>Retained</strong> {retained.length} · {formatBytes(retained.reduce((sum, run) => sum + run.sizeBytes, 0))}
        </span>
        {settings.nextRunAt && (
          <span>
            <strong>Next scheduled</strong> {new Date(settings.nextRunAt).toLocaleString()}
          </span>
        )}
      </div>
      {retryAt && (
        <div className="panel" role="alert" style={{ padding: 14, borderLeft: '3px solid var(--amber)' }}>
          <strong>Backup failed · {new Date(retryAt).toLocaleString()}</strong>
          <div style={{ marginTop: 5 }}>{settings.lastError || 'Check the destination and required uploads before retrying.'}</div>
        </div>
      )}
      {previousFailure && !runs.some(run => run.status === 'failed' && run.completedAt === previousFailure.at) && (
        <details className="muted">
          <summary style={{ cursor: 'pointer' }}>Previous failure · {new Date(previousFailure.at).toLocaleString()}</summary>
          {previousFailure.message}
        </details>
      )}
      {unavailable && tab !== 'schedule' && (
        <div role="alert">
          The saved S3 destination is unavailable.{' '}
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTab('schedule')}>
            Review destination
          </button>
        </div>
      )}
      <div className="tabs" style={{ flexWrap: 'wrap' }}>
        <button type="button" className={`tab ${tab === 'backups' ? 'on' : ''}`} onClick={() => setTab('backups')}>
          <DatabaseBackup size={14} /> Backups ({retained.length})
        </button>
        <button type="button" className={`tab ${tab === 'schedule' ? 'on' : ''}`} onClick={() => setTab('schedule')}>
          <Clock size={14} /> Scheduler &amp; Retention
        </button>
        <button type="button" className={`tab ${tab === 'restore' ? 'on' : ''}`} onClick={() => setTab('restore')}>
          <Upload size={14} /> Restore / Migrate
        </button>
      </div>

      {tab === 'backups' && (
        <div className="col" style={{ gap: 16 }}>
          <section className="panel" style={{ padding: 16 }}>
            <div className="row" style={{ gap: 8, marginBottom: 10 }}>
              <HardDrive size={15} />
              <strong>Create a backup</strong>
            </div>
            <p className="muted" style={{ margin: '0 0 12px', fontSize: 12.5 }}>
              Exports every CRM, Billing, Payment, Project, Proposal, Contract, Helpdesk, and Settings table as a checksummed gzipped archive suitable for
              restoring onto this or a brand-new installation.
            </p>
            <div className="row" style={{ gap: 16, flexWrap: 'wrap', marginBottom: 12 }}>
              <label className="row" style={{ gap: 6, fontSize: 13 }}>
                <input type="checkbox" checked={manualIncludeFiles} onChange={e => setManualIncludeFiles(e.target.checked)} />
                Include uploaded files &amp; payment proofs
              </label>
              <label className="row" style={{ gap: 6, fontSize: 13 }}>
                <input type="checkbox" checked={manualIncludeSecrets} onChange={e => setManualIncludeSecrets(e.target.checked)} />
                Include encrypted provider &amp; vault secrets
              </label>
            </div>
            {manualIncludeSecrets && (
              <div className="field" style={{ maxWidth: 460, marginBottom: 12 }}>
                <label className="label">
                  <span className="row" style={{ gap: 5 }}>
                    <Lock size={12} /> Migration Passphrase (recommended for new installations)
                  </span>
                </label>
                <input
                  type="password"
                  className="input"
                  placeholder="Optional passphrase to re-encrypt secrets portably across installations"
                  value={manualPassphrase}
                  onChange={e => setManualPassphrase(e.target.value)}
                />
                <span className="hint">
                  When set, secrets are re-wrapped with AES-256-GCM using this passphrase so you can migrate to a fresh server with a different ENCRYPTION_KEY.
                </span>
              </div>
            )}
            {retryAt && (
              <p className="muted">
                Retry creates a new snapshot with the options above and the saved destination. Re-enter any one-time migration passphrase.
              </p>
            )}
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={runBackupMut.isPending || backupsQuery.isError || unavailable}
                onClick={() => runBackupMut.mutate(retryAt ?? undefined)}
              >
                <Play size={13} /> {runBackupMut.isPending ? 'Creating backup archive…' : retryAt ? 'Retry backup' : 'Create Full Backup'}
              </button>
              <button type="button" className="btn btn-secondary btn-sm" disabled={retentionMut.isPending} onClick={() => retentionMut.mutate()}>
                <RefreshCw size={13} /> {pending.length ? 'Retry retention' : 'Apply Retention Policy'}
              </button>
            </div>
          </section>

          {pending.length > 0 && (
            <div role="status">{pending.length} pending deletion(s). Verify storage access and a readable replacement archive before retrying retention.</div>
          )}
          <section className="panel" style={{ overflowX: 'auto' }}>
            <div className="panel-h">
              <h2>Backup history</h2>
            </div>
            {runs.length === 0 ? (
              <EmptyState
                icon={<DatabaseBackup size={20} />}
                title="No retained archives"
                text={
                  retryAt
                    ? 'The last attempt did not leave an archive in this catalog.'
                    : 'Create a manual snapshot above or enable the automated backup scheduler.'
                }
              />
            ) : (
              <table className="perm-t" style={{ minWidth: 680 }}>
                <thead>
                  <tr>
                    <th style={{ paddingLeft: 14, textAlign: 'left' }}>Archive</th>
                    <th>Trigger</th>
                    <th>Size</th>
                    <th>Contents</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map(r => {
                    const totalRows = Object.values(r.tableCounts).reduce((a, b) => a + b, 0);
                    return (
                      <tr key={r.id}>
                        <td style={{ paddingLeft: 14, textAlign: 'left' }}>
                          <div className="col">
                            <strong style={{ fontSize: 12.5 }}>{r.fileName}</strong>
                            <span className="faint" style={{ fontSize: 11 }}>
                              {new Date(r.createdAt).toLocaleString()}
                              {r.checksumSha256 ? ` · SHA-256 ${r.checksumSha256.slice(0, 12)}…` : ''}
                            </span>
                          </div>
                        </td>
                        <td>
                          <span className="badge">{r.trigger}</span>
                        </td>
                        <td>{formatBytes(r.sizeBytes)}</td>
                        <td className="faint" style={{ fontSize: 12 }}>
                          {totalRows.toLocaleString()} rows · {r.filesCount} files
                          {r.portableEncrypted && (
                            <span className="badge green" style={{ marginLeft: 6 }}>
                              Portable
                            </span>
                          )}
                        </td>
                        <td>
                          <span className={`badge ${r.status === 'completed' ? 'green' : r.status === 'failed' ? 'red' : 'amber'}`}>{r.status}</span>
                          {r.errorMessage && <div style={{ fontSize: 12, maxWidth: 220, whiteSpace: 'normal' }}>{r.errorMessage}</div>}
                        </td>
                        <td>
                          <div className="row" style={{ gap: 6, justifyContent: 'center' }}>
                            {r.status === 'completed' && (
                              <a href={`/api/v1/backups/${r.id}/download`} className="btn btn-secondary btn-sm">
                                <Download size={12} /> Download
                              </a>
                            )}
                            <button
                              type="button"
                              aria-label={`Delete ${r.fileName}`}
                              disabled={deleteRunMut.isPending || r.status === 'deleting'}
                              className="btn btn-secondary btn-sm"
                              onClick={() => deleteRunMut.mutate(r.id)}
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </section>
        </div>
      )}

      {owner && configure && (
        <BackupS3Dialog
          close={() => setConfigure(false)}
          saved={() => {
            setConfigure(false);
            setConnectionVersion(v => v + 1);
            setDestination('s3');
            void backupsQuery.refetch();
            toast('S3 activated for manual and scheduled backups');
          }}
        />
      )}
      {tab === 'schedule' && (
        <form onChange={() => setScheduleEdited(true)} onSubmit={handleSaveSchedule} className="panel" style={{ padding: 18 }}>
          <div className="col" style={{ gap: 14, maxWidth: 620 }}>
            <label className="row" style={{ gap: 10, fontSize: 14, fontWeight: 600 }}>
              <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />
              Enable Automated Backup Scheduler
            </label>

            <BackupDestinationField
              key={String(settings.s3Available) + connectionVersion}
              configure={owner ? () => setConfigure(true) : undefined}
              settings={settings}
              value={destination}
              onChange={setDestination}
            />
            <div className="grid2" style={{ gap: 12 }}>
              <div className="field">
                <label className="label">Backup Frequency</label>
                <select className="input" value={frequency} onChange={e => setFrequency(e.target.value as BackupFrequency)}>
                  {BACKUP_FREQUENCIES.map(f => (
                    <option key={f} value={f}>
                      {f === 'hourly' ? 'Every hour' : f === 'daily' ? 'Daily' : f === 'weekly' ? 'Weekly' : 'Monthly'}
                    </option>
                  ))}
                </select>
              </div>
              {frequency !== 'hourly' && (
                <div className="field">
                  <label className="label">Run Hour (UTC 0–23)</label>
                  <input type="number" min={0} max={23} className="input" value={hourUtc} onChange={e => setHourUtc(Number(e.target.value) || 0)} />
                </div>
              )}
              {frequency === 'weekly' && (
                <div className="field">
                  <label className="label">Day of Week</label>
                  <select className="input" value={dayOfWeek} onChange={e => setDayOfWeek(Number(e.target.value))}>
                    {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, idx) => (
                      <option key={d} value={idx}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {frequency === 'monthly' && (
                <div className="field">
                  <label className="label">Day of Month (1–28)</label>
                  <input type="number" min={1} max={28} className="input" value={dayOfMonth} onChange={e => setDayOfMonth(Number(e.target.value) || 1)} />
                </div>
              )}
            </div>

            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
              <strong style={{ display: 'block', marginBottom: 8, fontSize: 13.5 }}>Retention Policy</strong>
              <div className="grid2" style={{ gap: 12 }}>
                <div className="field">
                  <label className="label">Keep last N backups</label>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    className="input"
                    value={retentionCount}
                    onChange={e => setRetentionCount(Math.max(1, Number(e.target.value) || 1))}
                  />
                  <span className="hint">Older snapshots beyond this count are automatically pruned.</span>
                </div>
                <div className="field">
                  <label className="label">Delete backups older than (days)</label>
                  <input
                    type="number"
                    min={1}
                    max={3650}
                    className="input"
                    value={retentionDays}
                    onChange={e => setRetentionDays(Math.max(1, Number(e.target.value) || 1))}
                  />
                  <span className="hint">The newest snapshot is always preserved for safety.</span>
                </div>
              </div>
            </div>

            <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
              <label className="row" style={{ gap: 6, fontSize: 13 }}>
                <input type="checkbox" checked={includeFiles} onChange={e => setIncludeFiles(e.target.checked)} />
                Include uploaded files
              </label>
              <label className="row" style={{ gap: 6, fontSize: 13 }}>
                <input type="checkbox" checked={includeSecrets} onChange={e => setIncludeSecrets(e.target.checked)} />
                Include encrypted secrets
              </label>
            </div>

            <div className="field">
              <label className="label">
                Default Scheduled Migration Passphrase {settings?.hasMigrationPassphrase ? '(Configured — leave blank to keep)' : '(Optional)'}
              </label>
              <input
                type="password"
                className="input"
                placeholder="Set passphrase for automated portable backups"
                value={schedPassphrase}
                onChange={e => setSchedPassphrase(e.target.value)}
              />
            </div>

            {settings?.lastRunAt && (
              <div className="faint" style={{ fontSize: 12 }}>
                Last backup: {new Date(settings.lastRunAt).toLocaleString()} ({settings.lastStatus ?? 'unknown'})
                {settings.nextRunAt ? ` · Next scheduled: ${new Date(settings.nextRunAt).toLocaleString()}` : ''}
              </div>
            )}

            <div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={
                  saveSettingsMut.isPending ||
                  backupsQuery.isError ||
                  (destination === 's3' && !settings.s3Available && (enabled || settings.destination !== 's3'))
                }
              >
                Save Scheduler &amp; Retention Settings
              </button>
            </div>
          </div>
        </form>
      )}

      {tab === 'restore' && (
        <div className="col" style={{ gap: 14 }}>
          <section className="panel" style={{ padding: 18 }}>
            <div className="row" style={{ gap: 8, marginBottom: 8 }}>
              <ShieldCheck size={16} />
              <strong>Restore / Migrate from Backup Archive</strong>
            </div>
            <p className="muted" style={{ margin: '0 0 14px', fontSize: 13 }}>
              Upload a <code>.crmbackup.json.gz</code> or <code>.json</code> archive created by CRM Studio. Validate its integrity and row counts first before
              applying. On a fresh installation, you can also restore directly from the initial Setup screen.
            </p>
            <div className="col" style={{ gap: 12, maxWidth: 520 }}>
              <div className="field">
                <label className="label">Existing backup</label>
                <select
                  className="input"
                  aria-label="Existing backup"
                  value={restoreRun}
                  onChange={event => {
                    setRestoreRun(event.target.value);
                    setRestoreFile(null);
                    setValidation(null);
                    setRestoreResult(null);
                    setConfirmOverwrite(false);
                  }}
                >
                  <option value="">Upload an archive instead</option>
                  {runs
                    .filter(run => run.status === 'completed')
                    .map(run => (
                      <option value={run.id} key={run.id}>
                        {run.fileName}
                      </option>
                    ))}
                </select>
              </div>
              <div className="field" hidden={Boolean(restoreRun)}>
                <label className="label">Backup Archive File</label>
                <input type="file" accept=".gz,.json,.crmbackup" className="input" onChange={onFileSelected} />
              </div>
              <div className="field">
                <label className="label">Migration Passphrase (if archive secrets were passphrase-encrypted)</label>
                <input
                  type="password"
                  className="input"
                  placeholder="Enter passphrase used during backup"
                  value={restorePassphrase}
                  onChange={e => {
                    setRestorePassphrase(e.target.value);
                    setValidation(null);
                    setConfirmOverwrite(false);
                  }}
                />
              </div>
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={(!restoreFile && !restoreRun) || validateMut.isPending}
                  onClick={() => validateMut.mutate()}
                >
                  {validateMut.isPending ? 'Validating…' : '1. Validate & Preview Archive'}
                </button>
              </div>
            </div>

            {validation && (
              <div
                className="panel"
                style={{
                  marginTop: 16,
                  padding: 14,
                  background: 'var(--surface-2)',
                  borderColor: validation.valid ? 'var(--green)' : 'var(--amber)',
                }}
              >
                <div className="row" style={{ gap: 8, marginBottom: 8 }}>
                  {validation.valid ? (
                    <CheckCircle2 size={16} style={{ color: 'var(--green)' }} />
                  ) : (
                    <AlertTriangle size={16} style={{ color: 'var(--amber)' }} />
                  )}
                  <strong>
                    Source Workspace: {validation.manifest.sourceWorkspaceName} ({validation.manifest.format})
                  </strong>
                  <span className="sp" />
                  <span className={`badge ${validation.checksumMatched ? 'green' : 'red'}`}>
                    {validation.checksumMatched ? 'Checksum Verified' : 'Checksum Mismatch'}
                  </span>
                </div>
                <div className="faint" style={{ fontSize: 12, marginBottom: 8 }}>
                  Created {new Date(validation.manifest.createdAt).toLocaleString()} · {validation.manifest.totalRows.toLocaleString()} database rows ·{' '}
                  {validation.manifest.filesCount} uploaded file(s) · Secrets: {validation.manifest.secretsMode}
                </div>
                {validation.warnings.map((w, i) => (
                  <div key={i} style={{ fontSize: 12.5, color: 'var(--amber)', marginTop: 4 }}>
                    • {w}
                  </div>
                ))}

                {validation.valid && (
                  <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border)' }} className="col">
                    <label className="row" style={{ gap: 8, fontSize: 12.5, marginBottom: 10 }}>
                      <input type="checkbox" checked={confirmOverwrite} onChange={e => setConfirmOverwrite(e.target.checked)} />
                      <span>I understand restoring this archive will replace the current workspace data with the backup contents.</span>
                    </label>
                    <div>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={!confirmOverwrite || restoreMut.isPending}
                        onClick={() => restoreMut.mutate()}
                      >
                        <Upload size={14} /> {restoreMut.isPending ? 'Restoring workspace…' : '2. Restore Full Backup'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {restoreResult && (
              <div className="panel" style={{ marginTop: 14, padding: 14, borderColor: 'var(--green)', background: 'rgba(61,142,95,0.08)' }}>
                <strong style={{ color: 'var(--green)' }}>Restore Complete — {restoreResult.workspaceName}</strong>
                <div style={{ fontSize: 12.5, marginTop: 4 }}>
                  Restored {restoreResult.totalRowsRestored.toLocaleString()} rows, {restoreResult.filesRestored} file(s), and re-encrypted{' '}
                  {restoreResult.secretsReencrypted} secret(s). Reload the page to view restored workspace data.
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
