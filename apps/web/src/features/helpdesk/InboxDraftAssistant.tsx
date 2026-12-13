import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { CommunicationKind, CommunicationDraft, CommunicationOptions, CommunicationSelection } from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import { apiFetch, ApiClientError } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';

const labels = { reply: 'Reply suggestions', proposal: 'Proposal drafts', knowledge: 'Knowledge base answers' };
const warnings = {
  unsupported: 'Check all claims against the sources. Prices, dates and commitments are unverified.',
  terms: 'Check the template wording for prices, deadlines and contract terms before sharing the scope.',
  noMatch: 'No matching passage was found. The draft asks for clarification.',
  relevance: 'Check that the quoted passage answers the question.',
};
type Props = { threadId: string; body: string; disabled: boolean; open: boolean; setOpen: (open: boolean) => void; insert: (text: string) => void };
export function InboxDraftAssistant({ threadId, disabled, open, setOpen, body, insert }: Props) {
  const { session } = useAuth();
  const { t } = useLocale();
  const path = '/api/v1/assistant/communications/' + encodeURIComponent(threadId);
  const query = useQuery({
    queryKey: ['communication-assistant', session?.workspace.id, session?.user.id, session?.user.role.permissions, threadId],
    queryFn: ({ signal }) => apiFetch<CommunicationOptions | { enabled: false }>(path, { signal }),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const data = query.data;
  if (query.isLoading) return <small role="status">{t('Checking assistant settings…')}</small>;
  if (query.isError || !data?.enabled) {
    if (!open && (!query.isError || (query.error instanceof ApiClientError && query.error.status === 403))) return null;
    return (
      <div className="record-labels">
        <small role="alert">{t('Check email consent, access and email settings before drafting.')}</small>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void query.refetch()}>
          {t('Retry')}
        </button>
        {open && (
          <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>
            {t('Discard draft')}
          </button>
        )}
      </div>
    );
  }
  if (!open)
    return (
      <div>
        <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} onClick={() => setOpen(true)}>
          {t('Draft assistant')}
        </button>
      </div>
    );
  return (
    <DraftEditor
      data={data}
      path={path}
      body={body}
      cancel={() => {
        setOpen(false);
        void query.refetch();
      }}
      insert={insert}
    />
  );
}

function DraftEditor({
  data,
  path,
  body,
  cancel,
  insert,
}: {
  data: CommunicationOptions;
  path: string;
  body: string;
  cancel: () => void;
  insert: (value: string) => void;
}) {
  const { t } = useLocale();
  const [kind, setKind] = useState<CommunicationKind>(data.actions[0]!);
  const [messageId, setMessage] = useState('');
  const [sourceId, setSource] = useState('');
  const [draft, setDraft] = useState<CommunicationDraft>();
  const [text, setText] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const editor = useRef<HTMLElement>(null);
  const sources = kind === 'proposal' ? data.templates : data.articles;
  const selection: CommunicationSelection =
    kind === 'reply' ? { kind, messageId } : kind === 'proposal' ? { kind, messageId, templateId: sourceId } : { kind, messageId, articleId: sourceId };
  const combined = [body, text.trim()].filter(Boolean).join('\n\n');
  const tooLong = combined.length > 20000;
  async function submit() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (draft) {
        await apiFetch(path + '/check', { method: 'POST', body: JSON.stringify({ selection, fingerprint: draft.fingerprint }) });
        if (editor.current) insert(combined);
      } else {
        const result = await apiFetch<CommunicationDraft>(path + '/draft', { method: 'POST', body: JSON.stringify(selection) });
        setDraft(result);
        setText(result.text);
        editor.current?.focus();
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'ASSISTANT_LIMIT') setError('Daily review limit reached. Try again after midnight UTC.');
      else if (err instanceof ApiClientError && [403, 404, 409].includes(err.status)) setError('Access or sources changed. Reopen the draft assistant.');
      else setError('Draft unavailable. You can still write a reply.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="inbox-message"
      style={{ gap: 10, minWidth: 0, gridTemplateColumns: 'minmax(0,1fr)' }}
      aria-label={t('Draft assistant')}
      ref={editor}
      tabIndex={-1}
    >
      <strong>{t('Draft assistant')}</strong>
      {!draft ? (
        <>
          {t('Select the incoming message and any supporting source you approve. Private notes and attachments are excluded.')}
          {data.remote && <small>{t('The connected model receives only the draft type, topic category and whether a source matches.')}</small>}
          <label>
            {t('Draft type')}
            <select
              className="input"
              disabled={busy}
              value={kind}
              onChange={e => {
                setKind(e.target.value as CommunicationKind);
                setSource('');
                setError('');
              }}
            >
              {data.actions.map(action => (
                <option key={action} value={action}>
                  {t(labels[action])}
                </option>
              ))}
            </select>
          </label>
          {data.messages.length ? (
            <label>
              {t('Incoming message')}
              <select className="input" disabled={busy} value={messageId} onChange={e => setMessage(e.target.value)}>
                <option value="">{t('Choose a source…')}</option>
                {data.messages.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.title}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <small>{t('No eligible incoming messages.')}</small>
          )}
          {kind !== 'reply' &&
            (sources.length ? (
              <label>
                {t(kind === 'proposal' ? 'Proposal template' : 'Published public article')}
                <select className="input" disabled={busy} value={sourceId} onChange={e => setSource(e.target.value)}>
                  <option value="">{t('Choose a source…')}</option>
                  {sources.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.title}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <small>{t(kind === 'proposal' ? 'No eligible templates with scope text or milestones.' : 'No published public articles available.')}</small>
            ))}
        </>
      ) : (
        <>
          <strong>{t('Supporting records')}</strong>
          {draft.sources.map((source, i) => (
            <div key={i}>
              {source.href ? (
                <a href={source.href} target="_blank" rel="noreferrer">
                  {source.title}
                </a>
              ) : (
                <strong>{source.title}</strong>
              )}
              <div style={{ whiteSpace: 'pre-wrap' }}>{source.excerpt}</div>
            </div>
          ))}
          <label>
            {t('Suggested email')}
            <textarea
              className="input"
              rows={6}
              style={{ height: 'auto' }}
              maxLength={20000}
              disabled={busy}
              value={text}
              onChange={e => {
                setReviewed(false);
                setText(e.target.value);
              }}
            />
          </label>
          <div className="inbox-message internal" role="status">
            {draft.warnings.map(w => (
              <small key={w}>{t(warnings[w])}</small>
            ))}
            {text !== draft.text && <strong>{t('Review your edits against the sources.')}</strong>}
          </div>
          {tooLong && <span role="alert">{t('The draft will be appended to your reply. Shorten the combined text to 20,000 characters.')}</span>}
          <label>
            <input type="checkbox" checked={reviewed} disabled={busy} onChange={e => setReviewed(e.target.checked)} />{' '}
            {t('I reviewed the text, sources and recipient.')}
          </label>
        </>
      )}
      {error && <small role="alert">{t(error)}</small>}
      <div className="record-labels">
        <button
          className="btn btn-primary btn-sm"
          type="button"
          disabled={busy || (draft ? !reviewed || tooLong || !text.trim() : !messageId || (kind !== 'reply' && !sourceId))}
          onClick={() => void submit()}
        >
          {t(busy ? 'Preparing draft…' : draft ? 'Insert and preview' : 'Generate draft')}
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={cancel}>
          {t('Discard draft')}
        </button>
      </div>
    </section>
  );
}
