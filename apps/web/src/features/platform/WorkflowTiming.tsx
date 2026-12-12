import { useAuth } from '../auth/AuthContext.js';
import { ReviewCard } from './WorkflowApprovals.js';
import { useQuery, useMutation } from '@tanstack/react-query';
import { type WorkflowTiming, type FlowProgress } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';

export function TimingControls({ value, onChange }: { value?: WorkflowTiming | null; onChange: (t: WorkflowTiming | null) => void }) {
  const change = (patch: Partial<WorkflowTiming>) => {
    if (value) onChange({ ...value, ...patch });
  };
  return (
    <div className="panel col" style={{ padding: 14, gap: 10, marginTop: 12 }}>
      <label>
        <input
          type="checkbox"
          checked={!!value}
          onChange={e =>
            onChange(
              e.target.checked
                ? {
                    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                    days: [0, 1, 2, 3, 4, 5, 6],
                    opens: 0,
                    closes: 24,
                    holidays: [],
                    limit: 30,
                    stopOnReply: true,
                    stopOnClose: true,
                  }
                : null,
            )
          }
        />{' '}
        Enable branches and waits
      </label>
      {value && (
        <>
          <div className="grid2">
            <label>
              Start workflow
              <select
                className="input"
                value={value.recurringAt ? 'clock' : 'event'}
                onChange={e => change({ recurringAt: e.target.value === 'clock' ? String(value.opens).padStart(2, '0') + ':00' : undefined })}
              >
                <option value="event">On the selected event</option>
                <option value="clock">Daily on selected days</option>
              </select>
            </label>
            <label>
              Time zone
              <input className="input" list="workflow-zones" required value={value.timezone} onChange={e => change({ timezone: e.target.value })} />
            </label>
            <datalist id="workflow-zones">
              {['UTC', 'Africa/Lagos', 'America/New_York', 'Asia/Kolkata', 'Europe/London'].map(z => (
                <option key={z} value={z} />
              ))}
            </datalist>
            <label>
              Opening hour
              <input className="input" type="number" min="0" max="23" value={value.opens} onChange={e => change({ opens: Number(e.target.value) })} />
            </label>
            <label>
              Closing hour
              <input className="input" type="number" min="1" max="24" value={value.closes} onChange={e => change({ closes: Number(e.target.value) })} />
            </label>
            {value.recurringAt && (
              <>
                <label>
                  Local start time
                  <input className="input" type="time" required value={value.recurringAt} onChange={e => change({ recurringAt: e.target.value })} />
                </label>
                <label>
                  Maximum runs per version
                  <input className="input" type="number" min="1" max="365" value={value.limit} onChange={e => change({ limit: Number(e.target.value) })} />
                </label>
              </>
            )}
          </div>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day, index) => (
              <label key={day}>
                <input
                  type="checkbox"
                  checked={value.days.includes(index)}
                  onChange={e => change({ days: e.target.checked ? [...value.days, index] : value.days.filter(d => d !== index) })}
                />{' '}
                {day}
              </label>
            ))}
          </div>
          <label>
            Holidays to skip
            <input
              className="input"
              placeholder="YYYY-MM-DD, YYYY-MM-DD"
              value={value.holidays.join(',')}
              onChange={e => change({ holidays: e.target.value ? e.target.value.split(',').map(s => s.trim()) : [] })}
            />
          </label>
          {value.recurringAt && <small>Daily runs replace the event trigger and supply only scheduledDate and timezone. Use fixed recipients.</small>}
          <label>
            <input type="checkbox" checked={value.stopOnReply} onChange={e => change({ stopOnReply: e.target.checked })} />
            {value.recurringAt ? ' Stop on a reply to a workflow email' : ' Stop on a customer reply to the ticket or a workflow email'}
          </label>
          {!value.recurringAt && (
            <label>
              <input type="checkbox" checked={value.stopOnClose} onChange={e => change({ stopOnClose: e.target.checked })} /> Stop when the ticket closes
            </label>
          )}
          <small className="muted">
            The worker checks each minute. Each selected step waits after the preceding step, then runs during opening hours. The last step ends the workflow.
          </small>
        </>
      )}
    </div>
  );
}
export function ExecutionReview() {
  const { session, can } = useAuth();
  const manager = can('workspace:manage');
  const query = useQuery({
    queryKey: ['automations', 'executions', session?.workspace.id, session?.user.id, manager],
    queryFn: () => apiFetch<{ executions: FlowProgress[] }>('/api/v1/automations/executions'),
    refetchInterval: 15000,
  });
  const close = useMutation({
    mutationFn: (item: FlowProgress) =>
      apiFetch('/api/v1/automations/executions/' + item.id + '/cancel', { method: 'POST', body: JSON.stringify({ revision: item.revision }) }),
    onSettled: async () => {
      await query.refetch();
    },
  });
  return (
    <div className="panel col" style={{ padding: 14, gap: 10 }}>
      <div className="row">
        <strong>{manager ? 'Scheduled and branching runs' : 'Requests assigned to you'}</strong>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void query.refetch()}>
          Refresh runs
        </button>
      </div>
      {query.isLoading ? (
        <span>Loading runs…</span>
      ) : query.error ? (
        <span role="alert">{query.error.message}</span>
      ) : !query.data?.executions.length ? (
        <span>{manager ? 'No timed runs yet.' : 'No pending approvals.'}</span>
      ) : (
        query.data.executions.map(item => (
          <div key={item.id} className="col" style={{ gap: 5, borderTop: '1px solid var(--border)', paddingTop: 8 }}>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <strong>
                {item.name} · v{item.version}
              </strong>
              <span className={`badge ${item.state === 'review' || item.state === 'failed' ? 'amber' : item.state === 'completed' ? 'green' : 'blue'}`}>
                {item.state}
              </span>
              <span>
                {item.completed.length} of {item.path.length} steps
              </span>
              {item.state === 'waiting' && <span>Next check {new Date(item.dueAt).toLocaleString()}</span>}
              {manager && ['approval', 'waiting', 'review', 'failed'].includes(item.state) && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={close.isPending}
                  onClick={() => {
                    if (window.confirm('Cancel all remaining steps? This will not reverse completed actions.')) close.mutate(item);
                  }}
                >
                  {item.state === 'waiting' || item.state === 'approval' ? 'Cancel run' : 'Close review'}
                </button>
              )}
            </div>
            <small>
              {new Date(item.startedAt).toLocaleString()} · {item.path[item.cursor] !== undefined ? 'Action ' + (item.path[item.cursor]! + 1) + ' · ' : ''}
              {item.reason}
            </small>
            {item.reviews?.map(r => (
              <ReviewCard key={r.id} review={r} run={item} refresh={query.refetch} />
            ))}
            {item.state === 'review' && <small>Verify delivery with the provider before sending again. Automatic retries are disabled.</small>}
          </div>
        ))
      )}
      {close.error && <span role="alert">{close.error.message}</span>}
    </div>
  );
}
