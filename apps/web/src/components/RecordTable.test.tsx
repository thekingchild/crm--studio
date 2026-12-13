import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { viewSchema } from '@crm-studio/shared';
import { customerTable } from '../features/crm/CustomersPage.js';
import { viewLayout, withLayout } from '../features/crm/SalesLists.js';
import { RecordTable, TableControls } from './RecordTable.js';
import { moveColumn, resolveLayout, tableKey } from './tableLayout.js';

describe('UX02 table layouts', () => {
  it('scopes preferences to the current workspace, staff member and table', () => {
    const keys = [tableKey('a', 'b', 'leads'), tableKey('b', 'b', 'leads'), tableKey('a', 'a', 'leads'), tableKey('a', 'b', 'customers')];
    expect(new Set(keys).size).toBe(4);
  });

  it('discards unknown versions and removes retired fields, widths and sort keys', () => {
    const spec = customerTable();
    const saved = {
      version: 1,
      columns: ['removed', 'code', 'code', 'companyName', 'currency'],
      widths: { removed: 170, currency: 700, code: 1, companyName: 'wide' },
      sortBy: 'removed',
      sortDir: 'asc',
    };
    expect(resolveLayout(spec, { ...saved, version: 9 })).toEqual(resolveLayout(spec));
    expect(resolveLayout(spec, saved)).toEqual({
      version: 1,
      columns: ['code', 'currency'],
      widths: { currency: 480, code: 96 },
      sortBy: 'createdAt',
      sortDir: 'desc',
    });
  });

  it('never restores a denied column or requests it for sorting', () => {
    const previous = { version: 1, columns: ['contact', 'code', 'projects', 'contacts'], widths: { projects: 211 }, sortBy: 'projects', sortDir: 'asc' };
    const restricted = customerTable({ customers: 'own', opportunities: 'own', fields: { email: 'hidden', whatsappPhone: 'hidden' } });
    expect(resolveLayout(customerTable(), previous).sortBy).toBe('projects');
    const layout = resolveLayout(restricted, previous);
    expect(layout).toMatchObject({ columns: ['code'], sortBy: 'createdAt', sortDir: 'desc', widths: {} });
    const table = { spec: restricted, layout, apply: vi.fn() };
    const hidden = vi.fn();
    const html = renderToStaticMarkup(
      <>
        <TableControls table={table} />
        <RecordTable
          rows={[{ id: 'row' }]}
          table={table}
          cells={{ code: () => 'CRM1', contact: hidden, projects: hidden, contacts: hidden, companyName: () => 'Example' }}
          actions={() => <button>View</button>}
        />
      </>,
    );
    expect(hidden).not.toHaveBeenCalled();
    expect(html).not.toMatch(/Contacts|Projects|WhatsApp|Email/);
    expect(html).toContain('View');
    expect(html).toContain('Alt+Shift+C');
  });

  it('uses the same bounded ordering for keyboard and pointer movement', () => {
    const original = ['code', 'currency', 'status'];
    expect(moveColumn(original, 2, 0)).toEqual(['status', 'code', 'currency']);
    expect(moveColumn(original, 0, 2)).toEqual(['currency', 'status', 'code']);
    expect(moveColumn(original, 0, -1)).toBe(original);
    expect(moveColumn(original, 2, 3)).toBe(original);
  });

  it('applies legacy views and round trips the extended CRM08 layout', () => {
    const legacy = viewSchema.parse({
      entity: 'customers',
      name: 'My view',
      search: '',
      status: '',
      scope: 'team',
      sort: 'newest',
      columns: ['phone', 'tags'],
    });
    const layout = viewLayout(legacy);
    expect(layout).toMatchObject({ sortBy: 'createdAt', sortDir: 'desc', columns: ['phone', 'tags'] });
    const edited = { ...layout, columns: ['tags', 'phone'], sortBy: 'phone', widths: { phone: 221 } };
    const saved = viewSchema.parse(withLayout(legacy, edited));
    expect(viewLayout(saved)).toEqual(edited);
    expect(saved.scope).toBe('team');
    expect(viewLayout({ ...legacy, columns: [] }).columns.length).toBeGreaterThan(0);
  });
});
