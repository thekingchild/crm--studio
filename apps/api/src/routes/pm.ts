import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  createCommentSchema,
  createProjectSchema,
  createSubtaskSchema,
  createTaskSchema,
  createTeamSchema,
  updateProjectSchema,
  updateSubtaskSchema,
  updateTaskSchema,
  updateWorkspaceSchema,
} from '@crm-studio/shared';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { PmStore } from '../services/pm-store.js';
import type { WebhookDispatcher } from '../services/webhook-dispatcher.js';

function handlePmError(c: Context, err: unknown) {
  if (err instanceof z.ZodError) {
    return c.json({ error: err.issues[0]?.message ?? 'Validation failed', code: 'VALIDATION_ERROR' }, 400);
  }
  console.error('[crm-studio/api] Unhandled PM error:', err);
  return c.json({ error: 'Internal server error', code: 'INTERNAL_ERROR' }, 500);
}

export function createPmRoutes(authService: AuthService, pmStore: PmStore, webhookDispatcher?: WebhookDispatcher) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = createRequireAuth(authService);

  router.use('*', requireAuth);

  router.get('/workspace/bootstrap', async c => {
    try {
      const { user, workspace } = c.get('auth');
      const data = await pmStore.getBootstrap(workspace.id, user.id);
      return c.json(data);
    } catch (err) {
      return handlePmError(c, err);
    }
  });

  router.patch('/workspace', requirePermission('workspace:manage'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = updateWorkspaceSchema.parse(await c.req.json());
      const updated = await pmStore.updateWorkspace(workspace.id, body);
      if (!updated) return c.json({ error: 'Workspace not found' }, 404);
      return c.json({ workspace: updated });
    } catch (err) {
      return handlePmError(c, err);
    }
  });

  // Projects
  router.post('/projects', requirePermission('projects:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = createProjectSchema.parse(await c.req.json());
      const project = await pmStore.createProject(workspace.id, user.id, body);
      await webhookDispatcher?.emit(workspace.id, 'project.created', {
        projectId: project.id,
        key: project.key,
        name: project.name,
        customerId: project.customerId ?? null,
      });
      return c.json({ project }, 201);
    } catch (err) {
      return handlePmError(c, err);
    }
  });

  router.patch('/projects/:id', requirePermission('projects:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = updateProjectSchema.parse(await c.req.json());
      const project = await pmStore.updateProject(workspace.id, c.req.param('id'), user.id, body);
      if (!project) return c.json({ error: 'Project not found' }, 404);
      return c.json({ project });
    } catch (err) {
      return handlePmError(c, err);
    }
  });

  router.delete('/projects/:id', requirePermission('projects:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const ok = await pmStore.deleteProject(workspace.id, c.req.param('id'));
      if (!ok) return c.json({ error: 'Project not found' }, 404);
      return c.json({ ok: true });
    } catch (err) {
      return handlePmError(c, err);
    }
  });

  // Tasks
  router.post('/tasks', requirePermission('tasks:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = createTaskSchema.parse(await c.req.json());
      const task = await pmStore.createTask(workspace.id, user.id, body);
      if (!task) return c.json({ error: 'Project not found' }, 404);
      await webhookDispatcher?.emit(workspace.id, 'task.created', {
        taskId: task.id,
        key: task.key,
        title: task.title,
        projectId: task.projectId,
      });
      return c.json({ task }, 201);
    } catch (err) {
      return handlePmError(c, err);
    }
  });

  router.patch('/tasks/:id', requirePermission('tasks:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = updateTaskSchema.parse(await c.req.json());
      const task = await pmStore.updateTask(workspace.id, c.req.param('id'), user.id, body);
      if (!task) return c.json({ error: 'Task not found' }, 404);
      if (body.status === 'done') {
        await webhookDispatcher?.emit(workspace.id, 'task.completed', {
          taskId: task.id,
          key: task.key,
          title: task.title,
          projectId: task.projectId,
        });
      }
      return c.json({ task });
    } catch (err) {
      return handlePmError(c, err);
    }
  });

  router.delete('/tasks/:id', requirePermission('tasks:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const ok = await pmStore.deleteTask(workspace.id, c.req.param('id'));
      if (!ok) return c.json({ error: 'Task not found' }, 404);
      return c.json({ ok: true });
    } catch (err) {
      return handlePmError(c, err);
    }
  });

  // Subtasks
  router.post('/tasks/:id/subtasks', requirePermission('tasks:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = createSubtaskSchema.parse(await c.req.json());
      const subtask = await pmStore.createSubtask(workspace.id, c.req.param('id'), body);
      if (!subtask) return c.json({ error: 'Task not found' }, 404);
      return c.json({ subtask }, 201);
    } catch (err) {
      return handlePmError(c, err);
    }
  });

  router.patch('/subtasks/:id', requirePermission('tasks:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = updateSubtaskSchema.parse(await c.req.json());
      const subtask = await pmStore.updateSubtask(workspace.id, c.req.param('id'), body);
      if (!subtask) return c.json({ error: 'Subtask not found' }, 404);
      return c.json({ subtask });
    } catch (err) {
      return handlePmError(c, err);
    }
  });

  router.delete('/subtasks/:id', requirePermission('tasks:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const ok = await pmStore.deleteSubtask(workspace.id, c.req.param('id'));
      if (!ok) return c.json({ error: 'Subtask not found' }, 404);
      return c.json({ ok: true });
    } catch (err) {
      return handlePmError(c, err);
    }
  });

  // Comments
  router.get('/tasks/:id/comments', requirePermission('tasks:read'), async c => {
    try {
      const { workspace } = c.get('auth');
      const comments = await pmStore.listTaskComments(workspace.id, c.req.param('id'));
      return c.json({ comments });
    } catch (err) {
      return handlePmError(c, err);
    }
  });

  router.post('/tasks/:id/comments', requirePermission('tasks:read'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = createCommentSchema.parse(await c.req.json());
      const comment = await pmStore.createTaskComment(workspace.id, c.req.param('id'), user.id, body.body);
      if (!comment) return c.json({ error: 'Task not found' }, 404);
      return c.json({ comment }, 201);
    } catch (err) {
      return handlePmError(c, err);
    }
  });

  // Teams
  router.post('/teams', requirePermission('members:manage'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = createTeamSchema.parse(await c.req.json());
      const team = await pmStore.createTeam(workspace.id, user.id, body);
      return c.json({ team }, 201);
    } catch (err) {
      return handlePmError(c, err);
    }
  });

  router.delete('/teams/:id', requirePermission('members:manage'), async c => {
    try {
      const { workspace } = c.get('auth');
      const ok = await pmStore.deleteTeam(workspace.id, c.req.param('id'));
      if (!ok) return c.json({ error: 'Team not found' }, 404);
      return c.json({ ok: true });
    } catch (err) {
      return handlePmError(c, err);
    }
  });

  // Notifications
  router.post('/notifications/:id/read', async c => {
    try {
      const { user, workspace } = c.get('auth');
      const ok = await pmStore.markNotificationRead(workspace.id, user.id, c.req.param('id'));
      if (!ok) return c.json({ error: 'Notification not found' }, 404);
      return c.json({ ok: true });
    } catch (err) {
      return handlePmError(c, err);
    }
  });

  router.post('/notifications/read-all', async c => {
    try {
      const { user, workspace } = c.get('auth');
      await pmStore.markAllNotificationsRead(workspace.id, user.id);
      return c.json({ ok: true });
    } catch (err) {
      return handlePmError(c, err);
    }
  });

  return router;
}
