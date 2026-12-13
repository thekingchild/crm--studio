import { confirmEditorExit } from '../../components/EditorDraft.js';
import { InboxReply, InboxConversion } from './InboxActions.js';
import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Lock, RefreshCw } from 'lucide-react';
import { conversationStatuses, type ConversationChange, type ConversationThread, type WorkspaceBootstrapPayload } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import './conversations.css';

type Props = { data: WorkspaceBootstrapPayload; openTicket: (id: string) => void };
export function ConversationInbox({ data, openTicket }: Props) {
  const { can, session } = useAuth();
  const [search, setSearch] = useState('');
  const [queue, setQueue] = useState('');
  const [status, setStatus] = useState('');
  const [selected, setSelected] = useState('');
  const me = session?.user.id;
  const inbox = useQuery({
    queryKey: ['conversations', session?.workspace.id, me, can('conversations:outbound'), can('customers:read')],
    queryFn: () => apiFetch<{ threads: ConversationThread[]; emailEnabled: boolean }>('/api/v1/conversations'),
    refetchInterval: 30000,
  });
  const sync = useMutation({
    mutationFn: (backfill: boolean) => apiFetch<{ message: string }>('/api/v1/tickets/imap/' + (backfill ? 'backfill' : 'poll'), { method: 'POST' }),
    onSuccess: async () => {
      await inbox.refetch();
    },
  });
  const visible = (inbox.data?.threads ?? []).filter(t => {
    if (status && t.status !== status) return false;
    if (queue === 'mine' && t.assignedToId !== me) return false;
    if (queue === 'unassigned' && t.assignedToId) return false;
    if (queue === 'mentions' && !t.messages.some(m => me && m.mentions?.includes(me))) return false;
    if (queue === 'review' && !(t.candidates.length > 1 && !t.contactId)) return false;
    if (queue.startsWith('team-') && queue !== 'team-' + t.teamId) return false;
    const query = search.trim().toLowerCase();
    return (
      !query ||
      [t.subject, ...t.participants, ...t.messages.flatMap(m => [m.body, m.author, m.providerMessageId ?? '']), ...t.candidates.map(c => c.name)].some(value =>
        value.toLowerCase().includes(query),
      )
    );
  });
  const current = visible.find(t => t.id === selected) ?? visible[0];
  return (
    <section className="conversation-inbox col">
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <input
          className="input"
          type="search"
          aria-label="Search conversations"
          placeholder="Search messages and contacts"
          value={search}
          onChange={e => confirmEditorExit() && setSearch(e.target.value)}
        />
        <select className="input" aria-label="Conversation queue" value={queue} onChange={e => confirmEditorExit() && setQueue(e.target.value)}>
          <option value="">All conversations</option>
          <option value="mine">Assigned to me</option>
          <option value="unassigned">Unassigned</option>
          <option value="mentions">Mentions of me</option>
          <option value="review">Needs contact review</option>
          {data.teams.map(t => (
            <option key={t.id} value={'team-' + t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <select className="input" aria-label="Filter inbox status" value={status} onChange={e => confirmEditorExit() && setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {conversationStatuses.map(s => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <button className="btn btn-secondary" disabled={inbox.isFetching} onClick={() => void inbox.refetch()}>
          <RefreshCw size={14} />
          Refresh
        </button>
      </div>
      {can('workspace:manage') && (
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <button className="btn btn-secondary btn-sm" disabled={sync.isPending} onClick={() => sync.mutate(false)}>
            Reconnect and sync email
          </button>
          <button
            className="btn btn-secondary btn-sm"
            disabled={sync.isPending}
            onClick={() => {
              if (window.confirm('Import up to 25 recent emails per configured mailbox, including read mail? This can create helpdesk tickets.'))
                sync.mutate(true);
            }}
          >
            Import recent email
          </button>
          <small role="status">{sync.isPending ? 'Syncing…' : (sync.error?.message ?? sync.data?.message ?? 'Uses enabled Helpdesk mailboxes.')}</small>
        </div>
      )}
      {!can('conversations:outbound') && (
        <span className="muted">Showing helpdesk conversations. Outbound history requires the outbound conversations permission.</span>
      )}
      {inbox.isLoading ? (
        <p>Loading conversations…</p>
      ) : inbox.isError ? (
        <p role="alert">Could not load conversations. Refresh to try again.</p>
      ) : !current ? (
        <p>No conversations match this view.</p>
      ) : (
        <div className="inbox-columns">
          <div className="panel inbox-list">
            {visible.map(t => (
              <button type="button" key={t.id} aria-pressed={current.id === t.id} onClick={() => confirmEditorExit() && setSelected(t.id)}>
                <strong>{t.subject}</strong>
                <span className="muted">{t.participants.join(' · ')}</span>
                <span>{t.messages.at(-1)?.body}</span>
                <small>
                  {t.status} · {data.members.find(m => m.id === t.assignedToId)?.name ?? 'Unassigned'}{' '}
                  {t.candidates.length > 1 && !t.contactId ? ' · Review contact' : ''}
                </small>
              </button>
            ))}
          </div>
          <Thread
            key={current.id}
            thread={current}
            emailEnabled={!!inbox.data?.emailEnabled}
            data={data}
            openTicket={openTicket}
            refresh={async () => {
              await inbox.refetch();
            }}
          />
        </div>
      )}
    </section>
  );
}

function Thread({
  data,
  openTicket,
  thread: t,
  refresh,
  emailEnabled,
}: Props & { emailEnabled: boolean; thread: ConversationThread; refresh: () => Promise<void> }) {
  const { can } = useAuth();
  const [body, setBody] = useState('');
  const [mention, setMention] = useState('');
  const members = data.members.filter(m => m.status === 'active');
  const save = useMutation({
    mutationFn: (patch: Omit<ConversationChange, 'revision'>) =>
      apiFetch('/api/v1/conversations/' + t.id, { method: 'PATCH', body: JSON.stringify({ ...patch, revision: t.revision }) }),
    onSuccess: async (_, patch) => {
      if (patch.note) {
        setBody('');
        setMention('');
      }
      await refresh();
    },
    onError: refresh,
  });
  const disabled = !can('tickets:write') || save.isPending;
  const memberOptions = members.map(m => (
    <option key={m.id} value={m.id}>
      {m.name}
    </option>
  ));
  return (
    <article className="panel col inbox-thread">
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <strong className="grow">{t.subject}</strong>
        {t.ticketId && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => openTicket(t.ticketId!)}>
            Open ticket
          </button>
        )}
      </div>
      <span className="muted">{t.participants.join(' · ')}</span>
      <div className="inbox-controls">
        <label>
          Team queue
          <select className="input" disabled={disabled} value={t.teamId ?? ''} onChange={e => save.mutate({ teamId: e.target.value || null })}>
            <option value="">No team</option>
            {data.teams.map(team => (
              <option key={team.id} value={team.id}>
                {team.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Inbox assignee
          <select className="input" disabled={disabled} value={t.assignedToId ?? ''} onChange={e => save.mutate({ assignedToId: e.target.value || null })}>
            <option value="">Unassigned</option>
            {memberOptions}
          </select>
        </label>
        <label>
          Inbox status
          <select
            className="input"
            disabled={disabled}
            value={t.status}
            onChange={e => save.mutate({ status: e.target.value as ConversationThread['status'] })}
          >
            {conversationStatuses.map(s => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      </div>
      {t.ticketId && <small className="muted">Inbox changes leave the ticket and its SLA unchanged.</small>}
      {t.candidates.length > 0 && (
        <label>
          {t.candidates.length > 1 && !t.contactId ? 'Multiple contacts match. Review before linking.' : 'Conversation contact'}
          <select className="input" disabled={disabled} value={t.contactId ?? ''} onChange={e => save.mutate({ contactId: e.target.value || null })}>
            <option value="">Unlinked</option>
            {t.candidates.map(c => (
              <option key={c.id} value={c.id}>
                {c.name} · {c.email}
              </option>
            ))}
          </select>
        </label>
      )}
      {t.messages.map(m => (
        <div key={m.id} className={'inbox-message ' + m.kind}>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {m.kind === 'internal' && (
              <span className="badge amber">
                <Lock size={12} /> Staff only
              </span>
            )}
            <strong>{m.author}</strong>
            <span className="muted">
              {m.channel} · {new Date(m.at).toLocaleString()}
            </span>
          </div>
          {m.mentions?.map(id => (
            <span key={id} className="badge blue">
              @{data.members.find(member => member.id === id)?.name ?? 'Former member'}
            </span>
          ))}
          <div style={{ whiteSpace: 'pre-wrap' }}>{m.body}</div>
          {m.attachments?.map((file, i) =>
            file.error ? (
              <small key={i}>
                {file.name} · {file.error}
              </small>
            ) : (
              <a key={i} download href={'/api/v1/conversations/' + t.id + '/files/' + file.receiptId + '/' + i}>
                {file.name} ({Math.ceil(file.size / 1024)} KB)
              </a>
            ),
          )}
          {(m.providerMessageId || m.delivery) && (
            <details>
              <summary>
                {m.provider} {m.delivery?.map(event => event.status).join(' → ') || 'Message details'}
              </summary>
              {m.providerMessageId && <code>{m.providerMessageId}</code>}
              {m.delivery?.map(event => (
                <div key={event.status}>
                  {event.status} · {new Date(event.at).toLocaleString()}
                </div>
              ))}
            </details>
          )}
        </div>
      ))}
      <InboxConversion thread={t} data={data} refresh={refresh} openTicket={openTicket} />
      <InboxReply key={t.id + ':' + t.replyEmail} thread={t} enabled={emailEnabled} refresh={refresh} />
      {save.error && <div role="alert">{save.error.message}</div>}
      {can('tickets:write') ? (
        <form
          className="col"
          onSubmit={e => {
            e.preventDefault();
            if (body.trim()) save.mutate({ note: { body, mentions: mention ? [mention] : [] } });
          }}
        >
          <label>
            <Lock size={13} /> Private note
            <textarea
              className="input"
              rows={3}
              placeholder="Only staff can see this note"
              value={body}
              maxLength={4000}
              disabled={disabled}
              onChange={e => setBody(e.target.value)}
            />
          </label>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <select className="input" aria-label="Mention a teammate" value={mention} disabled={disabled} onChange={e => setMention(e.target.value)}>
              <option value="">Mention a teammate</option>
              {memberOptions}
            </select>
            <button className="btn btn-primary" type="submit" disabled={disabled || !body.trim()}>
              Add private note
            </button>
          </div>
        </form>
      ) : (
        <small>Ticket write permission is required to update the inbox.</small>
      )}
    </article>
  );
}
