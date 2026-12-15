import { useLocale } from '../../components/Localization.js';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  InvoiceDto,
  LumpSumPaymentResultDto,
  OfflinePaymentMethodDto,
  PaymentDto,
  PaymentGatewayConfigDto,
  PaymentProvider,
  RecordLumpSumPaymentInput,
} from '@crm-studio/shared';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { queryKeys } from '../../lib/queryKeys.js';

export function usePaymentGateways() {
  return useQuery<{ gateways: PaymentGatewayConfigDto[] }>({
    queryKey: ['payments', 'gateways'],
    queryFn: () => apiFetch('/api/v1/payments/gateways'),
  });
}

export function useOfflinePaymentMethods(currency?: string) {
  const qs = currency ? `?currency=${encodeURIComponent(currency)}` : '';
  return useQuery<{ methods: OfflinePaymentMethodDto[] }>({
    queryKey: ['payments', 'offline-methods', currency ?? 'all'],
    queryFn: () => apiFetch(`/api/v1/payments/offline-methods${qs}`),
  });
}

export function usePayments(filters?: {
  from?: string;
  to?: string;
  invoiceId?: string;
  customerId?: string;
  status?: string;
  provider?: string;
  search?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}) {
  const qs = new URLSearchParams();
  if (filters?.from) qs.set('from', filters.from);
  if (filters?.to) qs.set('to', filters.to);
  if (filters?.invoiceId) qs.set('invoiceId', filters.invoiceId);
  if (filters?.customerId) qs.set('customerId', filters.customerId);
  if (filters?.status) qs.set('status', filters.status);
  if (filters?.provider) qs.set('provider', filters.provider);
  if (filters?.search) qs.set('search', filters.search);
  if (filters?.sortBy) qs.set('sortBy', filters.sortBy);
  if (filters?.sortDir) qs.set('sortDir', filters.sortDir);
  if (filters?.page) qs.set('page', String(filters.page));
  if (filters?.pageSize) qs.set('pageSize', String(filters.pageSize));
  const query = qs.toString();
  return useQuery<{
    payments: PaymentDto[];
    metrics: { totals: { currency: string; net: number; refunded: number }[]; pending: number; online: number };
    meta?: { total: number; page: number; pageSize: number; totalPages: number; hasMore: boolean };
  }>({
    queryKey: ['payments', 'list', filters ?? {}],
    queryFn: () => apiFetch(`/api/v1/payments${query ? `?${query}` : ''}`),
  });
}

export function usePaymentMutations() {
  const { t } = useLocale();
  const qc = useQueryClient();
  const { toast } = useToast();

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: queryKeys.payments.all });
    void qc.invalidateQueries({ queryKey: queryKeys.billing.all });
    void qc.invalidateQueries({ queryKey: queryKeys.crm.customers });
    void qc.invalidateQueries({ queryKey: queryKeys.crm.customer360() });
    void qc.invalidateQueries({ queryKey: queryKeys.crm.projectFinancials });
    void qc.invalidateQueries({ queryKey: queryKeys.reports.all });
  };
  const onError = (err: unknown) => toast(err instanceof Error ? err.message : t('Payment action failed'));

  return {
    correctPayment: useMutation({
      mutationFn: ({
        payment,
        remove,
        amountMinor,
        notes,
        reason,
      }: {
        payment: PaymentDto;
        remove: boolean;
        amountMinor: number;
        notes: string;
        reason: string;
      }) =>
        apiFetch('/api/v1/payments/' + payment.id, {
          method: remove ? 'DELETE' : 'PATCH',
          body: JSON.stringify({ updatedAt: payment.updatedAt, reason, ...(remove ? {} : { amountMinor, notes }) }),
        }),
      onSuccess: () => {
        void qc.invalidateQueries();
        toast('Payment and invoice balance updated');
      },
      onError,
    }),
    saveGateway: useMutation({
      mutationFn: ({ provider, body }: { provider: PaymentProvider; body: Record<string, unknown> }) =>
        apiFetch<{ gateway: PaymentGatewayConfigDto }>(`/api/v1/payments/gateways/${provider}`, {
          method: 'PUT',
          body: JSON.stringify(body),
        }),
      onSuccess: res => {
        invalidateAll();
        toast(`${res.gateway.displayName} gateway settings saved`);
      },
      onError,
    }),
    createOfflineMethod: useMutation({
      mutationFn: (body: Record<string, unknown>) =>
        apiFetch<{ method: OfflinePaymentMethodDto }>('/api/v1/payments/offline-methods', {
          method: 'POST',
          body: JSON.stringify(body),
        }),
      onSuccess: () => {
        invalidateAll();
        toast('Offline payment account added');
      },
      onError,
    }),
    updateOfflineMethod: useMutation({
      mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
        apiFetch<{ method: OfflinePaymentMethodDto }>(`/api/v1/payments/offline-methods/${id}`, {
          method: 'PATCH',
          body: JSON.stringify(body),
        }),
      onSuccess: () => {
        invalidateAll();
        toast('Offline payment account updated');
      },
      onError,
    }),
    deleteOfflineMethod: useMutation({
      mutationFn: (id: string) => apiFetch(`/api/v1/payments/offline-methods/${id}`, { method: 'DELETE' }),
      onSuccess: () => {
        invalidateAll();
        toast('Offline payment account removed');
      },
      onError,
    }),
    recordManualPayment: useMutation({
      mutationFn: (body: Record<string, unknown>) =>
        apiFetch<{ payment: PaymentDto; invoice: InvoiceDto }>('/api/v1/payments/manual', {
          method: 'POST',
          body: JSON.stringify(body),
        }),
      onSuccess: res => {
        invalidateAll();
        toast(t('Payment recorded ({receipt})', { receipt: res.payment.receiptNumber ?? res.payment.reference }));
      },
      onError,
    }),
    recordLumpSumPayment: useMutation({
      mutationFn: (body: RecordLumpSumPaymentInput) =>
        apiFetch<LumpSumPaymentResultDto>('/api/v1/payments/lump-sum', {
          method: 'POST',
          body: JSON.stringify(body),
        }),
      onSuccess: res => {
        invalidateAll();
        const extra = res.overpaymentCreditNote ? ` + Credit Note ${res.overpaymentCreditNote.creditNoteNumber}` : '';
        toast(`Settled ${res.payments.length} invoice(s)${extra}`);
      },
      onError,
    }),
    approvePayment: useMutation({
      mutationFn: ({ id, notes }: { id: string; notes?: string }) =>
        apiFetch<{ payment: PaymentDto; invoice: InvoiceDto }>(`/api/v1/payments/${id}/approve`, {
          method: 'POST',
          body: JSON.stringify({ notes }),
        }),
      onSuccess: res => {
        invalidateAll();
        toast(`Payment approved — receipt ${res.payment.receiptNumber ?? ''} issued`);
      },
      onError,
    }),
    rejectPayment: useMutation({
      mutationFn: ({ id, reason }: { id: string; reason: string }) =>
        apiFetch<{ payment: PaymentDto }>(`/api/v1/payments/${id}/reject`, {
          method: 'POST',
          body: JSON.stringify({ reason }),
        }),
      onSuccess: () => {
        invalidateAll();
        toast('Offline payment proof rejected');
      },
      onError,
    }),
    refundPayment: useMutation({
      mutationFn: ({ id, amountMinor, reason, requestId }: { id: string; amountMinor?: number; reason?: string; requestId: string }) =>
        apiFetch<{ payment: PaymentDto; invoice: InvoiceDto; refund: { status: string } }>(`/api/v1/payments/${id}/refund`, {
          method: 'POST',
          body: JSON.stringify({ amountMinor, reason, requestId }),
        }),
      onSuccess: res => {
        invalidateAll();
        toast(
          res.refund.status === 'processed'
            ? 'Refund recorded'
            : res.refund.status === 'failed'
              ? 'Processor reported a failed refund'
              : 'Refund awaiting processor confirmation',
        );
      },
      onError,
    }),
    reconcileRefund: useMutation({
      mutationFn: ({ id, providerRefundId }: { id: string; providerRefundId?: string }) =>
        apiFetch<{ payment: PaymentDto; refund: { status: string } }>(`/api/v1/payments/${id}/refund/reconcile`, {
          method: 'POST',
          body: JSON.stringify({ providerRefundId }),
        }),
      onSuccess: res => {
        invalidateAll();
        toast(
          res.refund.status === 'processed'
            ? 'Refund recorded'
            : res.refund.status === 'failed'
              ? 'Processor reported a failed refund'
              : 'Refund is still awaiting confirmation',
        );
      },
      onError,
    }),
    recordRefundNoTransfer: useMutation({
      mutationFn: ({ id, requestId, processorCaseReference }: { id: string; requestId: string; processorCaseReference: string }) =>
        apiFetch<{ payment: PaymentDto }>(`/api/v1/payments/${id}/refund/no-transfer`, {
          method: 'POST',
          body: JSON.stringify({ requestId, processorCaseReference }),
        }),
      onSuccess: () => {
        invalidateAll();
        toast('Processor no-transfer decision recorded');
      },
      onError,
    }),
  };
}
