import { useContext, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { editorDataSchema, type TaskRecovery } from '@crm-studio/shared';
import { OfflineEditor } from '../../components/AppAvailability.js';
import { useToast } from '../../components/ui.js';
import { ApiClientError, apiFetch } from '../../lib/api.js';
import { DeviceConflict, openTaskCopy, type DeviceTitle } from '../../lib/taskCopy.js';
import { useAuth } from '../auth/AuthContext.js';
import '../../components/editorDraft.css';

const path = '/api/v1/editor-drafts/task/new';
type Device = Awaited<ReturnType<typeof openTaskCopy>>;
type ServerCopy = TaskRecovery['draft'];

export function useTaskTitleRecovery(title: string, setTitle: (s: string) => void, submitting: boolean) {
  const { session, can } = useAuth();
  const { toast } = useToast();
  const offline = useContext(OfflineEditor);
  const owner = session?.workspace.id + ':' + session?.user.id;
  const allowed = can('tasks:read') && can('tasks:write');
  const [device, setDevice] = useState<Device | null>(null);
  const [local, setLocal] = useState<DeviceTitle | null>(null);
  const [server, setServer] = useState<ServerCopy>(null);
  const [revision, setRevision] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [attempt, retry] = useState(0);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [conflict, setConflict] = useState(false);
  const [deviceConflict, setDeviceConflict] = useState(false);
  const [usingLocal, setUsingLocal] = useState(false);
  const [usingServer, setUsingServer] = useState(false);
  const request = (method = 'GET', body?: unknown) =>
    apiFetch<TaskRecovery>(path, { method, headers: { 'X-Editor-Owner': owner }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  useEffect(() => {
    if (!allowed) return;
    let current = true;
    setLoading(true);
    setError('');
    void (async () => {
      const result = await request();
      if (!current) return;
      setServer(result.draft);
      setRevision(null);
      setReady(true);
      if (!window.isSecureContext || !navigator.locks) return;
      const store = await openTaskCopy(owner, result.deviceKey);
      const saved = await store.read();
      if (!current) return;
      setDevice(store);
      setLocal(saved);
    })()
      .catch(() => {
        if (current) setError('Could not load draft storage. You can still create a task online.');
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [owner, allowed, attempt]);

  useEffect(() => {
    if (!local) return;
    const timer = window.setTimeout(
      () => {
        setLocal(null);
        setUsingLocal(false);
        setMessage('Device copy expired.');
        void device?.read().catch(() => {});
      },
      Math.max(0, local.expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [local, device]);

  const data = { kind: 'task', version: 1, title } as const;
  function chooseLocal() {
    if (!local || local.expiresAt <= Date.now()) return;
    setTitle(local.title);
    setRevision(local.revision);
    setEnabled(true);
    setUsingLocal(true);
    setUsingServer(!!server && local.revision === server.revision);
    setDeviceConflict(false);
    setConflict(local.revision !== (server?.revision ?? null));
    setMessage('');
    setError('');
  }
  function chooseServer() {
    if (server) setTitle(server.data.title);
    setRevision(server?.revision ?? null);
    setUsingServer(!!server);
    setUsingLocal(false);
    setConflict(false);
    setMessage('');
    setError('');
  }

  async function action(op: 'save' | 'sync' | 'discard' | 'delete') {
    if (busy || submitting) return;
    if ((op === 'save' || op === 'sync') && !editorDataSchema.safeParse(data).success) {
      setError('Enter a title up to 200 characters and remove credentials.');
      return;
    }
    if (
      (op === 'discard' || op === 'delete') &&
      !window.confirm(op === 'discard' ? 'Discard the copy on this device?' : 'Discard your synced draft on the server?')
    )
      return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (op === 'save' && device) {
        const saved = await device.save(local, title, revision);
        setLocal(saved);
        setUsingLocal(true);
        setDeviceConflict(false);
        setMessage('Saved on this device for 24 hours.');
      } else if (op === 'discard' && local && device) {
        await device.discard(local);
        setLocal(null);
        setUsingLocal(false);
        setDeviceConflict(false);
        setEnabled(false);
        setMessage('Device copy discarded.');
      } else if (op === 'sync') {
        const { draft } = await request('PUT', { data, revision });
        if (!draft) throw Error();
        setServer(draft);
        setRevision(draft.revision);
        setUsingServer(true);
        setConflict(false);
        setMessage('Draft synced for 7 days. No task created.');
        if (enabled && local && usingLocal && device) {
          try {
            setLocal(await device.save(local, title, draft.revision));
          } catch (e) {
            if (e instanceof DeviceConflict) throw e;
            setError('The device copy could not be updated.');
          }
        }
      } else if (op === 'delete' && server) {
        await request('DELETE', { revision: server.revision });
        setServer(null);
        setRevision(null);
        setUsingServer(false);
        setConflict(false);
        setMessage('Synced draft discarded.');
      }
    } catch (e) {
      if (e instanceof DeviceConflict && device) {
        setLocal(await device.read().catch(() => null));
        setUsingLocal(false);
        setDeviceConflict(true);
        setError('Device copy changed in another tab. Review before saving again.');
      } else if (e instanceof ApiClientError && e.status === 409) {
        setUsingServer(false);
        setConflict(true);
        try {
          setServer((await request()).draft);
        } catch {
          setReady(false);
          setError('Reconnect and retry to compare the latest draft.');
        }
      } else setError('Unable to update the draft. Check storage, connection and access, then retry.');
    } finally {
      setBusy(false);
    }
  }

  // Only clear copies the user actually recovered or saved, and only their exact revisions.
  async function finish() {
    const results = await Promise.allSettled([
      usingLocal && device && local ? device.discard(local) : null,
      usingServer && revision ? request('DELETE', { revision }) : null,
    ]);
    if (results.some(r => r.status === 'rejected')) toast('Task created. A recovery copy may remain.');
  }
  const disabled = busy || submitting;
  const button = (text: string, click: () => void, block = false) => (
    <button type="button" className="btn btn-secondary btn-sm" disabled={disabled || block} onClick={click}>
      {text}
    </button>
  );
  const reviewFirst = (!!local && !usingLocal) || deviceConflict || conflict;
  const save = button('Save on device', () => void action('save'), reviewFirst);
  const notice = (
    <>
      {error && <span role="alert">{error}</span>}
      {message && <span role="status">{message}</span>}
    </>
  );
  const panel = allowed && (
    <>
      <section className="editor-recovery col" style={{ gap: 6 }} aria-label="Task title recovery">
        <strong>Task title drafts</strong>
        {loading ? (
          <span role="status">Checking drafts…</span>
        ) : (
          <>
            <span>Only the title is saved. Leave out private details. Sync and task creation are separate actions.</span>
            {device ? (
              <label className="row" style={{ gap: 8 }}>
                <input type="checkbox" checked={enabled} disabled={disabled} onChange={e => setEnabled(e.target.checked)} />
                Enable offline editing on this device for this task
              </label>
            ) : (
              <span>Device storage requires a secure browser with storage enabled.</span>
            )}
            {enabled && <span>Save up to 200 characters for 24 hours or until sign-out. Reopen New task online to recover.</span>}
            {local && (
              <div className="recovery-actions">
                <span>Device · {local.title}</span>
                {button('Use device title', chooseLocal)}
                {button('Discard device copy', () => void action('discard'))}
              </div>
            )}
            {deviceConflict &&
              button('Keep current title', () => {
                setUsingLocal(!!local);
                setDeviceConflict(false);
                setError('');
              })}
            {conflict && ready && (
              <div role="alert">
                The synced draft changed or expired. Compare titles before continuing.<p>This tab · {title}</p>
              </div>
            )}
            {server && (
              <div className="recovery-actions">
                <span>Server · {server.data.title}</span>
                {button('Use server title', chooseServer)}
                {button('Discard synced draft', () => void action('delete'))}
              </div>
            )}
            {conflict &&
              ready &&
              button('Keep my title', () => {
                setRevision(server?.revision ?? null);
                setConflict(false);
                setMessage('Select Sync draft to save this title.');
              })}
            <div className="recovery-actions">
              {enabled && save}
              {ready && button('Sync draft', () => void action('sync'), conflict || deviceConflict)}
              {!ready && button('Retry', () => retry(a => a + 1))}
            </div>
            {notice}
          </>
        )}
      </section>
      {enabled &&
        offline &&
        createPortal(
          <section className="editor-recovery col" style={{ gap: 10, maxWidth: 'min(360px,80vw)', padding: 16 }}>
            <label>
              Task title
              <input className="input" maxLength={200} value={title} disabled={disabled} onChange={e => setTitle(e.target.value)} />
            </label>
            {save}
            {reviewFirst && <span>Reconnect to review changes before replacing a saved copy.</span>}
            {notice}
            <span>Reconnect to sync or create the task.</span>
          </section>,
          offline,
        )}
    </>
  );
  return { panel, finish, busy: busy || conflict || deviceConflict };
}
