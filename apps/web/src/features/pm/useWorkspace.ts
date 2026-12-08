import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  PmCommentDto,
  PmProjectDto,
  PmSubtaskDto,
  PmTaskDto,
  PmTeamDto,
  ProjectBillingType,
  ProjectStatus,
  TaskPriority,
  TaskStatus,
  WorkspaceBootstrapPayload,
} from '@crm-studio/shared';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';

export const BOOTSTRAP_KEY = ['workspace-bootstrap'] as const;

export function useWorkspaceBootstrap(enabled: boolean) {
  return useQuery<WorkspaceBootstrapPayload>({
    queryKey: BOOTSTRAP_KEY,
    queryFn: () => apiFetch<WorkspaceBootstrapPayload>('/api/v1/workspace/bootstrap'),
    enabled,
  });
}

export function useTaskComments(taskId: string | null) {
  return useQuery<{ comments: PmCommentDto[] }>({
    queryKey: ['task-comments', taskId],
    queryFn: () => apiFetch<{ comments: PmCommentDto[] }>(`/api/v1/tasks/${taskId}/comments`),
    enabled: Boolean(taskId),
  });
}

export function usePmMutations() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const invalidate = () => qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });

  const createProject = useMutation({
    mutationFn: (body: {
      name: string;
      key: string;
      description?: string;
      color?: string;
      status?: ProjectStatus;
      billingType?: ProjectBillingType;
      fixedRateMinor?: number | null;
      hourlyRateMinor?: number | null;
      customerId?: string | null;
      dueDate?: string | null;
      teamId?: string | null;
    }) => apiFetch<{ project: PmProjectDto }>('/api/v1/projects', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: ({ project }) => {
      void invalidate();
      toast(`Created project "${project.name}"`);
    },
    onError: (err: Error) => toast(err.message),
  });

  const updateProject = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Record<string, unknown> }) =>
      apiFetch<{ project: PmProjectDto }>(`/api/v1/projects/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    onSuccess: () => {
      void invalidate();
    },
    onError: (err: Error) => toast(err.message),
  });

  const createTask = useMutation({
    mutationFn: (body: {
      projectId: string;
      title: string;
      description?: string;
      status?: TaskStatus;
      priority?: TaskPriority;
      assigneeId?: string | null;
      dueDate?: string | null;
      labels?: string[];
    }) => apiFetch<{ task: PmTaskDto }>('/api/v1/tasks', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: ({ task }) => {
      void invalidate();
      toast(`Created ${task.key}`);
    },
    onError: (err: Error) => toast(err.message),
  });

  const updateTask = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Record<string, unknown> }) =>
      apiFetch<{ task: PmTaskDto }>(`/api/v1/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    onSuccess: () => {
      void invalidate();
    },
    onError: (err: Error) => toast(err.message),
  });

  const deleteTask = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/tasks/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void invalidate();
      toast('Task deleted');
    },
    onError: (err: Error) => toast(err.message),
  });

  const createSubtask = useMutation({
    mutationFn: ({ taskId, title }: { taskId: string; title: string }) =>
      apiFetch<{ subtask: PmSubtaskDto }>(`/api/v1/tasks/${taskId}/subtasks`, { method: 'POST', body: JSON.stringify({ title }) }),
    onSuccess: () => {
      void invalidate();
    },
    onError: (err: Error) => toast(err.message),
  });

  const updateSubtask = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: { isDone?: boolean; title?: string } }) =>
      apiFetch<{ subtask: PmSubtaskDto }>(`/api/v1/subtasks/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    onSuccess: () => {
      void invalidate();
    },
    onError: (err: Error) => toast(err.message),
  });

  const deleteSubtask = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/subtasks/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void invalidate();
    },
    onError: (err: Error) => toast(err.message),
  });

  const createComment = useMutation({
    mutationFn: ({ taskId, body }: { taskId: string; body: string }) =>
      apiFetch<{ comment: PmCommentDto }>(`/api/v1/tasks/${taskId}/comments`, { method: 'POST', body: JSON.stringify({ body }) }),
    onSuccess: (_, vars) => {
      void qc.invalidateQueries({ queryKey: ['task-comments', vars.taskId] });
      void invalidate();
    },
    onError: (err: Error) => toast(err.message),
  });

  const createTeam = useMutation({
    mutationFn: (body: { name: string; description?: string; color?: string; icon?: string }) =>
      apiFetch<{ team: PmTeamDto }>('/api/v1/teams', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: ({ team }) => {
      void invalidate();
      toast(`Created team "${team.name}"`);
    },
    onError: (err: Error) => toast(err.message),
  });

  const updateWorkspace = useMutation({
    mutationFn: (patch: { name?: string; defaultCurrency?: string; brandColor?: string; timezone?: string }) =>
      apiFetch('/api/v1/workspace', { method: 'PATCH', body: JSON.stringify(patch) }),
    onSuccess: () => {
      void invalidate();
      toast('Workspace settings saved');
    },
    onError: (err: Error) => toast(err.message),
  });

  const markNotifRead = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/notifications/${id}/read`, { method: 'POST' }),
    onSuccess: () => void invalidate(),
  });

  const markAllNotifsRead = useMutation({
    mutationFn: () => apiFetch('/api/v1/notifications/read-all', { method: 'POST' }),
    onSuccess: () => {
      void invalidate();
      toast('All notifications marked read');
    },
  });

  return {
    createProject,
    updateProject,
    createTask,
    updateTask,
    deleteTask,
    createSubtask,
    updateSubtask,
    deleteSubtask,
    createComment,
    createTeam,
    updateWorkspace,
    markNotifRead,
    markAllNotifsRead,
  };
}
