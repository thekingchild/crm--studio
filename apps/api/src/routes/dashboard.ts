import { canReadGoal, type DashboardGoalsService } from '../services/dashboard-goals.js';
import { DashboardRecordCollector, recordFilters } from '../services/dashboard-records.js';
import { can } from '../services/sales-rules.js';
import { recordAccess } from '../services/record-access.js';
import { z } from 'zod';
import { goalEditSchema, dashboardSources, layoutCommandSchema, templateSchema } from '@crm-studio/shared';
import type { DashboardLayoutService } from '../services/dashboard-layouts.js';
import { Hono } from 'hono';
import { createRequireAuth, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import { DashboardError, type DashboardService } from '../services/dashboard-service.js';

export function createDashboardRoutes(
  authService: AuthService,
  dashboardService: DashboardService,
  layouts: DashboardLayoutService,
  goals: DashboardGoalsService,
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(authService));

  router.use('/dashboard/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (c.req.path !== '/api/v1/dashboard/summary' && c.get('actorType') !== 'user') return c.json({ error: 'Staff session required' }, 403);
    await next();
  });
  router.get('/dashboard/goals', async c => {
    const result = await goals.read(c.get('auth'));
    return result ? c.json(result) : c.json({ error: 'Monthly goals unavailable.' }, 403);
  });
  router.put('/dashboard/goals', async c => {
    const auth = c.get('auth');
    const edit = goalEditSchema.safeParse(await c.req.json().catch(() => null));
    if (!edit.success) return c.json({ error: 'Check the target and month.' }, 400);
    if (!can(auth.user, 'workspace:manage') || !canReadGoal(auth, edit.data.key)) return c.json({ error: 'Goal access required.' }, 403);
    if (!(await goals.change(auth, edit.data))) return c.json({ error: 'The month or targets changed. Refresh and try again.' }, 409);
    return c.json({ ok: true });
  });
  router.get('/dashboard/layouts', async c => c.json(await layouts.read(c.get('auth'))));
  router.put('/dashboard/layouts', async c => {
    const input = layoutCommandSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: 'Check the layout name, widgets and dates.' }, 400);
    if (!(await layouts.change(c.get('auth'), input.data)))
      return c.json({ error: 'Check for a duplicate name, unavailable widget or newer changes. Refresh layouts and try again.' }, 409);
    return c.json({ ok: true });
  });
  router.put('/dashboard/templates/:roleId', async c => {
    const input = templateSchema.safeParse(await c.req.json().catch(() => null));
    const roleId = c.req.param('roleId');
    if (!input.success || !z.uuid().safeParse(roleId).success) return c.json({ error: 'Invalid role template' }, 400);
    if (!(await layouts.publish(c.get('auth'), roleId, input.data.widgets)))
      return c.json({ error: 'Choose a role you manage and built-in widgets it can access.' }, 403);
    return c.json({ ok: true });
  });

  router.get('/dashboard/records', async c => {
    const parsed = recordFilters.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: 'Invalid dashboard filters.' }, 400);
    const f = parsed.data;
    const auth = c.get('auth');
    const source = dashboardSources[f.dashboard];
    if (recordAccess() || (f.customer && !can(auth.user, 'customers:read')) || !source.permissions.every(p => can(auth.user, p)))
      return c.json({ error: 'Dashboard source unavailable.' }, 403);
    const collector = new DashboardRecordCollector(f);
    const summary = await dashboardService.getStaffDashboard(
      auth,
      {
        section: source.section,
        range: source.period ? 'custom' : '7d',
        from: f.from,
        to: f.to,
      },
      collector,
    );
    if (!summary[source.section]) return c.json({ error: 'Dashboard source unavailable.' }, 503);
    if (f.base && f.base !== summary.currency) return c.json({ error: 'Workspace currency changed.' }, 409);
    return c.json(collector.result);
  });

  router.get('/dashboard/summary', async c => {
    try {
      const auth = c.get('auth');
      const summary = await dashboardService.getStaffDashboard(auth, {
        range: c.req.query('range'),
        from: c.req.query('from'),
        to: c.req.query('to'),
        section: c.req.query('section'),
      });
      if (recordAccess() && summary.crm) {
        const { totalCustomers, activeCustomers, newCustomersInRange } = summary.crm;
        return c.json({ summary: { ...summary, crm: { totalCustomers, activeCustomers, newCustomersInRange } } });
      }
      return c.json({ summary });
    } catch (err) {
      if (err instanceof DashboardError) {
        return c.json({ error: err.message, code: err.code }, err.status as 400);
      }
      throw err;
    }
  });

  return router;
}
