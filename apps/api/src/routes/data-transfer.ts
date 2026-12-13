import { recordAccess } from '../services/record-access.js';
import { parse as parseCsvSync } from 'csv-parse/sync';
import { Hono } from 'hono';
import { z } from 'zod';
import { duplicateFields, fromMinorUnits, hasPermission, toCsv, toMinorUnits, type Permission } from '@crm-studio/shared';
import { createRequireAuth, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { BillingStore } from '../services/billing-store.js';
import type { CrmStore } from '../services/crm-store.js';

/** Standard RFC 4180 CSV parser backed by `csv-parse/sync` (BOM, quotes, embedded commas/newlines, CRLF/LF). */
export function parseCsvText(raw: string): { headers: string[]; rows: Record<string, string>[] } {
  if (!raw || !raw.trim()) return { headers: [], rows: [] };
  const records = parseCsvSync(raw, {
    bom: true,
    skip_empty_lines: true,
    trim: true,
    relax_column_count: true,
    relax_quotes: true,
  }) as string[][];

  if (records.length === 0) return { headers: [], rows: [] };
  const headers = records[0]!.map((h, idx) => h.trim() || `column_${idx + 1}`);
  const rows = records
    .slice(1)
    .filter(cols => cols.some(cell => cell.length > 0))
    .map(cols => {
      const obj: Record<string, string> = {};
      headers.forEach((h, idx) => {
        obj[h] = cols[idx] ?? '';
      });
      return obj;
    });
  return { headers, rows };
}

const IMPORT_FIELD_ALIASES: Record<string, Record<string, string[]>> = {
  customers: {
    companyName: ['company', 'companyname', 'company_name', 'name', 'organization', 'client'],
    email: ['email', 'email_address', 'billing_email'],
    phone: ['phone', 'phonenumber', 'phone_number', 'mobile', 'tel'],
    whatsappPhone: ['whatsapp', 'whatsapp_phone', 'whatsappphone'],
    website: ['website', 'url', 'domain'],
    currency: ['currency', 'currency_code'],
    taxId: ['tax_id', 'taxid', 'vat', 'tin'],
    status: ['status'],
    notes: ['notes', 'description'],
  },
  leads: {
    name: ['name', 'title', 'deal', 'lead', 'opportunity'],
    company: ['company', 'companyname', 'company_name', 'organization'],
    email: ['email', 'contactemail', 'contact_email'],
    phone: ['phone', 'contactphone', 'contact_phone'],
    value: ['value', 'amount', 'deal_value'],
    currency: ['currency', 'currency_code'],
    notes: ['notes', 'description'],
  },
  catalog: {
    name: ['name', 'item', 'product', 'service', 'title'],
    sku: ['sku', 'code'],
    description: ['description', 'details'],
    unit: ['unit', 'uom'],
    unitPrice: ['price', 'unit_price', 'unitprice', 'rate', 'amount'],
    currency: ['currency', 'currency_code'],
    category: ['category', 'group'],
  },
  expenses: {
    title: ['title', 'name', 'expense', 'description'],
    reference: ['reference', 'vendor', 'merchant', 'receipt'],
    amount: ['amount', 'total', 'cost'],
    currency: ['currency', 'currency_code'],
    expenseDate: ['date', 'expense_date', 'expensedate'],
    paymentMode: ['payment_mode', 'paymentmode', 'method'],
    isBillable: ['billable', 'is_billable', 'isbillable'],
    notes: ['notes', 'memo'],
  },
};

function autoSuggestMapping(entity: string, headers: string[]): Record<string, string> {
  const aliases = IMPORT_FIELD_ALIASES[entity] ?? {};
  const mapping: Record<string, string> = {};
  for (const [targetField, candidates] of Object.entries(aliases)) {
    const matched = headers.find(h => candidates.includes(h.toLowerCase().replace(/[^a-z0-9_]/g, '')));
    if (matched) mapping[targetField] = matched;
  }
  return mapping;
}

function getMappedVal(row: Record<string, string>, mapping: Record<string, string>, targetField: string): string {
  const col = mapping[targetField];
  if (!col) return '';
  return (row[col] ?? '').trim();
}

const EMPTY_ADDR = { street: '', city: '', state: '', postalCode: '', country: '' };

const importRequestSchema = z.object({
  csvText: z.string().min(1, 'CSV content is required').max(5_000_000),
  mapping: z.record(z.string(), z.string()).optional(),
  dryRun: z.boolean().default(false),
});

export function createDataTransferRoutes(authService: AuthService, crmStore: CrmStore, billingStore: BillingStore) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = createRequireAuth(authService);
  router.use('/data/*', requireAuth);

  const EXPORT_PERMISSION_MAP: Record<string, Permission> = {
    customers: 'customers:read',
    leads: 'leads:read',
    catalog: 'invoices:read',
    expenses: 'expenses:read',
    invoices: 'invoices:read',
  };

  const IMPORT_PERMISSION_MAP: Record<string, Permission> = {
    customers: 'customers:write',
    leads: 'leads:write',
    catalog: 'invoices:write',
    expenses: 'expenses:write',
  };

  // ---- CSV Export ----
  router.get('/data/export/:entity', async c => {
    const { user, workspace } = c.get('auth');
    const entity = c.req.param('entity').toLowerCase();
    const requiredExportPerm = EXPORT_PERMISSION_MAP[entity];
    if (!requiredExportPerm) {
      return c.json({ error: `Unsupported export entity "${entity}". Use customers, leads, catalog, expenses, or invoices.` }, 400);
    }
    if (!hasPermission(user.role.permissions, requiredExportPerm)) {
      return c.json({ error: `Missing permission: ${requiredExportPerm}`, code: 'FORBIDDEN' }, 403);
    }
    const today = new Date().toISOString().slice(0, 10);
    let csv = '';

    if (entity === 'customers') {
      const rows = await crmStore.listCustomers(workspace.id);
      const fields = recordAccess()?.rule.fields;
      const columns = (['companyName', 'code', 'email', 'phone', 'whatsappPhone', 'website', 'currency', 'taxId', 'status', 'createdAt'] as const).filter(
        k => !fields || !(k in fields) || fields[k as keyof typeof fields] !== 'hidden',
      );
      csv = toCsv(
        columns,
        rows.map(row => columns.map(k => row[k])),
      );
    } else if (entity === 'leads') {
      const pipeline = await crmStore.getPipelineBootstrap(workspace.id);
      const stageMap = new Map(pipeline.stages.map(s => [s.id, s.name]));
      csv = toCsv(
        ['name', 'company', 'email', 'phone', 'stage', 'status', 'value', 'currency', 'createdAt'],
        pipeline.leads.map(l => [
          l.name,
          l.company,
          l.email,
          l.phone,
          stageMap.get(l.stageId) ?? '',
          l.status,
          fromMinorUnits(l.valueMinor, l.currency).toFixed(2),
          l.currency,
          l.createdAt,
        ]),
      );
    } else if (entity === 'catalog') {
      const items = await billingStore.listCatalogItems(workspace.id);
      csv = toCsv(
        ['name', 'sku', 'description', 'unit', 'unitPrice', 'currency', 'category', 'isActive'],
        items.map(i => [
          i.name,
          i.sku,
          i.description,
          i.unit,
          fromMinorUnits(i.unitPriceMinor, i.currency).toFixed(2),
          i.currency,
          i.category,
          i.isActive ? 'true' : 'false',
        ]),
      );
    } else if (entity === 'expenses') {
      const items = await crmStore.listExpenses(workspace.id);
      csv = toCsv(
        ['title', 'reference', 'amount', 'currency', 'expenseDate', 'paymentMode', 'isBillable', 'notes'],
        items.map(e => [
          e.title,
          e.reference,
          fromMinorUnits(e.amountMinor, e.currency).toFixed(2),
          e.currency,
          e.expenseDate,
          e.paymentMode,
          e.isBillable ? 'true' : 'false',
          e.notes,
        ]),
      );
    } else if (entity === 'invoices') {
      const items = await billingStore.listInvoices(workspace.id);
      csv = toCsv(
        ['invoiceNumber', 'customerName', 'status', 'issueDate', 'dueDate', 'currency', 'subtotal', 'taxTotal', 'total', 'amountPaid', 'balanceDue'],
        items.map(inv => [
          inv.invoiceNumber,
          inv.customerName,
          inv.status,
          inv.issueDate,
          inv.dueDate,
          inv.currency,
          fromMinorUnits(inv.subtotalMinor, inv.currency).toFixed(2),
          fromMinorUnits(inv.taxTotalMinor, inv.currency).toFixed(2),
          fromMinorUnits(inv.totalMinor, inv.currency).toFixed(2),
          fromMinorUnits(inv.amountPaidMinor, inv.currency).toFixed(2),
          fromMinorUnits(inv.balanceDueMinor, inv.currency).toFixed(2),
        ]),
      );
    } else {
      return c.json({ error: `Unsupported export entity "${entity}". Use customers, leads, catalog, expenses, or invoices.` }, 400);
    }

    c.set('auditChange', {
      action: 'export',
      resource: 'data',
      after: { format: 'csv', dataset: entity as 'customers' | 'leads' | 'catalog' | 'expenses' | 'invoices' },
    });
    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="crm-studio-${entity}-${today}.csv"`,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  // ---- CSV Import (Dry-Run Validation + Live Bulk Create) ----
  router.post('/data/import/:entity', async c => {
    const { user, workspace } = c.get('auth');
    const entity = c.req.param('entity').toLowerCase();
    const requiredImportPerm = IMPORT_PERMISSION_MAP[entity];
    if (!requiredImportPerm) {
      return c.json({ error: `Unsupported import entity "${entity}". Use customers, leads, catalog, or expenses.` }, 400);
    }
    if (!hasPermission(user.role.permissions, requiredImportPerm)) {
      return c.json({ error: `Missing permission: ${requiredImportPerm}`, code: 'FORBIDDEN' }, 403);
    }

    const parsedBody = importRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsedBody.success) {
      return c.json({ error: parsedBody.error.issues[0]?.message ?? 'Invalid import payload' }, 400);
    }

    const { headers, rows } = parseCsvText(parsedBody.data.csvText);
    if (headers.length === 0 || rows.length === 0) {
      return c.json({ error: 'CSV file contains no data rows.' }, 400);
    }

    const suggestedMapping = autoSuggestMapping(entity, headers);
    const mapping = parsedBody.data.mapping ? { ...suggestedMapping, ...parsedBody.data.mapping } : suggestedMapping;
    const errors: Array<{ row: number; error: string }> = [];
    const preview: Array<Record<string, unknown>> = [];
    let importedCount = 0;

    let defaultStageId = '';
    if (entity === 'leads') {
      const pipeline = await crmStore.getPipelineBootstrap(workspace.id);
      defaultStageId = pipeline.stages.find(s => s.pipelineId === pipeline.pipeline.id && !s.isWon && !s.isLost)?.id ?? '';
    }

    const matches: { row: number; name: string; fields: string[] }[] = [];
    const candidates: { companyName: string; phone: string; email: string; taxId: string }[] =
      entity === 'customers' && (user.role.key === 'owner' || hasPermission(user.role.permissions, 'customers:read'))
        ? await crmStore.listCustomers(workspace.id)
        : [];
    const limitRows = rows.slice(0, 1000);
    for (let i = 0; i < limitRows.length; i++) {
      const row = limitRows[i]!;
      const rowNum = i + 2;

      try {
        if (entity === 'customers') {
          const companyName = getMappedVal(row, mapping, 'companyName');
          if (!companyName) {
            errors.push({ row: rowNum, error: 'Missing required "companyName" value' });
            continue;
          }
          const payload = {
            type: 'company' as const,
            companyName,
            code: '',
            email: getMappedVal(row, mapping, 'email') || '',
            phone: getMappedVal(row, mapping, 'phone') || '',
            whatsappPhone: getMappedVal(row, mapping, 'whatsappPhone') || getMappedVal(row, mapping, 'phone') || '',
            website: getMappedVal(row, mapping, 'website') || '',
            currency: (getMappedVal(row, mapping, 'currency') || workspace.defaultCurrency || 'NGN').toUpperCase().slice(0, 3),
            taxId: getMappedVal(row, mapping, 'taxId') || '',
            notes: getMappedVal(row, mapping, 'notes') || '',
            status: (getMappedVal(row, mapping, 'status').toLowerCase() === 'inactive' ? 'inactive' : 'active') as 'active' | 'inactive',
            billingAddress: EMPTY_ADDR,
            shippingAddress: EMPTY_ADDR,
            customFields: {},
          };
          const match = candidates.find(c => duplicateFields(c, payload).length);
          if (match) matches.push({ row: rowNum, name: match.companyName, fields: duplicateFields(match, payload) });
          candidates.push(payload);
          if (preview.length < 10) preview.push(payload);
          if (!parsedBody.data.dryRun) {
            await crmStore.createCustomer(workspace.id, user.id, payload);
            importedCount += 1;
          }
        } else if (entity === 'leads') {
          const name = getMappedVal(row, mapping, 'name') || getMappedVal(row, mapping, 'company');
          if (!name) {
            errors.push({ row: rowNum, error: 'Missing required "name" or "company" value' });
            continue;
          }
          const currency = (getMappedVal(row, mapping, 'currency') || workspace.defaultCurrency || 'NGN').toUpperCase().slice(0, 3);
          const rawVal = Number.parseFloat(getMappedVal(row, mapping, 'value').replace(/[^0-9.-]/g, '')) || 0;
          const payload = {
            name,
            company: getMappedVal(row, mapping, 'company') || '',
            email: getMappedVal(row, mapping, 'email') || '',
            phone: getMappedVal(row, mapping, 'phone') || '',
            whatsappPhone: getMappedVal(row, mapping, 'phone') || '',
            stageId: defaultStageId,
            currency,
            valueMinor: toMinorUnits(rawVal, currency),
            notes: getMappedVal(row, mapping, 'notes') || '',
            customFields: {},
          };
          if (preview.length < 10) preview.push(payload);
          if (!parsedBody.data.dryRun) {
            await crmStore.createLead(workspace.id, user.id, payload);
            importedCount += 1;
          }
        } else if (entity === 'catalog') {
          const name = getMappedVal(row, mapping, 'name');
          if (!name) {
            errors.push({ row: rowNum, error: 'Missing required "name" value' });
            continue;
          }
          const currency = (getMappedVal(row, mapping, 'currency') || workspace.defaultCurrency || 'NGN').toUpperCase().slice(0, 3);
          const rawPrice = Number.parseFloat(getMappedVal(row, mapping, 'unitPrice').replace(/[^0-9.-]/g, '')) || 0;
          const payload = {
            name,
            sku: getMappedVal(row, mapping, 'sku') || '',
            description: getMappedVal(row, mapping, 'description') || '',
            unit: getMappedVal(row, mapping, 'unit') || 'unit',
            unitPriceMinor: toMinorUnits(rawPrice, currency),
            currency,
            category: getMappedVal(row, mapping, 'category') || 'Services',
            defaultTaxRateIds: [] as string[],
            isActive: true,
          };
          if (preview.length < 10) preview.push(payload);
          if (!parsedBody.data.dryRun) {
            await billingStore.createCatalogItem(workspace.id, payload);
            importedCount += 1;
          }
        } else if (entity === 'expenses') {
          const title = getMappedVal(row, mapping, 'title');
          if (!title) {
            errors.push({ row: rowNum, error: 'Missing required "title" value' });
            continue;
          }
          const currency = (getMappedVal(row, mapping, 'currency') || workspace.defaultCurrency || 'NGN').toUpperCase().slice(0, 3);
          const rawAmt = Number.parseFloat(getMappedVal(row, mapping, 'amount').replace(/[^0-9.-]/g, '')) || 0;
          if (rawAmt <= 0) {
            errors.push({ row: rowNum, error: 'Expense "amount" must be greater than 0' });
            continue;
          }
          const rawDate = getMappedVal(row, mapping, 'expenseDate');
          const expenseDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : new Date().toISOString().slice(0, 10);
          const isBillable = ['true', 'yes', '1'].includes(getMappedVal(row, mapping, 'isBillable').toLowerCase());
          const payload = {
            title,
            reference: getMappedVal(row, mapping, 'reference') || '',
            paymentMode: getMappedVal(row, mapping, 'paymentMode') || 'bank_transfer',
            amountMinor: toMinorUnits(rawAmt, currency),
            currency,
            expenseDate,
            isBillable,
            notes: getMappedVal(row, mapping, 'notes') || '',
          };
          if (preview.length < 10) preview.push(payload);
          if (!parsedBody.data.dryRun) {
            await crmStore.createExpense(workspace.id, user.id, payload);
            importedCount += 1;
          }
        }
      } catch (err) {
        errors.push({ row: rowNum, error: err instanceof Error ? err.message : 'Invalid row data' });
      }
    }

    return c.json({
      dryRun: parsedBody.data.dryRun,
      entity,
      detectedHeaders: headers,
      suggestedMapping,
      appliedMapping: mapping,
      totalRows: limitRows.length,
      totalCsvRows: rows.length,
      truncated: rows.length > limitRows.length,
      validRows: limitRows.length - errors.length,
      importedCount,
      skippedCount: errors.length,
      matches,
      errors: errors.slice(0, 50),
      preview,
    });
  });

  return router;
}
