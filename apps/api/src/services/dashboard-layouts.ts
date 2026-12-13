import { randomUUID } from 'node:crypto';
import {
  dashboardWidgets,
  defaultWidget,
  layoutWidgetsSchema,
  personalLayoutsSchema,
  type AuthSessionPayload,
  type BuiltInWidget,
  type DashboardLayouts,
  type DashboardWidget,
  type LayoutCommand,
  type PersonalLayouts,
  type UserDashboardWidgetsPrefsDto,
} from '@crm-studio/shared';
import type { AuthStore } from './auth-store.js';
import { reportLibrary, type SavedReportStore } from './saved-report-store.js';
import type { PmStore } from './pm-store.js';

type Role = { key: string; permissions: string[] };
const can = (role: Role, permission: string) => role.key === 'owner' || role.permissions.includes(permission);
function availableFor(role: Role) {
  const has = (permission: string) => can(role, permission);
  const invoice = has('invoices:read'),
    tasks = has('tasks:read'),
    projects = has('projects:read');
  const revenue = invoice || has('payments:read') || has('expenses:read');
  const documents = has('proposals:read') || has('estimates:read') || has('contracts:read');
  const metrics =
    invoice ||
    has('payments:read') ||
    tasks ||
    projects ||
    has('leads:read') ||
    has('customers:read') ||
    has('tickets:read') ||
    has('campaigns:read') ||
    has('proposals:read') ||
    has('contracts:read');
  const available: Record<BuiltInWidget, boolean> = {
    attention: invoice || tasks || has('contracts:read') || has('tickets:read') || has('payments:approve') || has('client_registrations:manage'),
    metrics,
    snapshot: true,
    revenue,
    invoices: invoice,
    receivables: invoice,
    pipeline: has('leads:read'),
    distribution: tasks,
    deadlines: tasks,
    projects,
    activity: tasks || projects,
    support: has('tickets:read'),
    documents,
  };
  return dashboardWidgets.filter(id => available[id]);
}

const legacy: Partial<Record<BuiltInWidget, keyof UserDashboardWidgetsPrefsDto>> = {
  revenue: 'showRevenue',
  invoices: 'showRevenue',
  receivables: 'showRevenue',
  pipeline: 'showPipeline',
  projects: 'showProjects',
  support: 'showHelpdesk',
  distribution: 'showTasks',
  deadlines: 'showTasks',
  activity: 'showActivity',
};
function roleTemplates(settings: Record<string, unknown>) {
  const raw = settings.dashboardTemplates;
  return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
}

export class DashboardLayoutService {
  constructor(
    private auth: AuthStore,
    private reports: SavedReportStore,
    private pm: PmStore,
  ) {}

  private async personal({ user, workspace }: AuthSessionPayload): Promise<PersonalLayouts> {
    const row = await this.auth.getUserById(user.id);
    if (!row || row.workspaceId !== workspace.id) throw new Error('Staff user unavailable');
    const parsed = personalLayoutsSchema.safeParse(row.prefsJson.dashboardLayouts);
    return parsed.success ? parsed.data : { version: null, activeId: null, layouts: [] };
  }

  private async catalog(auth: AuthSessionPayload) {
    const role = auth.user.role;
    const available = availableFor(role);
    const reports = ['reports:read', 'invoices:read', 'payments:read'].every(p => can(role, p))
      ? (await reportLibrary(this.reports, this.pm, auth)).reports.map(({ id, name, revision, query }) => ({ id, name, revision, measures: query.measures }))
      : [];
    const ids = new Set<string>([...available, ...reports.map(r => 'report:' + r.id)]);
    return { available, reports, allowed: (widget: DashboardWidget) => ids.has(widget.id) };
  }

  async read(auth: AuthSessionPayload): Promise<DashboardLayouts> {
    const { workspace, user } = auth;
    const { role } = user;
    const [{ available, reports, allowed }, personal, ws, roles] = await Promise.all([
      this.catalog(auth),
      this.personal(auth),
      this.auth.getWorkspaceById(workspace.id),
      can(role, 'roles:manage') ? this.auth.listRoles(workspace.id) : [],
    ]);
    const saved = layoutWidgetsSchema.safeParse(roleTemplates(ws?.settingsJson ?? {})[role.id]);
    const defaults = available.filter(id => id !== 'snapshot' || (!available.includes('revenue') && !available.includes('support'))).map(defaultWidget);
    const template = (saved.success ? saved.data : defaults).filter(w => {
      const key = legacy[w.id as BuiltInWidget];
      return available.includes(w.id as BuiltInWidget) && (!key || user.prefs?.dashboardWidgets[key] !== false);
    });
    return {
      ...personal,
      layouts: personal.layouts.map(layout => ({ ...layout, widgets: layout.widgets.filter(allowed) })),
      available,
      reports,
      template,
      role: { id: role.id, name: role.name, permissions: role.permissions },
      roles: roles.filter(r => role.key === 'owner' || (r.key !== 'owner' && r.permissions.every(p => can(role, p)))).map(({ id, name }) => ({ id, name })),
    };
  }

  async change(auth: AuthSessionPayload, command: LayoutCommand) {
    const personal = await this.personal(auth);
    if (personal.version !== command.version) return false;
    const layout = personal.layouts.find(l => l.id === command.id);
    if (command.id && !layout) return false;
    if (command.op === 'save') {
      const { allowed } = await this.catalog(auth);
      if (
        !command.widgets.every(allowed) ||
        (!layout && personal.layouts.length >= 10) ||
        personal.layouts.some(l => l.id !== command.id && l.name.toLowerCase() === command.name.toLowerCase())
      )
        return false;
      const id = command.id ?? randomUUID();
      const next = { id, name: command.name, widgets: command.widgets };
      if (layout) Object.assign(layout, next);
      else personal.layouts.push(next);
      personal.activeId = id;
    } else if (command.op === 'delete') {
      personal.layouts = personal.layouts.filter(l => l.id !== command.id);
      if (personal.activeId === command.id) personal.activeId = null;
    } else personal.activeId = command.id;
    personal.version = randomUUID();
    return this.auth.saveDashboardLayouts(auth.workspace.id, auth.user.id, command.version, personal);
  }

  async publish({ workspace, user }: AuthSessionPayload, roleId: string, widgets: DashboardWidget[] | null) {
    const target = await this.auth.getRoleById(roleId);
    if (
      !target ||
      target.workspaceId !== workspace.id ||
      !can(user.role, 'roles:manage') ||
      (user.role.key !== 'owner' && (target.key === 'owner' || !target.permissions.every(p => can(user.role, p))))
    )
      return false;
    const available = availableFor(target);
    if (widgets?.some(w => w.id.startsWith('report:'))) return false;
    const visible = widgets?.filter(w => available.includes(w.id as BuiltInWidget));
    if (visible?.length === 0) return false;
    return !!(await this.auth.updateWorkspaceSettings(workspace.id, settings => {
      const templates = { ...roleTemplates(settings) };
      if (visible) templates[roleId] = visible;
      else delete templates[roleId];
      return { ...settings, dashboardTemplates: templates };
    }));
  }
}
