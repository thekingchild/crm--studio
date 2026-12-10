import type { CustomerDto } from '@crm-studio/shared';
import type { CrmStore } from '../services/crm-store.js';

export interface CustomerEmailInfo {
  email: string;
  contactEmails: string[];
  contactNames: string[];
}

export function customerMatchesEmail(cust: Pick<CustomerDto, 'email' | 'contactEmails'> | CustomerEmailInfo | undefined | null, emailQuery: string): boolean {
  if (!cust) return false;
  const needle = emailQuery.trim().toLowerCase();
  if (!needle) return true;
  if ((cust.email || '').trim().toLowerCase().includes(needle)) return true;
  return (cust.contactEmails ?? []).some(e => e.trim().toLowerCase().includes(needle));
}

export async function buildCustomerEmailMap(crmStore: CrmStore | undefined, workspaceId: string): Promise<Map<string, CustomerEmailInfo>> {
  const map = new Map<string, CustomerEmailInfo>();
  if (!crmStore) return map;
  const customers = await crmStore.listCustomers(workspaceId).catch(() => []);
  for (const c of customers) {
    map.set(c.id, {
      email: c.email || '',
      contactEmails: c.contactEmails ?? [],
      contactNames: c.contactNames ?? [],
    });
  }
  return map;
}

export function customerSearchTokens(custMap: Map<string, CustomerEmailInfo>, customerId: string | null | undefined): string[] {
  if (!customerId) return [];
  const info = custMap.get(customerId);
  if (!info) return [];
  return [info.email, ...info.contactEmails, ...info.contactNames].filter(Boolean);
}

export async function resolveMatchingCustomerIdsByEmail(crmStore: CrmStore | undefined, workspaceId: string, emailQuery: string): Promise<Set<string>> {
  const matched = new Set<string>();
  if (!crmStore) return matched;
  const needle = emailQuery.trim().toLowerCase();
  if (!needle) return matched;
  const list = await crmStore.findCustomersByEmail(workspaceId, needle).catch(() => []);
  for (const c of list) matched.add(c.id);
  return matched;
}
