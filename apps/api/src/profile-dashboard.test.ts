import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

function extractCookieHeader(res: Response): string {
  const raw = res.headers.get('set-cookie') ?? '';
  return raw.split(';')[0] ?? '';
}

describe('User & Client Profiles, Preferences, and Permission-Aware Interactive Dashboards', () => {
  it('supports staff profile & preferences updates, password change, and permission-scoped dashboard analytics', async () => {
    const env = loadEnv({ NODE_ENV: 'test', ENCRYPTION_KEY: 'test-profile-dashboard-enc-key' });
    const app = createApp({ env });

    // Setup workspace + owner
    const setupRes = await app.request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceName: 'Studio One',
        defaultCurrency: 'NGN',
        timezone: 'Africa/Lagos',
        adminName: 'Tunde Founder',
        adminEmail: 'tunde@studio.test',
        password: 'InitialPassword1!',
      }),
    });
    expect(setupRes.status).toBe(201);
    const ownerCookie = extractCookieHeader(setupRes);

    // 1. Update staff profile & preferences
    const patchRes = await app.request('/api/v1/auth/profile', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({
        name: 'Tunde Adeyemi',
        title: 'Managing Director',
        avatarColor: '#1a7f7a',
        timezone: 'Europe/London',
        prefs: {
          theme: 'dark',
          accent: 'teal',
          density: 'compact',
          sidebarDensity: 'compact',
          defaultLanding: 'projects',
          locale: 'fr-FR',
          bio: 'Leading client delivery & finance.',
          phone: '+2348012345678',
          notifications: { dailyDigest: true, inAppSounds: true },
          dashboardWidgets: { showActivity: false },
        },
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      user: {
        name: string;
        title: string;
        avatarColor: string;
        timezone: string;
        prefs: {
          theme: string;
          accent: string;
          density: string;
          sidebarDensity: string;
          defaultLanding: string;
          locale: string;
          bio: string;
          phone: string;
          notifications: { dailyDigest: boolean; inAppSounds: boolean; emailMentions: boolean };
          dashboardWidgets: { showActivity: boolean; showRevenue: boolean };
        };
      };
    };
    expect(patched.user.name).toBe('Tunde Adeyemi');
    expect(patched.user.title).toBe('Managing Director');
    expect(patched.user.avatarColor).toBe('#1a7f7a');
    expect(patched.user.timezone).toBe('Europe/London');
    expect(patched.user.prefs.theme).toBe('dark');
    expect(patched.user.prefs.locale).toBe('fr-FR');
    expect(patched.user.prefs.accent).toBe('teal');
    expect(patched.user.prefs.density).toBe('compact');
    expect(patched.user.prefs.bio).toBe('Leading client delivery & finance.');
    expect(patched.user.prefs.notifications.dailyDigest).toBe(true);
    expect(patched.user.prefs.notifications.emailMentions).toBe(true); // preserved default
    expect(patched.user.prefs.dashboardWidgets.showActivity).toBe(false);
    expect(patched.user.prefs.dashboardWidgets.showRevenue).toBe(true); // preserved default

    const unsupported = await app.request('/api/v1/auth/profile', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({ prefs: { locale: 'unsupported' } }),
    });
    expect(unsupported.status).toBe(400);

    // GET /auth/profile returns updated user + active sessions
    const profileGet = await app.request('/api/v1/auth/profile', { headers: { cookie: ownerCookie } });
    expect(profileGet.status).toBe(200);
    const profileBody = (await profileGet.json()) as { user: { name: string }; sessions: Array<{ isCurrent: boolean }> };
    expect(profileBody.user).toMatchObject({ prefs: { locale: 'fr-FR' } });
    expect(profileBody.user.name).toBe('Tunde Adeyemi');
    expect(profileBody.sessions.length).toBeGreaterThanOrEqual(1);
    expect(profileBody.sessions.some(s => s.isCurrent)).toBe(true);

    // 2. Change password — wrong password rejected
    const badPw = await app.request('/api/v1/auth/change-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({ currentPassword: 'WrongPassword1!', newPassword: 'UpdatedPassword2!' }),
    });
    expect(badPw.status).toBe(401);

    const okPw = await app.request('/api/v1/auth/change-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({ currentPassword: 'InitialPassword1!', newPassword: 'UpdatedPassword2!', revokeOtherSessions: true }),
    });
    expect(okPw.status).toBe(200);

    // Login with new password succeeds
    const relogin = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'tunde@studio.test', password: 'UpdatedPassword2!' }),
    });
    expect(relogin.status).toBe(200);

    // 3. Seed CRM customer, project, invoice, and invite a Guest user
    const custRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({ companyName: 'Orbit Logistics', email: 'ops@orbit.test', currency: 'NGN' }),
    });
    expect(custRes.status).toBe(201);
    const { customer } = (await custRes.json()) as { customer: { id: string } };

    const invRes = await app.request('/api/v1/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({
        customerId: customer.id,
        issueDate: '2026-12-01',
        dueDate: '2026-12-02', // overdue relative to current date
        currency: 'NGN',
        status: 'sent',
        items: [{ name: 'Retainer', quantity: 1, unitPriceMinor: 500_000 }],
      }),
    });
    expect(invRes.status).toBe(201);

    const projRes = await app.request('/api/v1/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({ name: 'Orbit Portal', key: 'ORB', customerId: customer.id }),
    });
    expect(projRes.status).toBe(201);

    // Owner dashboard includes finance, crm, engagement, projects, helpdesk
    const ownerDashRes = await app.request('/api/v1/dashboard/summary?range=90d', { headers: { cookie: ownerCookie } });
    expect(ownerDashRes.status).toBe(200);
    const { summary: ownerDash } = (await ownerDashRes.json()) as {
      summary: {
        modules: { finance: boolean; crm: boolean; engagement: boolean; projects: boolean; helpdesk: boolean };
        finance?: { outstandingArMinor: number; overdueCount: number; monthlyCashflow: unknown[] };
        crm?: { totalCustomers: number };
        projects?: { activeProjects: number };
        actionCenter: Array<{ id: string }>;
      };
    };
    expect(ownerDash.modules.finance).toBe(true);
    expect(ownerDash.modules.crm).toBe(true);
    expect(ownerDash.modules.projects).toBe(true);
    expect(ownerDash.finance?.outstandingArMinor).toBe(500_000);
    expect(ownerDash.finance?.overdueCount).toBe(1);
    expect(ownerDash.finance?.monthlyCashflow.length).toBe(6);
    expect(ownerDash.crm?.totalCustomers).toBe(1);
    expect(ownerDash.projects?.activeProjects).toBeGreaterThanOrEqual(1);
    expect(ownerDash.actionCenter.some(a => a.id === 'finance-overdue-invoices')).toBe(true);

    // Invite a Guest (projects:read + tasks:read only) and confirm dashboard strictly omits finance/crm/helpdesk
    const rolesRes = await app.request('/api/v1/roles', { headers: { cookie: ownerCookie } });
    const { roles } = (await rolesRes.json()) as { roles: Array<{ id: string; key: string }> };
    const guestRole = roles.find(r => r.key === 'guest')!;
    const inviteRes = await app.request('/api/v1/members/invite', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({ email: 'guest@studio.test', name: 'Guest Viewer', roleId: guestRole.id }),
    });
    expect(inviteRes.status).toBe(201);
    const { temporaryPassword } = (await inviteRes.json()) as { temporaryPassword: string };

    const guestLogin = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'guest@studio.test', password: temporaryPassword }),
    });
    expect(guestLogin.status).toBe(200);
    const guestCookie = extractCookieHeader(guestLogin);

    const guestDashRes = await app.request('/api/v1/dashboard/summary?range=30d', { headers: { cookie: guestCookie } });
    expect(guestDashRes.status).toBe(200);
    const { summary: guestDash } = (await guestDashRes.json()) as {
      summary: {
        modules: { finance: boolean; crm: boolean; engagement: boolean; projects: boolean; helpdesk: boolean };
        finance?: unknown;
        crm?: unknown;
        engagement?: unknown;
        projects?: { activeProjects: number };
        helpdesk?: unknown;
      };
    };
    expect(guestDash.modules.projects).toBe(true);
    expect(guestDash.modules.finance).toBe(false);
    expect(guestDash.modules.crm).toBe(false);
    expect(guestDash.modules.engagement).toBe(false);
    expect(guestDash.modules.helpdesk).toBe(false);
    expect(guestDash.finance).toBeUndefined();
    expect(guestDash.crm).toBeUndefined();
    expect(guestDash.helpdesk).toBeUndefined();
    expect(guestDash.projects?.activeProjects).toBeGreaterThanOrEqual(1);
  });

  it('supports client portal profile, preferences, password update, and permission-scoped interactive dashboard', async () => {
    const env = loadEnv({ NODE_ENV: 'test', ENCRYPTION_KEY: 'test-portal-profile-key' });
    const app = createApp({ env });

    const setupRes = await app.request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceName: 'Agency Core',
        defaultCurrency: 'NGN',
        timezone: 'Africa/Lagos',
        adminName: 'Admin User',
        adminEmail: 'admin@agency.test',
        password: 'StrongPassword1!',
      }),
    });
    const staffCookie = extractCookieHeader(setupRes);

    // Create customer + primary contact + secondary contact
    const custRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({ companyName: 'Zeta Retail Ltd', email: 'hello@zeta.test', currency: 'NGN' }),
    });
    const { customer } = (await custRes.json()) as { customer: { id: string } };

    const primaryContactRes = await app.request(`/api/v1/customers/${customer.id}/contacts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({ firstName: 'Chidi', lastName: 'Okafor', email: 'chidi@zeta.test', isPrimary: true }),
    });
    const { contact: primaryContact } = (await primaryContactRes.json()) as { contact: { id: string } };

    // Enable portal access for primary contact with invoices & projects enabled
    await app.request(`/api/v1/contacts/${primaryContact.id}/portal`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({
        portalEnabled: true,
        password: 'ClientPassword1!',
        permissions: { projects: true, invoices: true, proposals: true, estimates: true, contracts: true, tickets: true, credit_notes: true },
      }),
    });

    // Issue invoice and project for customer
    await app.request('/api/v1/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({
        customerId: customer.id,
        issueDate: '2026-12-01',
        dueDate: '2026-12-20',
        currency: 'NGN',
        status: 'sent',
        items: [{ name: 'Design Sprint', quantity: 1, unitPriceMinor: 350_000 }],
      }),
    });

    const projRes = await app.request('/api/v1/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({ name: 'Zeta Web Redesign', key: 'ZET', customerId: customer.id }),
    });
    const { project } = (await projRes.json()) as { project: { id: string } };
    await app.request(`/api/v1/projects/${project.id}/portal-visibility`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: staffCookie },
      body: JSON.stringify({ visibleInPortal: true, showMilestones: true, showTasks: true }),
    });

    // Portal login
    const loginRes = await app.request('/api/v1/portal/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'chidi@zeta.test', password: 'ClientPassword1!' }),
    });
    expect(loginRes.status).toBe(200);
    const portalCookie = extractCookieHeader(loginRes);

    // Fetch enriched client dashboard
    const dashRes = await app.request('/api/v1/portal/dashboard', { headers: { cookie: portalCookie } });
    expect(dashRes.status).toBe(200);
    const dash = (await dashRes.json()) as {
      summary: { outstandingBalanceMinor: number; activeProjects: number };
      billingHistory: Array<{ month: string; invoicedMinor: number }>;
      invoiceStatusBreakdown: Array<{ status: string; count: number }>;
      projectSummaries: Array<{ id: string; name: string }>;
      actionItems: Array<{ kind: string }>;
    };
    expect(dash.summary.outstandingBalanceMinor).toBe(350_000);
    expect(dash.summary.activeProjects).toBe(1);
    expect(dash.billingHistory.length).toBe(6);
    expect(dash.invoiceStatusBreakdown.length).toBeGreaterThanOrEqual(1);
    expect(dash.projectSummaries.some(p => p.id === project.id)).toBe(true);
    expect(dash.actionItems.some(a => a.kind === 'invoice')).toBe(true);

    // Update client profile, company billing details & preferences
    const updateRes = await app.request('/api/v1/portal/profile', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: portalCookie },
      body: JSON.stringify({
        firstName: 'Chidi',
        lastName: 'Okafor-Nwosu',
        title: 'VP Operations',
        phone: '+2348099999999',
        emailOptIn: true,
        whatsappOptIn: false,
        company: {
          companyName: 'Zeta Retail Group',
          website: 'https://zeta.example.com',
          taxId: 'TIN-99281',
          billingAddress: { city: 'Lagos', country: 'Nigeria' },
        },
        preferences: {
          theme: 'dark',
          accent: 'violet',
          density: 'compact',
          timezone: 'Africa/Lagos',
          notifyProjectUpdates: false,
        },
      }),
    });
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as {
      profile: {
        contact: { lastName: string; title: string; whatsappOptIn: boolean };
        customer: { companyName: string; taxId: string; billingAddress: { city?: string } };
        preferences: { theme: string; accent: string; density: string; notifyProjectUpdates: boolean };
      };
    };
    expect(updated.profile.contact.lastName).toBe('Okafor-Nwosu');
    expect(updated.profile.contact.whatsappOptIn).toBe(false);
    expect(updated.profile.customer.companyName).toBe('Zeta Retail Group');
    expect(updated.profile.customer.taxId).toBe('TIN-99281');
    expect(updated.profile.customer.billingAddress.city).toBe('Lagos');
    expect(updated.profile.preferences.theme).toBe('dark');
    expect(updated.profile.preferences.accent).toBe('violet');
    expect(updated.profile.preferences.notifyProjectUpdates).toBe(false);

    // Update portal password
    const pwRes = await app.request('/api/v1/portal/profile/password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: portalCookie },
      body: JSON.stringify({ currentPassword: 'ClientPassword1!', newPassword: 'NewClientPass2!' }),
    });
    expect(pwRes.status).toBe(200);

    const loginNewPw = await app.request('/api/v1/portal/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'chidi@zeta.test', password: 'NewClientPass2!' }),
    });
    expect(loginNewPw.status).toBe(200);
  });
});
