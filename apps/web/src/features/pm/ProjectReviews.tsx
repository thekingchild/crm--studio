import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Download, FileCheck2, RefreshCw } from 'lucide-react';
import { type ProjectReviewsPayload, type ProjectReviewDto, type ProjectPortalVisibility } from '@crm-studio/shared';
import { apiFetch, ApiClientError } from '../../lib/api.js';
import { queryKeys } from '../../lib/queryKeys.js';
import { useToast } from '../../components/ui.js';
import './project-reviews.css';

interface Props {
  projectId: string;
  milestones: Array<{ id: string; name: string }>;
  visibility: ProjectPortalVisibility;
  canWrite: boolean;
  contactId?: string;
  onChange?: () => void;
}
const labels = { pending: 'Awaiting review', approved: 'Approved', changes_requested: 'Changes requested' };
const stamp = (date: string) => new Date(date).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function ProjectReviews({ projectId, milestones, visibility, canWrite, contactId, onChange }: Props) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const base = '/api/v1/' + (contactId ? 'portal/' : '') + 'projects/' + projectId;
  const path = base + '/reviews';
  const enabled = visibility.visibleInPortal && visibility.showFiles && visibility.showMilestones;
  const query = useQuery({
    queryKey: ['project-reviews', projectId, contactId ?? 'staff'],
    queryFn: ({ signal }) => apiFetch<ProjectReviewsPayload>(path, { signal }),
    gcTime: 0,
    staleTime: 0,
    enabled,
    retry: false,
  });
  const [upload, setUpload] = useState<{ milestoneId: string; previous?: ProjectReviewDto } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [decision, setDecision] = useState<{ id: string; approve: boolean } | null>(null);
  const staff = !contactId;
  const data = query.data;
  const reviewers = data?.reviewers ?? [];
  const reviews = data?.reviews ?? [];
  const heading = (v: ProjectReviewDto) => milestones.find(m => m.id === v.milestoneId)?.name ?? 'Milestone';
  const refresh = async () => {
    if (staff) void qc.invalidateQueries({ queryKey: queryKeys.workspace.bootstrap });
    onChange?.();
    await query.refetch();
  };
  async function send(url: string, body: FormData | Record<string, unknown>, message: string, form: HTMLFormElement) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await apiFetch(url, { method: 'POST', body: body instanceof FormData ? body : JSON.stringify(body) });
      form.reset();
      setDecision(null);
      if (url === path) setUpload(null);
      toast(message);
      await refresh();
    } catch (e) {
      const conflict = e instanceof ApiClientError && [403, 404, 409].includes(e.status);
      if (conflict) {
        setDecision(null);
        setUpload(null);
        await refresh();
      }
      setError(e instanceof Error ? e.message : 'Unable to save. Try again.');
    } finally {
      setBusy(false);
    }
  }
  function request(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!upload) return;
    const body = new FormData(e.currentTarget);
    body.set('milestoneId', upload.milestoneId);
    if (upload.previous) body.set('replacesId', upload.previous.id);
    void send(path, body, 'Review requested in the client portal.', e.currentTarget);
  }
  function version(v: ProjectReviewDto) {
    const url = path + '/' + v.id;
    const pending = v.current && v.status === 'pending';
    const deciding = decision?.id === v.id ? decision : null;
    return (
      <article key={v.id} className="review-version">
        <div className="review-actions">
          <strong>
            {heading(v)} · v{v.version}
          </strong>
          <span className={'badge ' + (v.status === 'approved' ? 'green' : v.status === 'changes_requested' ? 'amber' : '')}>{labels[v.status]}</span>
          {!v.current && <span className="badge">Superseded</span>}
        </div>
        <div className="muted">
          {staff && <>For {v.reviewerName} · </>}
          {stamp(v.createdAt)}
        </div>
        <div className="review-actions">
          <strong>{v.name}</strong>
          <span className="muted">{Math.ceil(v.sizeBytes / 1024)} KB</span>
          {v.downloadable ? (
            <a className="btn btn-secondary btn-sm" href={url + '/download'}>
              <Download size={13} />
              Download v{v.version}
            </a>
          ) : (
            v.current && <span className="muted">File unavailable. Ask for a replacement.</span>
          )}
        </div>
        <details>
          <summary>File fingerprint</summary>
          <code>SHA-256 · {v.sha256}</code>
        </details>
        {v.message && <div className="review-body">{v.message}</div>}
        {v.comments.map(c => (
          <div className="review-comment" key={c.id}>
            <div className="muted">
              {c.author === 'staff' ? 'Project team' : 'Reviewer'} · {stamp(c.createdAt)}
              {!c.visibleToClient && ' · Staff only'}
            </div>
            <div className="review-body">{c.body}</div>
          </div>
        ))}
        {v.decidedAt && (
          <div>
            <strong>
              {labels[v.status]} · {stamp(v.decidedAt)}
            </strong>
            <div className="review-body">{v.decisionComment}</div>
          </div>
        )}
        {pending && canWrite && (staff || (visibility.showDiscussions && visibility.allowClientComments)) && (
          <form
            className="review-form"
            onSubmit={e => {
              e.preventDefault();
              const fields = new FormData(e.currentTarget);
              void send(url + '/comments', { body: fields.get('body'), visibleToClient: !staff || fields.has('visible') }, 'Comment saved.', e.currentTarget);
            }}
          >
            <label>
              Comment on v{v.version}
              <textarea className="input" name="body" required maxLength={2000} rows={2} />
            </label>
            <div className="review-actions">
              {staff && (
                <label>
                  <input type="checkbox" name="visible" disabled={!visibility.showDiscussions} /> Share with reviewer
                </label>
              )}
              <button className="btn btn-secondary btn-sm" type="submit" disabled={busy}>
                Post comment
              </button>
            </div>
          </form>
        )}
        {!staff &&
          pending &&
          v.downloadable &&
          (!deciding ? (
            <div className="review-actions">
              <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => setDecision({ id: v.id, approve: true })}>
                <CheckCircle2 size={14} />
                Approve milestone
              </button>
              <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setDecision({ id: v.id, approve: false })}>
                Request changes
              </button>
            </div>
          ) : (
            <form
              className="review-form"
              onSubmit={e => {
                e.preventDefault();
                void send(
                  url + '/decision',
                  { version: v.version, decision: deciding.approve ? 'approve' : 'request_changes', comment: new FormData(e.currentTarget).get('comment') },
                  deciding.approve ? 'Milestone approved.' : 'Changes requested.',
                  e.currentTarget,
                );
              }}
            >
              <strong>
                {deciding.approve ? 'Approve' : 'Request changes to'} {v.name} · v{v.version}?
              </strong>
              <label>
                {deciding.approve ? 'Decision note (optional)' : 'Changes needed'}
                <textarea className="input" name="comment" required={!deciding.approve} maxLength={2000} rows={2} />
              </label>
              <div className="review-actions">
                <button className="btn btn-primary btn-sm" disabled={busy} type="submit">
                  {deciding.approve ? 'Confirm approval' : 'Send change request'}
                </button>
                <button className="btn btn-secondary btn-sm" type="button" disabled={busy} onClick={() => setDecision(null)}>
                  Cancel
                </button>
              </div>
            </form>
          ))}
      </article>
    );
  }
  if (!staff && (!enabled || (!query.error && !query.isLoading && !reviews.length))) return null;
  const history = reviews.filter(v => !v.current);
  return (
    <section className="panel project-reviews" aria-label="Milestone reviews">
      <div className="panel-h">
        <h2>
          <FileCheck2 size={16} /> Milestone reviews
        </h2>
        {enabled && (
          <button type="button" aria-label="Refresh reviews" className="ibtn" disabled={query.isFetching || busy} onClick={() => void refresh()}>
            <RefreshCw size={14} />
          </button>
        )}
      </div>
      <div className="panel-b col" style={{ gap: 12 }}>
        {error && <div role="alert">{error}</div>}
        {!enabled ? (
          <div className="muted">Enable portal visibility, milestones and files to request reviews.</div>
        ) : query.error ? (
          <div role="alert">{query.error.message} Refresh to retry.</div>
        ) : !data ? (
          <div role="status">Loading reviews…</div>
        ) : (
          <>
            {staff && canWrite && (
              <>
                <details open={!milestones.length}>
                  <summary>Add milestone</summary>
                  <form
                    className="review-form"
                    onSubmit={e => {
                      e.preventDefault();
                      const fields = new FormData(e.currentTarget);
                      void send(
                        base + '/milestones',
                        { name: fields.get('name'), dueDate: fields.get('dueDate') || null },
                        'Milestone added.',
                        e.currentTarget,
                      );
                    }}
                  >
                    <label>
                      Milestone name
                      <input className="input" name="name" required maxLength={160} />
                    </label>
                    <label>
                      Due date (optional)
                      <input type="date" name="dueDate" className="input" />
                    </label>
                    <button className="btn btn-secondary btn-sm" disabled={busy}>
                      Create milestone
                    </button>
                  </form>
                </details>
                {!reviewers.length ? (
                  <div className="muted">Give a contact project, document and approval access under Customers → Contacts → Portal Access.</div>
                ) : (
                  milestones.length > 0 && (
                    <>
                      <label>
                        Milestone to review
                        <select
                          className="input"
                          value={upload?.milestoneId ?? ''}
                          onChange={e => {
                            const id = e.target.value;
                            setUpload(id ? { milestoneId: id, previous: reviews.find(v => v.current && v.milestoneId === id) } : null);
                          }}
                        >
                          <option value="">Choose a milestone…</option>
                          {milestones.map(m => (
                            <option key={m.id} value={m.id}>
                              {m.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      {upload && (
                        <form className="review-form" key={upload.milestoneId} onSubmit={request}>
                          <label>
                            Reviewer
                            <select name="reviewerId" className="input" required defaultValue="">
                              <option value="">Choose a contact…</option>
                              {reviewers.map(p => (
                                <option value={p.id} key={p.id}>
                                  {p.name} · {p.email}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label>
                            Private review file
                            <input type="file" name="file" required />
                          </label>
                          <label>
                            Message to reviewer
                            <textarea className="input" name="message" maxLength={2000} rows={2} />
                          </label>
                          <span className="muted">Only the chosen contact can review this file in the portal.</span>
                          {upload.previous && <strong>Replacing v{upload.previous.version} reopens this milestone. A new approval is required.</strong>}
                          <button className="btn btn-primary btn-sm" disabled={busy}>
                            {upload.previous ? 'Replace and request review' : 'Request review'}
                          </button>
                        </form>
                      )}
                    </>
                  )
                )}
              </>
            )}
            {reviews.filter(v => v.current).map(version)}
            {history.length > 0 && (
              <details>
                <summary>Previous versions ({history.length})</summary>
                {history.map(version)}
              </details>
            )}
            {!reviews.length && <span className="muted">No reviews requested yet.</span>}
          </>
        )}
      </div>
    </section>
  );
}
