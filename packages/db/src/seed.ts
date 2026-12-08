import { hash as argon2Hash } from '@node-rs/argon2';
import { eq } from 'drizzle-orm';
import { PERMISSIONS } from '@crm-studio/shared';
import { createDb } from './client.js';
import {
  activityLogs,
  notifications,
  projectMembers,
  projectMilestones,
  projects,
  roles,
  subtasks,
  tasks,
  teamMembers,
  teams,
  users,
  workspaces,
} from './schema/index.js';

async function hashPassword(password: string): Promise<string> {
  return argon2Hash(password, {
    algorithm: 2 as const, // Argon2id (numeric literal for isolatedModules compatibility)
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
  });
}

function isoOffset(daysOffset: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysOffset);
  return d.toISOString().slice(0, 10);
}

async function seed() {
  const databaseUrl = process.env.DATABASE_URL || 'postgresql://crmstudio:crmstudio_dev_pass@localhost:5432/crmstudio';
  const { db, queryClient } = createDb(databaseUrl);

  try {
    const existing = await db.select().from(workspaces).where(eq(workspaces.slug, 'crm-studio')).limit(1);
    if (existing.length > 0) {
      console.log('[db:seed] Default workspace "crm-studio" already exists — skipping seed.');
      return;
    }

    console.log('[db:seed] Seeding CRM Studio default workspace...');

    const [ws] = await db
      .insert(workspaces)
      .values({
        name: 'CRM Studio',
        slug: 'crm-studio',
        brandColor: '#4b5bd6',
        defaultCurrency: 'NGN',
        timezone: 'Africa/Lagos',
        settingsJson: {
          theme: 'system',
          accent: 'indigo',
          weekStart: 1,
        },
      })
      .returning();

    if (!ws) throw new Error('Failed to create default workspace');

    const roleRows = await db
      .insert(roles)
      .values([
        {
          workspaceId: ws.id,
          key: 'owner',
          name: 'Owner',
          description: 'Full access to all workspace settings, billing, CRM, and projects.',
          permissions: [...PERMISSIONS],
          isSystem: true,
        },
        {
          workspaceId: ws.id,
          key: 'admin',
          name: 'Admin',
          description: 'Manage team members, projects, CRM, and invoicing.',
          permissions: PERMISSIONS.filter(p => p !== 'workspace:manage'),
          isSystem: true,
        },
        {
          workspaceId: ws.id,
          key: 'member',
          name: 'Member',
          description: 'Collaborate on projects, tasks, leads, and customer records.',
          permissions: [
            'projects:read',
            'projects:write',
            'tasks:read',
            'tasks:write',
            'customers:read',
            'leads:read',
            'leads:write',
            'tickets:read',
            'tickets:write',
          ],
          isSystem: true,
        },
        {
          workspaceId: ws.id,
          key: 'guest',
          name: 'Guest',
          description: 'Limited view and comment access on assigned projects.',
          permissions: ['projects:read', 'tasks:read'],
          isSystem: true,
        },
      ])
      .returning();

    const roleByKey = Object.fromEntries(roleRows.map(r => [r.key, r]));
    const ownerRole = roleByKey.owner!;
    const adminRole = roleByKey.admin!;
    const memberRole = roleByKey.member!;

    const defaultPasswordHash = await hashPassword(process.env.SEED_ADMIN_PASSWORD || 'Admin@12345!');

    const userRows = await db
      .insert(users)
      .values([
        {
          workspaceId: ws.id,
          roleId: ownerRole.id,
          email: 'admin@crmstudio.local',
          passwordHash: defaultPasswordHash,
          name: 'Tanjim Islam',
          title: 'Head of Product',
          avatarColor: '#5A67D8',
          timezone: 'Africa/Lagos',
          status: 'active',
        },
        {
          workspaceId: ws.id,
          roleId: adminRole.id,
          email: 'sarah@crmstudio.local',
          passwordHash: defaultPasswordHash,
          name: 'Sarah Chen',
          title: 'Design Lead',
          avatarColor: '#C54B78',
          timezone: 'America/New_York',
          status: 'active',
        },
        {
          workspaceId: ws.id,
          roleId: memberRole.id,
          email: 'john@crmstudio.local',
          passwordHash: defaultPasswordHash,
          name: 'John Carter',
          title: 'Frontend Engineer',
          avatarColor: '#3B82C4',
          timezone: 'Europe/London',
          status: 'active',
        },
      ])
      .returning();

    const [owner, sarah, john] = userRows;
    if (!owner || !sarah || !john) throw new Error('Failed to create seed users');

    const teamRows = await db
      .insert(teams)
      .values([
        { workspaceId: ws.id, name: 'Product', slug: 'product', icon: 'target', color: '#5A67D8', description: 'Roadmaps, billing & customer strategy.' },
        { workspaceId: ws.id, name: 'Design', slug: 'design', icon: 'palette', color: '#C54B78', description: 'Brand systems, proposals & product UI.' },
        { workspaceId: ws.id, name: 'Engineering', slug: 'eng', icon: 'code', color: '#3B82C4', description: 'Web, API, integrations & infrastructure.' },
      ])
      .returning();

    const [prodTeam, designTeam, engTeam] = teamRows;
    if (!prodTeam || !designTeam || !engTeam) throw new Error('Failed to create seed teams');

    await db.insert(teamMembers).values([
      { teamId: prodTeam.id, userId: owner.id },
      { teamId: designTeam.id, userId: sarah.id },
      { teamId: engTeam.id, userId: john.id },
    ]);

    const [webProj, mobProj] = await db
      .insert(projects)
      .values([
        {
          workspaceId: ws.id,
          key: 'WEB',
          name: 'Website Redesign',
          description: 'Rebuild client marketing site with a clearer information architecture and faster CMS blog.',
          icon: 'globe',
          color: 'indigo',
          status: 'active',
          billingType: 'fixed_rate',
          fixedRateMinor: 250000000, // ₦2,500,000.00
          teamId: designTeam.id,
          leadId: sarah.id,
          startDate: isoOffset(-14),
          dueDate: isoOffset(24),
          isFavorite: true,
          sortOrder: 1,
          seqCounter: 103,
        },
        {
          workspaceId: ws.id,
          key: 'MOB',
          name: 'Mobile Client App',
          description: 'Cross-platform mobile app for field service invoicing and approvals.',
          icon: 'smartphone',
          color: 'blue',
          status: 'ontrack',
          billingType: 'project_hours',
          hourlyRateMinor: 3500000, // ₦35,000.00/hr
          teamId: engTeam.id,
          leadId: john.id,
          startDate: isoOffset(-30),
          dueDate: isoOffset(45),
          isFavorite: true,
          sortOrder: 2,
          seqCounter: 102,
        },
      ])
      .returning();

    if (!webProj || !mobProj) throw new Error('Failed to create seed projects');

    await db.insert(projectMembers).values([
      { projectId: webProj.id, userId: owner.id },
      { projectId: webProj.id, userId: sarah.id },
      { projectId: webProj.id, userId: john.id },
      { projectId: mobProj.id, userId: owner.id },
      { projectId: mobProj.id, userId: john.id },
    ]);

    await db.insert(projectMilestones).values([
      { workspaceId: ws.id, projectId: webProj.id, name: 'Wireframes signed off', dueDate: isoOffset(2), sortOrder: 1 },
      { workspaceId: ws.id, projectId: webProj.id, name: 'Dev handoff', dueDate: isoOffset(14), sortOrder: 2 },
      { workspaceId: ws.id, projectId: webProj.id, name: 'Public launch', dueDate: isoOffset(24), sortOrder: 3 },
    ]);

    const [t1] = await db
      .insert(tasks)
      .values([
        {
          workspaceId: ws.id,
          projectId: webProj.id,
          key: 'WEB-101',
          title: 'Finalize responsive pricing & proposal landing blocks',
          description: 'Ensure mobile breakpoints align with the shared --gutter token.',
          status: 'progress',
          priority: 'high',
          assigneeId: sarah.id,
          reporterId: owner.id,
          startDate: isoOffset(-3),
          dueDate: isoOffset(4),
          labels: ['design', 'frontend'],
          isFavorite: true,
          sortOrder: 1,
        },
        {
          workspaceId: ws.id,
          projectId: webProj.id,
          key: 'WEB-102',
          title: 'Connect Paystack & Flutterwave test checkout webhooks',
          description: 'Verify HMAC signature validation and idempotent payment logging.',
          status: 'todo',
          priority: 'urgent',
          assigneeId: john.id,
          reporterId: owner.id,
          dueDate: isoOffset(7),
          labels: ['backend', 'billing'],
          sortOrder: 2,
        },
        {
          workspaceId: ws.id,
          projectId: mobProj.id,
          key: 'MOB-101',
          title: 'Offline invoice draft sync queue',
          description: 'Persist draft line items locally when field teams lose signal.',
          status: 'review',
          priority: 'medium',
          assigneeId: john.id,
          reporterId: owner.id,
          dueDate: isoOffset(10),
          labels: ['mobile'],
          sortOrder: 1,
        },
      ])
      .returning();

    if (t1) {
      await db.insert(subtasks).values([
        { workspaceId: ws.id, taskId: t1.id, title: 'Audit light & dark mode contrast tokens', isDone: true, sortOrder: 1 },
        { workspaceId: ws.id, taskId: t1.id, title: 'Export print-safe PDF header layout', isDone: false, sortOrder: 2 },
      ]);
    }

    await db.insert(activityLogs).values({
      workspaceId: ws.id,
      actorId: owner.id,
      actorType: 'user',
      verb: 'initialized',
      entityType: 'workspace',
      entityId: ws.id,
      metadataJson: { name: ws.name },
    });

    await db.insert(notifications).values({
      workspaceId: ws.id,
      recipientId: owner.id,
      type: 'update',
      title: 'Welcome to CRM Studio',
      body: 'Your default workspace, teams, and starter projects are ready.',
      entityType: 'workspace',
      entityId: ws.id,
    });

    console.log('[db:seed] Seed completed. Default login: admin@crmstudio.local / Admin@12345!');
  } finally {
    await queryClient.end({ timeout: 5 });
  }
}

void seed();
