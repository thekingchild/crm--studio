import { useLocale } from '../../components/Localization.js';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  BillingBrandingDto,
  BillingReminderDto,
  BulkActionResultDto,
  BulkEstimateActionInput,
  BulkInvoiceActionInput,
  CatalogItemDto,
  CreditAllocationDto,
  CreditNoteDto,
  CustomerStatementDto,
  DocumentCommentDto,
  DocumentNumberingConfigDto,
  DocumentType,
  EstimateDto,
  InvoiceDto,
  NotificationDeliveryLogDto,
  PaymentDto,
  RecurringInvoiceDto,
  SendDocumentOptionsDto,
  TaxRateDto,
  UnbilledItemsPayload,
  WorkspaceCurrencyDto,
} from '@crm-studio/shared';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { queryKeys } from '../../lib/queryKeys.js';

export function useBillingNumbering() {
  return useQuery<{ configs: DocumentNumberingConfigDto[]; branding: BillingBrandingDto }>({
    queryKey: ['billing', 'numbering'],
    queryFn: () => apiFetch('/api/v1/billing/numbering'),
  });
}

export function useTaxRates() {
  return useQuery<{ taxes: TaxRateDto[] }>({
    queryKey: ['billing', 'taxes'],
    queryFn: () => apiFetch('/api/v1/billing/taxes'),
  });
}

export function useCurrencies() {
  return useQuery<{ currencies: WorkspaceCurrencyDto[] }>({
    queryKey: ['billing', 'currencies'],
    queryFn: () => apiFetch('/api/v1/billing/currencies'),
  });
}

export function useCatalogItems() {
  return useQuery<{ items: CatalogItemDto[] }>({
    queryKey: ['billing', 'catalog'],
    queryFn: () => apiFetch('/api/v1/billing/catalog'),
  });
}

export function useInvoices(filters?: {
  from?: string;
  to?: string;
  currency?: string;
  customerId?: string;
  projectId?: string;
  status?: string;
  search?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}) {
  const qs = new URLSearchParams();
  for (const key of ['from', 'to', 'currency'] as const) if (filters?.[key]) qs.set(key, filters[key]);
  if (filters?.customerId) qs.set('customerId', filters.customerId);
  if (filters?.projectId) qs.set('projectId', filters.projectId);
  if (filters?.status) qs.set('status', filters.status);
  if (filters?.search) qs.set('search', filters.search);
  if (filters?.sortBy) qs.set('sortBy', filters.sortBy);
  if (filters?.sortDir) qs.set('sortDir', filters.sortDir);
  if (filters?.page) qs.set('page', String(filters.page));
  if (filters?.pageSize) qs.set('pageSize', String(filters.pageSize));
  const query = qs.toString();
  return useQuery<{
    invoices: InvoiceDto[];
    summary: Record<string, { outstanding: number; paid: number; overdue: number; drafts: number; overdueCount: number; draftCount: number }>;
    meta?: { total: number; page: number; pageSize: number; totalPages: number; hasMore: boolean };
  }>({
    queryKey: ['billing', 'invoices', filters ?? {}],
    queryFn: () => apiFetch(`/api/v1/invoices${query ? `?${query}` : ''}`),
  });
}

export function useInvoiceDetail(invoiceId: string | null) {
  return useQuery<{
    invoice: InvoiceDto;
    allocations: CreditAllocationDto[];
    comments: DocumentCommentDto[];
    reminders: BillingReminderDto[];
    payments: PaymentDto[];
    customerAvailableCreditMinor?: number;
    availableCreditNotes?: Array<{ id: string; creditNoteNumber: string; remainingMinor: number; currency: string }>;
  }>({
    queryKey: ['billing', 'invoice', invoiceId],
    queryFn: () => apiFetch(`/api/v1/invoices/${encodeURIComponent(invoiceId!)}`),
    staleTime: 0,
    enabled: Boolean(invoiceId),
  });
}

export function useRecurringInvoices() {
  return useQuery<{ schedules: RecurringInvoiceDto[] }>({
    queryKey: ['billing', 'recurring'],
    queryFn: () => apiFetch('/api/v1/billing/recurring'),
  });
}

export function useRecurringHistory(scheduleId: string | null) {
  return useQuery<{
    schedule: RecurringInvoiceDto;
    invoices: InvoiceDto[];
    totalBilledMinor: number;
    totalCollectedMinor: number;
  }>({
    queryKey: ['billing', 'recurring', scheduleId, 'invoices'],
    queryFn: () => apiFetch(`/api/v1/billing/recurring/${scheduleId}/invoices`),
    enabled: Boolean(scheduleId),
  });
}

export function useUnbilledItems(customerId: string | null, projectId?: string | null) {
  const qs = new URLSearchParams();
  if (customerId) qs.set('customerId', customerId);
  if (projectId) qs.set('projectId', projectId);
  return useQuery<UnbilledItemsPayload>({
    queryKey: ['billing', 'unbilled', customerId, projectId ?? ''],
    queryFn: () => apiFetch(`/api/v1/billing/unbilled?${qs.toString()}`),
    enabled: Boolean(customerId),
  });
}

export function useCustomerStatement(customerId: string | null, opts?: { fromDate?: string; toDate?: string; currency?: string }) {
  const qs = new URLSearchParams();
  if (opts?.fromDate) qs.set('from', opts.fromDate);
  if (opts?.toDate) qs.set('to', opts.toDate);
  if (opts?.currency) qs.set('currency', opts.currency);
  const query = qs.toString();
  return useQuery<{ statement: CustomerStatementDto }>({
    queryKey: ['billing', 'statement', customerId, opts?.fromDate ?? '', opts?.toDate ?? '', opts?.currency ?? ''],
    queryFn: () => apiFetch(`/api/v1/customers/${customerId}/statement${query ? `?${query}` : ''}`),
    enabled: Boolean(customerId),
  });
}

export function useEstimates(filters?: {
  customerId?: string;
  status?: string;
  search?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}) {
  const qs = new URLSearchParams();
  if (filters?.customerId) qs.set('customerId', filters.customerId);
  if (filters?.status) qs.set('status', filters.status);
  if (filters?.search) qs.set('search', filters.search);
  if (filters?.sortBy) qs.set('sortBy', filters.sortBy);
  if (filters?.sortDir) qs.set('sortDir', filters.sortDir);
  if (filters?.page) qs.set('page', String(filters.page));
  if (filters?.pageSize) qs.set('pageSize', String(filters.pageSize));
  const query = qs.toString();
  return useQuery<{
    estimates: EstimateDto[];
    meta?: { total: number; page: number; pageSize: number; totalPages: number; hasMore: boolean };
  }>({
    queryKey: ['billing', 'estimates', filters ?? {}],
    queryFn: () => apiFetch(`/api/v1/estimates${query ? `?${query}` : ''}`),
  });
}

export function useEstimateDetail(estimateId: string | null) {
  return useQuery<{ estimate: EstimateDto; comments: DocumentCommentDto[] }>({
    queryKey: ['billing', 'estimate', estimateId],
    queryFn: () => apiFetch(`/api/v1/estimates/${encodeURIComponent(estimateId!)}`),
    staleTime: 0,
    enabled: Boolean(estimateId),
  });
}

export function useCreditNotes(filters?: {
  from?: string;
  to?: string;
  currency?: string;
  customerId?: string;
  status?: string;
  search?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}) {
  const qs = new URLSearchParams();
  for (const key of ['from', 'to', 'currency'] as const) if (filters?.[key]) qs.set(key, filters[key]);
  if (filters?.customerId) qs.set('customerId', filters.customerId);
  if (filters?.status) qs.set('status', filters.status);
  if (filters?.search) qs.set('search', filters.search);
  if (filters?.sortBy) qs.set('sortBy', filters.sortBy);
  if (filters?.sortDir) qs.set('sortDir', filters.sortDir);
  if (filters?.page) qs.set('page', String(filters.page));
  if (filters?.pageSize) qs.set('pageSize', String(filters.pageSize));
  const query = qs.toString();
  return useQuery<{
    creditNotes: CreditNoteDto[];
    summary: Record<string, { issued: number; available: number; applied: number; refunded: number }>;
    meta?: { total: number; page: number; pageSize: number; totalPages: number; hasMore: boolean };
  }>({
    queryKey: ['billing', 'credit-notes', filters ?? {}],
    queryFn: () => apiFetch(`/api/v1/credit-notes${query ? `?${query}` : ''}`),
  });
}

export function useBillingMutations() {
  const { t } = useLocale();
  const qc = useQueryClient();
  const { toast } = useToast();
  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: queryKeys.billing.all });
    void qc.invalidateQueries({ queryKey: queryKeys.crm.customers });
    void qc.invalidateQueries({ queryKey: queryKeys.crm.customer360() });
    void qc.invalidateQueries({ queryKey: queryKeys.crm.projectFinancials });
    void qc.invalidateQueries({ queryKey: queryKeys.reports.all });
  };
  const onError = (err: unknown) => toast(err instanceof Error ? err.message : 'Action failed');

  return {
    updateNumbering: useMutation({
      mutationFn: ({ documentType, body }: { documentType: DocumentType; body: Record<string, unknown> }) =>
        apiFetch(`/api/v1/billing/numbering/${documentType}`, { method: 'PATCH', body: JSON.stringify(body) }),
      onSuccess: () => {
        invalidateAll();
        toast('Numbering format saved');
      },
      onError,
    }),
    updateBranding: useMutation({
      mutationFn: (body: Partial<BillingBrandingDto>) =>
        apiFetch<{ branding: BillingBrandingDto }>('/api/v1/billing/branding', { method: 'PATCH', body: JSON.stringify(body) }),
      onSuccess: () => {
        invalidateAll();
        void qc.invalidateQueries({ queryKey: ['site-branding'] });
        toast('PDF & branding settings saved');
      },
      onError,
    }),
    createTaxRate: useMutation({
      mutationFn: (body: Record<string, unknown>) => apiFetch('/api/v1/billing/taxes', { method: 'POST', body: JSON.stringify(body) }),
      onSuccess: () => {
        invalidateAll();
        toast('Tax rate added');
      },
      onError,
    }),
    deleteTaxRate: useMutation({
      mutationFn: (id: string) => apiFetch(`/api/v1/billing/taxes/${id}`, { method: 'DELETE' }),
      onSuccess: () => {
        invalidateAll();
        toast('Tax rate removed');
      },
      onError,
    }),
    upsertCurrency: useMutation({
      mutationFn: (body: Record<string, unknown>) => apiFetch('/api/v1/billing/currencies', { method: 'PUT', body: JSON.stringify(body) }),
      onSuccess: () => {
        invalidateAll();
        toast('Currency saved');
      },
      onError,
    }),
    deleteCurrency: useMutation({
      mutationFn: (code: string) => apiFetch(`/api/v1/billing/currencies/${code}`, { method: 'DELETE' }),
      onSuccess: () => {
        invalidateAll();
        toast('Currency removed');
      },
      onError,
    }),
    createCatalogItem: useMutation({
      mutationFn: (body: Record<string, unknown>) => apiFetch('/api/v1/billing/catalog', { method: 'POST', body: JSON.stringify(body) }),
      onSuccess: () => {
        invalidateAll();
        toast('Catalog item added');
      },
      onError,
    }),
    deleteCatalogItem: useMutation({
      mutationFn: (id: string) => apiFetch(`/api/v1/billing/catalog/${id}`, { method: 'DELETE' }),
      onSuccess: () => {
        invalidateAll();
        toast('Catalog item removed');
      },
      onError,
    }),
    createInvoice: useMutation({
      mutationFn: (body: Record<string, unknown>) => apiFetch<{ invoice: InvoiceDto }>('/api/v1/invoices', { method: 'POST', body: JSON.stringify(body) }),
      onSuccess: res => {
        invalidateAll();
        toast(`Invoice ${res.invoice.invoiceNumber} created`);
      },
      onError,
    }),
    updateInvoice: useMutation({
      mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
        apiFetch<{ invoice: InvoiceDto }>(`/api/v1/invoices/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
      onSuccess: () => {
        invalidateAll();
        toast('Invoice updated');
      },
      onError,
    }),
    sendInvoice: useMutation({
      mutationFn: (arg: string | { id: string; options?: SendDocumentOptionsDto }) => {
        const id = typeof arg === 'string' ? arg : arg.id;
        const options = typeof arg === 'string' ? undefined : arg.options;
        return apiFetch<{ invoice: InvoiceDto; deliveries: NotificationDeliveryLogDto[] }>(`/api/v1/invoices/${id}/send`, {
          method: 'POST',
          ...(options ? { body: JSON.stringify(options) } : {}),
        });
      },
      onSuccess: res => {
        invalidateAll();
        const failed = res.deliveries.find(delivery => !['queued', 'sent', 'delivered', 'read'].includes(delivery.status));
        if (failed) toast(failed.errorMessage || `Invoice ${failed.channel} delivery ${failed.status}`);
        else if (res.deliveries.length === 0) toast('Invoice updated. No notification was sent.');
        else toast(`Invoice ${res.invoice.invoiceNumber} ${res.deliveries.some(delivery => delivery.status === 'queued') ? 'queued' : 'sent'}`);
      },
      onError,
    }),
    deleteVoidInvoice: useMutation({
      mutationFn: (id: string) => apiFetch('/api/v1/invoices/' + id, { method: 'DELETE' }),
      onSuccess: () => {
        invalidateAll();
        toast('Voided invoice removed');
      },
      onError,
    }),
    unvoidInvoice: useMutation({
      mutationFn: (id: string) => apiFetch('/api/v1/invoices/' + id + '/unvoid', { method: 'POST' }),
      onSuccess: () => {
        invalidateAll();
        toast('Invoice restored');
      },
      onError,
    }),
    deleteEstimate: useMutation({
      mutationFn: (id: string) => apiFetch('/api/v1/estimates/' + id, { method: 'DELETE' }),
      onSuccess: () => {
        invalidateAll();
        toast('Estimate deleted');
      },
      onError,
    }),
    voidInvoice: useMutation({
      mutationFn: (id: string) => apiFetch<{ invoice: InvoiceDto }>(`/api/v1/invoices/${id}/void`, { method: 'POST' }),
      onSuccess: res => {
        invalidateAll();
        toast(`Invoice ${res.invoice.invoiceNumber} voided`);
      },
      onError,
    }),
    duplicateInvoice: useMutation({
      mutationFn: (id: string) => apiFetch<{ invoice: InvoiceDto }>(`/api/v1/invoices/${id}/duplicate`, { method: 'POST' }),
      onSuccess: res => {
        invalidateAll();
        toast(`Duplicated as ${res.invoice.invoiceNumber}`);
      },
      onError,
    }),
    bulkInvoiceAction: useMutation({
      mutationFn: (body: BulkInvoiceActionInput) => apiFetch<BulkActionResultDto>('/api/v1/invoices/bulk', { method: 'POST', body: JSON.stringify(body) }),
      onSuccess: res => {
        invalidateAll();
        const failMsg = res.failed.length > 0 ? ` (${res.failed.length} failed)` : '';
        toast(`Bulk ${res.action}: ${res.succeededIds.length} succeeded${failMsg}`);
      },
      onError,
    }),
    checkOverdue: useMutation({
      mutationFn: () => apiFetch<{ flagged: InvoiceDto[]; reminders: BillingReminderDto[] }>('/api/v1/billing/invoices/check-overdue', { method: 'POST' }),
      onSuccess: res => {
        invalidateAll();
        toast(`Overdue check complete: ${res.flagged.length} flagged, ${res.reminders.length} reminder(s) queued`);
      },
      onError,
    }),
    createRecurring: useMutation({
      mutationFn: (body: Record<string, unknown>) => apiFetch('/api/v1/billing/recurring', { method: 'POST', body: JSON.stringify(body) }),
      onSuccess: () => {
        invalidateAll();
        toast('Recurring schedule created');
      },
      onError,
    }),
    updateRecurring: useMutation({
      mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
        apiFetch(`/api/v1/billing/recurring/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
      onSuccess: () => {
        invalidateAll();
        toast('Recurring schedule updated');
      },
      onError,
    }),
    deleteRecurring: useMutation({
      mutationFn: (id: string) => apiFetch(`/api/v1/billing/recurring/${id}`, { method: 'DELETE' }),
      onSuccess: () => {
        invalidateAll();
        toast('Recurring schedule removed');
      },
      onError,
    }),
    runDueRecurring: useMutation({
      mutationFn: () => apiFetch<{ generated: InvoiceDto[]; notificationErrors: number }>('/api/v1/billing/recurring/run-due', { method: 'POST' }),
      onSuccess: res => {
        invalidateAll();
        const count = res.generated.length;
        toast(
          `Generated ${count} recurring ${count === 1 ? 'invoice' : 'invoices'}${res.notificationErrors ? ` · ${res.notificationErrors} notification errors` : ''}`,
        );
      },
      onError,
    }),
    createEstimate: useMutation({
      mutationFn: (body: Record<string, unknown>) => apiFetch<{ estimate: EstimateDto }>('/api/v1/estimates', { method: 'POST', body: JSON.stringify(body) }),
      onSuccess: res => {
        invalidateAll();
        toast(`Estimate ${res.estimate.estimateNumber} created`);
      },
      onError,
    }),
    updateEstimate: useMutation({
      mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
        apiFetch<{ estimate: EstimateDto }>(`/api/v1/estimates/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
      onSuccess: res => {
        invalidateAll();
        toast(`Estimate ${res.estimate.estimateNumber} updated`);
      },
      onError,
    }),
    sendEstimate: useMutation({
      mutationFn: (arg: string | { id: string; options?: SendDocumentOptionsDto }) => {
        const id = typeof arg === 'string' ? arg : arg.id;
        const options = typeof arg === 'string' ? undefined : arg.options;
        return apiFetch<{ estimate: EstimateDto }>(`/api/v1/estimates/${id}/send`, {
          method: 'POST',
          ...(options ? { body: JSON.stringify(options) } : {}),
        });
      },
      onSuccess: res => {
        invalidateAll();
        toast(`Estimate ${res.estimate.estimateNumber} sent`);
      },
      onError,
    }),
    convertEstimate: useMutation({
      mutationFn: ({ id, body }: { id: string; body?: Record<string, unknown> }) =>
        apiFetch<{ estimate: EstimateDto; invoice: InvoiceDto; secondaryInvoice?: InvoiceDto | null; projectId: string | null }>(
          `/api/v1/estimates/${id}/convert`,
          {
            method: 'POST',
            body: JSON.stringify(body ?? {}),
          },
        ),
      onSuccess: res => {
        invalidateAll();
        toast(
          res.secondaryInvoice
            ? `Split into Deposit ${res.invoice.invoiceNumber} & Balance ${res.secondaryInvoice.invoiceNumber}`
            : `Converted to Invoice ${res.invoice.invoiceNumber}`,
        );
      },
      onError,
    }),
    duplicateEstimate: useMutation({
      mutationFn: (id: string) => apiFetch<{ estimate: EstimateDto }>(`/api/v1/estimates/${id}/duplicate`, { method: 'POST' }),
      onSuccess: res => {
        invalidateAll();
        toast(`Duplicated as ${res.estimate.estimateNumber}`);
      },
      onError,
    }),
    bulkEstimateAction: useMutation({
      mutationFn: (body: BulkEstimateActionInput) => apiFetch<BulkActionResultDto>('/api/v1/estimates/bulk', { method: 'POST', body: JSON.stringify(body) }),
      onSuccess: res => {
        invalidateAll();
        const failMsg = res.failed.length > 0 ? ` (${res.failed.length} failed)` : '';
        toast(`Bulk ${res.action}: ${res.succeededIds.length} succeeded${failMsg}`);
      },
      onError,
    }),
    sendCustomerStatement: useMutation({
      mutationFn: ({
        customerId,
        options,
      }: {
        customerId: string;
        options?: SendDocumentOptionsDto & { fromDate?: string; toDate?: string; currency?: string };
      }) =>
        apiFetch<{ statement: CustomerStatementDto }>(`/api/v1/customers/${customerId}/statement/send`, {
          method: 'POST',
          body: JSON.stringify(options ?? {}),
        }),
      onSuccess: () => {
        invalidateAll();
        toast(t('Customer statement sent'));
      },
      onError,
    }),
    createCreditNote: useMutation({
      mutationFn: (body: Record<string, unknown>) =>
        apiFetch<{ creditNote: CreditNoteDto }>('/api/v1/credit-notes', { method: 'POST', body: JSON.stringify(body) }),
      onSuccess: res => {
        invalidateAll();
        toast(`Credit Note ${res.creditNote.creditNoteNumber} issued`);
      },
      onError,
    }),
    updateCreditNote: useMutation({
      mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
        apiFetch<{ creditNote: CreditNoteDto }>(`/api/v1/credit-notes/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
      onSuccess: res => {
        invalidateAll();
        toast(`Credit Note ${res.creditNote.creditNoteNumber} updated`);
      },
      onError,
    }),
    sendCreditNote: useMutation({
      mutationFn: (arg: string | { id: string; options?: SendDocumentOptionsDto }) => {
        const id = typeof arg === 'string' ? arg : arg.id;
        const options = typeof arg === 'string' ? undefined : arg.options;
        return apiFetch<{ creditNote: CreditNoteDto }>(`/api/v1/credit-notes/${id}/send`, {
          method: 'POST',
          ...(options ? { body: JSON.stringify(options) } : {}),
        });
      },
      onSuccess: res => {
        invalidateAll();
        toast(`Credit Note ${res.creditNote.creditNoteNumber} sent`);
      },
      onError,
    }),
    applyCreditNote: useMutation({
      mutationFn: ({ id, body }: { id: string; body: { invoiceId: string; amountMinor: number; notes?: string } }) =>
        apiFetch(`/api/v1/credit-notes/${id}/apply`, { method: 'POST', body: JSON.stringify(body) }),
      onSuccess: () => {
        invalidateAll();
        toast('Credit applied to invoice');
      },
      onError,
    }),
    refundCreditNote: useMutation({
      mutationFn: ({
        id,
        body,
      }: {
        id: string;
        body: { amountMinor: number; paymentMode: string; bankAccountId?: string | null; reference?: string; notes?: string };
      }) => apiFetch(`/api/v1/credit-notes/${id}/refund`, { method: 'POST', body: JSON.stringify(body) }),
      onSuccess: () => {
        invalidateAll();
        toast('Credit refund recorded');
      },
      onError,
    }),
    voidCreditNote: useMutation({
      mutationFn: (id: string) => apiFetch(`/api/v1/credit-notes/${id}/void`, { method: 'POST' }),
      onSuccess: () => {
        invalidateAll();
        toast('Credit note voided');
      },
      onError,
    }),
  };
}
