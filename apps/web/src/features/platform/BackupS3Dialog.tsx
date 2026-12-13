import { useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Cloud, X } from 'lucide-react';
import { backupS3DraftSchema, type BackupS3Status, type BackupS3Location } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import './backup-s3.css';

const path = '/api/v1/backups/s3';
const defaults: BackupS3Location = { bucket: '', prefix: 'crm-studio', region: 'us-east-1', endpoint: '', forcePathStyle: false };
type Props = { close: () => void; saved: () => void };
export function BackupS3Dialog({ close, saved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { session } = useAuth();
  const status = useQuery({
    queryKey: ['backup-s3', session?.workspace.id, session?.user.id],
    queryFn: ({ signal }) => apiFetch<BackupS3Status>(path, { signal }),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog className="backup-s3" aria-labelledby="backup-s3-title" ref={dialog} onCancel={close}>
      <div className="modal-h">
        <Cloud size={17} />
        <h2 id="backup-s3-title">Configure S3 backups</h2>
        <button className="ibtn" type="button" aria-label="Close S3 settings" onClick={close}>
          <X size={16} />
        </button>
      </div>
      {status.isPending || status.isFetching ? (
        <p className="modal-b" role="status">
          Loading connection…
        </p>
      ) : status.isError ? (
        <div className="modal-b" role="alert">
          Cannot load the connection.{' '}
          <button className="btn btn-secondary" onClick={() => void status.refetch()}>
            Retry
          </button>
        </div>
      ) : (
        <S3Form status={status.data} reload={() => void status.refetch()} close={close} saved={saved} />
      )}
    </dialog>
  );
}

function S3Form({ status, close, saved, reload }: Props & { status: BackupS3Status; reload: () => void }) {
  const active = status.targets.find(t => t.id === status.activeId);
  const [source, setSource] = useState(active?.id ?? 'new');
  const [location, setLocation] = useState(active?.location ?? defaults);
  const [accessKeyId, setAccess] = useState('');
  const [secretAccessKey, setSecret] = useState('');
  const [tested, setTested] = useState<{ testId: string; verifiedAt: string } | null>(null);
  const [busy, setBusy] = useState<'test' | 'activate' | null>(null);
  const [error, setError] = useState('');
  const selected = status.targets.find(t => t.id === source);
  const deployment = source === 'deployment';
  const reuse = selected && location.endpoint.trim() === selected.location.endpoint;
  function reset() {
    setTested(null);
    setError('');
  }
  function changeSource(id: string) {
    setSource(id);
    setLocation(status.targets.find(t => t.id === id)?.location ?? defaults);
    setAccess('');
    setSecret('');
    reset();
  }
  async function submit() {
    const pair = accessKeyId || secretAccessKey;
    if (!deployment && (!reuse || pair) && (!accessKeyId || !secretAccessKey)) {
      setError('Enter the access key ID and secret access key together.');
      return;
    }
    const parsed = backupS3DraftSchema.safeParse(
      deployment
        ? { mode: 'deployment', version: status.version }
        : {
            mode: 'workspace',
            version: status.version,
            location,
            ...(pair ? { credentials: { accessKeyId, secretAccessKey } } : { reuseId: source }),
          },
    );
    if (!parsed.success) {
      setError('Check the bucket name, region and keys. Use letters, numbers, underscores or hyphens in prefix folders.');
      return;
    }
    setBusy(tested ? 'activate' : 'test');
    setError('');
    try {
      const draft = parsed.data;
      if (tested) {
        await apiFetch(path + '/activate', { method: 'POST', body: JSON.stringify({ draft, testId: tested.testId }) });
        saved();
      } else {
        setTested(await apiFetch(path + '/test', { method: 'POST', body: JSON.stringify({ draft }) }));
      }
    } catch (err) {
      setTested(null);
      setError(err instanceof Error ? err.message : 'Could not connect to S3.');
    } finally {
      setBusy(null);
    }
  }
  function field(key: 'bucket' | 'region' | 'prefix' | 'endpoint', label: string, placeholder: string) {
    return (
      <label className="field">
        <span className="label">{label}</span>
        <input
          className="input"
          placeholder={placeholder}
          spellCheck={false}
          autoComplete="off"
          required={key !== 'endpoint'}
          value={location[key]}
          onChange={e => {
            reset();
            setLocation({ ...location, [key]: e.target.value });
          }}
        />
      </label>
    );
  }
  return (
    <form
      onSubmit={e => {
        e.preventDefault();
        void submit();
      }}
    >
      <fieldset className="modal-b" disabled={!!busy}>
        <div className="s3-summary">
          <strong>
            {active
              ? active.location.bucket + ' / ' + active.location.prefix
              : status.mode === 'disconnected'
                ? 'Reconnect S3 after restore'
                : status.deploymentAvailable
                  ? 'Deployment S3 connection'
                  : 'No S3 connection yet'}
          </strong>
          {status.verifiedAt && <span className="muted">Last verified {new Date(status.verifiedAt).toLocaleString()}</span>}
        </div>
        <label className="field">
          <span className="label">S3 connection</span>
          <select className="input" value={source} onChange={e => changeSource(e.target.value)}>
            <option value="new">New workspace connection</option>
            {status.targets.map(t => (
              <option key={t.id} value={t.id}>
                {t.id === status.activeId ? 'Current' : 'Previous'} · {t.location.bucket}/{t.location.prefix} · {t.location.endpoint || t.location.region}
              </option>
            ))}
            {status.deploymentAvailable && <option value="deployment">Deployment S3 defaults</option>}
          </select>
        </label>
        {!deployment && (
          <>
            <div className="s3-pair">
              {field('bucket', 'Bucket name', 'company-backups')}
              {field('region', 'Region', 'us-east-1')}
            </div>
            {field('prefix', 'Folder prefix', 'crm-studio')}
            {field('endpoint', 'Endpoint (optional)', 'https://account.r2.cloudflarestorage.com')}
            <span className="muted">
              Leave blank for AWS S3. For compatible providers, enter the public HTTPS origin without the bucket or path. Use region “auto” for R2.
            </span>
            <label className="field">
              <span className="label">Addressing mode</span>
              <select
                className="input"
                value={location.forcePathStyle ? 'path' : 'virtual'}
                onChange={e => {
                  reset();
                  setLocation({ ...location, forcePathStyle: e.target.value === 'path' });
                }}
              >
                <option value="virtual">Virtual hosted · bucket.endpoint</option>
                <option value="path">Path style · endpoint/bucket</option>
              </select>
            </label>
            <div className="s3-pair">
              <label className="field">
                <span className="label">Access key ID</span>
                <input
                  type="password"
                  className="input"
                  autoComplete="new-password"
                  required={!reuse || !!secretAccessKey}
                  value={accessKeyId}
                  onChange={e => {
                    reset();
                    setAccess(e.target.value);
                  }}
                />
              </label>
              <label className="field">
                <span className="label">Secret access key</span>
                <input
                  type="password"
                  className="input"
                  autoComplete="new-password"
                  required={!reuse || !!accessKeyId}
                  value={secretAccessKey}
                  onChange={e => {
                    reset();
                    setSecret(e.target.value);
                  }}
                />
              </label>
            </div>
            <span className="muted">
              {reuse
                ? 'Leave both fields empty to keep the saved keys. Enter both to rotate them.'
                : 'Use a dedicated key pair with write, read and delete access to this prefix.'}{' '}
              Keys are encrypted on the server and never shown again.
            </span>
          </>
        )}
        <details>
          <summary>Switching buckets and recovering archives</summary>
          <p>
            Choose a previous connection and test it again to switch back. Keep old buckets accessible for restores and retention. For rotation, grant the new
            pair access to existing archives.
          </p>
          <p>Store a recovery copy of the keys separately. After a fresh portable restore, reconnect S3 here.</p>
        </details>
      </fieldset>
      <div className="s3-result" aria-live="polite">
        {error ? (
          <div role="alert">
            {error}{' '}
            <button type="button" className="btn btn-ghost btn-sm" onClick={reload}>
              Reload settings
            </button>
          </div>
        ) : tested ? (
          <div role="status">
            <strong>Write, read and delete verified at {new Date(tested.verifiedAt).toLocaleTimeString()}.</strong> Activate within 10 minutes to use S3 for
            manual and scheduled backups. Your schedule stays unchanged.
          </div>
        ) : (
          <span className="muted">Test a temporary object before switching. Your current destination stays active until you confirm.</span>
        )}
      </div>
      <div className="modal-f">
        <button type="button" className="btn btn-secondary" onClick={close} disabled={busy === 'activate'}>
          Cancel
        </button>
        <span className="sp" />
        <button className="btn btn-primary" disabled={!!busy}>
          {busy === 'test' ? 'Testing…' : busy === 'activate' ? 'Activating…' : tested ? 'Activate S3' : 'Test connection'}
        </button>
      </div>
    </form>
  );
}
