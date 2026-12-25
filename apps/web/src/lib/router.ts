export interface RouteState {
  route: string;
  params: Record<string, string>;
}

const STATIC_ROUTE_TO_PATH: Record<string, string> = {
  home: '/',
  inbox: '/inbox',
  mytasks: '/my-tasks',
  projects: '/projects',
  tasks: '/tasks',
  media: '/media',
  reminders: '/reminders',
  calendar: '/calendar',
  timeline: '/timeline',
  members: '/members',
  activity: '/activity',
  archive: '/archive',
  profile: '/profile',
  settings: '/settings',
  customers: '/customers',
  leads: '/leads',
  campaigns: '/campaigns',
  expenses: '/expenses',
  procurement: '/procurement',
  financeApprovals: '/finance-approvals',
  proposals: '/proposals',
  contracts: '/contracts',
  estimates: '/estimates',
  invoices: '/invoices',
  payments: '/payments',
  helpdesk: '/helpdesk',
  kb: '/knowledge-base',
  reports: '/reports',
  accounting: '/accounting',
  brokerage: '/brokerage',
};

const PATH_TO_STATIC_ROUTE: Record<string, string> = Object.fromEntries(Object.entries(STATIC_ROUTE_TO_PATH).map(([route, p]) => [p, route]));

const VALID_PROJECT_TABS = new Set(['overview', 'board', 'list', 'table', 'activity', 'timeline', 'calendar', 'files', 'financials', 'timesheets']);

/**
 * Parses a browser pathname + search string into CRM Studio's internal RouteState.
 */
export function parseWorkspacePath(pathname: string, search = ''): RouteState {
  const clean = pathname.replace(/\/+$/, '') || '/';
  const qs = new URLSearchParams(search);
  const queryParams: Record<string, string> = {};
  qs.forEach((v, k) => {
    if (v) queryParams[k] = v;
  });

  if (clean === '/' || clean === '/login' || clean === '/setup' || clean === '/reset-password') {
    return { route: 'home', params: queryParams };
  }

  const staticHit = PATH_TO_STATIC_ROUTE[clean];
  if (staticHit) {
    return { route: staticHit, params: queryParams };
  }

  const custMatch = clean.match(/^\/customers\/([^/]+)$/);
  if (custMatch?.[1]) {
    return { route: 'customer', params: { ...queryParams, id: decodeURIComponent(custMatch[1]) } };
  }

  const projMatch = clean.match(/^\/projects\/([^/]+)(?:\/([^/]+))?$/);
  if (projMatch?.[1]) {
    const rawTab = projMatch[2] ? decodeURIComponent(projMatch[2]) : 'board';
    const tab = VALID_PROJECT_TABS.has(rawTab) ? rawTab : 'board';
    return { route: 'project', params: { ...queryParams, id: decodeURIComponent(projMatch[1]), tab } };
  }

  const settingsMatch = clean.match(/^\/settings\/([^/]+)$/);
  if (settingsMatch?.[1]) {
    return { route: 'settings', params: { ...queryParams, section: decodeURIComponent(settingsMatch[1]) } };
  }

  const profileMatch = clean.match(/^\/profile\/([^/]+)$/);
  if (profileMatch?.[1]) {
    return { route: 'profile', params: { ...queryParams, section: decodeURIComponent(profileMatch[1]) } };
  }

  const invMatch = clean.match(/^\/invoices\/([^/]+)$/);
  if (invMatch?.[1]) {
    return { route: 'invoices', params: { ...queryParams, id: decodeURIComponent(invMatch[1]) } };
  }

  const ticketMatch = clean.match(/^\/helpdesk\/([^/]+)$/);
  if (ticketMatch?.[1]) {
    return { route: 'helpdesk', params: { ...queryParams, id: decodeURIComponent(ticketMatch[1]) } };
  }

  return { route: 'home', params: queryParams };
}

/**
 * Serializes a CRM Studio RouteState into a clean shareable browser URL path.
 */
export function buildWorkspacePath(route: string, params: Record<string, string> = {}): string {
  const extraQuery = new URLSearchParams();
  let basePath = STATIC_ROUTE_TO_PATH[route] ?? '/';

  if (route === 'customer' && params.id) {
    basePath = `/customers/${encodeURIComponent(params.id)}`;
  } else if (route === 'project' && params.id) {
    const tab = params.tab && params.tab !== 'board' ? `/${encodeURIComponent(params.tab)}` : '';
    basePath = `/projects/${encodeURIComponent(params.id)}${tab}`;
  } else if (route === 'settings' && params.section && params.section !== 'workspace') {
    basePath = `/settings/${encodeURIComponent(params.section)}`;
  } else if (route === 'profile' && params.section && params.section !== 'identity') {
    basePath = `/profile/${encodeURIComponent(params.section)}`;
  }

  for (const [k, v] of Object.entries(params)) {
    if (!v) continue;
    if (route === 'customer' && k === 'id') continue;
    if (route === 'project' && (k === 'id' || k === 'tab')) continue;
    if ((route === 'settings' || route === 'profile') && k === 'section') continue;
    extraQuery.set(k, v);
  }

  const qStr = extraQuery.toString();
  return qStr ? `${basePath}?${qStr}` : basePath;
}
