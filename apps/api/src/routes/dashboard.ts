import { Hono } from 'hono';
import { createRequireAuth, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import { DashboardError, type DashboardService } from '../services/dashboard-service.js';

export function createDashboardRoutes(authService: AuthService, dashboardService: DashboardService) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(authService));

  router.get('/dashboard/summary', async c => {
    try {
      const auth = c.get('auth');
      const summary = await dashboardService.getStaffDashboard(auth, {
        range: c.req.query('range'),
        from: c.req.query('from'),
        to: c.req.query('to'),
        section: c.req.query('section'),
      });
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
