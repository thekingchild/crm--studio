import { HelpCenter } from './features/help/HelpCenter.js';
import './components/branding.css';
import { SafeHtml } from './components/SafeHtml.js';
import type { PublicBranding } from '@crm-studio/shared';
import { AppAvailability } from './components/AppAvailability.js';
import { ModalSurface } from './components/ModalSurface.js';
import { useLocale, StaffLocalization } from './components/Localization.js';
import { confirmEditorExit } from './components/EditorDraft.js';
import { Enrollment } from './features/auth/Enrollment.js';
import { useReminders } from './features/crm/useSales.js';
import {
  Activity,
  Archive,
  BarChart3,
  Bell,
  BookOpen,
  Building2,
  Calendar,
  ChartGantt,
  ChevronRight,
  CircleCheck,
  CreditCard,
  Ellipsis,
  ExternalLink,
  FileSignature,
  FileSpreadsheet,
  FileText,
  FolderKanban,
  House,
  Inbox,
  Images,
  LayoutDashboard,
  LifeBuoy,
  List,
  ListChecks,
  LogOut,
  Megaphone,
  Menu,
  Moon,
  PanelLeft,
  Paperclip,
  Plus,
  Receipt,
  Search,
  ShieldCheck,
  Settings,
  ShoppingCart,
  SquareKanban,
  Star,
  Sun,
  TrendingUp,
  User as UserIcon,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  APP_NAME,
  normalizeUserPreferences,
  PROJECT_STATUS_META,
  type HelpdeskQueueCountsDto,
  type UserAccentKey,
  type UserDensity,
  type UserThemeMode,
} from '@crm-studio/shared';
import { Avatar, DynamicIcon, projectColorHex, ToastProvider, useToast } from './components/ui.js';
import { reminderScopes } from '@crm-studio/shared';
import { AuthProvider, useAuth } from './features/auth/AuthContext.js';
import { DemoBanner } from './features/auth/DemoBanner.js';
import { AuthScreens } from './features/auth/AuthScreens.js';
import { CommandPalette, Modals, type ActiveModal } from './features/pm/Modals.js';
import {
  ActivityPage,
  AllTasksPage,
  ArchivePage,
  InboxPage,
  MembersPage,
  MyTasksPage,
  ProjectsPage,
  SettingsPage,
  type AccentKey,
  type ThemeMode,
} from './features/pm/Pages.js';
import type { ProjectTab } from './features/pm/ProjectViews.js';
import { TaskDrawer } from './features/pm/TaskDrawer.js';
import { EMPTY_TASK_FILTERS, TaskFilters, filterTasks } from './features/pm/TaskFilters.js';
import { useUnreadNotificationCount, useWorkspaceBootstrap } from './features/pm/useWorkspace.js';
import { apiFetch } from './lib/api.js';
import { useWorkspaceCustomCode } from './lib/customCode.js';
import { queryKeys } from './lib/queryKeys.js';
import { useRealtimeSync } from './lib/realtime.js';
import { buildWorkspacePath, parseWorkspacePath, type RouteState } from './lib/router.js';

const DashboardRecordsPage = lazy(() => import('./features/dashboard/DashboardRecordsPage.js').then(m => ({ default: m.DashboardRecordsPage })));
const StaffDashboardPage = lazy(() => import('./features/dashboard/StaffDashboardPage.js').then(m => ({ default: m.StaffDashboardPage })));
const MediaPage = lazy(() => import('./features/media/MediaPage.js'));
const RemindersPage = lazy(() => import('./features/reminders/RemindersPage.js').then(m => ({ default: m.RemindersPage })));
const McpConsent = lazy(() => import('./features/profile/Connections.js').then(m => ({ default: m.McpConsent })));
const UserProfilePage = lazy(() => import('./features/profile/UserProfilePage.js').then(m => ({ default: m.UserProfilePage })));
const EstimatesPage = lazy(() => import('./features/billing/EstimatesPage.js').then(m => ({ default: m.EstimatesPage })));
const InvoicesPage = lazy(() => import('./features/billing/InvoicesPage.js').then(m => ({ default: m.InvoicesPage })));
const PublicDocumentPage = lazy(() => import('./features/billing/PublicDocumentPage.js').then(m => ({ default: m.PublicDocumentPage })));
const CustomersPage = lazy(() => import('./features/crm/CustomersPage.js').then(m => ({ default: m.CustomersPage })));
const CrmWorkspace = lazy(() => import('./features/crm/CustomersPage.js').then(m => ({ default: m.CrmWorkspace })));
const Customer360Page = lazy(() => import('./features/crm/CustomersPage.js').then(m => ({ default: m.Customer360Page })));
const LeadsPage = lazy(() => import('./features/crm/LeadsPage.js').then(m => ({ default: m.LeadsPage })));
const CampaignsPage = lazy(() => import('./features/campaigns/CampaignsPage.js').then(m => ({ default: m.CampaignsPage })));
const FinanceApprovalsPage = lazy(() => import('./features/billing/FinanceApprovalsPage.js'));
const ProcurementPage = lazy(() => import('./features/crm/ProcurementPage.js'));
const ExpensesPage = lazy(() => import('./features/crm/ExpensesPage.js').then(m => ({ default: m.ExpensesPage })));
const ContractsPage = lazy(() => import('./features/engagement/ContractsPage.js').then(m => ({ default: m.ContractsPage })));
const ProposalsPage = lazy(() => import('./features/engagement/ProposalsPage.js').then(m => ({ default: m.ProposalsPage })));
const PublicContractPage = lazy(() => import('./features/engagement/PublicContractPage.js').then(m => ({ default: m.PublicContractPage })));
const PublicProposalPage = lazy(() => import('./features/engagement/PublicProposalPage.js').then(m => ({ default: m.PublicProposalPage })));
const HelpdeskPage = lazy(() => import('./features/helpdesk/HelpdeskPage.js').then(m => ({ default: m.HelpdeskPage })));
const PublicKbPage = lazy(() => import('./features/helpdesk/PublicKbPage.js').then(m => ({ default: m.PublicKbPage })));
const PaymentsPage = lazy(() => import('./features/payments/PaymentsPage.js').then(m => ({ default: m.PaymentsPage })));
const PublicReceiptPage = lazy(() => import('./features/payments/PublicReceiptPage.js').then(m => ({ default: m.PublicReceiptPage })));
const PortalApp = lazy(() => import('./features/portal/PortalApp.js').then(m => ({ default: m.PortalApp })));
const BrokeragePage = lazy(() => import('./features/brokerage/BrokeragePage.js').then(m => ({ default: m.BrokeragePage })));
const AccountingPage = lazy(() => import('./features/accounting/AccountingPage.js').then(m => ({ default: m.AccountingPage })));
const ReportsPage = lazy(() => import('./features/reports/ReportsPage.js').then(m => ({ default: m.ReportsPage })));
const ProjectDetailPage = lazy(() => import('./features/pm/ProjectViews.js').then(m => ({ default: m.ProjectDetailPage })));
const CalendarView = lazy(() => import('./features/pm/ProjectViews.js').then(m => ({ default: m.CalendarView })));
const TimelineView = lazy(() => import('./features/pm/ProjectViews.js').then(m => ({ default: m.TimelineView })));

function PageLoader() {
  const { t } = useLocale();
  return (
    <div className="page">
      <div className="panel" style={{ padding: 24 }}>
        <span className="muted">{t('Loading view…')}</span>
      </div>
    </div>
  );
}

const ROUTE_TITLES: Record<string, string> = {
  home: 'Home',
  inbox: 'Inbox',
  mytasks: 'My Tasks',
  overview: 'Overview',
  projects: 'Projects',
  tasks: 'Tasks',
  media: 'Media library',
  reminders: 'Reminders',
  calendar: 'Calendar',
  timeline: 'Timeline',
  members: 'Members & Teams',
  activity: 'Activity',
  archive: 'Archive',
  profile: 'My Profile',
  settings: 'Settings',
  customers: 'Customers',
  customer: 'Customer 360°',
  leads: 'Leads Pipeline',
  campaigns: 'Email Campaigns',
  proposals: 'Proposals',
  estimates: 'Estimates',
  contracts: 'Contracts',
  invoices: 'Invoices & Credits',
  payments: 'Payments',
  expenses: 'Expenses',
  procurement: 'Procurement',
  financeApprovals: 'Finance approvals',
  helpdesk: 'Helpdesk',
  kb: 'Knowledge Base',
  reports: 'Reports & Analytics',
  accounting: 'Accounting',
  brokerage: 'Insurance Brokerage',
};

function WorkspaceShell({
  theme,
  accent,
  effectiveTheme,
  onApplyAppearance,
}: {
  theme: ThemeMode;
  accent: AccentKey;
  effectiveTheme: 'light' | 'dark';
  onApplyAppearance: (patch: { theme?: UserThemeMode; accent?: UserAccentKey; density?: UserDensity; sidebarDensity?: UserDensity }) => void;
}) {
  const { t, plural } = useLocale();
  const { session, logout, can, setSession } = useAuth();
  const { toast } = useToast();
  const appearance = useMutation({
    scope: { id: 'appearance' },
    mutationFn: (prefs: { theme?: ThemeMode; accent?: AccentKey }) =>
      apiFetch<import('@crm-studio/shared').AuthSessionPayload>('/api/v1/auth/profile', { method: 'PATCH', body: JSON.stringify({ prefs }) }),
    onError: () => toast('Unable to save your appearance. Please try again.'),
  });
  const saveAppearance = (prefs: { theme?: ThemeMode; accent?: AccentKey }) =>
    appearance.mutate(prefs, {
      onSuccess: updated => {
        setSession(updated);
        if (updated.user.prefs) onApplyAppearance(updated.user.prefs);
      },
    });
  const onChangeTheme = (theme: ThemeMode) => saveAppearance({ theme });
  const onChangeAccent = (accent: AccentKey) => saveAppearance({ accent });
  useWorkspaceCustomCode('workspace', Boolean(session && !session.demoVisitor));
  const brokerage = session?.workspace.brokerage;
  const showFinanceApprovals =
    can('finance:approve') ||
    can('workspace:manage') ||
    can('invoices:write') ||
    can('estimates:write') ||
    can('proposals:write') ||
    can('credit_notes:write') ||
    can('credit_notes:apply') ||
    can('payments:refund');
  const bootQuery = useWorkspaceBootstrap(Boolean(session));
  const unreadQuery = useUnreadNotificationCount();
  const reminders = useReminders();
  const realtime = useRealtimeSync(Boolean(session && !session.demoVisitor));
  const { data: helpdeskCounts } = useQuery({
    queryKey: queryKeys.helpdesk.queueCounts(session?.workspace.id ?? ''),
    queryFn: () => apiFetch<HelpdeskQueueCountsDto>('/api/v1/tickets/queue-counts'),
    enabled: Boolean(session) && can('tickets:read'),
    refetchInterval: realtime.connected ? false : 60_000,
  });
  const activeTicketCount = helpdeskCounts?.active ?? 0;
  const [nav, setNav] = useState<RouteState>(() => parseWorkspacePath(window.location.pathname, window.location.search));
  const [collapsed, setCollapsed] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [taskFilters, setTaskFilters] = useState(EMPTY_TASK_FILTERS);
  const [drawerTaskId, setDrawerTaskId] = useState<string | null>(() => new URLSearchParams(window.location.search).get('task'));
  const [modal, setModal] = useState<ActiveModal>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);

  // Sync browser Back / Forward buttons with workspace navigation
  useEffect(() => {
    const onPopState = () => {
      if (!confirmEditorExit()) {
        window.history.pushState(nav, '', buildWorkspacePath(nav.route, nav.params));
        return;
      }
      const parsed = parseWorkspacePath(window.location.pathname, window.location.search);
      setNav(parsed);
      setDrawerTaskId(parsed.params.task ?? null);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [nav]);

  const brand = useSiteBranding();
  // Keep browser tab title accurate for deep links & history
  useEffect(() => {
    const label = ROUTE_TITLES[nav.route] ?? (nav.route === 'project' ? 'Project' : APP_NAME);
    document.title = `${t(label)} — ${brand?.browserTitle || APP_NAME}`;
  }, [nav.route, t, brand]);

  const go = useCallback((route: string, params: Record<string, string> = {}) => {
    if (!confirmEditorExit()) return;
    if (route === 'home' && !Object.keys(params).length && window.history.state?.fromDashboard) {
      setMobileNav(false);
      window.history.back();
      return;
    }
    setNav({ route, params });
    setMobileNav(false);
    setDrawerTaskId(params.task ?? null);
    const targetUrl = buildWorkspacePath(route, params);
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (targetUrl !== currentUrl) {
      const fromDashboard = !!params.dashboard && window.location.pathname === '/' && !!window.history.state?.dashboardReturn;
      window.history.pushState({ route, params, fromDashboard }, '', targetUrl);
    }
    if (contentRef.current) {
      contentRef.current.scrollTop = 0;
    }
  }, []);

  const openTask = useCallback((task: string) => {
    const current = parseWorkspacePath(window.location.pathname, window.location.search);
    const params = { ...current.params, task };
    setDrawerTaskId(task);
    const target = buildWorkspacePath(current.route, params);
    if (target !== window.location.pathname + window.location.search) window.history.pushState({ route: current.route, params }, '', target);
  }, []);

  const closeTask = useCallback(() => {
    const current = parseWorkspacePath(window.location.pathname, window.location.search);
    const { task: _task, ...params } = current.params;
    setDrawerTaskId(null);
    if (_task) window.history.replaceState({ route: current.route, params }, '', buildWorkspacePath(current.route, params));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen(v => !v);
      } else if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open]')) {
        setPaletteOpen(false);
        closeTask();
        setModal(null);
        setMobileNav(false);
        const openScrim = document.querySelector<HTMLElement>('.modal-wrap > .scrim');
        if (openScrim) openScrim.click();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeTask]);

  if (!session) return null;

  const data = bootQuery.data;
  const activeProjects = (data?.projects ?? []).filter(p => !p.isArchived);
  const activeTasks = (data?.tasks ?? []).filter(t => !t.isArchived);
  const visibleTasks = filterTasks(data?.tasks ?? [], taskFilters, data?.workspace.timezone ?? 'UTC');
  const unreadCount = (unreadQuery.data?.unreadCount ?? 0) + (reminders.data?.activities.length ?? 0);
  const myOpenCount = activeTasks.filter(t => t.assigneeId === session.user.id && t.status !== 'done').length;
  const archivedCount = (data?.projects.filter(p => p.isArchived).length ?? 0) + (data?.tasks.filter(t => t.isArchived).length ?? 0);

  const currentProject = nav.route === 'project' ? data?.projects.find(p => p.id === nav.params.id) : null;
  const drawerTask = drawerTaskId && can('tasks:read') ? (data?.tasks.find(t => t.id === drawerTaskId) ?? null) : null;

  const toggleLightDark = () => onChangeTheme(effectiveTheme === 'dark' ? 'light' : 'dark');

  return (
    <div className={`shell ${collapsed ? 'collapsed' : ''} ${mobileNav ? 'mnav' : ''}`}>
      <nav className="side" aria-label={t('Main')}>
        <div className="side-top">
          <div className="row" style={{ gap: 2 }}>
            <button type="button" className="ws grow" onClick={() => go('home')}>
              <img
                src={brand?.logoUrl || brand?.faviconUrl || '/favicon.svg'}
                alt=""
                width={22}
                height={22}
                style={{ borderRadius: 5, objectFit: 'contain' }}
              />
              <span className="ws-name trunc">{data?.workspace.name || session.workspace.name || APP_NAME}</span>
            </button>
            {!collapsed && (
              <button type="button" className="ibtn ibtn-sm hide-m" onClick={() => setCollapsed(true)} aria-label={t('Collapse sidebar')}>
                <PanelLeft size={15} />
              </button>
            )}
            {mobileNav && (
              <button type="button" className="ibtn ibtn-sm" onClick={() => setMobileNav(false)} aria-label={t('Close menu')}>
                <X size={15} />
              </button>
            )}
          </div>
        </div>

        <div className="side-scroll">
          {collapsed && (
            <button type="button" className="sitem" onClick={() => setCollapsed(false)} aria-label={t('Expand sidebar')}>
              <PanelLeft size={16} />
            </button>
          )}

          <button type="button" className={`sitem ${nav.route === 'home' ? 'on' : ''}`} onClick={() => go('home')}>
            <House size={16} />
            <span className="trunc" title={t('Home')}>
              {t('Home')}
            </span>
          </button>
          <button type="button" className={`sitem ${nav.route === 'inbox' ? 'on' : ''}`} onClick={() => go('inbox')}>
            <Inbox size={16} />
            <span className="trunc" title={t('Inbox')}>
              {t('Inbox')}
            </span>
            {unreadCount > 0 && <span className="ct dotc">{unreadCount}</span>}
          </button>
          <button type="button" className={`sitem ${nav.route === 'mytasks' ? 'on' : ''}`} onClick={() => go('mytasks')}>
            <CircleCheck size={16} />
            <span className="trunc" title={t('My Tasks')}>
              {t('My Tasks')}
            </span>
            {myOpenCount > 0 && <span className="ct">{myOpenCount}</span>}
          </button>

          {(showFinanceApprovals || can('customers:read') || can('leads:read') || can('campaigns:read') || can('invoices:read') || can('payments:read')) && (
            <div className="sgroup">
              <div className="sgroup-h">{t('CRM & Sales')}</div>
              {can('customers:read') && (
                <button type="button" className={`sitem ${nav.route === 'customers' ? 'on' : ''}`} onClick={() => go('customers')}>
                  <Building2 size={16} />
                  <span className="trunc" title={t('Customers')}>
                    {t('Customers')}
                  </span>
                </button>
              )}
              {can('leads:read') && (
                <button type="button" className={`sitem ${nav.route === 'leads' ? 'on' : ''}`} onClick={() => go('leads')}>
                  <TrendingUp size={16} />
                  <span className="trunc" title={t('Leads Pipeline')}>
                    {t('Leads Pipeline')}
                  </span>
                </button>
              )}
              {can('campaigns:read') && (
                <button type="button" className={`sitem ${nav.route === 'campaigns' ? 'on' : ''}`} onClick={() => go('campaigns')}>
                  <Megaphone size={16} />
                  <span className="trunc" title={t('Email Campaigns')}>
                    {t('Email Campaigns')}
                  </span>
                </button>
              )}
              {can('proposals:read') && (
                <button type="button" className={`sitem ${nav.route === 'proposals' ? 'on' : ''}`} onClick={() => go('proposals')}>
                  <FileText size={16} />
                  <span className="trunc" title={t('Proposals')}>
                    {t('Proposals')}
                  </span>
                </button>
              )}
              {can('estimates:read') && (
                <button type="button" className={`sitem ${nav.route === 'estimates' ? 'on' : ''}`} onClick={() => go('estimates')}>
                  <FileSpreadsheet size={16} />
                  <span className="trunc" title={t('Estimates')}>
                    {t('Estimates')}
                  </span>
                </button>
              )}
              {can('contracts:read') && (
                <button type="button" className={`sitem ${nav.route === 'contracts' ? 'on' : ''}`} onClick={() => go('contracts')}>
                  <FileSignature size={16} />
                  <span className="trunc" title={t('Contracts')}>
                    {t('Contracts')}
                  </span>
                </button>
              )}
              {can('invoices:read') && (
                <button type="button" className={`sitem ${nav.route === 'invoices' ? 'on' : ''}`} onClick={() => go('invoices')}>
                  <Receipt size={16} />
                  <span className="trunc" title={t('Invoices & Credits')}>
                    {t('Invoices & Credits')}
                  </span>
                </button>
              )}
              {can('payments:read') && (
                <button type="button" className={`sitem ${nav.route === 'payments' ? 'on' : ''}`} onClick={() => go('payments')}>
                  <CreditCard size={16} />
                  <span className="trunc" title={t('Payments')}>
                    {t('Payments')}
                  </span>
                </button>
              )}
              {showFinanceApprovals && (
                <button type="button" className={`sitem ${nav.route === 'financeApprovals' ? 'on' : ''}`} onClick={() => go('financeApprovals')}>
                  <CircleCheck size={16} />
                  <span className="trunc" title={t('Finance approvals')}>
                    {t('Finance approvals')}
                  </span>
                </button>
              )}
              {can('expenses:read') && (
                <button type="button" className={nav.route === 'procurement' ? 'sitem on' : 'sitem'} onClick={() => go('procurement')}>
                  <ShoppingCart size={16} />
                  <span className="trunc" title={t('Procurement')}>
                    {t('Procurement')}
                  </span>
                </button>
              )}
              {can('expenses:read') && (
                <button type="button" className={`sitem ${nav.route === 'expenses' ? 'on' : ''}`} onClick={() => go('expenses')}>
                  <Wallet size={16} />
                  <span className="trunc" title={t('Expenses')}>
                    {t('Expenses')}
                  </span>
                </button>
              )}
              {can('tickets:read') && (
                <button
                  type="button"
                  className={`sitem ${nav.route === 'helpdesk' ? 'on' : ''}`}
                  onClick={() => go('helpdesk')}
                  aria-label={helpdeskCounts ? plural(activeTicketCount, 'Helpdesk, {count} active ticket', 'Helpdesk, {count} active tickets') : t('Helpdesk')}
                  aria-current={nav.route === 'helpdesk' ? 'page' : undefined}
                >
                  <LifeBuoy size={16} />
                  <span className="trunc" title={t('Helpdesk')}>
                    {t('Helpdesk')}
                  </span>
                  {activeTicketCount > 0 && (
                    <span aria-hidden="true" className="ct dotc helpdesk-count">
                      {activeTicketCount > 99 ? '99+' : activeTicketCount}
                    </span>
                  )}
                </button>
              )}
              {can('tickets:read') && (
                <button type="button" className={`sitem ${nav.route === 'kb' ? 'on' : ''}`} onClick={() => go('kb')}>
                  <BookOpen size={16} />
                  <span className="trunc" title={t('Knowledge Base')}>
                    {t('Knowledge Base')}
                  </span>
                </button>
              )}
              {brokerage && brokerage.status !== 'off' && brokerage.permissions.length > 0 && (
                <button type="button" className={'sitem ' + (nav.route === 'brokerage' ? 'on' : '')} onClick={() => go('brokerage')}>
                  <ShieldCheck size={16} />
                  <span className="trunc">{t('Insurance Brokerage')}</span>
                </button>
              )}
              {can('accounting:read') && (
                <button type="button" className={`sitem ${nav.route === 'accounting' ? 'on' : ''}`} onClick={() => go('accounting')}>
                  <BookOpen size={16} />
                  <span className="trunc" title={t('Accounting')}>
                    {t('Accounting')}
                  </span>
                </button>
              )}
              {can('reports:read') && (
                <button type="button" className={`sitem ${nav.route === 'reports' ? 'on' : ''}`} onClick={() => go('reports')}>
                  <BarChart3 size={16} />
                  <span className="trunc" title={t('Reports')}>
                    {t('Reports')}
                  </span>
                </button>
              )}
            </div>
          )}

          <div className="sgroup">
            <div className="sgroup-h">{t('Workspace')}</div>
            <button type="button" className={`sitem ${nav.route === 'projects' ? 'on' : ''}`} onClick={() => go('projects')}>
              <FolderKanban size={16} />
              <span className="trunc" title={t('Projects')}>
                {t('Projects')}
              </span>
            </button>
            <button type="button" className={`sitem ${nav.route === 'tasks' ? 'on' : ''}`} onClick={() => go('tasks')}>
              <ListChecks size={16} />
              <span className="trunc" title={t('Tasks')}>
                {t('Tasks')}
              </span>
            </button>
            {can('media:read') && (
              <button type="button" className={'sitem ' + (nav.route === 'media' ? 'on' : '')} onClick={() => go('media')}>
                <Images size={16} />
                <span className="trunc">Media library</span>
              </button>
            )}
            {Object.values(reminderScopes).some(can) && (
              <button type="button" className={'sitem ' + (nav.route === 'reminders' ? 'on' : '')} onClick={() => go('reminders')}>
                <Bell size={16} />
                <span className="trunc">Reminders</span>
              </button>
            )}
            <button type="button" className={`sitem ${nav.route === 'calendar' ? 'on' : ''}`} onClick={() => go('calendar')}>
              <Calendar size={16} />
              <span className="trunc" title={t('Calendar')}>
                {t('Calendar')}
              </span>
            </button>
            <button type="button" className={`sitem ${nav.route === 'timeline' ? 'on' : ''}`} onClick={() => go('timeline')}>
              <ChartGantt size={16} />
              <span className="trunc" title={t('Timeline')}>
                {t('Timeline')}
              </span>
            </button>
            <button type="button" className={`sitem ${nav.route === 'members' ? 'on' : ''}`} onClick={() => go('members')}>
              <Users size={16} />
              <span className="trunc" title={t('Members & Teams')}>
                {t('Members & Teams')}
              </span>
            </button>
            <button type="button" className={`sitem ${nav.route === 'activity' ? 'on' : ''}`} onClick={() => go('activity')}>
              <Activity size={16} />
              <span className="trunc" title={t('Activity')}>
                {t('Activity')}
              </span>
            </button>
          </div>

          <div className="sgroup">
            <div className="sgroup-h">
              <span>{t('Projects')}</span>
              <span className="sp" />
              {can('projects:write') && (
                <button
                  type="button"
                  className="ibtn ibtn-xs"
                  onClick={() => {
                    setMobileNav(false);
                    setModal({ type: 'newProject' });
                  }}
                  aria-label={t('New project')}
                >
                  <Plus size={14} />
                </button>
              )}
            </div>
            {activeProjects.map(p => {
              const open = Boolean(expandedProjects[p.id]);
              const isActive = nav.route === 'project' && nav.params.id === p.id;
              return (
                <div key={p.id} className="sproj">
                  <div className={`sitem ${isActive ? 'on' : ''}`} onClick={() => go('project', { id: p.id, tab: 'board' })} role="link" tabIndex={0}>
                    <span
                      className="pico"
                      style={{ ['--c' as string]: projectColorHex(p.color) }}
                      onClick={e => {
                        e.stopPropagation();
                        setExpandedProjects(prev => ({ ...prev, [p.id]: !prev[p.id] }));
                      }}
                    >
                      <DynamicIcon name={p.icon} size={12} />
                    </span>
                    <span className="trunc">{p.name}</span>
                    {p.isFavorite && (
                      <span className="fav">
                        <Star size={11} />
                      </span>
                    )}
                    <span className="sdot" style={{ background: PROJECT_STATUS_META[p.status]?.color ?? 'var(--blue)' }} />
                    <span className="hov">
                      <button
                        type="button"
                        className="ibtn ibtn-xs"
                        onClick={e => {
                          e.stopPropagation();
                          setExpandedProjects(prev => ({ ...prev, [p.id]: !prev[p.id] }));
                        }}
                        aria-label={t('Expand project')}
                      >
                        <ChevronRight size={13} className={`chev ${open ? 'open' : ''}`} />
                      </button>
                    </span>
                  </div>
                  {open && !collapsed && (
                    <div className="sub open">
                      {(
                        [
                          ['board', 'Board', SquareKanban],
                          ['list', 'List', List],
                          ['timeline', 'Timeline', ChartGantt],
                          ['files', 'Files', Paperclip],
                        ] as const
                      ).map(([tabKey, lbl, Icon]) => (
                        <button
                          key={tabKey}
                          type="button"
                          className={`sitem ${isActive && nav.params.tab === tabKey ? 'on' : ''}`}
                          onClick={() => go('project', { id: p.id, tab: tabKey })}
                        >
                          <Icon size={14} />
                          <span>{t(lbl)}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            <button type="button" className={`sitem ${nav.route === 'archive' ? 'on' : ''}`} onClick={() => go('archive')}>
              <Archive size={16} />
              <span className="trunc" title={t('Archive')}>
                {t('Archive')}
              </span>
              {archivedCount > 0 && <span className="ct">{archivedCount}</span>}
            </button>
          </div>
        </div>

        <div className="side-bot">
          {!session.demoVisitor && (
            <a href="/portal" target="_blank" rel="noreferrer" className="sitem">
              <ExternalLink size={16} />
              <span className="trunc" title={t('Client Portal')}>
                {t('Client Portal')}
              </span>
            </a>
          )}
          <button
            type="button"
            className={`sitem ${nav.route === 'settings' ? 'on' : ''}`}
            onClick={() => go('settings', session.demoVisitor ? { section: 'appearance' } : {})}
          >
            <Settings size={16} />
            <span className="trunc" title={t('Settings')}>
              {t('Settings')}
            </span>
          </button>
          <button type="button" className={`sitem ${nav.route === 'profile' ? 'on' : ''}`} onClick={() => go('profile')}>
            <UserIcon size={16} />
            <span className="trunc" title={t('My Profile')}>
              {t('My Profile')}
            </span>
          </button>
          <div
            className={`sitem ${nav.route === 'profile' ? 'on' : ''}`}
            style={{ height: 38, cursor: 'pointer' }}
            onClick={() => go('profile')}
            role="button"
            tabIndex={0}
            title={t('Open profile & preferences')}
          >
            <Avatar member={session.user} sizeClass="sm" />
            <div className="col grow" style={{ minWidth: 0, gap: 0 }}>
              <span className="trunc" style={{ color: 'var(--text)', fontWeight: 500, fontSize: 12.5 }}>
                {session.user.name}
              </span>
              <span className="trunc faint" style={{ fontSize: 10.5 }}>
                {session.user.role.name}
              </span>
            </div>
            <button
              type="button"
              className="ibtn ibtn-xs"
              onClick={e => {
                e.stopPropagation();
                if (confirmEditorExit()) void logout();
              }}
              aria-label={t('Sign out')}
              title={t('Sign out')}
              style={{ marginLeft: 'auto' }}
            >
              <LogOut size={13} />
            </button>
          </div>
        </div>
      </nav>

      {mobileNav && <div className="side-scrim" onClick={() => setMobileNav(false)} />}

      <main className="main" id="main">
        <header className="topbar">
          <button type="button" className="ibtn" id="mnav-btn" style={{ display: 'none' }} onClick={() => setMobileNav(true)} aria-label={t('Open menu')}>
            <Menu size={17} />
          </button>
          <style>{`@media(max-width:900px){#mnav-btn{display:inline-flex!important}}`}</style>
          <nav className="crumbs trunc" aria-label={t('Breadcrumb')}>
            {currentProject ? (
              <>
                <button type="button" onClick={() => go('projects')}>
                  {t('Projects')}
                </button>
                <span className="sep">/</span>
                <button type="button" className="cur">
                  {currentProject.name}
                </button>
              </>
            ) : (
              <button type="button" className="cur">
                {t(ROUTE_TITLES[nav.route] ?? 'CRM Studio')}
              </button>
            )}
          </nav>
          <span className="sp" />
          <HelpCenter current={nav.route} />
          <button type="button" className="topsearch" onClick={() => setPaletteOpen(true)} aria-label={t('Search and commands')}>
            <Search size={14} />
            <span className="lbltxt">{t('Search or jump to…')}</span>
            <span className="kbd">⌘K</span>
          </button>
          {!session.demoVisitor && (
            <span
              title={t(realtime.connected ? 'Live workspace sync connected' : 'Connecting to live workspace sync…')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 11.5,
                color: 'var(--text-3)',
                marginRight: 4,
              }}
              className="hide-m"
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: realtime.connected ? 'var(--green)' : 'var(--amber)',
                }}
              />
              {t(realtime.connected ? 'Live' : 'Sync')}
            </span>
          )}
          <button
            type="button"
            className="ibtn"
            onClick={() => go('inbox')}
            aria-label={unreadCount ? plural(unreadCount, '{count} unread notification', '{count} unread notifications') : t('Notifications')}
            style={{ position: 'relative' }}
          >
            <Bell size={16} />
            {unreadCount > 0 && (
              <span
                style={{
                  position: 'absolute',
                  top: 6,
                  right: 7,
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: 'var(--accent)',
                  boxShadow: '0 0 0 2px var(--surface)',
                }}
              />
            )}
          </button>
          {can('tasks:write') && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setModal({ type: 'newTask' })} aria-label={t('New task')}>
              <Plus size={14} />
              <span className="hide-m">{t('New')}</span>
            </button>
          )}
          <button type="button" className="ibtn" onClick={toggleLightDark} aria-label={t('Toggle theme')}>
            {effectiveTheme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        </header>

        {session.demoVisitor && <DemoBanner />}
        <div className="content" ref={contentRef}>
          {bootQuery.isLoading || !data ? (
            <div className="page">
              <div className="panel" style={{ padding: 24 }}>
                <span className="muted">{t('Loading workspace data…')}</span>
              </div>
            </div>
          ) : nav.params.dashboard ? (
            <Suspense fallback={<PageLoader />}>
              <DashboardRecordsPage params={nav.params} onNavigate={go} />
            </Suspense>
          ) : (
            <Suspense fallback={<PageLoader />}>
              {nav.route === 'home' && <StaffDashboardPage data={data} onNavigate={go} onOpenTask={openTask} onOpenModal={setModal} />}
              {nav.route === 'profile' && (
                <UserProfilePage
                  initialSection={nav.params.section}
                  onSectionChange={section => go('profile', { section })}
                  onApplyAppearance={onApplyAppearance}
                />
              )}
              {nav.route === 'inbox' && <InboxPage unreadCount={unreadQuery.data?.unreadCount} />}
              {nav.route === 'mytasks' && (
                <MyTasksPage data={data} onOpenTask={openTask} onOpenModal={setModal} filters={taskFilters} onFiltersChange={setTaskFilters} />
              )}
              {nav.route === 'projects' && <ProjectsPage data={data} onNavigate={go} onOpenModal={setModal} />}
              {nav.route === 'tasks' && (
                <AllTasksPage data={data} onOpenTask={openTask} onOpenModal={setModal} filters={taskFilters} onFiltersChange={setTaskFilters} />
              )}
              {nav.route === 'media' && <MediaPage />}
              {nav.route === 'reminders' && <RemindersPage key={JSON.stringify(nav.params)} id={nav.params.id} create={nav.params.new === '1'} />}
              {nav.route === 'calendar' && (
                <div className="page flush">
                  <div className="ph">
                    <div>
                      <h1>Workspace Calendar</h1>
                      <p>Scheduled tasks and reminders</p>
                    </div>
                  </div>
                  <TaskFilters data={data} value={taskFilters} onChange={setTaskFilters} />
                  <CalendarView openReminder={id => go('reminders', { id })} tasks={visibleTasks} onOpenTask={openTask} />
                </div>
              )}
              {nav.route === 'timeline' && (
                <div className="page flush">
                  <div className="ph">
                    <div>
                      <h1>Workspace Timeline</h1>
                      <p>Gantt schedule across active projects</p>
                    </div>
                  </div>
                  <TaskFilters data={data} value={taskFilters} onChange={setTaskFilters} />
                  <TimelineView
                    tasks={visibleTasks}
                    relatedTasks={data.tasks}
                    milestones={data.projects
                      .filter(project => !project.isArchived && (!taskFilters.project || project.id === taskFilters.project))
                      .flatMap(project => project.milestones)}
                    timezone={data.workspace.timezone}
                    onOpenTask={openTask}
                  />
                </div>
              )}
              {nav.route === 'project' && currentProject && (
                <ProjectDetailPage
                  key={currentProject.id}
                  project={currentProject}
                  tab={(nav.params.tab as ProjectTab) || 'board'}
                  data={data}
                  initialTimeEntryId={nav.params.timeEntry}
                  onSelectTab={tab => go('project', { id: currentProject.id, tab })}
                  onOpenTask={openTask}
                  onOpenModal={setModal}
                />
              )}
              {nav.route === 'members' && <MembersPage data={data} onOpenModal={setModal} />}
              {nav.route === 'activity' && <ActivityPage data={data} />}
              {nav.route === 'archive' && <ArchivePage data={data} />}
              {nav.route === 'settings' && (
                <SettingsPage
                  data={data}
                  theme={theme}
                  accent={accent}
                  initialSection={nav.params.section}
                  onSectionChange={section => go('settings', { section })}
                  onChangeTheme={onChangeTheme}
                  onChangeAccent={onChangeAccent}
                />
              )}
              {nav.route === 'customers' && <CustomersPage defaultCurrency={data.workspace.defaultCurrency} onSelectCustomer={id => go('customer', { id })} />}
              {nav.route === 'customer' && nav.params.id && (
                <Customer360Page customerId={nav.params.id} onBack={() => go('customers')} onOpenProject={id => go('project', { id, tab: 'board' })} />
              )}
              {nav.route === 'leads' && (
                <LeadsPage
                  initialCreate={nav.params.create === '1'}
                  dealId={nav.params.deal}
                  defaultCurrency={data.workspace.defaultCurrency}
                  initialLeadId={nav.params.id}
                  onOpenCustomer={id => go('customer', { id })}
                  onOpenProject={id => go('project', { id, tab: 'board' })}
                />
              )}
              {nav.route === 'campaigns' && <CampaignsPage initialCampaignId={nav.params.id} initialTab={nav.params.tab} />}
              {nav.route === 'financeApprovals' && showFinanceApprovals && <FinanceApprovalsPage data={data} />}
              {nav.route === 'procurement' && can('expenses:read') && <ProcurementPage data={data} openBill={id => go('expenses', { id })} />}
              {nav.route === 'expenses' && <ExpensesPage data={data} initialExpenseId={nav.params.id} />}
              {nav.route === 'proposals' && <ProposalsPage data={data} initialProposalId={nav.params.id} onNavigate={go} />}
              {nav.route === 'contracts' && <ContractsPage data={data} initialId={nav.params.id} />}
              {nav.route === 'estimates' && <EstimatesPage data={data} initialEstimateId={nav.params.id} onOpenInvoices={() => go('invoices')} />}
              {nav.route === 'invoices' && (
                <InvoicesPage
                  data={data}
                  initialInvoiceId={nav.params.id}
                  initialRecurringId={nav.params.recurring}
                  initialCreate={nav.params.create === '1'}
                />
              )}
              {nav.route === 'payments' && <PaymentsPage data={data} initialPaymentId={nav.params.id} />}
              {nav.route === 'helpdesk' && (
                <HelpdeskPage data={data} initialTicketId={nav.params.id} initialTab="tickets" onOpenTask={openTask} queueCounts={helpdeskCounts} />
              )}
              {nav.route === 'kb' && <HelpdeskPage data={data} initialTab="kb" onOpenTask={openTask} />}
              {nav.route === 'reports' && <ReportsPage params={nav.params} />}
              {nav.route === 'brokerage' && <BrokeragePage />}
              {nav.route === 'accounting' && <AccountingPage params={nav.params} go={go} can={can} />}
            </Suspense>
          )}
        </div>

        <nav className="bottomnav" aria-label={t('Primary')}>
          <button type="button" className={nav.route === 'home' ? 'on' : ''} onClick={() => go('home')}>
            <LayoutDashboard size={19} />
            <span>{t('Home')}</span>
          </button>
          <button type="button" className={nav.route === 'mytasks' ? 'on' : ''} onClick={() => go('mytasks')}>
            <CircleCheck size={19} />
            <span>{t('Tasks')}</span>
          </button>
          <button type="button" className={nav.route === 'projects' ? 'on' : ''} onClick={() => go('projects')}>
            <FolderKanban size={19} />
            <span>{t('Projects')}</span>
          </button>
          <button type="button" className={nav.route === 'inbox' ? 'on' : ''} onClick={() => go('inbox')}>
            <Inbox size={19} />
            <span>{t('Inbox')}</span>
          </button>
          <button type="button" onClick={() => setMobileNav(true)}>
            <Ellipsis size={19} />
            <span>{t('More')}</span>
          </button>
        </nav>
      </main>

      {data && drawerTaskId && !drawerTask && (
        <ModalSurface label={t('This task is unavailable.')} className="modal panel-b" close={closeTask}>
          <p>{t('This task is unavailable.')}</p>
          <button type="button" className="btn btn-secondary" onClick={closeTask}>
            {t('Close')}
          </button>
        </ModalSurface>
      )}
      {data && <TaskDrawer task={drawerTask} data={data} onClose={closeTask} />}
      {data && <Modals modal={modal} data={data} onClose={() => setModal(null)} />}
      {data && (
        <CommandPalette open={paletteOpen} data={data} onClose={() => setPaletteOpen(false)} onNavigate={go} onOpenTask={openTask} onOpenModal={setModal} />
      )}
    </div>
  );
}

function matchPublicRoute(
  pathname: string,
):
  | { kind: 'billing'; docType: 'invoice' | 'estimate' | 'credit_note'; token: string }
  | { kind: 'receipt'; invoiceToken: string; paymentId: string }
  | { kind: 'proposal'; token: string }
  | { kind: 'contract'; token: string }
  | { kind: 'portal' }
  | { kind: 'kb'; slug?: string }
  | null {
  if (pathname === '/portal' || pathname.startsWith('/portal/')) {
    return { kind: 'portal' };
  }
  if (pathname === '/kb' || pathname === '/kb/') {
    return { kind: 'kb' };
  }
  const kbSlug = pathname.match(/^\/kb\/([^/]+)\/?$/);
  if (kbSlug && kbSlug[1]) return { kind: 'kb', slug: decodeURIComponent(kbSlug[1]) };
  const rec = pathname.match(/^\/p\/(?:receipt|payment)\/([^/]+)\/([^/]+)\/?$/);
  if (rec && rec[1] && rec[2]) return { kind: 'receipt', invoiceToken: rec[1], paymentId: rec[2] };
  const prop = pathname.match(/^\/p\/proposal\/([^/]+)\/?$/);
  if (prop && prop[1]) return { kind: 'proposal', token: prop[1] };
  const ctr = pathname.match(/^\/p\/contract\/([^/]+)\/?$/);
  if (ctr && ctr[1]) return { kind: 'contract', token: ctr[1] };
  const m = pathname.match(/^\/p\/(invoice|estimate|credit-note)\/([^/]+)\/?$/);
  if (!m) return null;
  const rawType = m[1];
  const token = m[2];
  if (!token) return null;
  const docType = rawType === 'credit-note' ? 'credit_note' : (rawType as 'invoice' | 'estimate');
  return { kind: 'billing', docType, token };
}

function useSiteBranding() {
  return useQuery<PublicBranding>({ queryKey: ['site-branding'], queryFn: () => apiFetch('/api/v1/public/site-branding'), staleTime: 60000, retry: false })
    .data;
}

function AppRouter() {
  const publicRoute = matchPublicRoute(window.location.pathname);
  const { loading, session, logout, publicWorkspace } = useAuth();
  useEffect(() => {
    if (!session || session.demoVisitor) return;
    const pending = sessionStorage.getItem('mcp-return');
    if (!pending) return;
    sessionStorage.removeItem('mcp-return');
    try {
      const { query, at } = JSON.parse(pending);
      if (typeof query === 'string' && query.startsWith('?') && Date.now() - at < 300000 && window.location.pathname !== '/connect/mcp')
        window.location.replace('/connect/mcp' + query);
    } catch {
      /* A new connection can be started by the client. */
    }
  }, [session]);
  const [deferred, setDeferred] = useState('');
  const reminder = session?.signIn && !session.user.totpEnabled ? session.user.id + session.signIn.deadline : '';
  const enroll = !!reminder && (session?.signIn?.enrollmentRequired || deferred !== reminder);
  const checkAccess = !enroll && !!session && session.user.role.key !== 'owner' && !publicRoute;
  const access = useQuery({
    queryKey: ['record-access', session?.workspace.id, session?.user.id, session?.user.role.id],
    enabled: checkAccess,
    queryFn: () => apiFetch<{ rule: import('@crm-studio/shared').RoleAccess | null }>('/api/v1/record-access/me'),
    gcTime: 0,
  });
  const [theme, setTheme] = useState<ThemeMode>('system');
  const [accent, setAccent] = useState<AccentKey>('workspace');
  const [density, setDensity] = useState<UserDensity>('comfortable');
  const [sidebarDensity, setSidebarDensity] = useState<UserDensity>('comfortable');

  useEffect(() => {
    if (publicRoute) return;
    const p = normalizeUserPreferences(session?.user.prefs as unknown as Record<string, unknown>);
    setTheme(p.theme);
    setAccent(p.accent);
    setDensity(p.density);
    setSidebarDensity(p.sidebarDensity);
  }, [session?.user.id, session?.user.prefs?.theme, session?.user.prefs?.accent, session?.user.prefs?.density, session?.user.prefs?.sidebarDensity]);

  const applyAppearance = useCallback((patch: { theme?: UserThemeMode; accent?: UserAccentKey; density?: UserDensity; sidebarDensity?: UserDensity }) => {
    if (patch.theme) setTheme(patch.theme);
    if (patch.accent) setAccent(patch.accent);
    if (patch.density) setDensity(patch.density);
    if (patch.sidebarDensity) setSidebarDensity(patch.sidebarDensity);
  }, []);

  const resolvedAccent = accent === 'workspace' ? (!publicRoute && session?.workspace.accent) || publicWorkspace?.accent || 'indigo' : accent;
  const [deviceDark, setDeviceDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setDeviceDark(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (theme === 'system') {
      delete document.documentElement.dataset.theme;
    } else {
      document.documentElement.dataset.theme = theme;
    }
    document.documentElement.dataset.accent = resolvedAccent;
    if (density === 'compact') {
      document.documentElement.dataset.density = 'compact';
    } else {
      delete document.documentElement.dataset.density;
    }
    if (sidebarDensity === 'compact') {
      document.documentElement.dataset.side = 'compact';
    } else {
      delete document.documentElement.dataset.side;
    }
  }, [theme, resolvedAccent, density, sidebarDensity]);

  const isStandalonePublic = Boolean(publicRoute && publicRoute.kind !== 'portal');

  useEffect(() => {
    if (isStandalonePublic) {
      document.documentElement.dataset.publicPage = 'true';
    } else {
      delete document.documentElement.dataset.publicPage;
    }
    return () => {
      delete document.documentElement.dataset.publicPage;
    };
  }, [isStandalonePublic]);

  useWorkspaceCustomCode('public', isStandalonePublic && !loading && !session?.demoVisitor);
  const brand = useSiteBranding();
  const standalone = !!publicRoute || !session || enroll || (checkAccess && !!access.data?.rule);
  useEffect(() => {
    if (!brand) return;
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (icon) {
      icon.removeAttribute('type');
      icon.href = brand.faviconUrl || '/favicon.svg';
    }
    if (standalone) document.title = brand.browserTitle;
  }, [brand, standalone]);
  const intro =
    isStandalonePublic && brand?.shareHtml ? (
      <aside className="shared-intro">
        <SafeHtml html={brand.shareHtml} />
      </aside>
    ) : null;

  const effectiveTheme: 'light' | 'dark' = theme === 'system' ? (deviceDark ? 'dark' : 'light') : theme;

  if (window.location.pathname === '/reset-password')
    return <AuthScreens theme={effectiveTheme} onToggleTheme={() => setTheme(effectiveTheme === 'light' ? 'dark' : 'light')} />;
  if (publicRoute?.kind === 'portal') {
    return (
      <Suspense fallback={<PageLoader />}>
        <PortalApp theme={effectiveTheme} onToggleTheme={() => setTheme(effectiveTheme === 'light' ? 'dark' : 'light')} onApplyAppearance={applyAppearance} />
      </Suspense>
    );
  }
  if (publicRoute?.kind === 'kb') {
    return (
      <Suspense fallback={<PageLoader />}>
        {intro}
        <PublicKbPage initialSlug={publicRoute.slug} />
      </Suspense>
    );
  }
  if (publicRoute?.kind === 'proposal') {
    return (
      <Suspense fallback={<PageLoader />}>
        <PublicProposalPage demo={!!session?.demoVisitor} token={publicRoute.token} />
      </Suspense>
    );
  }
  if (publicRoute?.kind === 'contract') {
    return (
      <Suspense fallback={<PageLoader />}>
        <PublicContractPage demo={!!session?.demoVisitor} token={publicRoute.token} />
      </Suspense>
    );
  }
  if (publicRoute?.kind === 'receipt') {
    return (
      <Suspense fallback={<PageLoader />}>
        <PublicReceiptPage invoiceToken={publicRoute.invoiceToken} paymentId={publicRoute.paymentId} />
      </Suspense>
    );
  }
  if (publicRoute?.kind === 'billing') {
    return (
      <Suspense fallback={<PageLoader />}>
        <PublicDocumentPage demo={!!session?.demoVisitor} docType={publicRoute.docType} token={publicRoute.token} />
      </Suspense>
    );
  }

  if (loading || (checkAccess && access.isPending)) {
    return (
      <div className="auth" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <span className="muted">Loading {APP_NAME}…</span>
      </div>
    );
  }

  if (enroll) return <Enrollment key={reminder} later={() => setDeferred(reminder)} />;
  const prompt = reminder ? (
    <button className="btn btn-primary btn-sm" style={{ position: 'fixed', bottom: 62, right: 16, zIndex: 50 }} onClick={() => setDeferred('')}>
      Set up authenticator
    </button>
  ) : null;
  if (session && window.location.pathname === '/connect/mcp')
    return (
      <Suspense fallback={<PageLoader />}>
        <McpConsent key={session.user.id} />
      </Suspense>
    );
  if (checkAccess && access.isError)
    return (
      <div className="page">
        Unable to load access settings.{' '}
        <button className="btn btn-primary" onClick={() => void access.refetch()}>
          Retry
        </button>{' '}
        <button className="btn btn-secondary" onClick={() => void logout()}>
          Sign out
        </button>
      </div>
    );
  if (checkAccess && access.data?.rule)
    return (
      <Suspense fallback={<PageLoader />}>
        {prompt}
        <CrmWorkspace key={JSON.stringify(access.data.rule)} rule={access.data.rule} />
      </Suspense>
    );
  return session ? (
    <>
      {prompt}
      <StaffLocalization user={session.user}>
        <WorkspaceShell
          key={session.workspace.id + ':' + session.user.id}
          theme={theme}
          accent={accent}
          effectiveTheme={effectiveTheme}
          onApplyAppearance={applyAppearance}
        />
      </StaffLocalization>
    </>
  ) : (
    <AuthScreens theme={effectiveTheme} onToggleTheme={() => setTheme(effectiveTheme === 'light' ? 'dark' : 'light')} />
  );
}

export function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <AppAvailability>
          <AppRouter />
        </AppAvailability>
      </AuthProvider>
    </ToastProvider>
  );
}
