import { useMutation } from '@tanstack/react-query';
import { Cloud, CloudOff } from 'lucide-react';
import type { BackupDestination as Destination, BackupSettingsDto } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';

export function BackupDestinationField({
  settings,
  value,
  onChange,
}: {
  settings: BackupSettingsDto;
  value: Destination;
  onChange: (destination: Destination) => void;
}) {
  const probe = useMutation({ mutationFn: () => apiFetch('/api/v1/backups/destination/test', { method: 'POST' }) });
  const available = settings.s3Available;
  const Icon = available ? Cloud : CloudOff;
  return (
    <div className="col" style={{ gap: 8 }}>
      <label className="field">
        <span className="label">Backup destination</span>
        <select className="input" aria-describedby="backup-destination-status" value={value} onChange={event => onChange(event.target.value as Destination)}>
          <option value="default">Deployment storage</option>
          <option value="local">Local backup storage</option>
          <option value="s3" disabled={!available}>
            S3-compatible backup bucket
          </option>
        </select>
      </label>
      <div className="col" style={{ gap: 8, padding: 12, background: 'var(--surface-2)', borderRadius: 8, fontSize: 13, overflowWrap: 'anywhere' }}>
        <div className="row" style={{ gap: 8 }}>
          <Icon size={16} aria-hidden style={{ flexShrink: 0 }} />
          <strong id="backup-destination-status" role="status">
            {!available
              ? 'S3 backup storage is not configured'
              : probe.isPending
                ? 'Testing S3 storage…'
                : probe.isSuccess
                  ? 'S3 write, read and delete checks passed'
                  : probe.isError
                    ? 'S3 connection test failed'
                    : 'S3 configured · Untested in this session'}
          </strong>
        </div>
        {available ? (
          <>
            <div className="muted">
              {probe.isError
                ? 'Check the endpoint, bucket and permissions, then try again.'
                : 'The test writes, reads and deletes a temporary object. It leaves your saved destination unchanged.'}
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ alignSelf: 'flex-start' }}
              disabled={probe.isPending}
              onClick={() => probe.mutate()}
            >
              Test S3 destination
            </button>
          </>
        ) : (
          <>
            <div className="muted">
              {settings.destination === 's3'
                ? 'S3 is still saved. Backups will fail until you reconnect it or save another destination.'
                : 'You can keep using deployment or local storage while S3 is unavailable.'}
            </div>
            <details>
              <summary style={{ cursor: 'pointer', color: 'var(--accent)' }}>How to set up S3 backups</summary>
              <ol style={{ paddingLeft: 20, lineHeight: 1.6, marginBottom: 0 }}>
                <li>
                  In the API environment, set <code>BACKUP_S3_BUCKET</code> and <code>BACKUP_S3_REGION</code>. For a compatible provider, also set{' '}
                  <code>BACKUP_S3_ENDPOINT</code>.
                </li>
                <li>
                  Use the deployment’s AWS credentials or supply both <code>BACKUP_S3_ACCESS_KEY_ID</code> and <code>BACKUP_S3_SECRET_ACCESS_KEY</code>. Allow
                  writes, reads and deletes in the backup prefix.
                </li>
                <li>Restart the API, refresh this page, test the destination and save your selection.</li>
              </ol>
            </details>
          </>
        )}
      </div>
    </div>
  );
}
