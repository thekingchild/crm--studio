import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import type { AutomationAction, FlowProgress, ReviewPolicy, ReviewPolicyInput, StepReview } from '@crm-studio/shared';
import { useAuth } from '../auth/AuthContext.js';
import { apiFetch } from '../../lib/api.js';

const path = '/api/v1/automations/review-policies';
function usePolicies() {
  const { session } = useAuth();
  return useQuery({
    queryKey: ['automations', 'policies', session?.workspace.id],
    queryFn: () => apiFetch<{ policies: ReviewPolicy[]; reviewers: { id: string; name: string }[] }>(path),
  });
}
const empty: ReviewPolicyInput = { name: '', reviewerId: '', timeoutHours: 24, onReject: 'cancel', version: 0 };
export function ApprovalPolicies() {
  const query = usePolicies();
  const [policy, set] = useState(empty);
  const { session } = useAuth();
  const save = useMutation({
    mutationFn: () => apiFetch(path, { method: 'POST', body: JSON.stringify(policy) }),
    onSuccess: async () => {
      set(empty);
      await query.refetch();
    },
  });
  return (
    <details className="panel" style={{ padding: 14, marginBottom: 12 }}>
      <summary style={{ cursor: 'pointer' }}>Workflow approval policies ({query.data?.policies.length ?? 0})</summary>
      <p>
        Choose an active workflow reviewer other than the workflow publisher. A policy change invalidates pending requests for older versions. Update and
        republish affected workflows.
      </p>
      {query.data?.policies.map(p => (
        <div className="row" style={{ flexWrap: 'wrap', marginBottom: 8 }} key={p.id}>
          <strong>
            {p.name} · v{p.version}
          </strong>
          <span>
            {query.data.reviewers.find(m => m.id === p.reviewerId)?.name ?? 'Reviewer unavailable'} · {p.timeoutHours} hours ·{' '}
            {p.onReject === 'skip' ? 'Skip on rejection' : 'Cancel on rejection'}
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => set({ id: p.id, name: p.name, version: p.version, reviewerId: p.reviewerId, timeoutHours: p.timeoutHours, onReject: p.onReject })}
          >
            Edit policy
          </button>
        </div>
      ))}
      <form
        className="col"
        style={{ gap: 10 }}
        onSubmit={e => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="grid2">
          <label>
            Policy name
            <input className="input" required minLength={2} maxLength={100} value={policy.name} onChange={e => set({ ...policy, name: e.target.value })} />
          </label>
          <label>
            Responsible reviewer
            <select className="input" required value={policy.reviewerId} onChange={e => set({ ...policy, reviewerId: e.target.value })}>
              <option value="">Choose a reviewer</option>
              {query.data?.reviewers.map(r => (
                <option key={r.id} value={r.id}>
                  {r.name}
                  {r.id === session?.user.id ? ' (you)' : ''}
                </option>
              ))}
            </select>
          </label>
          <label>
            Timeout in hours
            <input
              className="input"
              type="number"
              min={1}
              max={720}
              required
              value={policy.timeoutHours}
              onChange={e => set({ ...policy, timeoutHours: Number(e.target.value) })}
            />
          </label>
          <label>
            On rejection
            <select className="input" value={policy.onReject} onChange={e => set({ ...policy, onReject: e.target.value === 'skip' ? 'skip' : 'cancel' })}>
              <option value="cancel">Cancel the workflow</option>
              <option value="skip">Skip just this action and continue</option>
            </select>
          </label>
        </div>
        <small>Expired requests cancel the run. Workflow approval never authorizes a financial transaction.</small>
        <div className="row">
          <button type="submit" className="btn btn-primary btn-sm" disabled={save.isPending}>
            {policy.id ? 'Save new policy version' : 'Create approval policy'}
          </button>
          {policy.id && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => set(empty)}>
              Cancel edit
            </button>
          )}
        </div>
        {(save.error || query.error) && <span role="alert">{save.error?.message ?? query.error?.message}</span>}
      </form>
    </details>
  );
}
export function ApprovalGate({ value, onChange }: { value: AutomationAction['approval']; onChange: (a: AutomationAction['approval']) => void }) {
  const query = usePolicies();
  const { session } = useAuth();
  const policies = query.data?.policies ?? [];
  const current = policies.find(p => p.id === value?.policyId && p.version === value.version);
  return (
    <div className="col" style={{ gap: 6, marginBottom: 12 }}>
      <label>
        Approval before this action
        <select
          className="input"
          value={value ? (current?.id ?? 'stale') : ''}
          onChange={e => {
            const p = policies.find(p => p.id === e.target.value);
            onChange(p ? { policyId: p.id, version: p.version, request: value?.request ?? '' } : undefined);
          }}
        >
          <option value="">No approval required</option>
          {value && !current && (
            <option disabled value="stale">
              Policy changed. Choose a current version.
            </option>
          )}
          {policies.map(p => (
            <option key={p.id} value={p.id} disabled={p.reviewerId === session?.user.id}>
              {p.name} · v{p.version} · {query.data?.reviewers.find(r => r.id === p.reviewerId)?.name ?? 'Unavailable'}
            </option>
          ))}
        </select>
      </label>
      {!policies.length && <small>Create a policy above the editor to pause for review.</small>}
      {value && (
        <label>
          Request for the reviewer
          <input required maxLength={500} className="input" value={value.request} onChange={e => onChange({ ...value, request: e.target.value })} />
        </label>
      )}
      {current && (
        <small>
          Wait up to {current.timeoutHours} hours. Rejection will {current.onReject === 'skip' ? 'skip this action' : 'cancel the run'}.
        </small>
      )}
    </div>
  );
}
export function ReviewCard({ review: r, run, refresh }: { review: StepReview; run: FlowProgress; refresh: () => Promise<unknown> }) {
  const { session } = useAuth();
  const [comment, set] = useState('');
  const decide = useMutation({
    mutationFn: (decision: 'approve' | 'reject') =>
      apiFetch('/api/v1/automations/executions/' + run.id + '/decision', {
        method: 'POST',
        body: JSON.stringify({ decision, comment, revision: run.revision, requestId: r.id }),
      }),
    onSettled: async () => {
      await refresh();
    },
  });
  return (
    <div className="col" style={{ gap: 8, padding: 12, background: 'var(--surface-2)', borderRadius: 'var(--r)', overflowWrap: 'anywhere' }}>
      <strong>
        {r.policy.name} · v{r.policy.version} · Action {r.step + 1}
      </strong>
      <div>{r.request}</div>
      <small>
        {r.reviewerName} ·{' '}
        {r.decision
          ? { approve: 'Approved', reject: 'Rejected', cancel: 'Cancelled' }[r.decision] + ' · ' + new Date(r.decidedAt!).toLocaleString()
          : 'Due ' + new Date(r.expiresAt).toLocaleString()}
      </small>
      {r.comment && <span>{r.comment}</span>}
      <details open={!r.decision}>
        <summary>Requested action · {r.action.replaceAll('_', ' ')}</summary>
        {r.recipients.length > 0 && <p>{r.recipients.join(', ')}</p>}
        <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 230, overflow: 'auto' }}>{JSON.stringify(r.preview, null, 2)}</pre>
      </details>
      {run.state === 'approval' && !r.decision && session?.user.id === r.policy.reviewerId && (
        <>
          <label>
            Decision note
            <input className="input" maxLength={1000} value={comment} onChange={e => set(e.target.value)} />
          </label>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary btn-sm" disabled={decide.isPending} onClick={() => decide.mutate('approve')}>
              Approve action
            </button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={decide.isPending} onClick={() => decide.mutate('reject')}>
              {r.policy.onReject === 'skip' ? 'Reject and skip action' : 'Reject and cancel run'}
            </button>
          </div>
        </>
      )}
      {decide.error && <span role="alert">{decide.error.message}</span>}
    </div>
  );
}
