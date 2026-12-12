import { Eye } from 'lucide-react';
import { FinanceRequestDetails } from './FinanceRequestDetails.js';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { financeActions, formatMoney, type FinanceAction, type FinanceInbox, type WorkspaceBootstrapPayload } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useToast } from '../../components/ui.js';
import { PolicyEditor } from '../crm/ExpenseApprovals.js';
import { useAuth } from '../auth/AuthContext.js';

const endpoint = '/api/v1/finance-approvals';
const labels = { discount: 'Discounts', credit: 'Credit issuance', refund: 'Refunds' };
type Entry = FinanceInbox['requests'][number];

function RequestCard({ r, data, inbox }: { r: Entry; data: WorkspaceBootstrapPayload; inbox: FinanceInbox }) {
  const { session } = useAuth();
  const [viewing, setViewing] = useState(false);
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState(false);
  const { toast } = useToast();
  const qc = useQueryClient();
  const a = r.approval;
  const own = a.submitterId === session?.user.id;
  const name = (id: string) => (id === 'scheduler' ? 'Scheduler' : (data.members.find(m => m.id === id)?.name ?? 'Former member'));
  const outdated = (r.status === 'pending' || r.status === 'approved') && a.version !== inbox.policies[r.action].version;
  const step = a.band.steps[a.approvedBy.length];
  const assigned =
    step?.kind === 'user'
      ? name(step.id)
      : (inbox.reviewers.find(m => m.roleId === step?.id)?.roleName ?? data.members.find(m => m.role.id === step?.id)?.role.name);
  const mutation = useMutation({
    retry: false,
    mutationFn: async (action: 'approve' | 'reject' | 'execute') => {
      if (action === 'execute') {
        const cmd = r.command;
        // Only replay the original billing routes, never arbitrary URLs from stored data.
        if (
          !cmd ||
          !['PATCH', 'POST'].includes(cmd.method) ||
          !/^\/api\/v1\/(?:(?:invoices|estimates|proposals|credit-notes)(?:\/[\da-f-]{36})?|(?:payments|credit-notes)\/[\da-f-]{36}\/refund|payments\/lump-sum|billing\/tax-credits)$/i.test(
            cmd.path,
          )
        )
          throw new Error('Repeat this action from its original screen.');
        const result = await apiFetch<{ refund?: { status?: string } }>(cmd.path, {
          method: cmd.method,
          headers: { 'X-Finance-Approval': r.id },
          body: JSON.stringify(cmd.body),
        });
        return result.refund?.status ? 'Refund status · ' + result.refund.status + '. Check Payments before taking further action.' : 'Transaction recorded';
      }
      await apiFetch(endpoint + '/' + r.id + '/decision', {
        method: 'POST',
        body: JSON.stringify({ token: a.token, decision: action, reason: reason.trim() }),
      });
      return action === 'approve' ? 'Review step approved' : 'Request rejected';
    },
    onSuccess: message => {
      toast(message);
      setViewing(false);
      setReason('');
      setConfirm(false);
    },
    onSettled: async () => {
      await qc.invalidateQueries({ queryKey: ['finance-approvals'] });
      for (const key of ['billing', 'payments', 'proposals', 'accounting']) void qc.invalidateQueries({ queryKey: [key] });
    },
  });
  const badge = (
    <span className={'badge ' + (outdated || r.status === 'rejected' ? 'red' : r.status === 'pending' ? 'amber' : r.status === 'approved' ? 'green' : 'blue')}>
      {outdated
        ? 'Policy changed'
        : r.status === 'consumed'
          ? 'Approval used'
          : r.status === 'approved'
            ? 'Approved'
            : r.status === 'rejected'
              ? 'Rejected'
              : 'Pending'}
    </span>
  );
  const review = (
    <>
      {r.decisions.map(d => (
        <div className="faint" key={d.actorId}>
          {name(d.actorId)} · {d.decision === 'approve' ? 'Approved' : 'Rejected'} · {new Date(d.at).toLocaleString()}
          {d.reason ? ' · ' + d.reason : ''}
        </div>
      ))}
      {outdated ? (
        <p>Resubmit the transaction under the current policy.</p>
      ) : (
        r.status === 'pending' && (
          <p>
            Step {a.approvedBy.length + 1} of {a.band.steps.length} · {assigned ?? 'Check reviewer access'} · Due {new Date(a.dueAt).toLocaleString()}
          </p>
        )
      )}
      {r.reviewerUnavailable && <p role="alert">No independent reviewer is available. Ask a workspace manager to check the policy and reviewer permissions.</p>}
      {r.canDecide && (
        <div className="review-actions">
          <button className="btn btn-primary" disabled={mutation.isPending} onClick={() => mutation.mutate('approve')}>
            Approve step
          </button>
          <label>
            Reason for rejection
            <input className="input" value={reason} maxLength={500} onChange={e => setReason(e.target.value)} />
          </label>
          <button className="btn btn-secondary" disabled={mutation.isPending || !reason.trim()} onClick={() => mutation.mutate('reject')}>
            Reject
          </button>
        </div>
      )}
      {mutation.error && <p role="alert">{mutation.error.message}</p>}
    </>
  );
  return (
    <article className="panel">
      <div className="review-heading">
        <h2>{r.operation}</h2>
        <strong>
          {r.currency} {formatMoney(r.amountMinor, r.currency)}
        </strong>
      </div>
      <div className="review-actions">
        {badge}
        <span>{r.customerName ?? r.customerId}</span>
        <span className="faint">
          {labels[r.action]} · v{a.version}
        </span>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          aria-haspopup="dialog"
          style={{ marginLeft: 'auto' }}
          title="View transaction details"
          onClick={() => setViewing(true)}
        >
          <Eye size={14} /> View
        </button>
      </div>
      <p>{r.description}</p>
      <p>
        Document total {formatMoney(r.documentTotalMinor, r.currency)} · Submitted by {name(a.submitterId)} · {new Date(r.createdAt).toLocaleString()}
      </p>
      {r.documentId && (
        <p className="faint">
          Document {r.documentId} · Version {r.documentVersion}
        </p>
      )}
      {viewing ? (
        <FinanceRequestDetails request={r} submitter={name(a.submitterId)} badge={badge} close={() => setViewing(false)}>
          {review}
        </FinanceRequestDetails>
      ) : (
        review
      )}
      {r.status === 'approved' &&
        !outdated &&
        (r.operation === 'Recurring invoice' ? (
          <p>Ready for the next scheduled scan.</p>
        ) : own && r.command ? (
          <div className="review-actions">
            {confirm ? (
              <>
                <span>
                  Execute this {r.action} for {r.currency} {formatMoney(r.amountMinor, r.currency)} now?
                </span>
                <button className="btn btn-primary" disabled={mutation.isPending} onClick={() => mutation.mutate('execute')}>
                  Confirm execution
                </button>
                <button className="btn btn-ghost" disabled={mutation.isPending} onClick={() => setConfirm(false)}>
                  Cancel
                </button>
              </>
            ) : (
              <button className="btn btn-primary" onClick={() => setConfirm(true)}>
                Execute approved action
              </button>
            )}
          </div>
        ) : (
          <p>The requester can now repeat the exact action from its original source.</p>
        ))}
      {r.status === 'consumed' && <p className="faint">Used {new Date(r.consumedAt!).toLocaleString()}. Check the source record for the outcome.</p>}
    </article>
  );
}

export default function FinanceApprovalsPage({ data }: { data: WorkspaceBootstrapPayload }) {
  const { can, session } = useAuth();
  const [editing, setEditing] = useState<FinanceAction>();
  const [filter, setFilter] = useState('open');
  const query = useQuery({
    queryKey: ['finance-approvals', session?.user.id],
    queryFn: () => apiFetch<FinanceInbox>(endpoint),
    refetchOnMount: 'always',
    refetchInterval: editing ? false : 30000,
  });
  const inbox = query.data;
  const rows = inbox?.requests.filter(
    r =>
      filter === 'all' ||
      (filter === 'mine'
        ? r.approval.submitterId === session?.user.id
        : filter === 'review'
          ? r.canDecide
          : (r.status === 'pending' || r.status === 'approved') && r.approval.version === inbox.policies[r.action].version),
  );
  return (
    <div className="page expense-review">
      <div className="page-head">
        <div>
          <h1>Finance approvals</h1>
          <p className="lead">Review discounts, credit issuance and refunds. Approval leaves execution and settlement pending.</p>
        </div>
        {!editing && (
          <button className="btn btn-secondary" onClick={() => void query.refetch()}>
            Refresh
          </button>
        )}
      </div>
      {query.isPending && <p>Loading requests…</p>}
      {query.error && <p role="alert">{query.error.message}</p>}
      {inbox &&
        (editing ? (
          <PolicyEditor
            key={editing}
            inbox={{ policy: inbox.policies[editing], reviewers: inbox.reviewers }}
            currency={data.workspace.defaultCurrency}
            finance={{ label: labels[editing], path: endpoint + '/policies/' + editing }}
            close={() => setEditing(undefined)}
          />
        ) : (
          <>
            {can('workspace:manage') && (
              <section className="panel">
                <h2>Approval policies</h2>
                <div className="review-actions">
                  {financeActions.map(action => (
                    <button className="btn btn-secondary" key={action} onClick={() => setEditing(action)}>
                      {labels[action]} · {inbox.policies[action].bands.length ? 'v' + inbox.policies[action].version : 'Off'}
                    </button>
                  ))}
                </div>
              </section>
            )}
            <div className="review-heading">
              <h2>Requests</h2>
              <select className="input" style={{ width: 190 }} aria-label="Filter requests" value={filter} onChange={e => setFilter(e.target.value)}>
                <option value="open">Open requests</option>
                <option value="review">Awaiting my review</option>
                <option value="mine">My submissions</option>
                <option value="all">All history</option>
              </select>
            </div>
            {rows?.length ? (
              rows.map(r => <RequestCard key={r.id} r={r} data={data} inbox={inbox} />)
            ) : (
              <section className="panel">No matching requests.</section>
            )}
          </>
        ))}
    </div>
  );
}
