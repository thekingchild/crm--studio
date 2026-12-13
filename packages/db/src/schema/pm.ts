import { bigint, boolean, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { teams, users, workspaces } from './core.js';
import { customers, contacts } from './crm.js';
import type { ReviewComment, ProjectReviewDto } from '@crm-studio/shared';

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id').references((): AnyPgColumn => customers.id, { onDelete: 'set null' }),
    key: text('key').notNull(),
    name: text('name').notNull(),
    description: text('description').default('').notNull(),
    icon: text('icon').default('folder-kanban').notNull(),
    color: text('color').default('indigo').notNull(),
    status: text('status').default('active').notNull(), // active | ontrack | atrisk | paused | complete
    billingType: text('billing_type').default('non_billable').notNull(), // non_billable | fixed_rate | project_hours | task_hours
    fixedRateMinor: bigint('fixed_rate_minor', { mode: 'number' }),
    hourlyRateMinor: bigint('hourly_rate_minor', { mode: 'number' }),
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'set null' }),
    leadId: uuid('lead_id').references(() => users.id, { onDelete: 'set null' }),
    startDate: date('start_date'),
    dueDate: date('due_date'),
    isFavorite: boolean('is_favorite').default(false).notNull(),
    isPrivate: boolean('is_private').default(false).notNull(),
    isArchived: boolean('is_archived').default(false).notNull(),
    sortOrder: integer('sort_order').default(0).notNull(),
    seqCounter: integer('seq_counter').default(100).notNull(),
    portalVisibilityJson: jsonb('portal_visibility_json').$type<Record<string, boolean>>().default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('projects_workspace_key_uidx').on(table.workspaceId, table.key),
    index('projects_workspace_idx').on(table.workspaceId),
    index('projects_customer_idx').on(table.customerId),
  ],
);

export const projectMembers = pgTable(
  'project_members',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [primaryKey({ columns: [table.projectId, table.userId] })],
);

export const projectMilestones = pgTable(
  'project_milestones',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    dueDate: date('due_date'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    sortOrder: integer('sort_order').default(0).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('milestones_project_idx').on(table.projectId)],
);

export const tasks = pgTable(
  'tasks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    title: text('title').notNull(),
    description: text('description').default('').notNull(),
    status: text('status').default('todo').notNull(), // backlog | todo | progress | review | done
    priority: text('priority').default('none').notNull(), // none | low | medium | high | urgent
    assigneeId: uuid('assignee_id').references(() => users.id, { onDelete: 'set null' }),
    reporterId: uuid('reporter_id').references(() => users.id, { onDelete: 'set null' }),
    startDate: date('start_date'),
    dueDate: date('due_date'),
    estimateMinutes: integer('estimate_minutes'),
    labels: text('labels').array().default([]).notNull(),
    isFavorite: boolean('is_favorite').default(false).notNull(),
    isArchived: boolean('is_archived').default(false).notNull(),
    recurRule: text('recur_rule'),
    sortOrder: integer('sort_order').default(0).notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('tasks_workspace_key_uidx').on(table.workspaceId, table.key),
    index('tasks_workspace_idx').on(table.workspaceId),
    index('tasks_project_idx').on(table.projectId),
    index('tasks_assignee_idx').on(table.assigneeId),
    index('tasks_status_idx').on(table.status),
  ],
);

export const subtasks = pgTable(
  'subtasks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    isDone: boolean('is_done').default(false).notNull(),
    assigneeId: uuid('assignee_id').references(() => users.id, { onDelete: 'set null' }),
    dueDate: date('due_date'),
    sortOrder: integer('sort_order').default(0).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('subtasks_task_idx').on(table.taskId)],
);

export const taskDependencies = pgTable(
  'task_dependencies',
  {
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    dependsOnTaskId: uuid('depends_on_task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [primaryKey({ columns: [table.taskId, table.dependsOnTaskId] })],
);

export const taskComments = pgTable(
  'task_comments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
    body: text('body').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('task_comments_task_idx').on(table.taskId)],
);

export const files = pgTable(
  'files',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    uploadedById: uuid('uploaded_by_id').references(() => users.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    mimeType: text('mime_type').default('application/octet-stream').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).default(0).notNull(),
    storageDriver: text('storage_driver').default('local').notNull(),
    storageKey: text('storage_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('files_workspace_idx').on(table.workspaceId), index('files_project_idx').on(table.projectId)],
);

export const savedViews = pgTable(
  'saved_views',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    viewType: text('view_type').default('list').notNull(), // board | list | table | calendar | timeline
    configJson: jsonb('config_json').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('saved_views_project_idx').on(table.projectId)],
);

export const activityLogs = pgTable(
  'activity_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    actorType: text('actor_type').default('user').notNull(), // user | client | api_key | mcp_agent | system
    verb: text('verb').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id'),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    index('activity_workspace_idx').on(table.workspaceId),
    index('activity_project_idx').on(table.projectId),
    index('activity_ws_created_idx').on(table.workspaceId, table.createdAt),
  ],
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    recipientId: uuid('recipient_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').default('update').notNull(), // mention | assign | comment | invoice | payment | update
    title: text('title').notNull(),
    body: text('body').default('').notNull(),
    entityType: text('entity_type'),
    entityId: uuid('entity_id'),
    isRead: boolean('is_read').default(false).notNull(),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('notifications_recipient_idx').on(table.recipientId)],
);

export type Project = typeof projects.$inferSelect;
export type ProjectMilestone = typeof projectMilestones.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type Subtask = typeof subtasks.$inferSelect;
export type TaskComment = typeof taskComments.$inferSelect;
export type FileRecord = typeof files.$inferSelect;
export type SavedView = typeof savedViews.$inferSelect;
export type ActivityLog = typeof activityLogs.$inferSelect;
export type Notification = typeof notifications.$inferSelect;

export const reportSchedules = pgTable(
  'report_schedules',
  {
    reportId: uuid('report_id')
      .primaryKey()
      .references(() => savedViews.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    revision: uuid('revision').notNull(),
    version: uuid('version').notNull(),
    config: jsonb('config').$type<import('@crm-studio/shared').ReportSchedule>().notNull(),
    nextAt: timestamp('next_at', { withTimezone: true }),
    runId: uuid('run_id'),
    last: jsonb('last').$type<{
      at: string;
      statuses: Record<string, import('@crm-studio/shared').ReportDeliveryStatus>;
    }>(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    fileEnc: text('file_enc'),
  },
  t => [index('report_schedules_due').on(t.workspaceId, t.nextAt)],
);

// One immutable upload per request. The highest version for a milestone is current.
export const projectReviewVersions = pgTable(
  'project_review_versions',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    milestoneId: uuid('milestone_id')
      .notNull()
      .references(() => projectMilestones.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    reviewerId: uuid('reviewer_id').references(() => contacts.id, { onDelete: 'set null' }),
    reviewerHash: text('reviewer_hash').notNull(),
    requestedById: uuid('requested_by_id').references(() => users.id, { onDelete: 'set null' }),
    version: integer('version').notNull(),
    storageKey: text('storage_key'),
    name: text('name').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),
    message: text('message').notNull(),
    status: text('status').$type<ProjectReviewDto['status']>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true, mode: 'string' }),
    decisionComment: text('decision_comment').notNull().default(''),
    comments: jsonb('comments').$type<ReviewComment[]>().notNull().default([]),
  },
  t => [uniqueIndex('review_milestone_version_uidx').on(t.workspaceId, t.projectId, t.milestoneId, t.version)],
);
