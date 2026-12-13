import { SecurityAuditPanel } from './SecurityAuditPanel.js';
import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Database, Download, Eye, HardDrive, RefreshCw, Save, Trash2 } from 'lucide-react';
import type { LogCleanupResultDto, LogOverviewDto, LogRetentionCategory, LogRetentionPolicyDto } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function LogRetentionSettingsSection() {
  const qc = useQueryClient();
  const overviewQuery = useQuery<{ overview: LogOverviewDto; privacy?: { contacts: number; registrations: number; held: number; due: number } }>({
    queryKey: ['logs', 'overview'],
    queryFn: () => apiFetch('/api/v1/logs/overview'),
  });

  const overview = overviewQuery.data?.overview;
  const [form, setForm] = useState<LogRetentionPolicyDto | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<LogCleanupResultDto | null>(null);

  useEffect(() => {
    if (overview?.policy) setForm(overview.policy);
  }, [overview?.policy]);

  const showNotice = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 5000);
  };

  const saveMut = useMutation({
    mutationFn: () => apiFetch('/api/v1/logs/policy', { method: 'PUT', body: JSON.stringify(form) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['logs', 'overview'] });
      showNotice('Log retention policy saved.');
    },
  });

  const pruneMut = useMutation({
    mutationFn: (dryRun: boolean) =>
      apiFetch<{ result: LogCleanupResultDto }>('/api/v1/logs/prune', {
        method: 'POST',
        body: JSON.stringify({ dryRun }),
      }),
    onSuccess: data => {
      setLastResult(data.result);
      qc.invalidateQueries({ queryKey: ['logs', 'overview'] });
      showNotice(
        data.result.dryRun
          ? `Dry run complete: ${data.result.totalDeleted.toLocaleString()} row(s) eligible for deletion and ${data.result.strippedNotificationPayloads.toLocaleString()} old notification payload(s) eligible for compaction.`
          : `Cleanup complete: removed ${data.result.totalDeleted.toLocaleString()} expired row(s) and compacted ${data.result.strippedNotificationPayloads.toLocaleString()} notification payload(s).`,
      );
    },
  });

  const handleExport = (category: LogRetentionCategory) => {
    window.open(`/api/v1/logs/export?category=${encodeURIComponent(category)}`, '_blank', 'noopener,noreferrer');
  };

  if (overviewQuery.isLoading || !form || !overview) {
    return <div style={{ color: 'var(--text-3)', fontSize: 13 }}>Loading log storage overview…</div>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>Logs, Retention &amp; Database Hygiene</h3>
          <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--text-3)' }}>
            Prevent unbounded database &amp; backup growth with automated daily retention pruning, row caps, attachment payload compaction, and pre-purge
            compressed archives.
          </p>
        </div>
        <button type="button" className="btn btn-sm" onClick={() => overviewQuery.refetch()}>
          <RefreshCw size={13} /> Refresh Stats
        </button>
      </div>

      {overviewQuery.data?.privacy && (
        <section className="panel col" style={{ gap: 8, padding: 16 }}>
          <strong>Personal data retention</strong>
          <span>
            {overviewQuery.data.privacy.contacts} contact profiles and {overviewQuery.data.privacy.registrations} linked registrations meet the age limits.{' '}
            {overviewQuery.data.privacy.due} contacts due for review and {overviewQuery.data.privacy.held} on hold.
          </span>
          <span>Log cleanup leaves these records intact. An owner must review each erasure.</span>
          <a className="link" href="/settings/privacy">
            Review privacy requests and periods
          </a>
        </section>
      )}
      <SecurityAuditPanel />

      {notice && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: 8,
            background: 'rgba(22, 163, 74, 0.12)',
            border: '1px solid rgba(22, 163, 74, 0.35)',
            color: 'var(--green)',
            fontSize: 12.5,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <CheckCircle2 size={14} /> {notice}
        </div>
      )}

      {/* Top KPI Summary */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
        <div className="card" style={{ padding: 14 }}>
          <div style={{ fontSize: 11.5, color: 'var(--text-3)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <Database size={13} /> Total Log Rows
          </div>
          <div style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>{overview.totalRows.toLocaleString()}</div>
        </div>
        <div className="card" style={{ padding: 14 }}>
          <div style={{ fontSize: 11.5, color: 'var(--text-3)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <HardDrive size={13} /> Estimated Log Footprint
          </div>
          <div style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>{formatBytes(overview.totalEstimatedSizeBytes)}</div>
        </div>
        <div className="card" style={{ padding: 14 }}>
          <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>Eligible for Cleanup Now</div>
          <div style={{ fontSize: 22, fontWeight: 700, marginTop: 4, color: overview.totalEligibleForPrune > 0 ? 'var(--amber)' : 'var(--green)' }}>
            {overview.totalEligibleForPrune.toLocaleString()}
          </div>
        </div>
        <div className="card" style={{ padding: 14 }}>
          <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>Last Scheduled / Manual Prune</div>
          <div style={{ fontSize: 13.5, fontWeight: 600, marginTop: 8 }}>{form.lastRunAt ? new Date(form.lastRunAt).toLocaleString() : 'Never run'}</div>
          {form.lastRunAt && <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{form.lastRunDeletedTotal.toLocaleString()} rows pruned</div>}
        </div>
      </div>

      {/* Category Table with Export */}
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', fontWeight: 600, fontSize: 13.5 }}>
          Log Storage Breakdown &amp; Archival Export
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table className="tbl">
            <thead>
              <tr>
                <th>Log Category</th>
                <th>Rows</th>
                <th>Eligible to Prune</th>
                <th>Est. Size</th>
                <th>Oldest Record</th>
                <th>Policy</th>
                <th style={{ textAlign: 'right' }}>Archive</th>
              </tr>
            </thead>
            <tbody>
              {overview.categories.map(cat => (
                <tr key={cat.category}>
                  <td>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{cat.label}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>{cat.description}</div>
                  </td>
                  <td className="mono">{cat.rowCount.toLocaleString()}</td>
                  <td className="mono" style={{ color: cat.eligibleForPruneCount > 0 ? 'var(--amber)' : 'var(--text-3)' }}>
                    {cat.eligibleForPruneCount.toLocaleString()}
                  </td>
                  <td className="mono">{formatBytes(cat.estimatedSizeBytes)}</td>
                  <td style={{ fontSize: 12, color: 'var(--text-2)' }}>{cat.oldestAt ? new Date(cat.oldestAt).toLocaleDateString() : '—'}</td>
                  <td style={{ fontSize: 12, color: 'var(--text-2)' }}>
                    {cat.retentionDays ? `${cat.retentionDays}d` : 'Past expiry'}
                    {cat.maxRows ? ` · max ${cat.maxRows.toLocaleString()}` : ''}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    {cat.category !== 'expired_tokens' && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        title="Download compressed .json.gz archive before pruning"
                        onClick={() => handleExport(cat.category)}
                      >
                        <Download size={12} /> .json.gz
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Retention Policy Editor */}
      <div className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: 14 }}>Automated Retention &amp; Compaction Policy</div>
            <div style={{ fontSize: 12, color: 'var(--text-3)' }}>The background worker runs automated retention daily at 03:15 UTC when enabled.</div>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
            <input type="checkbox" checked={form.autoPruneEnabled} onChange={e => setForm(f => (f ? { ...f, autoPruneEnabled: e.target.checked } : f))} />
            <span>Enable Automated Daily Cleanup</span>
          </label>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
          <label className="field">
            <span>Activity &amp; Audit Logs Retention (days)</span>
            <input
              className="input"
              type="number"
              min={7}
              max={3650}
              value={form.activityLogsRetentionDays}
              onChange={e => setForm(f => (f ? { ...f, activityLogsRetentionDays: Number(e.target.value) || 180 } : f))}
            />
          </label>
          <label className="field">
            <span>Activity Logs Hard Row Cap</span>
            <input
              className="input"
              type="number"
              min={500}
              max={2000000}
              value={form.activityLogsMaxRows}
              onChange={e => setForm(f => (f ? { ...f, activityLogsMaxRows: Number(e.target.value) || 100000 } : f))}
            />
          </label>
          <label className="field">
            <span>Notification Delivery Logs (days)</span>
            <input
              className="input"
              type="number"
              min={7}
              max={3650}
              value={form.notificationLogsRetentionDays}
              onChange={e => setForm(f => (f ? { ...f, notificationLogsRetentionDays: Number(e.target.value) || 90 } : f))}
            />
          </label>
          <label className="field">
            <span>Compact Email/PDF Payloads After (days)</span>
            <input
              className="input"
              type="number"
              min={1}
              max={365}
              value={form.stripNotificationPayloadsAfterDays}
              onChange={e => setForm(f => (f ? { ...f, stripNotificationPayloadsAfterDays: Number(e.target.value) || 14 } : f))}
            />
          </label>
          <label className="field">
            <span>Webhook Delivery Logs (days)</span>
            <input
              className="input"
              type="number"
              min={7}
              max={3650}
              value={form.webhookDeliveriesRetentionDays}
              onChange={e => setForm(f => (f ? { ...f, webhookDeliveriesRetentionDays: Number(e.target.value) || 60 } : f))}
            />
          </label>
          <label className="field">
            <span>Automation Run Logs (days)</span>
            <input
              className="input"
              type="number"
              min={7}
              max={3650}
              value={form.automationRunsRetentionDays}
              onChange={e => setForm(f => (f ? { ...f, automationRunsRetentionDays: Number(e.target.value) || 90 } : f))}
            />
          </label>
          <label className="field">
            <span>Billing Reminders History (days)</span>
            <input
              className="input"
              type="number"
              min={30}
              max={3650}
              value={form.billingRemindersRetentionDays}
              onChange={e => setForm(f => (f ? { ...f, billingRemindersRetentionDays: Number(e.target.value) || 365 } : f))}
            />
          </label>
          <label className="field">
            <span>Read In-App Notifications (days)</span>
            <input
              className="input"
              type="number"
              min={7}
              max={730}
              value={form.readInAppNotificationsRetentionDays}
              onChange={e => setForm(f => (f ? { ...f, readInAppNotificationsRetentionDays: Number(e.target.value) || 60 } : f))}
            />
          </label>
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={form.pruneExpiredSessionsAndTokens}
            onChange={e => setForm(f => (f ? { ...f, pruneExpiredSessionsAndTokens: e.target.checked } : f))}
          />
          <span>Automatically purge expired sessions, magic links, password reset tokens, and idempotency keys</span>
        </label>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', paddingTop: 6 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-sm" disabled={pruneMut.isPending} onClick={() => pruneMut.mutate(true)}>
              <Eye size={13} /> Preview Dry Run
            </button>
            <button
              type="button"
              className="btn btn-sm"
              style={{ color: 'var(--red)', borderColor: 'rgba(220, 38, 38, 0.35)' }}
              disabled={pruneMut.isPending}
              onClick={() => {
                if (window.confirm('Run log retention cleanup now? Export any required .json.gz archives first.')) {
                  pruneMut.mutate(false);
                }
              }}
            >
              <Trash2 size={13} /> Run Cleanup Now
            </button>
          </div>
          <button type="button" className="btn btn-primary btn-sm" disabled={saveMut.isPending} onClick={() => saveMut.mutate()}>
            <Save size={13} /> {saveMut.isPending ? 'Saving…' : 'Save Policy'}
          </button>
        </div>

        {lastResult && (
          <div style={{ padding: 12, borderRadius: 8, background: 'var(--surface-2)', fontSize: 12 }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>
              {lastResult.dryRun ? 'Dry-Run Simulation Breakdown' : 'Cleanup Summary'} ({new Date(lastResult.executedAt).toLocaleTimeString()})
            </div>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', color: 'var(--text-2)' }}>
              {Object.entries(lastResult.deletedByCategory).map(([k, v]) => (
                <span key={k}>
                  <code>{k}</code>: <strong>{v}</strong>
                </span>
              ))}
              <span>
                Compacted payloads: <strong>{lastResult.strippedNotificationPayloads}</strong>
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
