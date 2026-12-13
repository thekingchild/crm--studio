import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WorkspaceBootstrapPayload } from '@crm-studio/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EstimatesPage } from '../features/billing/EstimatesPage.js';
import { CustomFieldsSettingsSection } from '../features/platform/CustomFieldsSettingsSection.js';
import { ApiClientError } from '../lib/api.js';
import { FieldInput } from './InteractionState.js';
import { ToastProvider } from './ui.js';

const permissions = new Set<string>();
vi.mock('../features/auth/AuthContext.js', () => ({ useAuth: () => ({ can: (permission: string) => permissions.has(permission) }) }));

const fields = ['custom-fields', 'all'];
const list = ['billing', 'estimates', { sortBy: 'issueDate', sortDir: 'desc', page: 1, pageSize: 25 }];
const summary = ['billing', 'estimates', { pageSize: 200 }];
const customers = ['crm-customers', {}];
const boot = { workspace: { defaultCurrency: 'NGN' }, projects: [] } as unknown as WorkspaceBootstrapPayload;

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } });
  permissions.clear();
  permissions.add('estimates:read');
});

function render(screen: 'settings' | 'estimates') {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ToastProvider>{screen === 'settings' ? <CustomFieldsSettingsSection /> : <EstimatesPage data={boot} />}</ToastProvider>
    </QueryClientProvider>,
  );
}

async function fail(queryKey: unknown[], status: number) {
  await client.prefetchQuery({
    queryKey,
    staleTime: 0,
    queryFn: async () => {
      throw new ApiClientError(status, 'ERROR', 'private diagnostic');
    },
  });
}

describe('UX01 interaction states', () => {
  it('keeps pending and malformed responses out of first-use states', () => {
    expect(render('settings')).toContain('Loading custom fields');
    expect(render('estimates')).toContain('Loading estimates');
    client.setQueryData(fields, {});
    client.setQueryData(list, {});
    expect(render('settings')).not.toContain('All Areas (0)');
    expect(render('estimates')).not.toContain('No estimates yet');
  });

  it('hides cached empty data, counts and write controls on a failed refresh', async () => {
    permissions.add('workspace:manage');
    client.setQueryData(fields, { fields: [] });
    expect(render('settings')).toContain('Create first field');
    await fail(fields, 503);
    const html = render('settings');
    expect(html).toContain('Retry loading custom fields');
    expect(html).not.toMatch(/No custom fields|All Areas|Add Custom Field|private diagnostic/);
  });

  it('keeps working estimates visible when the summary alone fails', async () => {
    client.setQueryData(list, { estimates: [{ id: 'a', estimateNumber: 'EST-013', status: 'draft', totalMinor: 1200, currency: 'NGN' }] });
    await fail(summary, 503);
    const html = render('estimates');
    expect(html).toContain('EST-013');
    expect(html).toContain('Retry loading estimate summary');
    expect(html).not.toMatch(/Acceptance Rate|Duplicate estimate|New Estimate/);
    await fail(list, 503);
    const failed = render('estimates');
    expect(failed).toContain('Retry loading estimates');
    expect(failed).not.toMatch(/EST-013|No estimates yet|Open Quote Pipeline/);
  });

  it.each([401, 403])('explains access failure %i without exposing data or suggesting retry', async status => {
    client.setQueryData(list, { estimates: [] });
    await fail(summary, status);
    await fail(fields, status);
    for (const screen of ['settings', 'estimates'] as const) {
      const html = render(screen);
      expect(html).toContain('role="alert"');
      expect(html).toContain(status === 401 ? 'Sign in again' : 'administrator');
      expect(html).not.toMatch(/private diagnostic|Retry|No estimates yet|No custom fields/);
    }
  });

  it('offers setup only after a successful customer read and with the required permissions', async () => {
    client.setQueryData(list, { estimates: [] });
    client.setQueryData(summary, { estimates: [] });
    client.setQueryData(customers, { customers: [] });
    expect(render('settings')).not.toContain('Add Custom Field');
    expect(render('estimates')).not.toMatch(/New Estimate|Go to Customers/);
    permissions.add('estimates:write');
    permissions.add('customers:read');
    expect(render('estimates')).toContain('Ask a team member');
    permissions.add('customers:write');
    expect(render('estimates')).toContain('href="/customers"');
    client.setQueryData(customers, { customers: [{ id: 'c', companyName: 'Pilot' }] });
    expect(render('estimates')).toContain('Create first estimate');
    await fail(customers, 503);
    const html = render('estimates');
    expect(html).toContain('Retry loading customers');
    expect(html).not.toMatch(/New Estimate|Go to Customers|Create first estimate/);
  });

  it('links the visible field error to its input', () => {
    const html = renderToStaticMarkup(<FieldInput label="Label" error="Enter a label" />);
    const id = html.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain(`id="${id}" role="alert">Enter a label`);
  });
});
