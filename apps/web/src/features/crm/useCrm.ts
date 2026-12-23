import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ContactDto,
  CustomerDto,
  CustomerGroupDto,
  CustomerVaultItemDto,
  CustomFieldDefinitionDto,
  CustomFieldEntity,
  ExpenseCategoryDto,
  ExpenseDto,
  LeadDto,
  LeadSourceDto,
  LeadStageDto,
  ProjectFinancialSummaryDto,
  TimeEntryDto,
  WebToLeadFormDto,
} from '@crm-studio/shared';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { BOOTSTRAP_KEY } from '../pm/useWorkspace.js';

export interface Customer360Response {
  customer: CustomerDto;
  contacts: ContactDto[];
  vaultItems: CustomerVaultItemDto[];
  projects: Array<{ id: string; key: string; name: string; status: string; billingType: string; dueDate: string | null }>;
  expenses: ExpenseDto[];
  activity: Array<{ id: string; verb: string; entityType: string; metadataJson: Record<string, unknown>; createdAt: string }>;
}

export interface PipelineResponse {
  pipelines: import('@crm-studio/shared').SalesPipeline[];
  pipeline: { id: string; name: string };
  stages: LeadStageDto[];
  sources: LeadSourceDto[];
  leads: LeadDto[];
  forms: WebToLeadFormDto[];
}

export function useCustomers(opts?: {
  search?: string;
  groupId?: string;
  status?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
  enabled?: boolean;
}) {
  const qs = new URLSearchParams();
  if (opts?.search) qs.set('search', opts.search);
  if (opts?.groupId) qs.set('groupId', opts.groupId);
  if (opts?.status) qs.set('status', opts.status);
  if (opts?.sortBy) qs.set('sortBy', opts.sortBy);
  if (opts?.sortDir) qs.set('sortDir', opts.sortDir);
  if (opts?.page) qs.set('page', String(opts.page));
  if (opts?.pageSize) qs.set('pageSize', String(opts.pageSize));
  const query = qs.toString();
  return useQuery<{
    customers: CustomerDto[];
    meta?: { total: number; page: number; pageSize: number; totalPages: number; hasMore: boolean };
  }>({
    queryKey: [
      'crm-customers',
      {
        search: opts?.search,
        groupId: opts?.groupId,
        status: opts?.status,
        sortBy: opts?.sortBy,
        sortDir: opts?.sortDir,
        page: opts?.page,
        pageSize: opts?.pageSize,
      },
    ],
    queryFn: () => apiFetch(`/api/v1/customers${query ? `?${query}` : ''}`),
    enabled: opts?.enabled ?? true,
  });
}

export function useCustomerGroups() {
  return useQuery<{ groups: CustomerGroupDto[] }>({
    queryKey: ['crm-customer-groups'],
    queryFn: () => apiFetch('/api/v1/customer-groups'),
  });
}

export function useCustomer360(customerId: string | null) {
  return useQuery<Customer360Response>({
    queryKey: ['crm-customer-360', customerId],
    queryFn: () => apiFetch(`/api/v1/customers/${customerId}`),
    enabled: Boolean(customerId),
  });
}

export function useCustomFields(entity?: CustomFieldEntity, enabled = true) {
  return useQuery<{ fields: CustomFieldDefinitionDto[] }>({
    enabled,
    queryKey: ['crm-custom-fields', entity ?? 'all'],
    queryFn: () => apiFetch(`/api/v1/custom-fields${entity ? `?entity=${entity}` : ''}`),
  });
}

export function useLeadsPipeline(enabled = true) {
  return useQuery<PipelineResponse>({
    enabled,
    queryKey: ['crm-leads-pipeline'],
    queryFn: () => apiFetch('/api/v1/leads/pipeline'),
  });
}

export function useTimeEntries(projectId?: string) {
  return useQuery<{ entries: TimeEntryDto[] }>({
    queryKey: ['crm-time-entries', projectId ?? 'all'],
    queryFn: () => apiFetch(`/api/v1/time-entries${projectId ? `?projectId=${projectId}` : ''}`),
  });
}

export function useExpenseCategories() {
  return useQuery<{ categories: ExpenseCategoryDto[] }>({
    queryKey: ['crm-expense-categories'],
    queryFn: () => apiFetch('/api/v1/expense-categories'),
  });
}

export function useExpenses(filters?: { projectId?: string; customerId?: string }) {
  const qs = new URLSearchParams();
  if (filters?.projectId) qs.set('projectId', filters.projectId);
  if (filters?.customerId) qs.set('customerId', filters.customerId);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return useQuery<{ expenses: ExpenseDto[] }>({
    queryKey: ['crm-expenses', filters?.projectId ?? '', filters?.customerId ?? ''],
    queryFn: () => apiFetch(`/api/v1/expenses${suffix}`),
  });
}

export function useProjectFinancials(projectId: string | null) {
  return useQuery<{ summary: ProjectFinancialSummaryDto }>({
    queryKey: ['crm-project-financials', projectId],
    queryFn: () => apiFetch(`/api/v1/projects/${projectId}/financials`),
    enabled: Boolean(projectId),
  });
}

export function useCrmMutations() {
  const qc = useQueryClient();
  const { toast } = useToast();

  const createCustomer = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiFetch<{ customer: CustomerDto }>('/api/v1/customers', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: ({ customer }) => {
      void qc.invalidateQueries({ queryKey: ['crm-customers'] });
      toast(`Customer "${customer.companyName}" created`);
    },
    onError: (e: Error) => toast(e.message),
  });

  const updateCustomer = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
      apiFetch<{ customer: CustomerDto }>(`/api/v1/customers/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: ({ customer }) => {
      void qc.invalidateQueries({ queryKey: ['crm-customers'] });
      void qc.invalidateQueries({ queryKey: ['crm-customer-360', customer.id] });
      toast(`Customer "${customer.companyName}" updated`);
    },
    onError: (e: Error) => toast(e.message),
  });

  const deleteCustomer = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/customers/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['crm-customers'] });
      toast('Customer deleted');
    },
    onError: (e: Error) => toast(e.message),
  });

  const createContact = useMutation({
    mutationFn: ({ customerId, body }: { customerId: string; body: Record<string, unknown> }) =>
      apiFetch<{ contact: ContactDto }>(`/api/v1/customers/${customerId}/contacts`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: (_, vars) => {
      void qc.invalidateQueries({ queryKey: ['crm-customer-360', vars.customerId] });
      void qc.invalidateQueries({ queryKey: ['crm-customers'] });
      toast('Contact added');
    },
    onError: (e: Error) => toast(e.message),
  });

  const updateContact = useMutation({
    mutationFn: ({ id, body }: { id: string; customerId: string; body: Record<string, unknown> }) =>
      apiFetch<{ contact: ContactDto }>(`/api/v1/contacts/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: (_, vars) => {
      void qc.invalidateQueries({ queryKey: ['crm-customer-360', vars.customerId] });
      void qc.invalidateQueries({ queryKey: ['crm-customers'] });
      toast('Contact updated');
    },
    onError: (e: Error) => toast(e.message),
  });

  const deleteContact = useMutation({
    mutationFn: ({ id }: { id: string; customerId: string }) => apiFetch(`/api/v1/contacts/${id}`, { method: 'DELETE' }),
    onSuccess: (_, vars) => {
      void qc.invalidateQueries({ queryKey: ['crm-customer-360', vars.customerId] });
      void qc.invalidateQueries({ queryKey: ['crm-customers'] });
      toast('Contact removed');
    },
    onError: (e: Error) => toast(e.message),
  });

  const createVaultItem = useMutation({
    mutationFn: ({ customerId, body }: { customerId: string; body: Record<string, unknown> }) =>
      apiFetch(`/api/v1/customers/${customerId}/vault`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: (_, vars) => {
      void qc.invalidateQueries({ queryKey: ['crm-customer-360', vars.customerId] });
      toast('Credential encrypted & stored in vault');
    },
    onError: (e: Error) => toast(e.message),
  });

  const deleteVaultItem = useMutation({
    mutationFn: ({ id }: { id: string; customerId: string }) => apiFetch(`/api/v1/vault/${id}`, { method: 'DELETE' }),
    onSuccess: (_, vars) => {
      void qc.invalidateQueries({ queryKey: ['crm-customer-360', vars.customerId] });
      toast('Vault entry deleted');
    },
  });

  const createCustomField = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiFetch('/api/v1/custom-fields', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['crm-custom-fields'] });
      toast('Custom field added');
    },
    onError: (e: Error) => toast(e.message),
  });

  const createLead = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiFetch<{ lead: LeadDto }>('/api/v1/leads', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: ({ lead }) => {
      void qc.invalidateQueries({ queryKey: ['sales'] });
      void qc.invalidateQueries({ queryKey: ['crm-leads-pipeline'] });
      toast(`Lead "${lead.name}" added`);
    },
    onError: (e: Error) => toast(e.message),
  });

  const updateLead = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Record<string, unknown> }) =>
      apiFetch<{ lead: LeadDto }>(`/api/v1/leads/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['sales'] });
      void qc.invalidateQueries({ queryKey: ['crm-leads-pipeline'] });
    },
    onError: (e: Error) => toast(e.message),
  });

  const convertLead = useMutation({
    mutationFn: ({ id, createProject, projectName }: { id: string; createProject: boolean; projectName?: string }) =>
      apiFetch<{ customer: CustomerDto; projectId: string | null }>(`/api/v1/leads/${id}/convert`, {
        method: 'POST',
        body: JSON.stringify({ createProject, projectName }),
      }),
    onSuccess: ({ customer, projectId }) => {
      void qc.invalidateQueries({ queryKey: ['sales'] });
      void qc.invalidateQueries({ queryKey: ['crm-leads-pipeline'] });
      void qc.invalidateQueries({ queryKey: ['crm-customers'] });
      void qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      toast(projectId ? `Converted to "${customer.companyName}" + new Project!` : `Converted to customer "${customer.companyName}"`);
    },
    onError: (e: Error) => toast(e.message),
  });

  const createWebForm = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiFetch('/api/v1/web-to-lead-forms', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['sales'] });
      void qc.invalidateQueries({ queryKey: ['crm-leads-pipeline'] });
      toast('Web-to-Lead form created');
    },
    onError: (e: Error) => toast(e.message),
  });

  const startTimer = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiFetch('/api/v1/time-entries/start', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['crm-time-entries'] });
      void qc.invalidateQueries({ queryKey: ['crm-project-financials'] });
      toast('Timer started');
    },
    onError: (e: Error) => toast(e.message),
  });

  const stopTimer = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/time-entries/${id}/stop`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['crm-time-entries'] });
      void qc.invalidateQueries({ queryKey: ['crm-project-financials'] });
      toast('Timer stopped & logged');
    },
    onError: (e: Error) => toast(e.message),
  });

  const logManualTime = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiFetch('/api/v1/time-entries', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['crm-time-entries'] });
      void qc.invalidateQueries({ queryKey: ['crm-project-financials'] });
      toast('Time entry logged');
    },
    onError: (e: Error) => toast(e.message),
  });

  const deleteTimeEntry = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/time-entries/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['crm-time-entries'] });
      void qc.invalidateQueries({ queryKey: ['crm-project-financials'] });
    },
  });

  const createExpense = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiFetch('/api/v1/expenses', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['crm-expenses'] });
      void qc.invalidateQueries({ queryKey: ['crm-project-financials'] });
      toast('Expense recorded');
    },
    onError: (e: Error) => toast(e.message),
  });

  const deleteExpense = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/expenses/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['crm-expenses'] });
      void qc.invalidateQueries({ queryKey: ['crm-project-financials'] });
    },
  });

  return {
    createCustomer,
    updateCustomer,
    deleteCustomer,
    createContact,
    updateContact,
    deleteContact,
    createVaultItem,
    deleteVaultItem,
    createCustomField,
    createLead,
    updateLead,
    convertLead,
    createWebForm,
    startTimer,
    stopTimer,
    logManualTime,
    deleteTimeEntry,
    createExpense,
    deleteExpense,
  };
}
