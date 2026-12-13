import { describe, expect, it } from 'vitest';
import { portalAccessPreview, normalizePortalPermissions, normalizeProjectPortalVisibility, proposalBlockSchema, resolveMergeFields } from './engagement.js';

describe('Phase 5 shared engagement helpers', () => {
  it('resolves customer, workspace, document, and contract merge fields cleanly', () => {
    const template =
      'Agreement {{document.number}} between {{workspace.name}} and {{customer.company_name}} (Attn: {{contact.name}}) from {{contract.start_date}} to {{contract.end_date}} for {{contract.value}}.';
    const resolved = resolveMergeFields(template, {
      workspace: { name: 'Kora Studio' },
      customer: { companyName: 'Paybridge Africa Ltd' },
      contact: { name: 'Adaeze Okafor' },
      document: { number: 'CTR-2026-0001' },
      contract: { startDate: '2027-01-01', endDate: '2027-12-31', value: '₦5,000,000.00' },
    });

    expect(resolved).toBe(
      'Agreement CTR-2026-0001 between Kora Studio and Paybridge Africa Ltd (Attn: Adaeze Okafor) from 2027-01-01 to 2027-12-31 for ₦5,000,000.00.',
    );
  });

  it('normalizes portal contact permissions and project portal visibility defaults', () => {
    const perms = normalizePortalPermissions({ contracts: false, tickets: false });
    expect(perms.projects).toBe(true);
    expect(perms.invoices).toBe(true);
    expect(perms.contracts).toBe(false);
    expect(perms.tickets).toBe(false);

    const vis = normalizeProjectPortalVisibility({ showTasks: false, allowClientComments: false });
    expect(vis.visibleInPortal).toBe(true);
    expect(vis.showMilestones).toBe(true);
    expect(vis.showTasks).toBe(false);
    expect(vis.allowClientComments).toBe(false);
  });

  it('validates discriminated proposal blocks', () => {
    const parsed = proposalBlockSchema.safeParse({
      id: 'b1',
      type: 'pricing_table',
      heading: 'Options',
      items: [{ id: 'i1', name: 'Design Sprint', quantity: 2, unitPriceMinor: 250_000, isOptional: true, isSelected: true }],
    });
    expect(parsed.success).toBe(true);
  });
});

it('previews saved legacy grants without modifying them and starts secondary invitations with no access', () => {
  const portalPermissions = { tickets: false };
  const legacy = portalAccessPreview({ isPrimary: true, portalEnabled: true, portalPermissions });
  expect(legacy.legacy).toBe(true);
  expect(legacy.suggested).toMatchObject({ invoices: true, documents: true, approvals: true, tickets: false });
  expect(portalPermissions).toEqual({ tickets: false });
  expect(Object.values(portalAccessPreview({ isPrimary: false, portalEnabled: false }).suggested).some(Boolean)).toBe(false);
});
