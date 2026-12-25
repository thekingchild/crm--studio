import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  FileText,
  Globe2,
  HardDrive,
  Images,
  LayoutGrid,
  Link2,
  List,
  LockKeyhole,
  Presentation,
  Search,
  Settings2,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { mediaExtensions, mediaQuery, type MediaItem, type MediaPage as Page, type MediaQuery } from '@crm-studio/shared';
import { ModalSurface } from '../../components/ModalSurface.js';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import './media.css';

const endpoint = '/api/v1/media';
const MiB = 1024 * 1024;
const views = { all: 'All files', personal: 'Personal', team: 'Team', public: 'Public' };
function size(n: number) {
  const i = Math.min(4, Math.floor(Math.log(Math.max(1, n)) / Math.log(1024)));
  return Number((n / 1024 ** i).toFixed(2)) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][i];
}
function visual(file: MediaItem) {
  if (file.mimeType.startsWith('image/')) return <img loading="lazy" alt="" src={file.downloadUrl + '?preview=1'} />;
  const type = file.name.split('.').at(-1)!.toUpperCase();
  const sheet = ['XLSX', 'CSV', 'ODS'].includes(type);
  const slides = ['PPTX', 'ODP'].includes(type);
  const Icon = sheet ? FileSpreadsheet : slides ? Presentation : FileText;
  return (
    <span className="ml-type" style={{ color: sheet ? 'var(--green)' : slides ? 'var(--amber)' : type === 'PDF' ? 'var(--red)' : 'var(--blue)' }}>
      <Icon size={36} strokeWidth={1.5} />
      {type}
    </span>
  );
}
function audience(f: MediaItem, teams: Page['teams']) {
  if (f.visibility === 'team')
    return (
      <>
        <Users size={13} />
        {teams.find(t => t.id === f.teamId)?.name ?? 'Team'}
      </>
    );
  return f.publicUrl ? (
    <>
      <Globe2 size={13} />
      Public
    </>
  ) : (
    <>
      <LockKeyhole size={13} />
      Private
    </>
  );
}
function CopyLink({ url }: { url: string }) {
  const { toast } = useToast();
  return (
    <button
      className="ibtn"
      aria-label="Copy public URL"
      title="Copy public URL"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(url);
          toast('Public URL copied');
        } catch {
          window.prompt('Copy public URL', url);
        }
      }}
    >
      <Link2 size={16} />
    </button>
  );
}
type Dialog = 'upload' | 'limit' | MediaItem;
function MediaDialog({ dialog, data, close, refresh }: { dialog: Dialog; data: Page; close: () => void; refresh: (uploaded?: boolean) => void }) {
  const file = typeof dialog === 'object' ? dialog : null;
  const { can } = useAuth();
  const { toast } = useToast();
  const [files, setFiles] = useState<File[]>([]);
  const [target, setTarget] = useState(file?.teamId ?? file?.visibility ?? 'private');
  const [limit, setLimit] = useState(data.usage.limitBytes === null ? '' : String(data.usage.limitBytes / MiB));
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const action = dialog === 'limit' ? 'Storage limit' : dialog === 'upload' ? 'Upload files' : deleting ? 'Delete file' : 'File details';
  const allowed = can('media:write') && (!file || file.mine);
  const publish = can('media:publish');
  const sharing = target === 'private' || target === 'public' ? { visibility: target } : { visibility: 'team', teamId: target };
  async function submit() {
    setError('');
    setBusy('Saving…');
    try {
      if (dialog === 'limit') {
        const limitBytes = limit === '' ? null : Math.round(Number(limit) * MiB);
        if (limitBytes !== null && (!Number.isSafeInteger(limitBytes) || limitBytes < 0)) throw new Error('Enter a valid limit.');
        await apiFetch(endpoint + '/limit', { method: 'PUT', body: JSON.stringify({ limitBytes }) });
        toast('Workspace limit saved');
      } else if (file) {
        if (deleting) {
          await apiFetch(endpoint + '/' + file.id + '?revision=' + file.revision, { method: 'DELETE' });
          toast('File deleted');
        } else {
          await apiFetch(endpoint + '/' + file.id, { method: 'PATCH', body: JSON.stringify({ ...sharing, revision: file.revision }) });
          toast(target === 'public' ? 'Public link created' : 'Access updated');
        }
      } else {
        const pending = [...files];
        for (const f of files) {
          setBusy('Uploading ' + (files.length - pending.length + 1) + ' of ' + files.length);
          if (f.size > data.usage.maxUploadBytes) throw new Error(f.name + ' exceeds the per-file limit.');
          const body = new FormData();
          body.set('file', f);
          body.set('visibility', sharing.visibility);
          if (sharing.teamId) body.set('teamId', sharing.teamId);
          await apiFetch(endpoint, { method: 'POST', body });
          pending.shift();
          setFiles([...pending]);
        }
        toast(files.length === 1 ? 'File uploaded' : files.length + ' files uploaded');
      }
      refresh(dialog === 'upload');
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save changes.');
      refresh();
    } finally {
      setBusy('');
    }
  }
  return (
    <ModalSurface
      className="ml-dialog"
      label={action}
      close={() => {
        if (!busy) close();
      }}
    >
      <header>
        <h2>{action}</h2>
        <button className="ibtn" aria-label="Close" disabled={!!busy} onClick={close}>
          <X size={17} />
        </button>
      </header>
      {dialog === 'limit' ? (
        <>
          <label>
            Workspace limit (MiB)
            <input
              data-initial-focus
              className="input"
              type="number"
              min="0"
              step="any"
              value={limit}
              placeholder="Unlimited"
              onChange={e => setLimit(e.target.value)}
            />
          </label>
          <p>Leave blank for unlimited storage. Zero pauses uploads. Lowering the limit keeps existing files.</p>
        </>
      ) : (
        <>
          {file ? (
            <>
              {!deleting && <div className="ml-preview">{visual(file)}</div>}
              <strong>{file.name}</strong>
              <p>
                {size(file.sizeBytes)} · {new Date(file.createdAt).toLocaleString()}
              </p>
              {deleting ? (
                <p>This permanently removes the file and revokes any shared link.</p>
              ) : (
                <>
                  <span className="ml-access">{audience(file, data.teams)}</span>
                  {file.publicUrl && <input className="input" aria-label="Public URL" readOnly value={file.publicUrl} onFocus={e => e.target.select()} />}
                </>
              )}
            </>
          ) : (
            <>
              <label
                className="ml-drop"
                onDragOver={e => e.preventDefault()}
                onDrop={e => {
                  e.preventDefault();
                  if (!busy) setFiles(Array.from(e.dataTransfer.files));
                }}
              >
                <Upload size={24} />
                Drop files here or choose files
                <input
                  data-initial-focus
                  disabled={!!busy}
                  type="file"
                  multiple
                  aria-label="Choose files"
                  accept={mediaExtensions.map(x => '.' + x).join(',')}
                  onChange={e => {
                    setFiles(Array.from(e.target.files ?? []));
                    e.target.value = '';
                  }}
                />
              </label>
              <p>
                {mediaExtensions.join(', ').toUpperCase()} · Up to {size(data.usage.maxUploadBytes)} each
              </p>
              {!!files.length && (
                <ul>
                  {files.map((f, i) => (
                    <li key={i}>
                      <span>
                        {f.name} · {size(f.size)}
                      </span>
                      <button className="ibtn" aria-label={'Remove ' + f.name} disabled={!!busy} onClick={() => setFiles(files.filter((_, j) => i !== j))}>
                        <X size={15} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
          {!deleting && allowed && (
            <>
              <label>
                Who can access these files?
                <select className="input" disabled={!!busy} value={target} onChange={e => setTarget(e.target.value)}>
                  <option value="private">Private · Only me</option>
                  {data.teams.map(t => (
                    <option key={t.id} value={t.id}>
                      Team · {t.name}
                    </option>
                  ))}
                  {file?.teamId && !data.teams.some(t => t.id === file.teamId) && (
                    <option disabled value={file.teamId}>
                      Previous team
                    </option>
                  )}
                  {(publish || file?.publicUrl) && (
                    <option disabled={!publish} value="public">
                      Public · Anyone with the link
                    </option>
                  )}
                </select>
              </label>
              {target === 'public' ? (
                <p>Anyone with the link can view or download the original file, including any embedded metadata.</p>
              ) : file?.publicUrl ? (
                <p>Saving revokes the current public URL.</p>
              ) : !data.teams.length ? (
                <p>Join a team to share files with its members.</p>
              ) : null}
            </>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <footer>
        {file && !deleting && allowed && (
          <button className="btn btn-danger-ghost" disabled={!!busy} onClick={() => setDeleting(true)}>
            <Trash2 size={15} />
            Delete
          </button>
        )}
        <button className="btn btn-secondary" disabled={!!busy} onClick={() => (deleting ? setDeleting(false) : close())}>
          {allowed ? 'Cancel' : 'Close'}
        </button>
        {(allowed || dialog === 'limit') && (
          <button
            className={'btn ' + (deleting ? 'btn-danger' : 'btn-primary')}
            disabled={
              !!busy ||
              (dialog === 'upload' && !files.length) ||
              !!(file && !deleting && target === (file.teamId ?? file.visibility) && !(target === 'public' && publish))
            }
            onClick={submit}
          >
            {busy ||
              (dialog === 'limit'
                ? 'Save limit'
                : dialog === 'upload'
                  ? 'Upload'
                  : deleting
                    ? 'Delete permanently'
                    : file?.publicUrl && target === 'public'
                      ? 'Replace link'
                      : 'Save access')}
          </button>
        )}
      </footer>
    </ModalSurface>
  );
}

export default function MediaPage() {
  const { can, session } = useAuth();
  const [mode, setMode] = useState<'grid' | 'list'>(() => (localStorage.getItem('media-view') === 'list' ? 'list' : 'grid'));
  const [q, setQ] = useState<MediaQuery>(() => mediaQuery.parse({}));
  const [search, setSearch] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setQ(prev => (prev.search === search ? prev : { ...prev, search, offset: 0 })), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const query = useQuery({
    queryKey: ['media', session?.workspace.id, session?.user.id, session?.user.role.permissions, q],
    enabled: can('media:read'),
    gcTime: 0,
    retry: false,
    refetchInterval: 60000,
    queryFn: ({ signal }) => apiFetch<Page>(endpoint + '?' + new URLSearchParams(Object.entries(q).map(([k, v]) => [k, String(v)])), { signal }),
  });
  const data = query.data;
  const update = (patch: Partial<MediaQuery>) => setQ(prev => ({ ...prev, offset: 0, ...patch }));
  function refresh(uploaded = false) {
    if (uploaded) {
      setSearch('');
      setQ(mediaQuery.parse({ view: 'personal' }));
    }
    void query.refetch();
  }
  const usage = data?.usage;
  const full = usage && usage.limitBytes !== null && usage.usedBytes >= usage.limitBytes;
  if (!can('media:read')) return <p className="page">Your role does not include the media library.</p>;
  return (
    <section className="page wide ml-root">
      <div className="ph">
        <div>
          <h1>Media library</h1>
          <p>Manage your uploads and browse shared files.</p>
        </div>
        <div className="acts">
          {can('media:write') && (
            <button className="btn btn-primary" disabled={!data || full} onClick={() => setDialog('upload')}>
              <Upload size={15} />
              Upload files
            </button>
          )}
        </div>
      </div>
      {usage && (
        <div className="ml-usage">
          <HardDrive size={21} />
          <div>
            <strong>Workspace</strong> · {usage.fileCount} files
            <div>
              {size(usage.usedBytes)} {usage.limitBytes === null ? 'used · Unlimited' : 'of ' + size(usage.limitBytes)}
            </div>
          </div>
          {usage.limitBytes !== null && (
            <progress aria-label="Workspace storage used" max={Math.max(1, usage.limitBytes)} value={usage.limitBytes === 0 ? 1 : usage.usedBytes} />
          )}
          <div>
            <strong>My uploads</strong> · {usage.myCount} files<div>{size(usage.myBytes)} used</div>
          </div>
          {session?.user.role.key === 'owner' && (
            <button className="btn btn-secondary" onClick={() => setDialog('limit')}>
              <Settings2 size={15} />
              Storage limit
            </button>
          )}
          {full && <p role="status">Uploads paused. Free up space or raise the workspace limit.</p>}
        </div>
      )}
      <div className="tabs ml-tabs">
        {(Object.keys(views) as MediaQuery['view'][]).map(v => (
          <button key={v} className={'tab ' + (q.view === v ? 'on' : '')} aria-pressed={q.view === v} onClick={() => update({ view: v })}>
            {views[v]}
          </button>
        ))}
      </div>
      <div className="ml-tools">
        <label>
          <Search size={15} />
          <input
            className="input"
            type="search"
            placeholder="Search filenames"
            aria-label="Search filenames"
            maxLength={160}
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </label>
        <select className="input" aria-label="Filter by type" value={q.kind} onChange={e => update({ kind: e.target.value as MediaQuery['kind'] })}>
          <option value="all">All types</option>
          <option value="image">Images</option>
          <option value="document">Documents</option>
        </select>
        <div>
          <select className="input" aria-label="Sort by" value={q.sort} onChange={e => update({ sort: e.target.value as MediaQuery['sort'] })}>
            <option value="date">Date uploaded</option>
            <option value="size">Size</option>
            <option value="name">Name</option>
            <option value="type">File type</option>
          </select>
          <button
            className="ibtn"
            aria-label={q.order === 'asc' ? 'Sort descending' : 'Sort ascending'}
            title={q.order === 'asc' ? 'Sort descending' : 'Sort ascending'}
            onClick={() => update({ order: q.order === 'asc' ? 'desc' : 'asc' })}
          >
            {q.order === 'asc' ? <ArrowUp size={16} /> : <ArrowDown size={16} />}
          </button>
        </div>
        <div className="ml-switch">
          {(['grid', 'list'] as const).map(m => (
            <button
              key={m}
              className="ibtn"
              aria-label={m === 'grid' ? 'Grid view' : 'List view'}
              aria-pressed={mode === m}
              onClick={() => {
                setMode(m);
                localStorage.setItem('media-view', m);
              }}
            >
              {m === 'grid' ? <LayoutGrid size={16} /> : <List size={17} />}
            </button>
          ))}
        </div>
      </div>
      {query.isError ? (
        <p role="alert">
          {query.error.message}{' '}
          <button className="btn btn-secondary" onClick={() => refresh()}>
            Retry
          </button>
        </p>
      ) : !data ? (
        <p role="status">Loading files…</p>
      ) : (
        <>
          {data.items.length ? (
            <div className={'ml-files ml-' + mode}>
              {data.items.map(f => (
                <article key={f.id}>
                  <button className="ml-open" title={f.name} aria-label={'Details for ' + f.name} onClick={() => setDialog(f)}>
                    <span className="ml-preview">{visual(f)}</span>
                    <strong className="trunc">{f.name}</strong>
                    <span className="ml-meta">
                      {size(f.sizeBytes)} · {new Date(f.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                    </span>
                  </button>
                  <div className="ml-actions">
                    <span className={'ml-access ' + f.visibility}>{audience(f, data.teams)}</span>
                    {f.publicUrl && <CopyLink url={f.publicUrl} />}
                    <a className="ibtn" href={f.downloadUrl} download={f.name} aria-label={'Download ' + f.name} title="Download">
                      <Download size={16} />
                    </a>
                    <button className="ibtn" aria-label={'Manage ' + f.name} title="File details and sharing" onClick={() => setDialog(f)}>
                      <Settings2 size={16} />
                    </button>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="ml-empty">
              <Images size={36} />
              <h2>No files here</h2>
              <p>
                {q.search || q.kind !== 'all'
                  ? 'Try a different filename or file type.'
                  : q.view === 'team'
                    ? 'Files shared with your teams will appear here.'
                    : q.view === 'public'
                      ? 'Files published by your workspace will appear here.'
                      : 'Your images and documents will appear here.'}
              </p>
            </div>
          )}
          <footer className="ml-pager">
            <span>
              {data.total} {data.total === 1 ? 'file' : 'files'}
            </span>
            {(q.offset > 0 || q.limit < data.total) && (
              <>
                <button className="ibtn" disabled={!q.offset} aria-label="Previous page" onClick={() => update({ offset: q.offset - q.limit })}>
                  <ChevronLeft size={16} />
                </button>
                Page {1 + q.offset / q.limit}
                <button
                  className="ibtn"
                  disabled={q.offset + q.limit >= data.total}
                  aria-label="Next page"
                  onClick={() => update({ offset: q.offset + q.limit })}
                >
                  <ChevronRight size={16} />
                </button>
              </>
            )}
          </footer>
          {dialog && <MediaDialog dialog={dialog} data={data} refresh={refresh} close={() => setDialog(null)} />}
        </>
      )}
    </section>
  );
}
