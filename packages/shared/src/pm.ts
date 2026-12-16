import { z } from 'zod';

export const TASK_STATUSES = ['backlog', 'todo', 'progress', 'review', 'done'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const PROJECT_STATUSES = ['active', 'ontrack', 'atrisk', 'paused', 'complete'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const PROJECT_BILLING_TYPES = ['non_billable', 'fixed_rate', 'project_hours', 'task_hours'] as const;
export type ProjectBillingType = (typeof PROJECT_BILLING_TYPES)[number];

export const PROJECT_COLORS: Record<string, string> = {
  indigo: '#5A67D8',
  blue: '#3B82C4',
  violet: '#8662C9',
  teal: '#23918A',
  rose: '#C54B78',
  amber: '#C48A1E',
  green: '#3D8E5F',
  orange: '#C0612B',
  slate: '#6B6760',
};

export const TASK_STATUS_META: Record<TaskStatus, { name: string; color: string }> = {
  backlog: { name: 'Backlog', color: 'var(--st-backlog)' },
  todo: { name: 'To do', color: 'var(--st-todo)' },
  progress: { name: 'In progress', color: 'var(--st-progress)' },
  review: { name: 'In review', color: 'var(--st-review)' },
  done: { name: 'Done', color: 'var(--st-done)' },
};

export const TASK_PRIORITY_META: Record<TaskPriority, { name: string; weight: number }> = {
  none: { name: 'No priority', weight: 0 },
  low: { name: 'Low', weight: 1 },
  medium: { name: 'Medium', weight: 2 },
  high: { name: 'High', weight: 3 },
  urgent: { name: 'Urgent', weight: 4 },
};

export const PROJECT_STATUS_META: Record<ProjectStatus, { name: string; color: string }> = {
  active: { name: 'Active', color: 'var(--blue)' },
  ontrack: { name: 'On track', color: 'var(--green)' },
  atrisk: { name: 'At risk', color: 'var(--amber)' },
  paused: { name: 'Paused', color: 'var(--gray)' },
  complete: { name: 'Complete', color: 'var(--violet)' },
};

export const LABEL_META: Record<string, { name: string; color: string }> = {
  design: { name: 'Design', color: '#C54B78' },
  frontend: { name: 'Frontend', color: '#3B82C4' },
  backend: { name: 'Backend', color: '#8662C9' },
  billing: { name: 'Billing', color: '#3D8E5F' },
  bug: { name: 'Bug', color: '#B23C30' },
  docs: { name: 'Docs', color: '#C48A1E' },
  mobile: { name: 'Mobile', color: '#23918A' },
};

export const createProjectSchema = z.object({
  name: z.string().trim().min(1, 'Project name is required').max(120),
  key: z
    .string()
    .trim()
    .min(2, 'Key must be 2–8 letters')
    .max(8)
    .regex(/^[A-Za-z0-9]+$/, 'Key must be alphanumeric')
    .transform(v => v.toUpperCase()),
  description: z.string().max(4000).optional().default(''),
  icon: z.string().max(40).optional().default('folder-kanban'),
  color: z.string().max(24).optional().default('indigo'),
  status: z.enum(PROJECT_STATUSES).optional().default('active'),
  billingType: z.enum(PROJECT_BILLING_TYPES).optional().default('non_billable'),
  fixedRateMinor: z.number().int().min(0).nullable().optional(),
  hourlyRateMinor: z.number().int().min(0).nullable().optional(),
  customerId: z.string().uuid().nullable().optional(),
  teamId: z.string().uuid().nullable().optional(),
  leadId: z.string().uuid().nullable().optional(),
  startDate: z.string().nullable().optional(),
  dueDate: z.string().nullable().optional(),
  isPrivate: z.boolean().optional().default(false),
});

export const updateProjectSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(4000).optional(),
  icon: z.string().max(40).optional(),
  color: z.string().max(24).optional(),
  status: z.enum(PROJECT_STATUSES).optional(),
  billingType: z.enum(PROJECT_BILLING_TYPES).optional(),
  fixedRateMinor: z.number().int().min(0).nullable().optional(),
  hourlyRateMinor: z.number().int().min(0).nullable().optional(),
  customerId: z.string().uuid().nullable().optional(),
  teamId: z.string().uuid().nullable().optional(),
  leadId: z.string().uuid().nullable().optional(),
  startDate: z.string().nullable().optional(),
  dueDate: z.string().nullable().optional(),
  isFavorite: z.boolean().optional(),
  isPrivate: z.boolean().optional(),
  isArchived: z.boolean().optional(),
});

const taskEstimate = z.number().int().min(0).max(2_147_483_647).nullable().optional();

export const createTaskSchema = z.object({
  projectId: z.string().uuid('Valid project is required'),
  title: z.string().trim().min(1, 'Task title is required').max(200),
  description: z.string().max(8000).optional().default(''),
  status: z.enum(TASK_STATUSES).optional().default('todo'),
  priority: z.enum(TASK_PRIORITIES).optional().default('none'),
  assigneeId: z.string().uuid().nullable().optional(),
  startDate: z.iso.date().nullable().optional(),
  dueDate: z.iso.date().nullable().optional(),
  estimateMinutes: taskEstimate,
  labels: z.array(z.string()).optional().default([]),
});

export const updateTaskSchema = z.object({
  projectId: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(8000).optional(),
  status: z.enum(TASK_STATUSES).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  startDate: z.iso.date().nullable().optional(),
  dueDate: z.iso.date().nullable().optional(),
  estimateMinutes: taskEstimate,
  labels: z.array(z.string()).optional(),
  isFavorite: z.boolean().optional(),
  isArchived: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

export const createSubtaskSchema = z.object({
  title: z.string().trim().min(1, 'Subtask title is required').max(200),
  assigneeId: z.string().uuid().nullable().optional(),
  dueDate: z.string().nullable().optional(),
});

export const updateSubtaskSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  isDone: z.boolean().optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  dueDate: z.string().nullable().optional(),
});

export const createCommentSchema = z.object({
  body: z.string().trim().min(1, 'Comment cannot be empty').max(4000),
});

export const createTeamSchema = z.object({
  name: z.string().trim().min(2, 'Team name is required').max(80),
  icon: z.string().max(40).optional().default('users'),
  color: z.string().max(24).optional().default('#5A67D8'),
  description: z.string().max(400).optional().default(''),
});

export const updateWorkspaceSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  defaultCurrency: z.string().trim().length(3).optional(),
  brandColor: z.string().trim().max(24).optional(),
  timezone: z.string().trim().min(2).max(64).optional(),
});

export interface PmSubtaskDto {
  id: string;
  taskId: string;
  title: string;
  isDone: boolean;
  assigneeId: string | null;
  dueDate: string | null;
  sortOrder: number;
}

export interface PmCommentDto {
  id: string;
  taskId: string;
  authorId: string | null;
  body: string;
  createdAt: string;
}

export interface PmTaskDto {
  id: string;
  projectId: string;
  key: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  assigneeId: string | null;
  reporterId: string | null;
  startDate: string | null;
  dueDate: string | null;
  estimateMinutes?: number | null;
  inactiveProject?: boolean;
  labels: string[];
  isFavorite: boolean;
  isArchived: boolean;
  sortOrder: number;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  subtasks: PmSubtaskDto[];
  commentCount: number;
  dependsOnTaskIds?: string[];
}

export interface PmMilestoneDto {
  id: string;
  projectId: string;
  name: string;
  dueDate: string | null;
  completedAt: string | null;
  sortOrder: number;
}

export interface PmProjectDto {
  id: string;
  key: string;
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
  sortOrder: number;
  memberIds: string[];
  milestones: PmMilestoneDto[];
  portalVisibility?: Record<string, boolean>;
}

export interface PmTeamDto {
  id: string;
  name: string;
  slug: string;
  icon: string;
  color: string;
  description: string;
  memberIds: string[];
}

export interface PmActivityDto {
  id: string;
  actorId: string | null;
  actorType: string;
  verb: string;
  entityType: string;
  entityId: string | null;
  projectId: string | null;
  metadataJson: Record<string, unknown>;
  createdAt: string;
}

export interface PmNotificationDto {
  id: string;
  recipientId: string;
  type: string;
  title: string;
  body: string;
  entityType: string | null;
  entityId: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface PmFileDto {
  id: string;
  projectId: string | null;
  taskId: string | null;
  uploadedById: string | null;
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export interface WorkspaceBootstrapPayload {
  memberLimit?: number | null;
  workspace: {
    id: string;
    name: string;
    slug: string;
    brandColor: string;
    defaultCurrency: string;
    timezone: string;
  };
  members: Array<{
    id: string;
    email: string;
    name: string;
    title: string;
    avatarColor: string;
    timezone: string;
    status: string;
    role: { id: string; key: string; name: string };
  }>;
  teams: PmTeamDto[];
  projects: PmProjectDto[];
  tasks: PmTaskDto[];
  files: PmFileDto[];
  activity: PmActivityDto[];
  notifications: PmNotificationDto[];
}
