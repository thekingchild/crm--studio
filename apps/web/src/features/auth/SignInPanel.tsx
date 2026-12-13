import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { SignInDirectory, SignInPreview, SignInDraft } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from './AuthContext.js';
import { useToast } from '../../components/ui.js';

const base = '/api/v1/auth/sign-in-policy';
export function SignInPanel() {
  const { session } = useAuth();
  const { toast } = useToast();
  const directory = useQuery({ queryKey: ['sign-in-policy', session!.workspace.id], queryFn: () => apiFetch<SignInDirectory>(base), gcTime: 0, retry: false });
  const reload = async (message: string) => {
    toast(message);
    await directory.refetch();
  };
  return (
    <section className="sblock">
      <h2>Workspace sign-in policy</h2>
      <p>Applies to staff password and Google sign-in, including active sessions. Client portal users and API keys keep their own authentication.</p>
      {directory.isError ? (
        <button className="btn btn-secondary" onClick={() => void directory.refetch()}>
          Retry loading policy
        </button>
      ) : directory.data ? (
        <Editor key={directory.data.policy.revision} data={directory.data} reload={reload} />
      ) : (
        <p>Loading policy…</p>
      )}
    </section>
  );
}
function Editor({ data, reload }: { data: SignInDirectory; reload: (message: string) => Promise<void> }) {
  const { session } = useAuth();
  const { policy, roles, members, connection } = data;
  const [roleIds, setRoles] = useState(roles.filter(r => policy.deadlines[r.id]).map(r => r.id));
  const [days, setDays] = useState('7');
  const [network, setNetwork] = useState(!!policy.networks.length);
  const [ranges, setRanges] = useState(policy.networks.join('\n'));
  const [confirmedAddress, confirm] = useState('');
  const [rehearsal, setProof] = useState('');
  const [selected, select] = useState('');
  const [password, setPassword] = useState('');
  const draft: SignInDraft = {
    revision: policy.revision,
    roleIds,
    graceDays: days === '' ? -1 : Number(days),
    networks: network ? ranges.trim().split(/[\\s,]+/) : [],
  };
  const active = network || !!roleIds.length;
  const preview = useMutation({
    mutationFn: () => apiFetch<SignInPreview>(base + '/preview', { method: 'POST', body: JSON.stringify(draft) }),
  });
  const save = useMutation({
    mutationFn: () => apiFetch(base, { method: 'PUT', body: JSON.stringify({ draft, ticket: preview.data?.ticket, rehearsal, confirmedAddress }) }),
    onSuccess: () => reload('Sign-in policy saved'),
  });
  const reset = useMutation({
    mutationFn: () => apiFetch(base + '/reset/' + selected, { method: 'POST', body: JSON.stringify({ password }) }),
    onSettled: () => setPassword(''),
    onSuccess: () => {
      select('');
      preview.reset();
      return reload('Authenticator reset and staff sessions revoked');
    },
  });
  const result = preview.data;
  const busy = preview.isPending || save.isPending || reset.isPending;
  const roleName = (id: string) => roles.find(r => r.id === id)?.name;
  return (
    <div className="col" style={{ gap: 16, minWidth: 0 }}>
      <fieldset
        disabled={busy}
        style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
        onChange={() => {
          preview.reset();
          save.reset();
          confirm('');
        }}
      >
        <legend>
          <strong>Require two-factor authentication by role</strong>
        </legend>
        <div style={{ display: 'grid', gap: 10, marginBlock: 12, gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,210px),1fr))' }}>
          {roles.map(role => (
            <label key={role.id}>
              <input
                type="checkbox"
                checked={roleIds.includes(role.id)}
                onChange={e => setRoles(e.target.checked ? [...roleIds, role.id] : roleIds.filter(id => id !== role.id))}
              />{' '}
              {role.name}
              {policy.deadlines[role.id] && <div className="muted">Deadline {new Date(policy.deadlines[role.id]!).toLocaleString()}</div>}
            </label>
          ))}
        </div>
        <label>
          Grace days for newly selected roles
          <input
            className="input"
            style={{ maxWidth: 110, marginLeft: 8 }}
            type="number"
            min={0}
            max={30}
            value={days}
            onChange={e => setDays(e.target.value)}
          />
        </label>
        <p className="muted">Choose 0 for immediate enrollment. Existing deadlines stay in place. Staff joining a role inherit its deadline.</p>
        <label>
          <input type="checkbox" checked={network} onChange={e => setNetwork(e.target.checked)} /> Restrict staff to approved networks
        </label>
        {network && (
          <div className="col" style={{ gap: 10, marginTop: 10 }}>
            <label>
              Allowed networks in CIDR notation
              <textarea className="input" rows={3} placeholder="192.0.2.0/24" value={ranges} onChange={e => setRanges(e.target.value)} />
            </label>
            <span>
              Socket peer {connection.peer ?? 'unknown'} · {connection.source ?? 'unverified'} · Client address {connection.address ?? 'unknown'}
            </span>
            {connection.problem ? (
              <div role="alert">{connection.problem}</div>
            ) : (
              <span className="muted">
                Verify the client address independently. Behind a proxy, confirm it overwrites X-Real-IP and only the final proxy can reach the API.
              </span>
            )}
          </div>
        )}
      </fieldset>
      <div>
        <button
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => {
            save.reset();
            preview.mutate();
          }}
        >
          Preview impact
        </button>
      </div>
      {preview.error && <p role="alert">{preview.error.message}</p>}
      {result && (
        <div className="panel col" style={{ padding: 16, gap: 12, minWidth: 0, overflowWrap: 'anywhere' }}>
          <strong>Sign-in impact</strong>
          <div>
            {result.affected} staff in selected roles · {result.unenrolled} without an authenticator · {result.blocked} limited to enrollment immediately
          </div>
          {network && <div>All staff, including owners, will need an approved network. Only your current connection has been checked.</div>}
          {roleIds.map(id => (
            <div key={id}>
              {roleName(id)} · {new Date(result.deadlines[id]!).toLocaleString()}
              <div className="muted">
                {members
                  .filter(m => m.roleId === id && !m.enrolled)
                  .map(m => m.name)
                  .join(', ') || 'No pending enrollments'}
              </div>
            </div>
          ))}
          {result.problems.map(problem => (
            <div key={problem} role="alert">
              {problem}
            </div>
          ))}
          {!result.problems.length && (
            <>
              {active ? (
                <>
                  <strong>Rehearse owner recovery</strong>
                  <div>Run this command inside the API container. It tests recovery and rolls back the changes. Paste the proof within 15 minutes.</div>
                  <code style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'all' }}>
                    node dist/recover-owner.js rehearse {session!.workspace.id} {session!.user.id}
                  </code>
                  <label>
                    Recovery rehearsal proof
                    <input className="input" type="password" autoComplete="off" value={rehearsal} onChange={e => setProof(e.target.value)} />
                  </label>
                  {network && (
                    <label>
                      Confirm your client IP address
                      <input className="input" value={confirmedAddress} onChange={e => confirm(e.target.value)} />
                    </label>
                  )}
                </>
              ) : (
                <div>This removes all workspace sign-in requirements. Staff who enrolled will keep their authenticators.</div>
              )}
              <div>
                <button
                  className="btn btn-primary"
                  disabled={busy || (active && !rehearsal.trim()) || (network && confirmedAddress.trim() !== connection.address)}
                  onClick={() => save.mutate()}
                >
                  Save sign-in policy
                </button>
              </div>
            </>
          )}
          {save.error && <p role="alert">{save.error.message}</p>}
        </div>
      )}
      <details>
        <summary>Recover a staff authenticator</summary>
        <p>
          Verify the member’s identity independently. Resetting their authenticator signs them out everywhere. Their role’s enrollment deadline still applies.
          Owner recovery requires the API server.
        </p>
        <form
          className="col"
          style={{ gap: 12 }}
          onSubmit={e => {
            e.preventDefault();
            reset.mutate();
          }}
        >
          <label>
            Enrolled staff member
            <select
              className="input"
              value={selected}
              required
              onChange={e => {
                select(e.target.value);
                setPassword('');
              }}
            >
              <option value="">Select a member</option>
              {members
                .filter(m => m.enrolled && !m.owner)
                .map(m => (
                  <option key={m.id} value={m.id}>
                    {m.name} · {roleName(m.roleId)}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Current owner password
            <input type="password" className="input" autoComplete="current-password" value={password} required onChange={e => setPassword(e.target.value)} />
          </label>
          {reset.error && <div role="alert">{reset.error.message}</div>}
          <div>
            <button className="btn btn-secondary" disabled={busy || !selected || !password}>
              Reset authenticator and revoke sessions
            </button>
          </div>
        </form>
      </details>
    </div>
  );
}
