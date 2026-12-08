import { Hono } from 'hono';
import { createRequireAuth, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { DashboardService } from '../services/dashboard-service.js';

export function createDashboardRoutes(authService: AuthService, dashboardService: DashboardService) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(authService));

  router.get('/dashboard/summary', async c => {
    const auth = c.get('auth');
    const summary = await dashboardService.getStaffDashboard(auth, c.req.query('range'));
    return c.json({ summary });
  });

  return router;
}
