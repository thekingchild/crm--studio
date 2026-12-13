import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText } from 'lucide-react';
import type { CustomerDraft, CustomerSummaryOptions } from '@crm-studio/shared';
import { useAuth } from '../auth/AuthContext.js';
import { useLocale } from '../../components/Localization.js';
import { apiFetch, ApiClientError } from '../../lib/api.js';
import { BOOTSTRAP_KEY, useWorkspaceBootstrap } from '../pm/useWorkspace.js';

const gaps = {
  history: 'No completed customer activities to summarize.',
  meetingNotes: 'No meeting notes approved for this draft.',
  nextActions: 'No open next action recorded.',
};

export function CustomerAssistant({ customerId }: { customerId: string }) {
  const { session, can } = useAuth();
  const { t } = useLocale();
  const path = '/api/v1/assistant/customers/' + customerId;
  const options = useQuery({
    queryKey: ['customer-assistant', session?.workspace.id, session?.user.id, session?.user.role.permissions, customerId],
    queryFn: ({ signal }) => apiFetch<CustomerSummaryOptions>(path, { signal }),
    enabled: can('customers:read'),
    gcTime: 0,
    retry: false,
  });
  if (options.isError) {
    if (options.error instanceof ApiClientError && options.error.status === 403) return null;
    return (
      <p className="muted" role="status">
        {t('Assistant unavailable. You can still use the timeline.')}{' '}
        <button type="button" className="link" onClick={() => void options.refetch()}>
          {t('Retry')}
        </button>
      </p>
    );
  }
  if (!options.data?.enabled) return null;
  return (
    <SummaryEditor
      key={path + session?.user.id + session?.user.role.permissions.join()}
      path={path}
      customerId={customerId}
      remote={options.data.remote}
      meetings={options.data.meetings}
    />
  );
}

function SummaryEditor({
  path,
  customerId,
  meetings,
  remote,
}: {
  remote?: boolean;
  path: string;
  customerId: string;
  meetings: CustomerSummaryOptions['meetings'];
}) {
  const { can } = useAuth();
  const { t, date, day } = useLocale();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [approved, setApproved] = useState<string[]>([]);
  const [draft, setDraft] = useState<CustomerDraft>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [note, setNote] = useState('');
  const [title, setTitle] = useState('');
  const [projectId, setProjectId] = useState('');
  const [kind, setKind] = useState<'note' | 'task'>('note');
  const panel = useRef<HTMLElement>(null);
  const writeNote = can('customers:write');
  const writeTask = can('tasks:write') && can('tasks:read') && can('projects:read');
  const workspace = useWorkspaceBootstrap(writeTask);
  const projects = writeTask ? (workspace.data?.projects.filter(p => p.customerId === customerId && !p.isArchived && p.status !== 'complete') ?? []) : [];
  const ready = kind === 'note' ? writeNote && note.trim() && note.length <= 2000 : projects.some(p => p.id === projectId) && title.trim();
  const format = (at: string) => date(day(new Date(at)));
  function reset(show: boolean) {
    setOpen(show);
    setApproved([]);
    setDraft(undefined);
    setConfirmed(false);
    setError('');
    setSaved('');
    setProjectId('');
    setTitle('');
    setNote('');
    panel.current?.focus();
  }
  async function generate() {
    setBusy(true);
    setError('');
    try {
      const result = await apiFetch<CustomerDraft>(path + '/draft', { method: 'POST', body: JSON.stringify({ approvedMeetingIds: approved }) });
      if (result.customerId !== customerId) throw new Error();
      setDraft(result);
      setNote([result.summary, t('Next actions'), ...result.nextActions].filter(Boolean).join('\n'));
      setKind(writeNote ? 'note' : 'task');
      setTitle(result.nextActions[0] ?? '');
      setConfirmed(false);
      panel.current?.focus();
    } catch (e) {
      setError(
        e instanceof ApiClientError && e.code === 'ASSISTANT_LIMIT'
          ? 'Daily review limit reached. Try again after midnight UTC.'
          : 'Assistant unavailable. You can still use the timeline.',
      );
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!draft || !confirmed || !ready || busy) return;
    setBusy(true);
    setError('');
    const action = kind === 'note' ? { kind, text: note } : { kind, title, projectId };
    try {
      const result = await apiFetch<{ href: string }>(path + '/confirm', {
        method: 'POST',
        body: JSON.stringify({ reviewToken: draft.reviewToken, approvedMeetingIds: approved, confirmed, action }),
      });
      reset(false);
      setSaved(result.href);
      void client.invalidateQueries({ queryKey: kind === 'note' ? ['sales'] : BOOTSTRAP_KEY });
    } catch {
      setConfirmed(false);
      setError('Check the destination before trying again. Generate a fresh draft if needed.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="sales sales-metric customer-assistant"
      aria-label={t('Customer summaries')}
      ref={panel}
      tabIndex={-1}
      style={{ alignItems: 'stretch', gap: 12, padding: 14 }}
    >
      <div className="sales-row sales-split">
        <strong className="sales-row">
          <FileText size={16} aria-hidden="true" />
          {t('Customer summary')}
        </strong>
        <button className="btn btn-secondary btn-sm" type="button" disabled={busy} onClick={() => reset(!open)}>
          {t(open ? 'Discard draft' : 'Summarize history')}
        </button>
      </div>
      {saved && <a href={saved}>{t(kind === 'note' ? 'View saved note' : 'View created task')}</a>}
      {open && !draft && (
        <>
          {remote && <p className="muted">{t('The connected model suggests a follow-up using activity counts. Meeting text stays in the workspace.')}</p>}
          <p className="muted">{t('Local summary of recent customer activities, independent of timeline filters.')}</p>
          <p>{t(meetings.length ? 'Approve up to three completed meeting notes for this draft.' : 'No eligible meeting notes.')}</p>
          {meetings.map(m => (
            <div className="sales-row sales-split" key={m.id}>
              <label className="sales-check">
                <input
                  type="checkbox"
                  checked={approved.includes(m.id)}
                  disabled={busy || (approved.length >= 3 && !approved.includes(m.id))}
                  onChange={e => setApproved(e.target.checked ? [...approved, m.id] : approved.filter(id => id !== m.id))}
                />
                {format(m.at)} · {m.title}
              </label>
              <a href={m.href} target="_blank" rel="noopener noreferrer">
                {t('Review meeting')}
              </a>
            </div>
          ))}
          <div>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void generate()}>
              {t(busy ? 'Preparing draft…' : 'Generate draft')}
            </button>
          </div>
        </>
      )}
      {draft && (
        <>
          <strong>{t('Review the draft')}</strong>
          {draft.summary && <p style={{ whiteSpace: 'pre-line' }}>{draft.summary}</p>}
          {draft.missing.map(gap => (
            <p key={gap} className="muted">
              {t(gaps[gap])}
            </p>
          ))}
          <strong>{t('Next actions')}</strong>
          {draft.nextActions.map((action, i) => (
            <p key={i}>{action}</p>
          ))}
          {draft.sources.length > 0 && (
            <>
              <strong>{t('Supporting records')}</strong>
              {draft.sources.some(s => s.kind === 'invoice' || s.kind === 'ticket') && <p className="muted">{t('Related records are for reference only.')}</p>}
              <div className="sales-row">
                {draft.sources.map(s => (
                  <a key={s.href} href={s.href} target="_blank" rel="noopener noreferrer">
                    {format(s.at)} · {s.title}
                  </a>
                ))}
              </div>
            </>
          )}
          {writeNote || projects.length > 0 ? (
            <>
              <p>{t('Review the sources and edit before saving.')}</p>
              {writeNote && projects.length > 0 && (
                <div className="sales-row">
                  {(['note', 'task'] as const).map(k => (
                    <button
                      type="button"
                      key={k}
                      className={kind === k ? 'btn btn-sm btn-primary' : 'btn btn-sm btn-secondary'}
                      disabled={busy}
                      aria-pressed={kind === k}
                      onClick={() => {
                        setKind(k);
                        setConfirmed(false);
                      }}
                    >
                      {t(k === 'note' ? 'Customer note' : 'Project task')}
                    </button>
                  ))}
                </div>
              )}
              {kind === 'note' ? (
                <label>
                  {t('Customer note')}
                  <textarea
                    className="input"
                    style={{ minHeight: 140 }}
                    value={note}
                    maxLength={2000}
                    disabled={busy}
                    onChange={e => {
                      setNote(e.target.value);
                      setConfirmed(false);
                    }}
                  />
                </label>
              ) : (
                <>
                  <label>
                    {t('Select a linked project')}
                    <select
                      className="input"
                      value={projectId}
                      disabled={busy}
                      onChange={e => {
                        setProjectId(e.target.value);
                        setConfirmed(false);
                      }}
                    >
                      <option value="">—</option>
                      {projects.map(p => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {t('Task title')}
                    <input
                      className="input"
                      value={title}
                      maxLength={200}
                      disabled={busy}
                      onChange={e => {
                        setTitle(e.target.value);
                        setConfirmed(false);
                      }}
                    />
                  </label>
                  <p className="muted">{t('Only the title will be shared with the project.')}</p>
                </>
              )}
              <label className="sales-check">
                <input type="checkbox" checked={confirmed} disabled={busy || !ready} onChange={e => setConfirmed(e.target.checked)} />
                {t('I reviewed the content and destination.')}
              </label>
              <div>
                <button className="btn btn-primary btn-sm" type="button" disabled={busy || !ready || !confirmed} onClick={() => void save()}>
                  {t(kind === 'note' ? 'Confirm and save note' : 'Confirm and create task')}
                </button>
              </div>
            </>
          ) : (
            <p className="muted">{t('Read-only preview. You need permission to save a note or create a linked project task.')}</p>
          )}
          <div>
            <button className="btn btn-secondary btn-sm" type="button" disabled={busy} onClick={() => reset(true)}>
              {t('Choose meetings again')}
            </button>
          </div>
        </>
      )}
      {error && <span role="alert">{t(error)}</span>}
    </section>
  );
}
