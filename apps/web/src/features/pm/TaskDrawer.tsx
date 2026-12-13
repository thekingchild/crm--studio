import { TaskAssistant } from './TaskAssistant.js';
import { Archive, Check, Link, MessageSquare, Plus, Star, Trash2, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import {
  TASK_PRIORITIES,
  TASK_PRIORITY_META,
  TASK_STATUSES,
  TASK_STATUS_META,
  type PmTaskDto,
  type TaskPriority,
  type TaskStatus,
  type WorkspaceBootstrapPayload,
} from '@crm-studio/shared';
import { useAuth } from '../auth/AuthContext.js';
import { Avatar, formatRelativeTime, PriorityIcon, StatusIcon, useToast } from '../../components/ui.js';
import { usePmMutations, useTaskComments } from './useWorkspace.js';

interface TaskDrawerProps {
  task: PmTaskDto | null;
  data: WorkspaceBootstrapPayload;
  onClose: () => void;
}

export function TaskDrawer({ task, data, onClose }: TaskDrawerProps) {
  const mut = usePmMutations();
  const { can } = useAuth();
  const { toast } = useToast();
  const [startDate, setStartDate] = useState(task?.startDate ?? '');
  const [dueDate, setDueDate] = useState(task?.dueDate ?? '');
  const [estimate, setEstimate] = useState(String(task?.estimateMinutes ?? ''));
  useEffect(() => setEstimate(String(task?.estimateMinutes ?? '')), [task?.id, task?.estimateMinutes]);
  const [newDependency, setNewDependency] = useState('');
  useEffect(() => {
    setStartDate(task?.startDate ?? '');
    setDueDate(task?.dueDate ?? '');
    setNewDependency('');
  }, [task?.id, task?.startDate, task?.dueDate]);

  const commentsQuery = useTaskComments(task?.id ?? null);
  const [title, setTitle] = useState(task?.title ?? '');
  const [desc, setDesc] = useState(task?.description ?? '');
  const [newSub, setNewSub] = useState('');
  const [commentBody, setCommentBody] = useState('');

  useEffect(() => {
    setTitle(task?.title ?? '');
    setDesc(task?.description ?? '');
  }, [task?.id, task?.title, task?.description]);

  if (!task) return null;

  const project = data.projects.find(p => p.id === task.projectId);
  const memberMap = new Map(data.members.map(m => [m.id, m]));
  const doneSubs = task.subtasks.filter(s => s.isDone).length;
  const dependencyIds = task.dependsOnTaskIds ?? [];
  const dependencies = data.tasks.filter(item => dependencyIds.includes(item.id));
  const candidates = data.tasks.filter(item => item.id !== task.id && !item.isArchived && !dependencyIds.includes(item.id));
  const invalidDates = Boolean(startDate && dueDate && startDate > dueDate);

  function saveTitle() {
    if (!task) return;
    const trimmed = title.trim();
    if (trimmed && trimmed !== task.title) {
      mut.updateTask.mutate({ id: task.id, patch: { title: trimmed } });
    }
  }

  function saveDesc() {
    if (!task) return;
    if (desc !== task.description) {
      mut.updateTask.mutate({ id: task.id, patch: { description: desc } });
    }
  }

  function handleAddSubtask(e: FormEvent) {
    e.preventDefault();
    if (!task || !newSub.trim()) return;
    mut.createSubtask.mutate({ taskId: task.id, title: newSub.trim() });
    setNewSub('');
  }

  function handleAddComment(e: FormEvent) {
    e.preventDefault();
    if (!task || !commentBody.trim()) return;
    mut.createComment.mutate({ taskId: task.id, body: commentBody.trim() });
    setCommentBody('');
  }

  return (
    <div id="layer">
      <div className="drawer-scrim" onClick={onClose} />
      <aside className="drawer fx-drawer" role="dialog" aria-label={`Task ${task.key}`}>
        <div className="drawer-h">
          <span className="badge">{task.key}</span>
          {project && (
            <span className="muted" style={{ fontSize: 12.5 }}>
              {project.name}
            </span>
          )}
          <span className="sp" />
          <button
            type="button"
            className="ibtn ibtn-sm"
            aria-label="Copy task link"
            title="Copy task link"
            onClick={() =>
              void navigator.clipboard.writeText(window.location.href).then(
                () => toast('Task link copied'),
                () => toast('Could not copy the task link'),
              )
            }
          >
            <Link size={15} />
          </button>
          <button
            type="button"
            className="ibtn ibtn-sm"
            onClick={() => mut.updateTask.mutate({ id: task.id, patch: { isFavorite: !task.isFavorite } })}
            aria-label="Toggle favorite"
            style={{ color: task.isFavorite ? 'var(--amber)' : undefined }}
          >
            <Star size={15} />
          </button>
          <button
            type="button"
            className="ibtn ibtn-sm"
            onClick={() => {
              mut.updateTask.mutate({ id: task.id, patch: { isArchived: !task.isArchived } });
              onClose();
            }}
            aria-label={task.isArchived ? 'Restore task' : 'Archive task'}
            title={task.isArchived ? 'Restore task' : 'Archive task'}
          >
            <Archive size={15} />
          </button>
          <button
            type="button"
            className="ibtn ibtn-sm"
            onClick={() => {
              mut.deleteTask.mutate(task.id);
              onClose();
            }}
            aria-label="Delete task"
            title="Delete task"
          >
            <Trash2 size={15} />
          </button>
          <button type="button" className="ibtn ibtn-sm" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="drawer-b col" style={{ gap: 18, padding: '18px 22px', overflowY: 'auto' }}>
          <input
            className="input"
            style={{ fontSize: 18, fontWeight: 600, border: 'none', padding: '4px 0', background: 'transparent' }}
            value={title}
            onChange={e => setTitle(e.target.value)}
            onBlur={saveTitle}
          />

          <div id="task-fields" tabIndex={-1} className="grid2" style={{ gap: 10 }}>
            <div className="field">
              <label className="label">Status</label>
              <div className="row" style={{ gap: 6 }}>
                <StatusIcon status={task.status} size={15} />
                <select
                  className="input"
                  value={task.status}
                  onChange={e => mut.updateTask.mutate({ id: task.id, patch: { status: e.target.value as TaskStatus } })}
                >
                  {TASK_STATUSES.map(st => (
                    <option key={st} value={st}>
                      {TASK_STATUS_META[st].name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="field">
              <label className="label">Priority</label>
              <div className="row" style={{ gap: 6 }}>
                <PriorityIcon priority={task.priority} size={15} />
                <select
                  className="input"
                  value={task.priority}
                  onChange={e => mut.updateTask.mutate({ id: task.id, patch: { priority: e.target.value as TaskPriority } })}
                >
                  {TASK_PRIORITIES.map(pr => (
                    <option key={pr} value={pr}>
                      {TASK_PRIORITY_META[pr].name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="field">
              <label className="label">Assignee</label>
              <select
                className="input"
                value={task.assigneeId ?? ''}
                onChange={e => mut.updateTask.mutate({ id: task.id, patch: { assigneeId: e.target.value || null } })}
              >
                <option value="">Unassigned</option>
                {data.members.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <section className="col" aria-label="Task schedule">
            <h3>Schedule</h3>
            <form
              className="record-labels"
              onSubmit={event => {
                event.preventDefault();
                if (invalidDates || !can('tasks:write')) return;
                mut.updateTask.mutate({
                  id: task.id,
                  patch: {
                    startDate: startDate || null,
                    dueDate: dueDate || null,
                    estimateMinutes: estimate === '' ? null : Number(estimate),
                  },
                });
              }}
            >
              <label className="field">
                <span>Start date</span>
                <input type="date" className="input" value={startDate} disabled={!can('tasks:write')} onChange={e => setStartDate(e.target.value)} />
              </label>
              <label className="field">
                <span>Due date</span>
                <input type="date" className="input" value={dueDate} disabled={!can('tasks:write')} onChange={e => setDueDate(e.target.value)} />
              </label>
              <label className="field">
                <span>Estimate (minutes)</span>
                <input
                  type="number"
                  className="input"
                  min={0}
                  max={2147483647}
                  step={1}
                  placeholder="No estimate"
                  value={estimate}
                  disabled={!can('tasks:write')}
                  onChange={e => setEstimate(e.target.value)}
                />
              </label>
              {can('tasks:write') && (
                <button
                  type="submit"
                  className="btn btn-secondary btn-sm"
                  disabled={
                    invalidDates ||
                    mut.updateTask.isPending ||
                    (startDate === (task.startDate ?? '') && dueDate === (task.dueDate ?? '') && estimate === String(task.estimateMinutes ?? ''))
                  }
                >
                  Save schedule
                </button>
              )}
            </form>
            {invalidDates && (
              <p className="muted" role="alert">
                Due date must be on or after the start date.
              </p>
            )}
          </section>

          {can('tasks:read') && !task.isArchived && <TaskAssistant key={task.id + task.updatedAt} taskId={task.id} />}

          <section className="col" aria-label="Task dependencies">
            <h3>Depends on</h3>
            {dependencies.length === 0 && <span className="muted">No dependencies</span>}
            {dependencies.map(item => (
              <div className="record-labels" key={item.id}>
                <StatusIcon status={item.status} size={14} /> {item.key} · {item.title}
                {can('tasks:write') && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    aria-label={`Remove dependency ${item.key}`}
                    disabled={mut.setTaskDependencies.isPending}
                    onClick={() => mut.setTaskDependencies.mutate({ id: task.id, dependsOnTaskIds: dependencyIds.filter(id => id !== item.id) })}
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
            {can('tasks:write') && (
              <form
                className="record-labels"
                onSubmit={event => {
                  event.preventDefault();
                  if (!newDependency) return;
                  mut.setTaskDependencies.mutate(
                    { id: task.id, dependsOnTaskIds: [...dependencyIds, newDependency] },
                    { onSuccess: () => setNewDependency('') },
                  );
                }}
              >
                <select aria-label="Dependency task" className="input" value={newDependency} onChange={e => setNewDependency(e.target.value)}>
                  <option value="">Choose a task</option>
                  {candidates.map(item => (
                    <option value={item.id} key={item.id}>
                      {item.key} · {item.title}
                    </option>
                  ))}
                </select>
                <button type="submit" className="btn btn-secondary btn-sm" disabled={!newDependency || mut.setTaskDependencies.isPending}>
                  Add dependency
                </button>
              </form>
            )}
          </section>

          <div className="field">
            <label className="label">Description</label>
            <textarea
              className="input"
              rows={4}
              placeholder="Add notes, acceptance criteria, or client context…"
              value={desc}
              onChange={e => setDesc(e.target.value)}
              onBlur={saveDesc}
              style={{ height: 'auto', padding: 10 }}
            />
          </div>

          <section className="col" style={{ gap: 8 }}>
            <div className="row">
              <span className="label" style={{ margin: 0 }}>
                Subtasks ({doneSubs}/{task.subtasks.length})
              </span>
            </div>
            <div className="col" style={{ gap: 6 }}>
              {task.subtasks.map(sub => (
                <div key={sub.id} className="row" style={{ gap: 8, padding: '6px 8px', borderRadius: 6, background: 'var(--surface-2)' }}>
                  <button
                    type="button"
                    className="ibtn ibtn-xs"
                    onClick={() => mut.updateSubtask.mutate({ id: sub.id, patch: { isDone: !sub.isDone } })}
                    aria-label="Toggle subtask"
                    style={{
                      width: 18,
                      height: 18,
                      borderRadius: 4,
                      border: '1px solid var(--border-strong)',
                      background: sub.isDone ? 'var(--accent)' : 'var(--surface)',
                      color: '#fff',
                    }}
                  >
                    {sub.isDone && <Check size={12} />}
                  </button>
                  <span style={{ flex: 1, textDecoration: sub.isDone ? 'line-through' : undefined, color: sub.isDone ? 'var(--text-3)' : undefined }}>
                    {sub.title}
                  </span>
                  <button type="button" className="ibtn ibtn-xs" onClick={() => mut.deleteSubtask.mutate(sub.id)} aria-label="Delete subtask">
                    <X size={13} />
                  </button>
                </div>
              ))}
            </div>
            <form onSubmit={handleAddSubtask} className="row" style={{ gap: 6 }}>
              <input className="input grow" placeholder="Add a subtask…" value={newSub} onChange={e => setNewSub(e.target.value)} />
              <button type="submit" className="btn btn-secondary btn-sm">
                <Plus size={13} /> Add
              </button>
            </form>
          </section>

          <section className="col" style={{ gap: 10, paddingTop: 10, borderTop: '1px solid var(--divider)' }}>
            <div className="row" style={{ gap: 6 }}>
              <MessageSquare size={14} />
              <span className="label" style={{ margin: 0 }}>
                Comments ({commentsQuery.data?.comments.length ?? task.commentCount})
              </span>
            </div>
            <div className="col" style={{ gap: 10 }}>
              {(commentsQuery.data?.comments ?? []).map(c => {
                const author = c.authorId ? memberMap.get(c.authorId) : null;
                return (
                  <div key={c.id} className="row" style={{ alignItems: 'flex-start', gap: 10 }}>
                    <Avatar member={author} sizeClass="sm" />
                    <div className="col grow" style={{ gap: 2 }}>
                      <div className="row" style={{ gap: 6 }}>
                        <strong style={{ fontSize: 12.5 }}>{author?.name ?? 'Team member'}</strong>
                        <span className="faint" style={{ fontSize: 11.5 }}>
                          {formatRelativeTime(c.createdAt)}
                        </span>
                      </div>
                      <p style={{ margin: 0, fontSize: 13, color: 'var(--text-2)' }}>{c.body}</p>
                    </div>
                  </div>
                );
              })}
            </div>
            <form onSubmit={handleAddComment} className="col" style={{ gap: 6 }}>
              <textarea
                className="input"
                rows={2}
                placeholder="Write a comment…"
                value={commentBody}
                onChange={e => setCommentBody(e.target.value)}
                style={{ height: 'auto', padding: 8 }}
              />
              <div className="row">
                <span className="sp" />
                <button type="submit" className="btn btn-primary btn-sm" disabled={!commentBody.trim()}>
                  Post comment
                </button>
              </div>
            </form>
          </section>
        </div>
      </aside>
    </div>
  );
}
