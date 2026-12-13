import { InboxDraftAssistant } from './InboxDraftAssistant.js';
import { useEditorDraft } from '../../components/EditorDraft.js';
import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { CannedReplyDto, ConversationThread, ConvertConversation, WorkspaceBootstrapPayload } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';

type Props = { thread: ConversationThread; refresh: () => Promise<void> };
export function InboxReply({ thread: t, refresh, enabled }: Props & { enabled: boolean }) {
  const { can, session } = useAuth();
  const [body, setBody] = useState('');
  const [when, setWhen] = useState('');
  const [later, setLater] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [assisting, setAssisting] = useState(false);
  const [assisted, setAssisted] = useState(false);
  const [preview, setPreview] = useState(false);
  const [requestId, setId] = useState(() => crypto.randomUUID());
  const allowed = can('tickets:write') && can('customers:read') && can('conversations:outbound');
  const unavailable = !allowed
    ? 'Sending requires ticket editing, customer access and outbound conversation access.'
    : !t.replyEmail
      ? t.messages.some(m => m.channel === 'whatsapp')
        ? 'Two-way WhatsApp is unavailable. This history is read-only.'
        : 'No email recipient is linked to this conversation.'
      : !enabled
        ? 'Enable an email provider in Settings to send or schedule replies.'
        : '';
  const draft = useEditorDraft(unavailable ? null : t.id, { kind: 'email', version: 1, recipient: t.replyEmail ?? '', body, when, later }, d => {
    edit(d.body);
    setLater(d.later);
    setWhen(d.when);
  });
  const snippets = useQuery({
    queryKey: ['canned-replies', session?.workspace.id],
    queryFn: () => apiFetch<{ cannedReplies: CannedReplyDto[] }>('/api/v1/tickets/canned-replies'),
    enabled: !unavailable,
  });
  const path = '/api/v1/conversations/' + t.id;
  const send = useMutation({
    mutationFn: () =>
      apiFetch<{ status?: string; reply?: { state: string } }>(path + (later ? '/schedule' : '/email'), {
        method: 'POST',
        body: JSON.stringify({ requestId, body, ...(later ? { sendAt: new Date(when).toISOString(), recipient: t.replyEmail } : {}) }),
      }),
    onError: draft.resume,
    onSuccess: async result => {
      if (result.reply || ['sent', 'delivered', 'read'].includes(result.status ?? '')) {
        await draft.finish();
        setBody('');
        setAssisted(false);
        setId(crypto.randomUUID());
        setPreview(false);
        setWhen('');
        setLater(false);
      } else draft.resume();
      await refresh();
    },
  });
  const cancel = useMutation({ mutationFn: (id: string) => apiFetch(path + '/schedule/' + id + '/cancel', { method: 'POST' }), onSettled: refresh });
  function edit(value: string) {
    setBody(value);
    setId(crypto.randomUUID());
    send.reset();
    setPreview(false);
  }
  const needsPreview = later || assisted;
  const validTime = !later || (!!when && new Date(when).getTime() > Date.now());
  return (
    <>
      {t.scheduled?.map(r => (
        <div className="inbox-message" key={r.id}>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <strong>{r.state === 'scheduled' ? 'Scheduled email' : r.state === 'sending' ? 'Sending email' : 'Check delivery'}</strong>
            <span>{new Date(r.sendAt).toLocaleString()}</span>
          </div>
          <details>
            <summary>To {r.recipient}</summary>
            <p style={{ whiteSpace: 'pre-wrap' }}>{r.body}</p>
          </details>
          {r.reason && <small>{r.reason}</small>}
          {r.state !== 'sending' && (
            <button className="btn btn-secondary btn-sm" type="button" disabled={cancel.isPending} onClick={() => cancel.mutate(r.id)}>
              {r.state === 'scheduled' ? 'Cancel scheduled reply' : 'Dismiss'}
            </button>
          )}
        </div>
      ))}
      {cancel.error && <small role="alert">{cancel.error.message}</small>}
      {unavailable ? (
        <div className="col">
          <button type="button" className="btn btn-secondary btn-sm" disabled>
            Reply by email
          </button>
          <small className="muted">{unavailable}</small>
        </div>
      ) : (
        <details
          onToggle={e => {
            setExpanded(e.currentTarget.open);
            if (!e.currentTarget.open) setAssisting(false);
          }}
        >
          <summary style={{ cursor: 'pointer', color: 'var(--accent)' }}>Reply by email to {t.replyEmail}</summary>
          {expanded && (
            <InboxDraftAssistant
              threadId={t.id}
              body={body}
              disabled={send.isPending || draft.submitting || draft.blocked}
              open={assisting}
              setOpen={setAssisting}
              insert={value => {
                edit(value);
                setAssisting(false);
                setAssisted(true);
                setPreview(true);
              }}
            />
          )}
          <form
            inert={draft.submitting || assisting}
            className="col"
            onSubmit={async e => {
              e.preventDefault();
              if (!assisting && !send.isPending && validTime && body.trim() && (!needsPreview || preview) && (await draft.prepare())) send.mutate();
            }}
          >
            {draft.panel}
            <label>
              Canned reply
              <select
                className="input"
                disabled={send.isPending}
                value=""
                onChange={e => {
                  const item = snippets.data?.cannedReplies.find(r => r.id === e.target.value);
                  if (item) edit([body, item.body].filter(Boolean).join('\n\n'));
                }}
              >
                <option value="">Insert a saved response…</option>
                {snippets.data?.cannedReplies.map(r => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
              </select>
            </label>
            {snippets.error && <small role="alert">{snippets.error.message}</small>}
            <textarea
              aria-label="Email reply"
              className="input"
              style={{ height: 'auto' }}
              rows={5}
              required
              maxLength={20000}
              value={body}
              disabled={send.isPending}
              onChange={e => edit(e.target.value)}
            />
            <small>Only this message goes to the recipient. Private notes stay in the inbox.</small>
            <label>
              <input
                type="checkbox"
                checked={later}
                disabled={send.isPending}
                onChange={e => {
                  setLater(e.target.checked);
                  edit(body);
                }}
              />{' '}
              Send later
            </label>
            {later && (
              <label>
                Delivery time ({Intl.DateTimeFormat().resolvedOptions().timeZone})
                <input
                  type="datetime-local"
                  className="input"
                  required
                  value={when}
                  disabled={send.isPending}
                  onChange={e => {
                    setWhen(e.target.value);
                    edit(body);
                  }}
                />
              </label>
            )}
            {!validTime && <small>Choose a future time.</small>}
            {preview && (
              <section className="inbox-message outgoing">
                <strong>To {t.replyEmail}</strong>
                <span>{t.subject}</span>
                <small>{later ? new Date(when).toLocaleString() : 'Send now'}</small>
                <div style={{ whiteSpace: 'pre-wrap' }}>{body.trim()}</div>
              </section>
            )}
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <button className="btn btn-secondary" type="button" disabled={!body.trim() || send.isPending || !validTime} onClick={() => setPreview(!preview)}>
                {preview ? 'Hide preview' : 'Preview reply'}
              </button>
              <button
                className="btn btn-primary"
                disabled={draft.blocked || !body.trim() || !validTime || send.isPending || !!send.data || (needsPreview && !preview)}
              >
                {later ? 'Schedule reply' : 'Send email reply'}
              </button>
            </div>
            <span role="status">
              {send.error?.message ??
                (send.data
                  ? 'Delivery · ' + (send.data.status ?? send.data.reply?.state)
                  : needsPreview && !preview
                    ? 'Preview the message before sending.'
                    : '')}
            </span>
          </form>
        </details>
      )}
    </>
  );
}
export function InboxConversion({ thread: t, refresh, data, openTicket }: Props & { data: WorkspaceBootstrapPayload; openTicket: (id: string) => void }) {
  const { can } = useAuth();
  const messages = t.messages.filter(m => m.kind !== 'internal');
  const [messageId, setSource] = useState(messages.at(-1)?.id ?? '');
  const [projectId, setProject] = useState('');
  const projects = data.projects.filter(p => !p.isArchived && (!p.customerId || p.customerId === t.customerId));
  const create = useMutation({
    mutationFn: (kind: ConvertConversation['kind']) =>
      apiFetch('/api/v1/conversations/' + t.id + '/convert', {
        method: 'POST',
        body: JSON.stringify({ kind, revision: t.revision, messageId, projectId: kind === 'task' ? projectId : undefined }),
      }),
    onSettled: refresh,
  });
  const linked = (kind: string) => t.links?.some(l => l.kind === kind);
  const tasks = can('tasks:write') && can('tasks:read') && !linked('task');
  return (
    <>
      {t.links?.map(l => (
        <div key={l.id} className="row" style={{ flexWrap: 'wrap' }}>
          <small>Linked {l.kind}</small>
          {l.kind === 'ticket' ? (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => openTicket(l.id)}>
              {l.label}
            </button>
          ) : (
            <a href={(l.kind === 'lead' ? '/leads?id=' : '/?task=') + l.id}>{l.label}</a>
          )}
          <small>From {messages.find(m => m.id === l.messageId)?.author ?? 'original message'}</small>
        </div>
      ))}
      {can('tickets:write') && can('customers:read') && (
        <details>
          <summary style={{ cursor: 'pointer' }}>Convert conversation</summary>
          <div className="col" style={{ gap: 10, marginTop: 10 }}>
            <label>
              Source message
              <select className="input" value={messageId} onChange={e => setSource(e.target.value)}>
                {messages.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.author} · {m.body.slice(0, 70)}
                  </option>
                ))}
              </select>
            </label>
            <small>History stays here. The new record keeps the message reference and current assignee. Tickets can appear in the customer portal.</small>
            {tasks && (
              <label>
                Task project
                <select className="input" value={projectId} onChange={e => setProject(e.target.value)}>
                  <option value="">Choose a project</option>
                  {projects.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="row" style={{ flexWrap: 'wrap' }}>
              {can('leads:read') && can('leads:write') && !linked('lead') && (
                <button className="btn btn-secondary btn-sm" disabled={create.isPending} onClick={() => create.mutate('lead')}>
                  Create lead
                </button>
              )}
              {tasks && (
                <button className="btn btn-secondary btn-sm" disabled={create.isPending || !projectId} onClick={() => create.mutate('task')}>
                  Create task
                </button>
              )}
              {!t.ticketId && !linked('ticket') && (
                <button className="btn btn-secondary btn-sm" disabled={create.isPending} onClick={() => create.mutate('ticket')}>
                  Create ticket
                </button>
              )}
            </div>
            {create.error && <small role="alert">{create.error.message}</small>}
          </div>
        </details>
      )}
    </>
  );
}
