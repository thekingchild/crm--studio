import { randomUUID } from 'node:crypto';
import {
  activityLogs,
  contacts,
  projectReviewVersions,
  and,
  asc,
  desc,
  eq,
  files,
  inArray,
  notifications,
  projectMembers,
  projectMilestones,
  projects,
  roles,
  sql,
  subtasks,
  taskComments,
  taskDependencies,
  tasks,
  teamMembers,
  teams,
  users,
  workspaces,
  type DbClient,
} from '@crm-studio/db';
import type {
  PmActivityDto,
  PmCommentDto,
  PmNotificationDto,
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

import type { ReviewAction, ReviewContact, ReviewVersion } from './project-reviews.js';

type ReviewHead = Pick<ReviewVersion, 'projectId' | 'milestoneId' | 'customerId' | 'reviewerId' | 'reviewerHash' | 'status'>;
interface TaskFacts {
  key: string;
  status: string;
  priority: string;
  assigned: boolean;
  scheduled: boolean;
}

export interface PmStore {
  visibleTaskFacts(workspaceId: string, taskId: string, userId: string): Promise<TaskFacts | null>;
  canSeeProject(workspaceId: string, projectId: string, userId: string, activeCustomerId?: string): Promise<boolean>;
  reviewHeads(ws: string, projectIds: string[]): Promise<ReviewHead[]>;
  withProjectReviews<T>(
    ws: string,
    projectId: string,
    readContacts: (customerId: string) => Promise<ReviewContact[]>,
    action: ReviewAction<T>,
  ): Promise<T | null>;

  listTeamsForUser(workspaceId: string, userId: string): Promise<{ id: string; name: string; isMember: boolean }[]>;
  setTeamMembers(ws: string, teamId: string, ids: string[]): Promise<boolean>;
  teamMemberIds(workspaceId: string, teamId: string): Promise<string[]>;
  getBootstrap(workspaceId: string, userId: string): Promise<WorkspaceBootstrapPayload>;
  updateWorkspace(
    workspaceId: string,
    patch: { name?: string; defaultCurrency?: string; brandColor?: string; timezone?: string },
  ): Promise<WorkspaceBootstrapPayload['workspace'] | null>;

  createProject(
    workspaceId: string,
    actorId: string,
    input: {
      name: string;
      key: string;
      description: string;
      icon: string;
      color: string;
      status: ProjectStatus;
      billingType: ProjectBillingType;
      fixedRateMinor?: number | null;
      hourlyRateMinor?: number | null;
      customerId?: string | null;
      teamId?: string | null;
      leadId?: string | null;
      startDate?: string | null;
      dueDate?: string | null;
      isPrivate: boolean;
    },
  ): Promise<PmProjectDto>;
  updateProject(
    workspaceId: string,
    projectId: string,
    actorId: string,
    patch: Partial<{
      name: string;
      description: string;
      icon: string;
      color: string;
      status: ProjectStatus;
      billingType: ProjectBillingType;
      fixedRateMinor: number | null;
      hourlyRateMinor: number | null;
      customerId: string | null;
      teamId: string | null;
      leadId: string | null;
      startDate: string | null;
      dueDate: string | null;
      isFavorite: boolean;
      isPrivate: boolean;
      isArchived: boolean;
      portalVisibility: Record<string, boolean>;
    }>,
  ): Promise<PmProjectDto | null>;
  deleteProject(workspaceId: string, projectId: string): Promise<boolean>;
  createMilestone(
    workspaceId: string,
    projectId: string,
    input: { name: string; dueDate?: string | null },
  ): Promise<{ id: string; name: string; dueDate: string | null } | null>;

  createTask(
    workspaceId: string,
    actorId: string,
    input: {
      projectId: string;
      title: string;
      description: string;
      status: TaskStatus;
      priority: TaskPriority;
      assigneeId?: string | null;
      startDate?: string | null;
      dueDate?: string | null;
      estimateMinutes?: number | null;
      labels: string[];
    },
  ): Promise<PmTaskDto | null>;
  updateTask(
    workspaceId: string,
    taskId: string,
    actorId: string,
    patch: Partial<{
      projectId: string;
      title: string;
      description: string;
      status: TaskStatus;
      priority: TaskPriority;
      assigneeId: string | null;
      startDate: string | null;
      dueDate: string | null;
      estimateMinutes?: number | null;
      labels: string[];
      isFavorite: boolean;
      isArchived: boolean;
      sortOrder: number;
    }>,
  ): Promise<PmTaskDto | null>;
  deleteTask(workspaceId: string, taskId: string): Promise<boolean>;
  setTaskDependencies(workspaceId: string, taskId: string, dependencies: string[]): Promise<boolean>;

  createSubtask(
    workspaceId: string,
    taskId: string,
    input: { title: string; assigneeId?: string | null; dueDate?: string | null },
  ): Promise<PmSubtaskDto | null>;
  updateSubtask(
    workspaceId: string,
    subtaskId: string,
    patch: Partial<{ title: string; isDone: boolean; assigneeId: string | null; dueDate: string | null }>,
  ): Promise<PmSubtaskDto | null>;
  deleteSubtask(workspaceId: string, subtaskId: string): Promise<boolean>;

  listTaskComments(workspaceId: string, taskId: string): Promise<PmCommentDto[]>;
  createTaskComment(workspaceId: string, taskId: string, authorId: string, body: string): Promise<PmCommentDto | null>;

  createTeam(workspaceId: string, actorId: string, input: { name: string; icon: string; color: string; description: string }): Promise<PmTeamDto>;
  deleteTeam(workspaceId: string, teamId: string): Promise<boolean>;

  markNotificationRead(workspaceId: string, userId: string, notificationId: string): Promise<boolean>;
  countUnreadNotifications(workspaceId: string, userId: string): Promise<number>;
  listInboxNotifications(workspaceId: string, userId: string, onlyUnread: boolean, offset: number, limit: number): Promise<PmNotificationDto[]>;
  markAllNotificationsRead(workspaceId: string, userId: string): Promise<void>;
  createNotification(input: {
    workspaceId: string;
    recipientId: string;
    actorId?: string | null;
    kind: string;
    title: string;
    body?: string;
    entityType?: string | null;
    entityId?: string | null;
  }): Promise<void>;
}

export class TaskDependencyError extends Error {}

type TaskDependency = { taskId: string; dependsOnTaskId: string };

function validateTaskDependencies(taskId: string, next: string[], taskIds: Set<string>, links: TaskDependency[]) {
  if (next.some(id => !taskIds.has(id))) throw new TaskDependencyError('Select dependencies from the same workspace.');
  const adjacency = new Map<string, string[]>();
  for (const link of links) {
    const dependencies = adjacency.get(link.taskId) ?? [];
    dependencies.push(link.dependsOnTaskId);
    adjacency.set(link.taskId, dependencies);
  }
  const pending = [...next];
  const visited = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (id === taskId) throw new TaskDependencyError('A task cannot depend on itself, directly or through another task.');
    if (visited.has(id)) continue;
    visited.add(id);
    for (const dependency of adjacency.get(id) ?? []) pending.push(dependency);
  }
}

function toNotificationDto(n: typeof notifications.$inferSelect): PmNotificationDto {
  return {
    id: n.id,
    recipientId: n.recipientId,
    type: n.type,
    title: n.title,
    body: n.body,
    entityType: n.entityType,
    entityId: n.entityId,
    isRead: n.isRead,
    createdAt: n.createdAt.toISOString(),
  };
}

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'team'
  );
}

function isUuid(v: string | null | undefined): boolean {
  return Boolean(v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v));
}

export class DrizzlePmStore implements PmStore {
  constructor(private readonly db: DbClient) {}

  async listTeamsForUser(workspaceId: string, userId: string) {
    return this.db
      .select({ id: teams.id, name: teams.name, isMember: sql<boolean>`${teamMembers.userId} is not null` })
      .from(teams)
      .leftJoin(teamMembers, and(eq(teamMembers.teamId, teams.id), eq(teamMembers.userId, userId)))
      .where(eq(teams.workspaceId, workspaceId))
      .orderBy(asc(teams.name));
  }
  async setTeamMembers(ws: string, teamId: string, ids: string[]) {
    return this.db.transaction(async tx => {
      const [team] = await tx
        .select({ id: teams.id })
        .from(teams)
        .where(and(eq(teams.id, teamId), eq(teams.workspaceId, ws)))
        .for('update');
      if (!team) return false;
      if (ids.length) {
        const staff = await tx
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.workspaceId, ws), eq(users.status, 'active'), inArray(users.id, ids)));
        if (staff.length !== ids.length) return false;
      }
      await tx.delete(teamMembers).where(eq(teamMembers.teamId, teamId));
      if (ids.length) await tx.insert(teamMembers).values(ids.map(userId => ({ teamId, userId })));
      return true;
    });
  }
  async teamMemberIds(workspaceId: string, teamId: string) {
    const rows = await this.db
      .select({ id: teamMembers.userId })
      .from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.teamId))
      .where(and(eq(teams.workspaceId, workspaceId), eq(teams.id, teamId)));
    return rows.map(row => row.id);
  }
  async canSeeProject(workspaceId: string, projectId: string, userId: string, activeCustomerId?: string) {
    const [row] = await this.db
      .select({ private: projects.isPrivate, member: projectMembers.userId })
      .from(projects)
      .leftJoin(projectMembers, and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, userId)))
      .where(
        and(
          eq(projects.workspaceId, workspaceId),
          eq(projects.id, projectId),
          activeCustomerId ? and(eq(projects.customerId, activeCustomerId), eq(projects.isArchived, false), sql`${projects.status} <> 'complete'`) : undefined,
        ),
      );
    return !!row && (!row.private || !!row.member);
  }
  async visibleTaskFacts(workspaceId: string, taskId: string, userId: string) {
    const [row] = await this.db
      .select({
        projectId: tasks.projectId,
        key: tasks.key,
        status: tasks.status,
        priority: tasks.priority,
        assigned: sql<boolean>`${tasks.assigneeId} is not null`,
        scheduled: sql<boolean>`${tasks.dueDate} is not null`,
      })
      .from(tasks)
      .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, taskId), eq(tasks.isArchived, false)));
    if (!row || !(await this.canSeeProject(workspaceId, row.projectId, userId))) return null;
    const { projectId: _project, ...facts } = row;
    return facts;
  }
  async getBootstrap(workspaceId: string, userId: string): Promise<WorkspaceBootstrapPayload> {
    const [[ws], memberRows, roleRows, teamRows, projectRows, milestoneRows, taskRows, subtaskRows, commentRows, fileRows, activityRows, notifRows] =
      await Promise.all([
        this.db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1),
        this.db.select().from(users).where(eq(users.workspaceId, workspaceId)).orderBy(asc(users.name)),
        this.db.select().from(roles).where(eq(roles.workspaceId, workspaceId)),
        this.db.select().from(teams).where(eq(teams.workspaceId, workspaceId)).orderBy(asc(teams.name)),
        this.db.select().from(projects).where(eq(projects.workspaceId, workspaceId)).orderBy(asc(projects.sortOrder), asc(projects.createdAt)),
        this.db.select().from(projectMilestones).where(eq(projectMilestones.workspaceId, workspaceId)).orderBy(asc(projectMilestones.sortOrder)),
        this.db.select().from(tasks).where(eq(tasks.workspaceId, workspaceId)).orderBy(asc(tasks.sortOrder), desc(tasks.createdAt)),
        this.db.select().from(subtasks).where(eq(subtasks.workspaceId, workspaceId)).orderBy(asc(subtasks.sortOrder)),
        this.db.select().from(taskComments).where(eq(taskComments.workspaceId, workspaceId)),
        this.db.select().from(files).where(eq(files.workspaceId, workspaceId)).orderBy(desc(files.createdAt)),
        this.db.select().from(activityLogs).where(eq(activityLogs.workspaceId, workspaceId)).orderBy(desc(activityLogs.createdAt)).limit(60),
        isUuid(userId)
          ? this.db
              .select()
              .from(notifications)
              .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.recipientId, userId)))
              .orderBy(desc(notifications.createdAt))
              .limit(50)
          : Promise.resolve([]),
      ]);

    if (!ws) throw new Error('Workspace not found');

    // Scope join-table lookups strictly to this workspace's teams and projects (no cross-tenant full-table scan)
    const teamIds = teamRows.map(t => t.id);
    const projectIds = projectRows.map(p => p.id);
    const [teamMemberRows, projectMemberRows] = await Promise.all([
      teamIds.length > 0 ? this.db.select().from(teamMembers).where(inArray(teamMembers.teamId, teamIds)) : Promise.resolve([]),
      projectIds.length > 0 ? this.db.select().from(projectMembers).where(inArray(projectMembers.projectId, projectIds)) : Promise.resolve([]),
    ]);

    const taskIds = taskRows.map(task => task.id);
    const dependencyRows = taskIds.length
      ? await this.db
          .select()
          .from(taskDependencies)
          .where(and(inArray(taskDependencies.taskId, taskIds), inArray(taskDependencies.dependsOnTaskId, taskIds)))
      : [];
    const dependenciesByTask = new Map<string, string[]>();
    for (const dependency of dependencyRows) {
      const ids = dependenciesByTask.get(dependency.taskId) ?? [];
      ids.push(dependency.dependsOnTaskId);
      dependenciesByTask.set(dependency.taskId, ids);
    }

    const roleMap = new Map(roleRows.map(r => [r.id, r]));
    const commentCountByTask = new Map<string, number>();
    for (const c of commentRows) {
      commentCountByTask.set(c.taskId, (commentCountByTask.get(c.taskId) ?? 0) + 1);
    }

    const subtasksByTask = new Map<string, PmSubtaskDto[]>();
    for (const s of subtaskRows) {
      const list = subtasksByTask.get(s.taskId) ?? [];
      list.push({
        id: s.id,
        taskId: s.taskId,
        title: s.title,
        isDone: s.isDone,
        assigneeId: s.assigneeId,
        dueDate: s.dueDate,
        sortOrder: s.sortOrder,
      });
      subtasksByTask.set(s.taskId, list);
    }

    return {
      workspace: {
        id: ws.id,
        name: ws.name,
        slug: ws.slug,
        brandColor: ws.brandColor,
        defaultCurrency: ws.defaultCurrency,
        timezone: ws.timezone,
      },
      members: memberRows.map(m => {
        const r = roleMap.get(m.roleId);
        return {
          id: m.id,
          email: m.email,
          name: m.name,
          title: m.title,
          avatarColor: m.avatarColor,
          timezone: m.timezone,
          status: m.status,
          role: { id: m.roleId, key: r?.key ?? 'member', name: r?.name ?? 'Member' },
        };
      }),
      teams: teamRows.map(t => ({
        id: t.id,
        name: t.name,
        slug: t.slug,
        icon: t.icon,
        color: t.color,
        description: t.description,
        memberIds: teamMemberRows.filter(tm => tm.teamId === t.id).map(tm => tm.userId),
      })),
      projects: projectRows.map(p => ({
        id: p.id,
        key: p.key,
        name: p.name,
        description: p.description,
        icon: p.icon,
        color: p.color,
        status: p.status as ProjectStatus,
        billingType: p.billingType as ProjectBillingType,
        fixedRateMinor: p.fixedRateMinor,
        hourlyRateMinor: p.hourlyRateMinor,
        customerId: p.customerId,
        teamId: p.teamId,
        leadId: p.leadId,
        startDate: p.startDate,
        dueDate: p.dueDate,
        isFavorite: p.isFavorite,
        isPrivate: p.isPrivate,
        isArchived: p.isArchived,
        sortOrder: p.sortOrder,
        memberIds: projectMemberRows.filter(pm => pm.projectId === p.id).map(pm => pm.userId),
        milestones: milestoneRows
          .filter(ms => ms.projectId === p.id)
          .map(ms => ({
            id: ms.id,
            projectId: ms.projectId,
            name: ms.name,
            dueDate: ms.dueDate,
            completedAt: ms.completedAt?.toISOString() ?? null,
            sortOrder: ms.sortOrder,
          })),
        portalVisibility: p.portalVisibilityJson ?? {},
      })),
      tasks: taskRows.map(t => ({
        id: t.id,
        projectId: t.projectId,
        key: t.key,
        title: t.title,
        description: t.description,
        status: t.status as TaskStatus,
        priority: t.priority as TaskPriority,
        assigneeId: t.assigneeId,
        reporterId: t.reporterId,
        startDate: t.startDate,
        dueDate: t.dueDate,
        estimateMinutes: t.estimateMinutes,
        labels: t.labels,
        isFavorite: t.isFavorite,
        isArchived: t.isArchived,
        sortOrder: t.sortOrder,
        completedAt: t.completedAt?.toISOString() ?? null,
        createdAt: t.createdAt.toISOString(),
        updatedAt: t.updatedAt.toISOString(),
        subtasks: subtasksByTask.get(t.id) ?? [],
        commentCount: commentCountByTask.get(t.id) ?? 0,
        dependsOnTaskIds: dependenciesByTask.get(t.id) ?? [],
      })),
      files: fileRows.map(f => ({
        id: f.id,
        projectId: f.projectId,
        taskId: f.taskId,
        uploadedById: f.uploadedById,
        name: f.name,
        mimeType: f.mimeType,
        sizeBytes: f.sizeBytes,
        createdAt: f.createdAt.toISOString(),
      })),
      activity: activityRows.map(a => ({
        id: a.id,
        actorId: a.actorId,
        actorType: a.actorType,
        verb: a.verb,
        entityType: a.entityType,
        entityId: a.entityId,
        projectId: a.projectId,
        metadataJson: a.metadataJson,
        createdAt: a.createdAt.toISOString(),
      })),
      notifications: notifRows.map(toNotificationDto),
    };
  }

  async updateWorkspace(workspaceId: string, patch: { name?: string; defaultCurrency?: string; brandColor?: string; timezone?: string }) {
    const [ws] = await this.db
      .update(workspaces)
      .set({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.defaultCurrency !== undefined ? { defaultCurrency: patch.defaultCurrency.toUpperCase() } : {}),
        ...(patch.brandColor !== undefined ? { brandColor: patch.brandColor } : {}),
        ...(patch.timezone !== undefined ? { timezone: patch.timezone } : {}),
        updatedAt: new Date(),
      })
      .where(eq(workspaces.id, workspaceId))
      .returning();
    if (!ws) return null;
    return {
      id: ws.id,
      name: ws.name,
      slug: ws.slug,
      brandColor: ws.brandColor,
      defaultCurrency: ws.defaultCurrency,
      timezone: ws.timezone,
    };
  }

  async createProject(
    workspaceId: string,
    actorId: string,
    input: {
      name: string;
      key: string;
      description: string;
      icon: string;
      color: string;
      status: ProjectStatus;
      billingType: ProjectBillingType;
      fixedRateMinor?: number | null;
      hourlyRateMinor?: number | null;
      customerId?: string | null;
      teamId?: string | null;
      leadId?: string | null;
      startDate?: string | null;
      dueDate?: string | null;
      isPrivate: boolean;
    },
  ): Promise<PmProjectDto> {
    const [p] = await this.db
      .insert(projects)
      .values({
        workspaceId,
        key: input.key.toUpperCase(),
        name: input.name,
        description: input.description,
        icon: input.icon,
        color: input.color,
        status: input.status,
        billingType: input.billingType,
        fixedRateMinor: input.fixedRateMinor ?? null,
        hourlyRateMinor: input.hourlyRateMinor ?? null,
        customerId: input.customerId ?? null,
        teamId: input.teamId ?? null,
        leadId: input.leadId ?? actorId,
        startDate: input.startDate ?? null,
        dueDate: input.dueDate ?? null,
        isPrivate: input.isPrivate,
      })
      .returning();
    if (!p) throw new Error('Failed to create project');

    await this.db.insert(projectMembers).values({ projectId: p.id, userId: actorId }).onConflictDoNothing();
    await this.db.insert(activityLogs).values({
      workspaceId,
      actorId,
      actorType: 'user',
      verb: 'created project',
      entityType: 'project',
      entityId: p.id,
      projectId: p.id,
      metadataJson: { name: p.name, key: p.key },
    });

    return {
      id: p.id,
      key: p.key,
      name: p.name,
      description: p.description,
      icon: p.icon,
      color: p.color,
      status: p.status as ProjectStatus,
      billingType: p.billingType as ProjectBillingType,
      fixedRateMinor: p.fixedRateMinor,
      hourlyRateMinor: p.hourlyRateMinor,
      customerId: p.customerId,
      teamId: p.teamId,
      leadId: p.leadId,
      startDate: p.startDate,
      dueDate: p.dueDate,
      isFavorite: p.isFavorite,
      isPrivate: p.isPrivate,
      isArchived: p.isArchived,
      sortOrder: p.sortOrder,
      memberIds: [actorId],
      milestones: [],
    };
  }

  async updateProject(
    workspaceId: string,
    projectId: string,
    actorId: string,
    patch: Partial<{
      name: string;
      description: string;
      icon: string;
      color: string;
      status: ProjectStatus;
      billingType: ProjectBillingType;
      fixedRateMinor: number | null;
      hourlyRateMinor: number | null;
      customerId: string | null;
      teamId: string | null;
      leadId: string | null;
      startDate: string | null;
      dueDate: string | null;
      isFavorite: boolean;
      isPrivate: boolean;
      isArchived: boolean;
      portalVisibility: Record<string, boolean>;
    }>,
  ): Promise<PmProjectDto | null> {
    const { portalVisibility, ...restPatch } = patch;
    const [p] = await this.db
      .update(projects)
      .set({
        ...restPatch,
        ...(portalVisibility !== undefined ? { portalVisibilityJson: portalVisibility } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
      .returning();
    if (!p) return null;

    await this.db.insert(activityLogs).values({
      workspaceId,
      actorId,
      actorType: 'user',
      verb: patch.isArchived !== undefined ? (patch.isArchived ? 'archived project' : 'restored project') : 'updated project',
      entityType: 'project',
      entityId: p.id,
      projectId: p.id,
      metadataJson: { name: p.name },
    });

    const [members, milestones] = await Promise.all([
      this.db.select().from(projectMembers).where(eq(projectMembers.projectId, p.id)),
      this.db.select().from(projectMilestones).where(eq(projectMilestones.projectId, p.id)),
    ]);

    return {
      id: p.id,
      key: p.key,
      name: p.name,
      description: p.description,
      icon: p.icon,
      color: p.color,
      status: p.status as ProjectStatus,
      billingType: p.billingType as ProjectBillingType,
      fixedRateMinor: p.fixedRateMinor,
      hourlyRateMinor: p.hourlyRateMinor,
      customerId: p.customerId,
      teamId: p.teamId,
      leadId: p.leadId,
      startDate: p.startDate,
      dueDate: p.dueDate,
      isFavorite: p.isFavorite,
      isPrivate: p.isPrivate,
      isArchived: p.isArchived,
      sortOrder: p.sortOrder,
      memberIds: members.map(m => m.userId),
      milestones: milestones.map(ms => ({
        id: ms.id,
        projectId: ms.projectId,
        name: ms.name,
        dueDate: ms.dueDate,
        completedAt: ms.completedAt?.toISOString() ?? null,
        sortOrder: ms.sortOrder,
      })),
      portalVisibility: p.portalVisibilityJson ?? {},
    };
  }

  async deleteProject(workspaceId: string, projectId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(projects)
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
      .returning({ id: projects.id });
    return deleted.length > 0;
  }

  async reviewHeads(ws: string, projectIds: string[]) {
    if (!projectIds.length) return [];
    const r = projectReviewVersions;
    return this.db
      .selectDistinctOn([r.projectId, r.milestoneId], {
        projectId: r.projectId,
        milestoneId: r.milestoneId,
        customerId: r.customerId,
        reviewerId: r.reviewerId,
        reviewerHash: r.reviewerHash,
        status: r.status,
      })
      .from(r)
      .where(and(eq(r.workspaceId, ws), inArray(r.projectId, projectIds)))
      .orderBy(r.projectId, r.milestoneId, desc(r.version));
  }

  async withProjectReviews<T>(
    ws: string,
    projectId: string,
    _readContacts: (id: string) => Promise<ReviewContact[]>,
    action: ReviewAction<T>,
  ): Promise<T | null> {
    return this.db.transaction(async tx => {
      // Lock the parent even for the first upload, which has no version row yet.
      const [project] = await tx
        .select()
        .from(projects)
        .where(and(eq(projects.workspaceId, ws), eq(projects.id, projectId)))
        .for('update');
      if (!project?.customerId || project.isArchived) return null;
      const people = await tx
        .select({
          id: contacts.id,
          email: contacts.email,
          firstName: contacts.firstName,
          lastName: contacts.lastName,
          portalEnabled: contacts.portalEnabled,
          portalPermissions: contacts.portalPermissionsJson,
        })
        .from(contacts)
        .where(and(eq(contacts.workspaceId, ws), eq(contacts.customerId, project.customerId)))
        .for('share');
      const milestones = await tx
        .select({ id: projectMilestones.id })
        .from(projectMilestones)
        .where(and(eq(projectMilestones.workspaceId, ws), eq(projectMilestones.projectId, projectId)));
      const versions = await tx
        .select()
        .from(projectReviewVersions)
        .where(and(eq(projectReviewVersions.workspaceId, ws), eq(projectReviewVersions.projectId, projectId)))
        .orderBy(desc(projectReviewVersions.version));
      const { result, save, completion } = action({ customerId: project.customerId, visibility: project.portalVisibilityJson, people, milestones, versions });
      if (save) {
        if (versions.some(v => v.id === save.id)) {
          const { status, decidedAt, decisionComment, comments } = save;
          await tx
            .update(projectReviewVersions)
            .set({ status, decidedAt, decisionComment, comments })
            .where(and(eq(projectReviewVersions.workspaceId, ws), eq(projectReviewVersions.projectId, projectId), eq(projectReviewVersions.id, save.id)));
        } else await tx.insert(projectReviewVersions).values(save);
        if (completion !== undefined)
          await tx
            .update(projectMilestones)
            .set({ completedAt: completion })
            .where(and(eq(projectMilestones.workspaceId, ws), eq(projectMilestones.projectId, projectId), eq(projectMilestones.id, save.milestoneId)));
      }
      return result;
    });
  }

  async createMilestone(workspaceId: string, projectId: string, input: { name: string; dueDate?: string | null }) {
    const [m] = await this.db
      .insert(projectMilestones)
      .values({ workspaceId, projectId, name: input.name, dueDate: input.dueDate ?? null })
      .returning();
    if (!m) return null;
    return { id: m.id, name: m.name, dueDate: m.dueDate };
  }

  async createTask(
    workspaceId: string,
    actorId: string,
    input: {
      projectId: string;
      title: string;
      description: string;
      status: TaskStatus;
      priority: TaskPriority;
      assigneeId?: string | null;
      startDate?: string | null;
      dueDate?: string | null;
      estimateMinutes?: number | null;
      labels: string[];
    },
  ): Promise<PmTaskDto | null> {
    // Atomically increment project sequence counter to prevent duplicate task keys under concurrency
    const [proj] = await this.db
      .update(projects)
      .set({ seqCounter: sql`${projects.seqCounter} + 1` })
      .where(and(eq(projects.id, input.projectId), eq(projects.workspaceId, workspaceId)))
      .returning({ id: projects.id, key: projects.key, seqCounter: projects.seqCounter });
    if (!proj) return null;

    const nextSeq = proj.seqCounter;

    const [t] = await this.db
      .insert(tasks)
      .values({
        workspaceId,
        projectId: proj.id,
        key: `${proj.key}-${nextSeq}`,
        title: input.title,
        description: input.description,
        status: input.status,
        priority: input.priority,
        assigneeId: input.assigneeId ?? null,
        reporterId: actorId,
        startDate: input.startDate ?? null,
        dueDate: input.dueDate ?? null,
        estimateMinutes: input.estimateMinutes ?? null,
        labels: input.labels,
        completedAt: input.status === 'done' ? new Date() : null,
      })
      .returning();
    if (!t) return null;

    await this.db.insert(activityLogs).values({
      workspaceId,
      actorId,
      actorType: 'user',
      verb: 'created task',
      entityType: 'task',
      entityId: t.id,
      projectId: proj.id,
      metadataJson: { key: t.key, title: t.title },
    });

    if (t.assigneeId && t.assigneeId !== actorId) {
      await this.db.insert(notifications).values({
        workspaceId,
        recipientId: t.assigneeId,
        type: 'assign',
        title: `Assigned to ${t.key}`,
        body: t.title,
        entityType: 'task',
        entityId: t.id,
      });
    }

    return {
      id: t.id,
      projectId: t.projectId,
      key: t.key,
      title: t.title,
      description: t.description,
      status: t.status as TaskStatus,
      priority: t.priority as TaskPriority,
      assigneeId: t.assigneeId,
      reporterId: t.reporterId,
      startDate: t.startDate,
      dueDate: t.dueDate,
      estimateMinutes: t.estimateMinutes,
      labels: t.labels,
      isFavorite: t.isFavorite,
      isArchived: t.isArchived,
      sortOrder: t.sortOrder,
      completedAt: t.completedAt?.toISOString() ?? null,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
      subtasks: [],
      commentCount: 0,
    };
  }

  async updateTask(
    workspaceId: string,
    taskId: string,
    actorId: string,
    patch: Partial<{
      projectId: string;
      title: string;
      description: string;
      status: TaskStatus;
      priority: TaskPriority;
      assigneeId: string | null;
      startDate: string | null;
      dueDate: string | null;
      estimateMinutes?: number | null;
      labels: string[];
      isFavorite: boolean;
      isArchived: boolean;
      sortOrder: number;
    }>,
  ): Promise<PmTaskDto | null> {
    const completedAtPatch = patch.status !== undefined ? { completedAt: patch.status === 'done' ? new Date() : null } : {};
    const destinationProject = patch.projectId
      ? sql`exists (select 1 from ${projects} where ${projects.id} = ${patch.projectId} and ${projects.workspaceId} = ${workspaceId})`
      : undefined;

    const [t] = await this.db
      .update(tasks)
      .set({ ...patch, ...completedAtPatch, updatedAt: new Date() })
      .where(and(eq(tasks.id, taskId), eq(tasks.workspaceId, workspaceId), destinationProject))
      .returning();
    if (!t) return null;

    await this.db.insert(activityLogs).values({
      workspaceId,
      actorId,
      actorType: 'user',
      verb: patch.status === 'done' ? 'completed task' : 'updated task',
      entityType: 'task',
      entityId: t.id,
      projectId: t.projectId,
      metadataJson: { key: t.key, title: t.title, status: t.status },
    });

    const [subs, comments] = await Promise.all([
      this.db.select().from(subtasks).where(eq(subtasks.taskId, t.id)).orderBy(asc(subtasks.sortOrder)),
      this.db.select().from(taskComments).where(eq(taskComments.taskId, t.id)),
    ]);

    return {
      id: t.id,
      projectId: t.projectId,
      key: t.key,
      title: t.title,
      description: t.description,
      status: t.status as TaskStatus,
      priority: t.priority as TaskPriority,
      assigneeId: t.assigneeId,
      reporterId: t.reporterId,
      startDate: t.startDate,
      dueDate: t.dueDate,
      estimateMinutes: t.estimateMinutes,
      labels: t.labels,
      isFavorite: t.isFavorite,
      isArchived: t.isArchived,
      sortOrder: t.sortOrder,
      completedAt: t.completedAt?.toISOString() ?? null,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
      subtasks: subs.map(s => ({
        id: s.id,
        taskId: s.taskId,
        title: s.title,
        isDone: s.isDone,
        assigneeId: s.assigneeId,
        dueDate: s.dueDate,
        sortOrder: s.sortOrder,
      })),
      commentCount: comments.length,
    };
  }

  async setTaskDependencies(workspaceId: string, taskId: string, dependencies: string[]): Promise<boolean> {
    return this.db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'pm-dependencies:' + workspaceId}, 0))`);
      const rows = await tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.workspaceId, workspaceId));
      const ids = rows.map(task => task.id);
      if (!ids.includes(taskId)) return false;
      const links = await tx
        .select()
        .from(taskDependencies)
        .where(and(inArray(taskDependencies.taskId, ids), inArray(taskDependencies.dependsOnTaskId, ids)));
      validateTaskDependencies(taskId, dependencies, new Set(ids), links);
      await tx.delete(taskDependencies).where(eq(taskDependencies.taskId, taskId));
      if (dependencies.length) {
        await tx.insert(taskDependencies).values(dependencies.map(dependsOnTaskId => ({ taskId, dependsOnTaskId })));
      }
      return true;
    });
  }

  async deleteTask(workspaceId: string, taskId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.workspaceId, workspaceId)))
      .returning({ id: tasks.id });
    return deleted.length > 0;
  }

  async createSubtask(
    workspaceId: string,
    taskId: string,
    input: { title: string; assigneeId?: string | null; dueDate?: string | null },
  ): Promise<PmSubtaskDto | null> {
    const [existingTask] = await this.db
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.workspaceId, workspaceId)))
      .limit(1);
    if (!existingTask) return null;

    const [s] = await this.db
      .insert(subtasks)
      .values({
        workspaceId,
        taskId,
        title: input.title,
        assigneeId: input.assigneeId ?? null,
        dueDate: input.dueDate ?? null,
      })
      .returning();
    if (!s) return null;
    return {
      id: s.id,
      taskId: s.taskId,
      title: s.title,
      isDone: s.isDone,
      assigneeId: s.assigneeId,
      dueDate: s.dueDate,
      sortOrder: s.sortOrder,
    };
  }

  async updateSubtask(
    workspaceId: string,
    subtaskId: string,
    patch: Partial<{ title: string; isDone: boolean; assigneeId: string | null; dueDate: string | null }>,
  ): Promise<PmSubtaskDto | null> {
    const [s] = await this.db
      .update(subtasks)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(subtasks.id, subtaskId), eq(subtasks.workspaceId, workspaceId)))
      .returning();
    if (!s) return null;
    return {
      id: s.id,
      taskId: s.taskId,
      title: s.title,
      isDone: s.isDone,
      assigneeId: s.assigneeId,
      dueDate: s.dueDate,
      sortOrder: s.sortOrder,
    };
  }

  async deleteSubtask(workspaceId: string, subtaskId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(subtasks)
      .where(and(eq(subtasks.id, subtaskId), eq(subtasks.workspaceId, workspaceId)))
      .returning({ id: subtasks.id });
    return deleted.length > 0;
  }

  async listTaskComments(workspaceId: string, taskId: string): Promise<PmCommentDto[]> {
    const rows = await this.db
      .select()
      .from(taskComments)
      .where(and(eq(taskComments.workspaceId, workspaceId), eq(taskComments.taskId, taskId)))
      .orderBy(asc(taskComments.createdAt));
    return rows.map(c => ({
      id: c.id,
      taskId: c.taskId,
      authorId: c.authorId,
      body: c.body,
      createdAt: c.createdAt.toISOString(),
    }));
  }

  async createTaskComment(workspaceId: string, taskId: string, authorId: string, body: string): Promise<PmCommentDto | null> {
    const [existingTask] = await this.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.workspaceId, workspaceId)))
      .limit(1);
    if (!existingTask) return null;

    const [c] = await this.db.insert(taskComments).values({ workspaceId, taskId, authorId, body }).returning();
    if (!c) return null;

    await this.db.insert(activityLogs).values({
      workspaceId,
      actorId: authorId,
      actorType: 'user',
      verb: 'commented on',
      entityType: 'task',
      entityId: existingTask.id,
      projectId: existingTask.projectId,
      metadataJson: { key: existingTask.key, title: existingTask.title },
    });

    return {
      id: c.id,
      taskId: c.taskId,
      authorId: c.authorId,
      body: c.body,
      createdAt: c.createdAt.toISOString(),
    };
  }

  async createTeam(workspaceId: string, actorId: string, input: { name: string; icon: string; color: string; description: string }): Promise<PmTeamDto> {
    const [t] = await this.db
      .insert(teams)
      .values({
        workspaceId,
        name: input.name,
        slug: slugify(input.name),
        icon: input.icon,
        color: input.color,
        description: input.description,
      })
      .returning();
    if (!t) throw new Error('Failed to create team');
    await this.db.insert(teamMembers).values({ teamId: t.id, userId: actorId }).onConflictDoNothing();
    return {
      id: t.id,
      name: t.name,
      slug: t.slug,
      icon: t.icon,
      color: t.color,
      description: t.description,
      memberIds: [actorId],
    };
  }

  async deleteTeam(workspaceId: string, teamId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(teams)
      .where(and(eq(teams.id, teamId), eq(teams.workspaceId, workspaceId)))
      .returning({ id: teams.id });
    return deleted.length > 0;
  }

  async countUnreadNotifications(workspaceId: string, userId: string): Promise<number> {
    const [row] = await this.db
      .select({ unread: sql<number>`count(*)::integer` })
      .from(notifications)
      .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.recipientId, userId), eq(notifications.isRead, false)));
    return row?.unread ?? 0;
  }

  async listInboxNotifications(workspaceId: string, userId: string, onlyUnread: boolean, offset: number, limit: number): Promise<PmNotificationDto[]> {
    const rows = await this.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.recipientId, userId), onlyUnread ? eq(notifications.isRead, false) : undefined))
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .offset(offset)
      .limit(limit);
    return rows.map(toNotificationDto);
  }

  async markNotificationRead(workspaceId: string, userId: string, notificationId: string): Promise<boolean> {
    const updated = await this.db
      .update(notifications)
      .set({ isRead: true, readAt: sql`coalesce(${notifications.readAt}, now())` })
      .where(and(eq(notifications.id, notificationId), eq(notifications.workspaceId, workspaceId), eq(notifications.recipientId, userId)))
      .returning({ id: notifications.id });
    return updated.length > 0;
  }

  async markAllNotificationsRead(workspaceId: string, userId: string): Promise<void> {
    await this.db
      .update(notifications)
      .set({ isRead: true, readAt: new Date() })
      .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.recipientId, userId), eq(notifications.isRead, false)));
  }

  async createNotification(input: {
    workspaceId: string;
    recipientId: string;
    actorId?: string | null;
    kind: string;
    title: string;
    body?: string;
    entityType?: string | null;
    entityId?: string | null;
  }): Promise<void> {
    await this.db.insert(notifications).values({
      workspaceId: input.workspaceId,
      recipientId: input.recipientId,
      type: input.kind,
      title: input.title,
      body: input.body ?? '',
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      isRead: false,
    });
  }
}

/** In-memory PmStore for fast deterministic API & RBAC tests without a live PostgreSQL server. */
export class MemoryPmStore implements PmStore {
  private workspaceMeta = new Map<string, WorkspaceBootstrapPayload['workspace']>();
  private projectsList: Array<PmProjectDto & { workspaceId: string; seqCounter: number }> = [];
  private tasksList: Array<PmTaskDto & { workspaceId: string }> = [];
  private commentsList: Array<PmCommentDto & { workspaceId: string }> = [];
  private teamsList: Array<PmTeamDto & { workspaceId: string }> = [];
  private activityList: Array<PmActivityDto & { workspaceId: string }> = [];
  private notifsList: Array<WorkspaceBootstrapPayload['notifications'][number] & { workspaceId: string }> = [];

  constructor(
    private readonly resolveAuthMeta?: (
      workspaceId: string,
    ) => Promise<{ workspace: WorkspaceBootstrapPayload['workspace']; members: WorkspaceBootstrapPayload['members'] }>,
  ) {}

  async listTeamsForUser(workspaceId: string, userId: string) {
    return this.teamsList
      .filter(t => t.workspaceId === workspaceId)
      .map(t => ({ id: t.id, name: t.name, isMember: t.memberIds.includes(userId) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  async setTeamMembers(ws: string, teamId: string, ids: string[]) {
    const team = this.teamsList.find(t => t.workspaceId === ws && t.id === teamId);
    if (!team) return false;
    const meta = await this.resolveAuthMeta?.(ws);
    if (meta && ids.some(id => !meta.members.some(m => m.id === id && m.status === 'active'))) return false;
    team.memberIds = [...ids];
    return true;
  }
  async teamMemberIds(workspaceId: string, teamId: string) {
    return this.teamsList.find(t => t.workspaceId === workspaceId && t.id === teamId)?.memberIds ?? [];
  }
  async canSeeProject(workspaceId: string, projectId: string, userId: string, activeCustomerId?: string) {
    return this.projectsList.some(
      p =>
        p.workspaceId === workspaceId &&
        p.id === projectId &&
        (!activeCustomerId || (p.customerId === activeCustomerId && !p.isArchived && p.status !== 'complete')) &&
        (!p.isPrivate || p.memberIds.includes(userId)),
    );
  }
  async visibleTaskFacts(workspaceId: string, taskId: string, userId: string) {
    const task = this.tasksList.find(t => t.workspaceId === workspaceId && t.id === taskId && !t.isArchived);
    if (!task || !(await this.canSeeProject(workspaceId, task.projectId, userId))) return null;
    return { key: task.key, status: task.status, priority: task.priority, assigned: !!task.assigneeId, scheduled: !!task.dueDate };
  }
  async getBootstrap(workspaceId: string, userId: string): Promise<WorkspaceBootstrapPayload> {
    const resolved = this.resolveAuthMeta ? await this.resolveAuthMeta(workspaceId) : null;
    const ws = this.workspaceMeta.get(workspaceId) ??
      resolved?.workspace ?? {
        id: workspaceId,
        name: 'CRM Studio',
        slug: 'crm-studio',
        brandColor: '#4b5bd6',
        defaultCurrency: 'NGN',
        timezone: 'UTC',
      };

    return {
      workspace: ws,
      members: resolved?.members ?? [],
      teams: this.teamsList.filter(t => t.workspaceId === workspaceId).map(({ workspaceId: _w, ...t }) => t),
      projects: this.projectsList.filter(p => p.workspaceId === workspaceId).map(({ workspaceId: _w, seqCounter: _s, ...p }) => p),
      tasks: this.tasksList.filter(t => t.workspaceId === workspaceId).map(({ workspaceId: _w, ...t }) => t),
      files: [],
      activity: this.activityList.filter(a => a.workspaceId === workspaceId).map(({ workspaceId: _w, ...a }) => a),
      notifications: this.notifsList.filter(n => n.workspaceId === workspaceId && n.recipientId === userId).map(({ workspaceId: _w, ...n }) => n),
    };
  }

  async updateWorkspace(workspaceId: string, patch: { name?: string; defaultCurrency?: string; brandColor?: string; timezone?: string }) {
    const current = (await this.getBootstrap(workspaceId, '')).workspace;
    const updated = {
      ...current,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.defaultCurrency !== undefined ? { defaultCurrency: patch.defaultCurrency.toUpperCase() } : {}),
      ...(patch.brandColor !== undefined ? { brandColor: patch.brandColor } : {}),
      ...(patch.timezone !== undefined ? { timezone: patch.timezone } : {}),
    };
    this.workspaceMeta.set(workspaceId, updated);
    return updated;
  }

  async createProject(
    workspaceId: string,
    actorId: string,
    input: {
      name: string;
      key: string;
      description: string;
      icon: string;
      color: string;
      status: ProjectStatus;
      billingType: ProjectBillingType;
      fixedRateMinor?: number | null;
      hourlyRateMinor?: number | null;
      customerId?: string | null;
      teamId?: string | null;
      leadId?: string | null;
      startDate?: string | null;
      dueDate?: string | null;
      isPrivate: boolean;
    },
  ): Promise<PmProjectDto> {
    const p = {
      id: randomUUID(),
      workspaceId,
      key: input.key.toUpperCase(),
      name: input.name,
      description: input.description,
      icon: input.icon,
      color: input.color,
      status: input.status,
      billingType: input.billingType,
      fixedRateMinor: input.fixedRateMinor ?? null,
      hourlyRateMinor: input.hourlyRateMinor ?? null,
      customerId: input.customerId ?? null,
      teamId: input.teamId ?? null,
      leadId: input.leadId ?? actorId,
      startDate: input.startDate ?? null,
      dueDate: input.dueDate ?? null,
      isFavorite: false,
      isPrivate: input.isPrivate,
      isArchived: false,
      sortOrder: this.projectsList.length + 1,
      seqCounter: 100,
      memberIds: [actorId],
      milestones: [],
    };
    this.projectsList.push(p);
    this.activityList.unshift({
      id: randomUUID(),
      workspaceId,
      actorId,
      actorType: 'user',
      verb: 'created project',
      entityType: 'project',
      entityId: p.id,
      projectId: p.id,
      metadataJson: { name: p.name, key: p.key },
      createdAt: new Date().toISOString(),
    });
    const { workspaceId: _w, seqCounter: _s, ...dto } = p;
    return dto;
  }

  async updateProject(
    workspaceId: string,
    projectId: string,
    actorId: string,
    patch: Partial<{
      name: string;
      description: string;
      icon: string;
      color: string;
      status: ProjectStatus;
      billingType: ProjectBillingType;
      fixedRateMinor: number | null;
      hourlyRateMinor: number | null;
      customerId: string | null;
      teamId: string | null;
      leadId: string | null;
      startDate: string | null;
      dueDate: string | null;
      isFavorite: boolean;
      isPrivate: boolean;
      isArchived: boolean;
      portalVisibility: Record<string, boolean>;
    }>,
  ): Promise<PmProjectDto | null> {
    const p = this.projectsList.find(x => x.id === projectId && x.workspaceId === workspaceId);
    if (!p) return null;
    Object.assign(p, patch);
    this.activityList.unshift({
      id: randomUUID(),
      workspaceId,
      actorId,
      actorType: 'user',
      verb: 'updated project',
      entityType: 'project',
      entityId: p.id,
      projectId: p.id,
      metadataJson: { name: p.name },
      createdAt: new Date().toISOString(),
    });
    const { workspaceId: _w, seqCounter: _s, ...dto } = p;
    return dto;
  }

  async deleteProject(workspaceId: string, projectId: string): Promise<boolean> {
    const before = this.projectsList.length;
    this.projectsList = this.projectsList.filter(p => !(p.id === projectId && p.workspaceId === workspaceId));
    this.tasksList = this.tasksList.filter(t => !(t.projectId === projectId && t.workspaceId === workspaceId));
    return this.projectsList.length < before;
  }

  private readonly reviewVersions = new Map<string, ReviewVersion>();
  async reviewHeads(ws: string, projectIds: string[]) {
    const latest = new Map<string, ReviewVersion>();
    for (const v of this.reviewVersions.values()) {
      if (v.workspaceId === ws && projectIds.includes(v.projectId) && v.version > (latest.get(v.milestoneId)?.version ?? 0)) latest.set(v.milestoneId, v);
    }
    return [...latest.values()];
  }
  async withProjectReviews<T>(
    ws: string,
    projectId: string,
    readContacts: (id: string) => Promise<ReviewContact[]>,
    action: ReviewAction<T>,
  ): Promise<T | null> {
    const project = this.projectsList.find(p => p.workspaceId === ws && p.id === projectId);
    const customerId = project?.customerId;
    if (!project || !customerId) return null;
    const people = await readContacts(customerId);
    // The current-version check and both writes run synchronously.
    if (!this.projectsList.includes(project) || project.customerId !== customerId || project.isArchived) return null;
    const versions = [...this.reviewVersions.values()].filter(v => v.workspaceId === ws && v.projectId === projectId).sort((a, b) => b.version - a.version);
    const { result, save, completion } = action({ customerId, visibility: project.portalVisibility ?? {}, people, milestones: project.milestones, versions });
    if (save) {
      this.reviewVersions.set(save.id, save);
      if (completion !== undefined) project.milestones.find(m => m.id === save.milestoneId)!.completedAt = completion?.toISOString() ?? null;
    }
    return result;
  }

  async createMilestone(workspaceId: string, projectId: string, input: { name: string; dueDate?: string | null }) {
    const p = this.projectsList.find(x => x.id === projectId && x.workspaceId === workspaceId);
    if (!p) return null;
    const ms = {
      id: randomUUID(),
      projectId,
      name: input.name,
      dueDate: input.dueDate ?? null,
      completedAt: null,
      sortOrder: p.milestones.length,
    };
    p.milestones.push(ms);
    return { id: ms.id, name: ms.name, dueDate: ms.dueDate };
  }

  async createTask(
    workspaceId: string,
    actorId: string,
    input: {
      projectId: string;
      title: string;
      description: string;
      status: TaskStatus;
      priority: TaskPriority;
      assigneeId?: string | null;
      startDate?: string | null;
      dueDate?: string | null;
      estimateMinutes?: number | null;
      labels: string[];
    },
  ): Promise<PmTaskDto | null> {
    const proj = this.projectsList.find(p => p.id === input.projectId && p.workspaceId === workspaceId);
    if (!proj) return null;
    proj.seqCounter += 1;
    const now = new Date().toISOString();
    const t = {
      id: randomUUID(),
      workspaceId,
      projectId: proj.id,
      key: `${proj.key}-${proj.seqCounter}`,
      title: input.title,
      description: input.description,
      status: input.status,
      priority: input.priority,
      assigneeId: input.assigneeId ?? null,
      reporterId: actorId,
      startDate: input.startDate ?? null,
      dueDate: input.dueDate ?? null,
      estimateMinutes: input.estimateMinutes ?? null,
      labels: input.labels,
      isFavorite: false,
      isArchived: false,
      sortOrder: this.tasksList.length + 1,
      completedAt: input.status === 'done' ? now : null,
      createdAt: now,
      updatedAt: now,
      subtasks: [],
      commentCount: 0,
    };
    this.tasksList.push(t);
    this.activityList.unshift({
      id: randomUUID(),
      workspaceId,
      actorId,
      actorType: 'user',
      verb: 'created task',
      entityType: 'task',
      entityId: t.id,
      projectId: proj.id,
      metadataJson: { key: t.key, title: t.title },
      createdAt: now,
    });
    if (t.assigneeId && t.assigneeId !== actorId) {
      this.notifsList.unshift({
        id: randomUUID(),
        workspaceId,
        recipientId: t.assigneeId,
        type: 'assign',
        title: `Assigned to ${t.key}`,
        body: t.title,
        entityType: 'task',
        entityId: t.id,
        isRead: false,
        createdAt: now,
      });
    }
    const { workspaceId: _w, ...dto } = t;
    return dto;
  }

  async updateTask(
    workspaceId: string,
    taskId: string,
    actorId: string,
    patch: Partial<{
      projectId: string;
      title: string;
      description: string;
      status: TaskStatus;
      priority: TaskPriority;
      assigneeId: string | null;
      startDate: string | null;
      dueDate: string | null;
      estimateMinutes?: number | null;
      labels: string[];
      isFavorite: boolean;
      isArchived: boolean;
      sortOrder: number;
    }>,
  ): Promise<PmTaskDto | null> {
    const t = this.tasksList.find(x => x.id === taskId && x.workspaceId === workspaceId);
    if (!t) return null;
    if (patch.projectId && !this.projectsList.some(project => project.id === patch.projectId && project.workspaceId === workspaceId)) return null;
    Object.assign(t, patch, {
      updatedAt: new Date().toISOString(),
      ...(patch.status !== undefined ? { completedAt: patch.status === 'done' ? new Date().toISOString() : null } : {}),
    });
    this.activityList.unshift({
      id: randomUUID(),
      workspaceId,
      actorId,
      actorType: 'user',
      verb: patch.status === 'done' ? 'completed task' : 'updated task',
      entityType: 'task',
      entityId: t.id,
      projectId: t.projectId,
      metadataJson: { key: t.key, title: t.title },
      createdAt: new Date().toISOString(),
    });
    const { workspaceId: _w, ...dto } = t;
    return dto;
  }

  async setTaskDependencies(workspaceId: string, taskId: string, dependencies: string[]): Promise<boolean> {
    const workspaceTasks = this.tasksList.filter(task => task.workspaceId === workspaceId);
    const task = workspaceTasks.find(entry => entry.id === taskId);
    if (!task) return false;
    validateTaskDependencies(
      taskId,
      dependencies,
      new Set(workspaceTasks.map(entry => entry.id)),
      workspaceTasks.flatMap(entry => (entry.dependsOnTaskIds ?? []).map(dependsOnTaskId => ({ taskId: entry.id, dependsOnTaskId }))),
    );
    task.dependsOnTaskIds = dependencies;
    return true;
  }

  async deleteTask(workspaceId: string, taskId: string): Promise<boolean> {
    const before = this.tasksList.length;
    this.tasksList = this.tasksList.filter(t => !(t.id === taskId && t.workspaceId === workspaceId));
    for (const task of this.tasksList) {
      if (task.workspaceId === workspaceId && task.dependsOnTaskIds?.includes(taskId))
        task.dependsOnTaskIds = task.dependsOnTaskIds.filter(id => id !== taskId);
    }
    return this.tasksList.length < before;
  }

  async createSubtask(
    workspaceId: string,
    taskId: string,
    input: { title: string; assigneeId?: string | null; dueDate?: string | null },
  ): Promise<PmSubtaskDto | null> {
    const t = this.tasksList.find(x => x.id === taskId && x.workspaceId === workspaceId);
    if (!t) return null;
    const sub: PmSubtaskDto = {
      id: randomUUID(),
      taskId,
      title: input.title,
      isDone: false,
      assigneeId: input.assigneeId ?? null,
      dueDate: input.dueDate ?? null,
      sortOrder: t.subtasks.length + 1,
    };
    t.subtasks.push(sub);
    return sub;
  }

  async updateSubtask(
    workspaceId: string,
    subtaskId: string,
    patch: Partial<{ title: string; isDone: boolean; assigneeId: string | null; dueDate: string | null }>,
  ): Promise<PmSubtaskDto | null> {
    for (const t of this.tasksList) {
      if (t.workspaceId !== workspaceId) continue;
      const sub = t.subtasks.find(s => s.id === subtaskId);
      if (sub) {
        Object.assign(sub, patch);
        return sub;
      }
    }
    return null;
  }

  async deleteSubtask(workspaceId: string, subtaskId: string): Promise<boolean> {
    for (const t of this.tasksList) {
      if (t.workspaceId !== workspaceId) continue;
      const before = t.subtasks.length;
      t.subtasks = t.subtasks.filter(s => s.id !== subtaskId);
      if (t.subtasks.length < before) return true;
    }
    return false;
  }

  async listTaskComments(workspaceId: string, taskId: string): Promise<PmCommentDto[]> {
    return this.commentsList.filter(c => c.workspaceId === workspaceId && c.taskId === taskId).map(({ workspaceId: _w, ...c }) => c);
  }

  async createTaskComment(workspaceId: string, taskId: string, authorId: string, body: string): Promise<PmCommentDto | null> {
    const t = this.tasksList.find(x => x.id === taskId && x.workspaceId === workspaceId);
    if (!t) return null;
    const comment = {
      id: randomUUID(),
      workspaceId,
      taskId,
      authorId,
      body,
      createdAt: new Date().toISOString(),
    };
    this.commentsList.push(comment);
    t.commentCount += 1;
    const { workspaceId: _w, ...dto } = comment;
    return dto;
  }

  async createTeam(workspaceId: string, actorId: string, input: { name: string; icon: string; color: string; description: string }): Promise<PmTeamDto> {
    const team = {
      id: randomUUID(),
      workspaceId,
      name: input.name,
      slug: slugify(input.name),
      icon: input.icon,
      color: input.color,
      description: input.description,
      memberIds: [actorId],
    };
    this.teamsList.push(team);
    const { workspaceId: _w, ...dto } = team;
    return dto;
  }

  async deleteTeam(workspaceId: string, teamId: string): Promise<boolean> {
    const before = this.teamsList.length;
    this.teamsList = this.teamsList.filter(t => !(t.id === teamId && t.workspaceId === workspaceId));
    return this.teamsList.length < before;
  }

  async countUnreadNotifications(workspaceId: string, userId: string): Promise<number> {
    return this.notifsList.filter(n => n.workspaceId === workspaceId && n.recipientId === userId && !n.isRead).length;
  }

  async listInboxNotifications(workspaceId: string, userId: string, onlyUnread: boolean, offset: number, limit: number): Promise<PmNotificationDto[]> {
    return this.notifsList
      .filter(n => n.workspaceId === workspaceId && n.recipientId === userId && (!onlyUnread || !n.isRead))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .slice(offset, offset + limit)
      .map(({ workspaceId: _workspaceId, ...dto }) => dto);
  }

  async markNotificationRead(workspaceId: string, userId: string, notificationId: string): Promise<boolean> {
    const n = this.notifsList.find(x => x.id === notificationId && x.workspaceId === workspaceId && x.recipientId === userId);
    if (!n) return false;
    n.isRead = true;
    return true;
  }

  async markAllNotificationsRead(workspaceId: string, userId: string): Promise<void> {
    for (const n of this.notifsList) {
      if (n.workspaceId === workspaceId && n.recipientId === userId) n.isRead = true;
    }
  }

  async createNotification(input: {
    workspaceId: string;
    recipientId: string;
    actorId?: string | null;
    kind: string;
    title: string;
    body?: string;
    entityType?: string | null;
    entityId?: string | null;
  }): Promise<void> {
    this.notifsList.unshift({
      id: randomUUID(),
      workspaceId: input.workspaceId,
      recipientId: input.recipientId,
      type: input.kind,
      title: input.title,
      body: input.body ?? '',
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      isRead: false,
      createdAt: new Date().toISOString(),
    });
  }
}
