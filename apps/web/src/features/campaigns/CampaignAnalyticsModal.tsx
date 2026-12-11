import { useQuery } from '@tanstack/react-query';
import { Download, ExternalLink, MousePointerClick, MailOpen, Send, UserX, X } from 'lucide-react';
import { useState } from 'react';
import type { CampaignRecipientDto, EmailCampaignDto } from '@crm-studio/shared';
import { formatRelativeTime } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { buildCsv } from '../../lib/csv.js';

interface CampaignDetailResponse {
  campaign: EmailCampaignDto;
  recipients: CampaignRecipientDto[];
  topLinks: Array<{ url: string; clicks: number }>;
}

export function CampaignAnalyticsModal({ campaignId, onClose }: { campaignId: string; onClose: () => void }) {
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');

  const detailQuery = useQuery({
    queryKey: ['campaigns', 'detail', campaignId],
    queryFn: () => apiFetch<CampaignDetailResponse>(`/api/v1/campaigns/${campaignId}`),
    refetchInterval: q => {
      const status = q.state.data?.campaign.status;
      return status === 'sending' ? 3000 : status === 'scheduled' ? 8000 : false;
    },
  });

  const detail = detailQuery.data;
  const c = detail?.campaign;
  const recipients = (detail?.recipients ?? []).filter(r => {
    if (statusFilter && r.status !== statusFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      if (!`${r.email} ${r.name} ${r.companyName}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const openRate = c && c.sentCount > 0 ? Math.round((c.uniqueOpenCount / c.sentCount) * 1000) / 10 : 0;
  const clickRate = c && c.sentCount > 0 ? Math.round((c.uniqueClickCount / c.sentCount) * 1000) / 10 : 0;

  function exportCsv() {
    if (!c) return;
    const rows = [
      ['Email', 'Name', 'Company', 'Status', 'Sent At', 'Opens', 'Clicks', 'Clicked URLs', 'Error'],
      ...recipients.map(r => [
        r.email,
        r.name,
        r.companyName,
        r.status,
        r.sentAt ?? '',
        r.openCount,
        r.clickCount,
        r.clickedUrls.join(' | '),
        r.errorMessage ?? '',
      ]),
    ];
    const blob = new Blob([buildCsv(rows)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${c.name.replace(/[^a-z0-9-_]+/gi, '_').toLowerCase()}_recipients.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="modal-wrap">
      <div className="scrim" onClick={onClose} />
      <div className="modal fx-modal" style={{ width: 'min(960px, 95vw)', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}>
        <div className="row" style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
          <div className="col grow">
            <strong style={{ fontSize: 15.5 }}>{c?.name || 'Campaign Analytics'}</strong>
            {c && (
              <span className="faint" style={{ fontSize: 12 }}>
                Subject: {c.subject} · {c.senderFromEmail || 'Default sender'}
              </span>
            )}
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={exportCsv} disabled={!c}>
            <Download size={13} /> Export CSV
          </button>
          <button type="button" className="ibtn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="col" style={{ padding: 18, gap: 16, overflowY: 'auto' }}>
          {c && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
                <div className="panel" style={{ padding: 12 }}>
                  <div className="row faint" style={{ gap: 6, fontSize: 12 }}>
                    <Send size={13} /> Delivered
                  </div>
                  <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>
                    {c.sentCount}{' '}
                    <span className="faint" style={{ fontSize: 12, fontWeight: 400 }}>
                      / {c.totalRecipients}
                    </span>
                  </div>
                  {c.failedCount > 0 && <div style={{ fontSize: 11.5, color: 'var(--red)' }}>{c.failedCount} failed</div>}
                </div>
                <div className="panel" style={{ padding: 12 }}>
                  <div className="row faint" style={{ gap: 6, fontSize: 12 }}>
                    <MailOpen size={13} /> Unique Opens
                  </div>
                  <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--accent)', marginTop: 4 }}>{openRate}%</div>
                  <div className="faint" style={{ fontSize: 11.5 }}>
                    {c.uniqueOpenCount} unique · {c.openCount} total
                  </div>
                </div>
                <div className="panel" style={{ padding: 12 }}>
                  <div className="row faint" style={{ gap: 6, fontSize: 12 }}>
                    <MousePointerClick size={13} /> Unique Clicks
                  </div>
                  <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--green)', marginTop: 4 }}>{clickRate}%</div>
                  <div className="faint" style={{ fontSize: 11.5 }}>
                    {c.uniqueClickCount} unique · {c.clickCount} total
                  </div>
                </div>
                <div className="panel" style={{ padding: 12 }}>
                  <div className="row faint" style={{ gap: 6, fontSize: 12 }}>
                    <UserX size={13} /> Unsubscribes
                  </div>
                  <div style={{ fontSize: 20, fontWeight: 700, color: c.unsubscribeCount > 0 ? 'var(--amber)' : 'var(--text)', marginTop: 4 }}>
                    {c.unsubscribeCount}
                  </div>
                  <div className="faint" style={{ fontSize: 11.5 }}>
                    {c.skippedCount} skipped
                  </div>
                </div>
              </div>

              {(detail?.topLinks.length ?? 0) > 0 && (
                <div className="panel" style={{ padding: 14 }}>
                  <strong style={{ display: 'block', marginBottom: 8, fontSize: 13 }}>Top Clicked Links</strong>
                  <div className="col" style={{ gap: 6 }}>
                    {detail!.topLinks.map(l => (
                      <div key={l.url} className="row" style={{ gap: 10, fontSize: 12.5 }}>
                        <ExternalLink size={12} className="faint" />
                        <span className="trunc grow">{l.url}</span>
                        <span className="badge blue">{l.clicks} clicks</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <input
                  className="input grow"
                  style={{ maxWidth: 260 }}
                  placeholder="Filter recipients by email, name, or company…"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                />
                <select className="input" style={{ width: 160 }} value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
                  <option value="">All statuses</option>
                  <option value="sent">Sent</option>
                  <option value="pending">Pending</option>
                  <option value="failed">Failed</option>
                  <option value="skipped">Skipped</option>
                  <option value="unsubscribed">Unsubscribed</option>
                </select>
                <span className="faint" style={{ fontSize: 12 }}>
                  Showing {recipients.length} recipient{recipients.length === 1 ? '' : 's'}
                </span>
              </div>

              <div className="panel" style={{ overflowX: 'auto' }}>
                <table className="perm-t" style={{ minWidth: 680 }}>
                  <thead>
                    <tr>
                      <th style={{ textAlign: 'left', paddingLeft: 12 }}>Recipient</th>
                      <th style={{ textAlign: 'left' }}>Status</th>
                      <th>Opens</th>
                      <th>Clicks</th>
                      <th style={{ textAlign: 'left' }}>Sent</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recipients.map(r => (
                      <tr key={r.id}>
                        <td style={{ textAlign: 'left', paddingLeft: 12 }}>
                          <div className="col" style={{ gap: 1 }}>
                            <strong style={{ fontWeight: 500 }}>{r.email}</strong>
                            <span className="faint" style={{ fontSize: 11.5 }}>
                              {[r.name, r.companyName].filter(Boolean).join(' · ') || '—'}
                            </span>
                            {r.errorMessage && <span style={{ fontSize: 11, color: 'var(--red)' }}>{r.errorMessage}</span>}
                          </div>
                        </td>
                        <td style={{ textAlign: 'left' }}>
                          <span
                            className={`badge ${
                              r.status === 'sent'
                                ? 'green'
                                : r.status === 'failed'
                                  ? 'red'
                                  : r.status === 'unsubscribed' || r.status === 'skipped'
                                    ? 'amber'
                                    : ''
                            }`}
                          >
                            {r.status}
                          </span>
                        </td>
                        <td className="num">{r.openCount}</td>
                        <td className="num">{r.clickCount}</td>
                        <td style={{ textAlign: 'left', fontSize: 12 }} className="muted">
                          {r.sentAt ? formatRelativeTime(r.sentAt) : '—'}
                        </td>
                      </tr>
                    ))}
                    {recipients.length === 0 && (
                      <tr>
                        <td colSpan={5} className="muted" style={{ padding: 18 }}>
                          No recipients match this filter.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
