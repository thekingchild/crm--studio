import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as schema from './schema/index.js';

describe('CRM Studio Drizzle core schema', () => {
  it('defines all expected core and PM tables', () => {
    const tables = [
      schema.workspaces,
      schema.roles,
      schema.users,
      schema.sessions,
      schema.passwordResetTokens,
      schema.teams,
      schema.teamMembers,
      schema.projects,
      schema.projectMembers,
      schema.projectMilestones,
      schema.tasks,
      schema.subtasks,
      schema.taskDependencies,
      schema.taskComments,
      schema.files,
      schema.savedViews,
      schema.activityLogs,
      schema.notifications,
      schema.customerGroups,
      schema.customers,
      schema.contacts,
      schema.customerVaultItems,
      schema.customFieldDefinitions,
      schema.leadPipelines,
      schema.leadStages,
      schema.leadSources,
      schema.leads,
      schema.webToLeadForms,
      schema.timeEntries,
      schema.expenseCategories,
      schema.expenses,
    ];

    const names = tables.map(t => getTableConfig(t).name);
    expect(names).toEqual([
      'workspaces',
      'roles',
      'users',
      'sessions',
      'password_reset_tokens',
      'teams',
      'team_members',
      'projects',
      'project_members',
      'project_milestones',
      'tasks',
      'subtasks',
      'task_dependencies',
      'task_comments',
      'files',
      'saved_views',
      'activity_logs',
      'notifications',
      'customer_groups',
      'customers',
      'contacts',
      'customer_vault_items',
      'custom_field_definitions',
      'lead_pipelines',
      'lead_stages',
      'lead_sources',
      'leads',
      'web_to_lead_forms',
      'time_entries',
      'expense_categories',
      'expenses',
    ]);
  });

  it('keeps workspace_id on every top-level domain table for future SaaS compatibility', () => {
    const scopedTables = [
      schema.roles,
      schema.users,
      schema.teams,
      schema.projects,
      schema.projectMilestones,
      schema.tasks,
      schema.subtasks,
      schema.taskComments,
      schema.files,
      schema.savedViews,
      schema.activityLogs,
      schema.notifications,
      schema.customerGroups,
      schema.customers,
      schema.contacts,
      schema.customerVaultItems,
      schema.customFieldDefinitions,
      schema.leadPipelines,
      schema.leadStages,
      schema.leadSources,
      schema.leads,
      schema.webToLeadForms,
      schema.timeEntries,
      schema.expenseCategories,
      schema.expenses,
    ];

    for (const table of scopedTables) {
      const cfg = getTableConfig(table);
      const colNames = cfg.columns.map(c => c.name);
      expect(colNames, `Table ${cfg.name} must include workspace_id`).toContain('workspace_id');
    }
  });
});
