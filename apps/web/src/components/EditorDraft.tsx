import { useLayoutEffect, useEffect, useRef, useState } from 'react';
import { editorDataSchema, type EditorData, type EditorDraft } from '@crm-studio/shared';
import { apiFetch, ApiClientError } from '../lib/api.js';
import { useAuth } from '../features/auth/AuthContext.js';
import { useToast } from './ui.js';
import './editorDraft.css';

type Phase = 'loading' | 'ready' | 'offer' | 'saving' | 'submitting' | 'discarding' | 'conflict' | 'failed' | 'changed' | 'unavailable';
interface State {
  phase: Phase;
  copy: EditorDraft | null;
  baseline: string;
  error?: string;
}
type Slot = { path: string; owner: string; initial: string; revision: string | null; busy: boolean };
type Result = { draft: EditorDraft | null; source?: string | null; unavailableRevision?: string };

const pending = new Set<Slot>();
export function confirmEditorExit() {
  if ([...pending].some(s => s.busy)) return window.confirm('A save is still in progress. Leave before the result is known?');
  return !pending.size || window.confirm('Leave without saving your latest changes? The last recovery copy will remain available.');
}

function request(slot: Slot, method = 'GET', body?: unknown) {
  return apiFetch<Result>(slot.path, { method, headers: { 'X-Editor-Owner': slot.owner }, body: JSON.stringify(body), signal: AbortSignal.timeout(12000) });
}

function statusMessage({ phase, copy, error }: State, dirty: boolean) {
  switch (phase) {
    case 'loading':
      return 'Checking for a recovery copy…';
    case 'saving':
      return 'Saving recovery copy…';
    case 'discarding':
      return 'Discarding…';
    case 'submitting':
      return 'Checking revision and submitting…';
    case 'failed':
      return error;
    case 'unavailable':
      return 'The customer or recipient changed. Discard the unavailable copy to start again.';
    case 'changed':
      return 'The original document changed. Reopen it before applying your edits.';
    case 'conflict':
      return copy ? 'Another tab saved a newer version. Your changes are still here.' : 'The recovery copy was removed or expired. Saving paused.';
    case 'offer':
      return 'A private recovery copy is available.';
    case 'ready':
      return dirty ? 'Unsaved changes' : copy ? 'Private copy saved' : 'Changes autosave privately for 7 days.';
  }
}

function errorText(error: unknown) {
  if (error instanceof ApiClientError) {
    if (error.status === 401) return 'Session expired. Sign in again to recover the last saved copy.';
    if (error.status === 403 || error.status === 404) return 'Recovery is unavailable for this account or record. Check your access.';
    if (error.status === 400 || error.status === 413) return 'Could not save this input. Check field lengths and remove credentials or unsupported content.';
  }
  return 'Recovery is unavailable. Keep this editor open and retry.';
}

function snapshot(data: EditorData) {
  // Ignore property ordering when comparing a PostgreSQL JSON value to the editor.
  return JSON.stringify(data, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value,
  );
}

// Show only changed inputs. Random row and block keys differ on every new form.
function fields(value: unknown, path = '', result = new Map<string, string>()) {
  if (value != null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (['id', 'key', 'kind', 'version', 'sourceUpdatedAt'].includes(key)) continue;
      const label = Array.isArray(value) ? String(Number(key) + 1) : key.replace(/([A-Z])/g, ' $1').toLowerCase();
      fields(item, (path + ' ' + label).trim(), result);
    }
  } else result.set(path, typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value ?? ''));
  return result;
}
export function DraftComparison({ local, saved }: { local: EditorData; saved: EditorData }) {
  const left = fields(local),
    right = fields(saved);
  const changes = [...new Set([...left.keys(), ...right.keys()])].filter(key => left.get(key) !== right.get(key));
  if (!changes.length) return <p>These versions have the same visible values.</p>;
  return (
    <div className="recovery-compare" role="region" aria-label="Changed fields" tabIndex={0}>
      {changes.map(field => (
        <div key={field}>
          <strong>{field.charAt(0).toUpperCase() + field.slice(1)}</strong>
          <dl>
            <div>
              <dt>This tab</dt>
              <dd>{left.get(field) || '—'}</dd>
            </div>
            <div>
              <dt>Saved copy</dt>
              <dd>{right.get(field) || '—'}</dd>
            </div>
          </dl>
        </div>
      ))}
    </div>
  );
}

export function useEditorDraft<T extends EditorData>(target: string | null, data: T, restore: (saved: T) => void) {
  const { session } = useAuth();
  const { toast } = useToast();
  const owner = session?.workspace.id + ':' + session?.user.id;
  const path = target ? '/api/v1/editor-drafts/' + data.kind + '/' + encodeURIComponent(target) : '';
  const text = path ? snapshot(data) : '';
  const active = useRef<Slot | null>(null);
  const [state, set] = useState<State>({ phase: 'loading', baseline: '', copy: null });
  const { phase, copy, baseline } = state;
  const dirty = !!path && baseline !== text;
  const source = 'sourceUpdatedAt' in data ? (data.sourceUpdatedAt ?? null) : null;

  async function load(slot: Slot, mode: 'open' | 'conflict' | 'retry') {
    try {
      const result = await request(slot);
      if (active.current !== slot) return;
      if (result.unavailableRevision) {
        slot.revision = result.unavailableRevision;
        set(s => ({ ...s, phase: 'unavailable', copy: null }));
        return;
      }
      const draft = result.draft;
      if (draft && (draft.data.kind !== data.kind || !editorDataSchema.safeParse(draft.data).success)) throw Error();
      const changed =
        draft && draft.data.kind !== 'email' && draft.data.kind !== 'task' && ((draft.data.sourceUpdatedAt ?? null) !== source || result.source !== source);
      const conflict = mode === 'conflict' || (mode === 'retry' && slot.revision !== null && slot.revision !== draft?.revision);
      const offer = !!draft && (mode === 'open' || slot.revision === null);
      slot.revision = draft?.revision ?? null;
      set(s => ({ ...s, copy: draft, phase: changed ? 'changed' : conflict ? 'conflict' : offer ? 'offer' : 'ready' }));
    } catch (e) {
      if (active.current === slot) set(s => ({ ...s, phase: 'failed', error: errorText(e) }));
    }
  }
  useLayoutEffect(() => {
    if (!path) return;
    const slot: Slot = { path, owner, initial: text, revision: null, busy: false };
    active.current = slot;
    set({ phase: 'loading', baseline: text, copy: null });
    void load(slot, 'open');
    return () => {
      pending.delete(slot);
      active.current = null;
    };
  }, [path, owner]);
  const busy = phase === 'submitting' || phase === 'saving' || phase === 'discarding';
  useLayoutEffect(() => {
    const slot = active.current;
    if (!slot || (!dirty && !busy)) return;
    pending.add(slot);
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      pending.delete(slot);
      window.removeEventListener('beforeunload', warn);
    };
  }, [dirty, busy, path, owner]);
  async function problem(slot: Slot, e: unknown) {
    if (active.current !== slot) return;
    if (e instanceof ApiClientError && e.code === 'DRAFT_CONFLICT') {
      await load(slot, 'conflict');
    } else set(s => ({ ...s, phase: e instanceof ApiClientError && e.code === 'DOCUMENT_CHANGED' ? 'changed' : 'failed', error: errorText(e) }));
  }
  async function save(submit = false) {
    const slot = active.current;
    if (!slot || slot.busy || active.current?.path !== path || phase !== 'ready') return false;
    const valid = editorDataSchema.safeParse(data);
    if (!valid.success) {
      set(s => ({
        ...s,
        phase: 'failed',
        error:
          valid.error.issues[0]?.code === 'custom'
            ? 'Remove credentials before saving. Your latest changes are only in this tab.'
            : 'Check the recovery fields and remove unsupported content. Your changes are still in the editor.',
      }));
      return false;
    }
    slot.busy = true;
    set(s => ({ ...s, phase: submit ? 'submitting' : 'saving' }));
    try {
      const { draft } = await request(slot, 'PUT', { revision: slot.revision, data: valid.data });
      if (active.current !== slot) return false;
      if (!draft) throw new Error('Missing draft acknowledgement');
      slot.revision = draft.revision;
      set({ phase: submit ? 'submitting' : 'ready', baseline: text, copy: draft });
      return true;
    } catch (e) {
      await problem(slot, e);
      return false;
    } finally {
      slot.busy = false;
    }
  }
  useEffect(() => {
    if (!dirty || phase !== 'ready') return;
    const timer = window.setTimeout(() => void save(), 850);
    return () => window.clearTimeout(timer);
  }, [text, phase, dirty, path]);
  function resume() {
    set(s => ({ ...s, phase: 'ready' }));
  }
  async function finish() {
    const slot = active.current;
    if (!slot?.revision) return;
    try {
      await request(slot, 'DELETE', { revision: slot.revision });
    } catch {
      toast('Action completed. A recovery copy may remain. Check the record before reusing it.');
    }
    if (active.current === slot) {
      slot.revision = null;
      set({ phase: 'ready', baseline: slot.initial, copy: null });
    }
  }
  async function discard() {
    const slot = active.current;
    if (!slot || slot.busy || !window.confirm('Discard this recovery copy? This cannot be undone.')) return;
    slot.busy = true;
    set(s => ({ ...s, phase: 'discarding' }));
    try {
      if (slot.revision) await request(slot, 'DELETE', { revision: slot.revision });
      if (active.current !== slot) return;
      slot.revision = null;
      if (phase === 'ready') restore(JSON.parse(slot.initial) as T);
      set({ phase: 'ready', baseline: slot.initial, copy: null });
    } catch (e) {
      await problem(slot, e);
    } finally {
      slot.busy = false;
    }
  }
  function recover() {
    if (!copy || !active.current) return;
    if (dirty && !window.confirm('Replace the changes in this tab with the saved version?')) return;
    restore(copy.data as T);
    set({ phase: 'ready', baseline: snapshot(copy.data), copy });
  }
  const compare = phase === 'offer' || phase === 'conflict' || phase === 'changed';
  const panel = path ? (
    <section className="editor-recovery" aria-label="Private recovery copy">
      <div className="recovery-actions">
        <span role={phase === 'failed' || phase === 'conflict' || phase === 'changed' || phase === 'unavailable' ? 'alert' : 'status'}>
          {statusMessage(state, dirty)}
          {copy && !busy && ' · ' + new Date(copy.updatedAt).toLocaleString()}
        </span>
        {phase === 'failed' && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              const slot = active.current;
              if (!slot) return;
              set(s => ({ ...s, phase: 'loading' }));
              void load(slot, 'retry');
            }}
          >
            Retry
          </button>
        )}
        {phase === 'ready' && dirty && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void save()}>
            Save recovery copy
          </button>
        )}
        {compare && copy && phase !== 'changed' && (
          <button type="button" className="btn btn-primary btn-sm" onClick={recover}>
            {phase === 'offer' ? 'Recover' : 'Use saved version'}
          </button>
        )}
        {phase === 'conflict' && !copy && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              set(s => ({ ...s, phase: 'ready', baseline: '' }));
            }}
          >
            Start a new copy
          </button>
        )}
        {(copy || dirty || phase === 'unavailable') && !busy && phase !== 'conflict' && phase !== 'loading' && phase !== 'failed' && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void discard()}>
            Discard copy
          </button>
        )}
      </div>
      {compare && copy && (
        <details>
          <summary>Compare versions</summary>
          <DraftComparison local={data} saved={copy.data} />
        </details>
      )}
    </section>
  ) : null;
  return {
    panel,
    blocked: phase !== 'ready',
    submitting: phase === 'submitting',
    prepare: () => save(true),
    resume,
    finish,
    mayClose: () => phase !== 'submitting' && confirmEditorExit(),
  };
}
