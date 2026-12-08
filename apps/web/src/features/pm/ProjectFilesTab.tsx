import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Paperclip, Trash2, Upload } from 'lucide-react';
import { useRef, type ChangeEvent } from 'react';
import { EmptyState, useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { queryKeys } from '../../lib/queryKeys.js';

interface ProjectFileItem {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  downloadUrl: string;
  createdAt: string;
}

export function ProjectFilesTab({ projectId }: { projectId: string }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);

  const filesQuery = useQuery({
    queryKey: ['files', projectId],
    queryFn: () => apiFetch<{ files: ProjectFileItem[] }>(`/api/v1/files?projectId=${encodeURIComponent(projectId)}`),
  });

  const uploadMut = useMutation({
    mutationFn: async (file: File) => {
      const form = new FormData();
      form.append('file', file);
      form.append('projectId', projectId);
      const res = await fetch('/api/v1/files', {
        method: 'POST',
        body: form,
        credentials: 'include',
      });
      const json = (await res.json().catch(() => ({}))) as { file?: ProjectFileItem; error?: string };
      if (!res.ok) throw new Error(json.error || `Upload failed (${res.status})`);
      return json.file!;
    },
    onSuccess: f => {
      void qc.invalidateQueries({ queryKey: queryKeys.files.byProject(projectId) });
      void qc.invalidateQueries({ queryKey: queryKeys.workspace.bootstrap });
      toast(`Uploaded ${f.name}`);
    },
    onError: err => toast(err instanceof Error ? err.message : 'File upload failed'),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/files/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.files.byProject(projectId) });
      void qc.invalidateQueries({ queryKey: queryKeys.workspace.bootstrap });
      toast('File deleted');
    },
  });

  function onFileSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    uploadMut.mutate(file);
    e.target.value = '';
  }

  const list = filesQuery.data?.files ?? [];

  return (
    <div className="page" style={{ paddingTop: 12 }}>
      <div className="row" style={{ marginBottom: 14, justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <div>
          <strong style={{ fontSize: 15 }}>Project Files</strong>
          <div className="faint" style={{ fontSize: 12 }}>
            {list.length} {list.length === 1 ? 'file' : 'files'} stored
          </div>
        </div>
        <div>
          <input ref={inputRef} type="file" style={{ display: 'none' }} onChange={onFileSelected} />
          <button type="button" className="btn btn-primary btn-sm" onClick={() => inputRef.current?.click()} disabled={uploadMut.isPending}>
            <Upload size={13} /> {uploadMut.isPending ? 'Uploading…' : 'Upload file'}
          </button>
        </div>
      </div>

      {list.length === 0 ? (
        <EmptyState
          icon={<Paperclip size={20} />}
          title="No files attached yet"
          text="Upload project deliverables, specs, contracts, or receipts (up to 25 MB)."
          action={
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => inputRef.current?.click()}>
              <Upload size={13} /> Choose file
            </button>
          }
        />
      ) : (
        <div className="pgrid">
          {list.map(f => (
            <div key={f.id} className="pcard" style={{ gap: 8 }}>
              <strong className="trunc" title={f.name}>
                {f.name}
              </strong>
              <span className="faint" style={{ fontSize: 12 }}>
                {Math.max(1, Math.round(f.sizeBytes / 1024))} KB · {new Date(f.createdAt).toLocaleDateString()}
              </span>
              <div className="row" style={{ gap: 6, marginTop: 4 }}>
                <a href={f.downloadUrl} className="btn btn-secondary btn-sm">
                  <Download size={12} /> Download
                </a>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => deleteMut.mutate(f.id)} aria-label="Delete file">
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
