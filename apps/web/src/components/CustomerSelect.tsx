import React, { useMemo } from 'react';
import type { CustomerDto } from '@crm-studio/shared';
import { useCustomers } from '../features/crm/useCrm';
import { SearchableSelect, type SearchableSelectOption } from './SearchableSelect';

export interface CustomerSelectProps {
  value: string;
  onChange: (customerId: string) => void;
  /** Optionally pass preloaded customers; otherwise uses the shared useCustomers() React Query cache. */
  customers?: Array<
    Pick<CustomerDto, 'id' | 'companyName'> & Partial<Pick<CustomerDto, 'code' | 'email' | 'phone' | 'status' | 'currency' | 'contactEmails' | 'contactNames'>>
  >;
  placeholder?: string;
  allowClear?: boolean;
  clearLabel?: string;
  disabled?: boolean;
  style?: React.CSSProperties;
}

export function CustomerSelect({
  value,
  onChange,
  customers: propCustomers,
  placeholder = 'Search & select customer…',
  allowClear = false,
  clearLabel = '— No customer —',
  disabled = false,
  style,
}: CustomerSelectProps) {
  const query = useCustomers({ enabled: !propCustomers });
  const list = propCustomers ?? query.data?.customers ?? [];

  const options = useMemo<SearchableSelectOption[]>(
    () =>
      list.map(c => ({
        value: c.id,
        label: c.companyName,
        subtitle: [c.code, c.email || c.contactEmails?.[0] || c.phone].filter(Boolean).join(' · ') || undefined,
        badge: c.currency || (c.status && c.status !== 'active' ? c.status : undefined),
        keywords: `${c.code ?? ''} ${c.email ?? ''} ${(c.contactEmails ?? []).join(' ')} ${(c.contactNames ?? []).join(' ')} ${c.phone ?? ''} ${c.status ?? ''} ${c.currency ?? ''}`,
      })),
    [list],
  );

  return (
    <SearchableSelect
      options={options}
      value={value}
      onChange={onChange}
      placeholder={placeholder}
      searchPlaceholder="Search customer by name, code, email, or contact email…"
      emptyText="No matching customers"
      allowClear={allowClear}
      clearLabel={clearLabel}
      disabled={disabled}
      sortable
      defaultSort="asc"
      style={style}
      aria-label="Customer"
    />
  );
}
