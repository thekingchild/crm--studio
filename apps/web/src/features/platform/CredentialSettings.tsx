import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { rotationFields, type RotationTarget, type RotationField, type CredentialRotationInput } from '@crm-studio/shared';
import { apiFetch, ApiClientError } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import { useToast } from '../../components/ui.js';

const path = '/api/v1/credential-rotations';
const stateLabel = {
  active: 'In use',
  tested: 'Replacement tested',
  expired: 'Test expired',
  cutover: 'Replacement in use',
  rolled_back: 'Original restored',
  retired: 'Fallback retired',
  changed: 'Settings changed',
};
export default function CredentialSettings() {
  const { session } = useAuth();
  const [selected, select] = useState('');
  const [busy, setBusy] = useState(false);
  const query = useQuery({
    queryKey: ['credential-rotations', session?.workspace.id, session?.user.id],
    queryFn: ({ signal }) => apiFetch<{ targets: RotationTarget[] }>(path, { signal }),
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const targets = query.data?.targets ?? [];
  const target = targets.find(t => t.target === selected) ?? targets[0];
  return (
    <div className="col" style={{ gap: 16, maxWidth: 680, minWidth: 0 }}>
      <div>
        <h1>Credential rotation</h1>
        <p className="lead">Test a replacement before switching. Keep the original valid until you verify the new connection.</p>
      </div>
      {query.isFetching ? (
        <p role="status">Loading connections…</p>
      ) : query.isError ? (
        <div role="alert">
          Could not load connections.{' '}
          <button className="btn btn-secondary" onClick={() => void query.refetch()}>
            Retry
          </button>
        </div>
      ) : !target ? (
        <p>No saved credentials to rotate. Configure a connection in its settings first.</p>
      ) : (
        <>
          <label className="field">
            <span className="label">Connection</span>
            <select className="input" style={{ maxWidth: '100%' }} value={target.target} disabled={busy} onChange={e => select(e.target.value)}>
              {targets.map(t => (
                <option key={t.target} value={t.target}>
                  {t.label} · {stateLabel[t.state]}
                </option>
              ))}
            </select>
          </label>
          <RotationForm key={target.target + target.version} item={target} busy={busy} setBusy={setBusy} reload={() => void query.refetch()} />
        </>
      )}
      <p className="muted">
        To rotate backup keys, open <a href="/settings/backup">Backup &amp; Restore</a> and select Scheduler &amp; Retention → Configure S3. Manage deployment
        secrets on the server.
      </p>
    </div>
  );
}

function RotationForm({ item, busy, setBusy, reload }: { item: RotationTarget; busy: boolean; setBusy: (value: boolean) => void; reload: () => void }) {
  const { toast } = useToast();
  const [values, setValues] = useState<Partial<Record<RotationField, string>>>({});
  const [tested, setTested] = useState<{ ticket: string; version: string } | null>(null);
  const [error, setError] = useState('');
  const [confirmed, confirm] = useState(false);
  const [showReload, setReload] = useState(false);
  const fallback = item.state === 'cutover' || item.state === 'rolled_back';
  const changed = item.state === 'changed';
  const rolledBack = item.state === 'rolled_back';
  const local = item.kind === 'api_key';
  const staged = tested || item.state === 'tested' || item.state === 'expired';
  async function run(action: CredentialRotationInput['action']) {
    if (busy) return;
    const command = { target: item.target, version: tested?.version ?? item.version, confirmed: true };
    const labels = {
      test: 'Test replacement',
      activate: 'Activate replacement',
      rollback: rolledBack ? 'Restore replacement' : 'Roll back',
      retire: 'Retire fallback',
      cancel: changed ? 'Discard obsolete recovery data' : 'Cancel test',
    };
    if (
      action !== 'test' &&
      !window.confirm(
        labels[action] +
          ' for ' +
          item.label +
          '? ' +
          (action === 'retire' || changed
            ? 'This removes the saved fallback permanently.'
            : action === 'cancel'
              ? 'The active connection will stay unchanged.'
              : 'Confirm the other side is ready before switching.'),
      )
    )
      return;
    setBusy(true);
    setError('');
    setReload(false);
    try {
      const result = await apiFetch<{ ticket: string; version: string }>(path, {
        method: 'POST',
        body: JSON.stringify({
          ...command,
          action,
          ...(action === 'test' || action === 'activate' ? { values } : {}),
          ...(action === 'activate' ? { ticket: tested?.ticket } : {}),
        }),
      });
      if (action === 'test') {
        setTested(result);
        confirm(false);
      } else {
        setValues({});
        setTested(null);
        toast(action === 'cancel' ? 'Recovery data cleared' : 'Credential settings updated');
        reload();
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not confirm the result. Reload connections.');
      setReload(!(err instanceof ApiClientError) || err.status === 409 || err.status >= 500);
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} className="panel col" style={{ margin: 0, padding: 18, gap: 14, minWidth: 0, overflowWrap: 'anywhere' }}>
      <strong>{tested ? 'Replacement tested' : stateLabel[item.state]}</strong>
      <div>{item.verification}</div>
      {changed ? (
        <p>The provider settings changed outside this workflow. The saved test or fallback can no longer be applied safely. Discard it to start again.</p>
      ) : fallback ? (
        <p>
          Check that the current connection works before retiring the fallback.{' '}
          {local ? 'The inactive key cannot authenticate.' : 'Retirement removes the local copy. Revoke unused credentials at the provider separately.'}
        </p>
      ) : staged ? (
        <p role="status">
          {tested
            ? 'The checks passed. Activate this exact replacement within ten minutes. The current credential remains active until then.'
            : 'Cancel the previous test and enter the replacement again to continue here.'}
        </p>
      ) : (
        <>
          {item.fields.length > 1 && <span className="muted">Leave unchanged fields empty. Replace both SES keys together.</span>}
          {item.fields.map(field => (
            <label key={field} className="field">
              <span className="label">{rotationFields[field]}</span>
              <input
                className="input"
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                maxLength={4096}
                value={values[field] ?? ''}
                onChange={e => {
                  const next = { ...values };
                  if (e.target.value) next[field] = e.target.value;
                  else delete next[field];
                  setValues(next);
                  setError('');
                  confirm(false);
                }}
              />
            </label>
          ))}
        </>
      )}
      {!changed && (!staged || tested) && (
        <label className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
          <input type="checkbox" checked={confirmed} onChange={e => confirm(e.target.checked)} />
          <span>
            {fallback
              ? 'I verified the connection I want to keep.'
              : tested
                ? 'I am ready to switch and have a recovery path.'
                : 'I verified the new values with the provider or client and authorize the checks above.'}
          </span>
        </label>
      )}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {fallback ? (
          <>
            <button className="btn btn-secondary" disabled={!confirmed} onClick={() => void run('rollback')}>
              {rolledBack ? 'Restore replacement' : 'Roll back'}
            </button>
            <button className="btn btn-secondary" disabled={!confirmed} onClick={() => void run('retire')}>
              Retire fallback
            </button>
          </>
        ) : (
          <>
            {!changed && (!staged || tested) && (
              <button className="btn btn-primary" disabled={!confirmed || !Object.keys(values).length} onClick={() => void run(tested ? 'activate' : 'test')}>
                {tested ? 'Activate replacement' : 'Test replacement'}
              </button>
            )}
            {(changed || staged) && (
              <button className="btn btn-secondary" onClick={() => void run('cancel')}>
                {changed ? 'Discard recovery data' : 'Cancel test'}
              </button>
            )}
          </>
        )}
      </div>
      {busy && <span role="status">Checking connection…</span>}
      {error && (
        <div role="alert">
          {error}{' '}
          {showReload && (
            <button className="btn btn-secondary btn-sm" onClick={reload}>
              Reload connections
            </button>
          )}
        </div>
      )}
    </fieldset>
  );
}
