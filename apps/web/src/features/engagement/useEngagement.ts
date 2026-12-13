import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ContactDto,
  ContractDto,
  ContractRenewalAlertDto,
  ContractTemplateDto,
  EstimateDto,
  InvoiceDto,
  NotificationDeliveryLogDto,
  PortalTicketDto,
  ProjectDiscussionDto,
  ProposalDto,
  ProposalTemplateDto,
} from '@crm-studio/shared';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { queryKeys } from '../../lib/queryKeys.js';

function documentSendFeedback(document: string, deliveries: NotificationDeliveryLogDto[]): string {
  if (!deliveries.length) return `${document} link is ready. No notification was attempted.`;
  const outcomes = deliveries.map(({ channel, status }) => {
    const label = channel === 'whatsapp' ? 'WhatsApp' : 'Email';
    return `${label} ${status === 'sent' ? 'accepted by provider' : status.replaceAll('_', ' ')}`;
  });
  return `${document} · ${outcomes.join(' · ')}`;
}

export function useProposals(filters?: { customerId?: string; status?: string }) {
  const qs = new URLSearchParams();
  if (filters?.customerId) qs.set('customerId', filters.customerId);
  if (filters?.status) qs.set('status', filters.status);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return useQuery({
    refetchOnMount: 'always',
    queryKey: ['proposals', filters?.customerId ?? '', filters?.status ?? ''],
    queryFn: () => apiFetch<{ proposals: ProposalDto[] }>(`/api/v1/proposals${suffix}`),
  });
}

export function useProposalTemplates() {
  return useQuery({
    queryKey: ['proposal-templates'],
    queryFn: () => apiFetch<{ templates: ProposalTemplateDto[] }>('/api/v1/proposal-templates'),
  });
}

export function useContracts(filters?: { customerId?: string; status?: string }) {
  const qs = new URLSearchParams();
  if (filters?.customerId) qs.set('customerId', filters.customerId);
  if (filters?.status) qs.set('status', filters.status);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return useQuery({
    refetchOnMount: 'always',
    queryKey: ['contracts', filters?.customerId ?? '', filters?.status ?? ''],
    queryFn: () => apiFetch<{ contracts: ContractDto[]; renewalAlerts: ContractRenewalAlertDto[] }>(`/api/v1/contracts${suffix}`),
  });
}

export function useContractTemplates() {
  return useQuery({
    queryKey: ['contract-templates'],
    queryFn: () => apiFetch<{ templates: ContractTemplateDto[] }>('/api/v1/contract-templates'),
  });
}

export function useProjectDiscussions(projectId: string, enabled = true) {
  return useQuery({
    queryKey: ['project-discussions', projectId],
    queryFn: () => apiFetch<{ discussions: ProjectDiscussionDto[] }>(`/api/v1/projects/${projectId}/discussions`),
    enabled: Boolean(projectId) && enabled,
  });
}

export function useStaffTickets(customerId?: string) {
  const suffix = customerId ? `?customerId=${encodeURIComponent(customerId)}` : '';
  return useQuery({
    queryKey: ['staff-tickets', customerId ?? ''],
    queryFn: () => apiFetch<{ tickets: PortalTicketDto[] }>(`/api/v1/tickets${suffix}`),
  });
}

export function useEngagementMutations() {
  const qc = useQueryClient();
  const { toast } = useToast();

  const invalidateProposals = () => {
    void qc.invalidateQueries({ queryKey: ['proposals'] });
    void qc.invalidateQueries({ queryKey: ['proposal-templates'] });
  };

  const invalidateContracts = () => {
    void qc.invalidateQueries({ queryKey: ['contracts'] });
    void qc.invalidateQueries({ queryKey: ['contract-templates'] });
  };

  const createProposalTemplate = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      apiFetch<{ template: ProposalTemplateDto }>('/api/v1/proposal-templates', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      invalidateProposals();
      toast('Proposal template saved');
    },
    onError: (e: Error) => toast(e.message),
  });

  const deleteProposalTemplate = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/proposal-templates/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidateProposals();
      toast('Template deleted');
    },
    onError: (e: Error) => toast(e.message),
  });

  const createProposal = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiFetch<{ proposal: ProposalDto }>('/api/v1/proposals', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: res => {
      invalidateProposals();
      toast(`Proposal ${res.proposal.proposalNumber} created`);
    },
    onError: (e: Error) => toast(e.message),
  });

  const updateProposal = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
      apiFetch<{ proposal: ProposalDto }>(`/api/v1/proposals/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: () => {
      invalidateProposals();
      toast('Proposal saved');
    },
    onError: (e: Error) => toast(e.message),
  });

  const deleteProposal = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/proposals/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidateProposals();
      toast('Proposal deleted');
    },
    onError: (e: Error) => toast(e.message),
  });

  const sendProposal = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ proposal: ProposalDto; deliveries: NotificationDeliveryLogDto[] }>(`/api/v1/proposals/${id}/send`, { method: 'POST' }),
    onSuccess: ({ deliveries }) => {
      invalidateProposals();
      toast(documentSendFeedback('Proposal', deliveries));
    },
    onError: (e: Error) => toast(e.message),
  });

  const duplicateProposal = useMutation({
    mutationFn: (id: string) => apiFetch<{ proposal: ProposalDto }>(`/api/v1/proposals/${id}/duplicate`, { method: 'POST' }),
    onSuccess: res => {
      invalidateProposals();
      toast(`Duplicated as ${res.proposal.proposalNumber}`);
    },
    onError: (e: Error) => toast(e.message),
  });

  const convertProposal = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
      apiFetch<{ proposal: ProposalDto; estimate: EstimateDto | null; invoice: InvoiceDto | null; contract: ContractDto | null; projectId: string | null }>(
        `/api/v1/proposals/${id}/convert`,
        { method: 'POST', body: JSON.stringify(body) },
      ),
    onSuccess: () => {
      invalidateProposals();
      invalidateContracts();
      void qc.invalidateQueries({ queryKey: queryKeys.billing.invoices });
      void qc.invalidateQueries({ queryKey: queryKeys.billing.estimates });
      void qc.invalidateQueries({ queryKey: queryKeys.workspace.bootstrap });
      void qc.invalidateQueries({ queryKey: queryKeys.crm.customer360() });
      toast('Proposal converted successfully');
    },
    onError: (e: Error) => toast(e.message),
  });

  const createContractTemplate = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      apiFetch<{ template: ContractTemplateDto }>('/api/v1/contract-templates', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      invalidateContracts();
      toast('Contract template saved');
    },
    onError: (e: Error) => toast(e.message),
  });

  const deleteContractTemplate = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/contract-templates/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidateContracts();
      toast('Contract template deleted');
    },
    onError: (e: Error) => toast(e.message),
  });

  const createContract = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiFetch<{ contract: ContractDto }>('/api/v1/contracts', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: res => {
      invalidateContracts();
      toast(`Contract ${res.contract.contractNumber} created`);
    },
    onError: (e: Error) => toast(e.message),
  });

  const updateContract = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
      apiFetch<{ contract: ContractDto }>(`/api/v1/contracts/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: () => {
      invalidateContracts();
      toast('Contract updated');
    },
    onError: (e: Error) => toast(e.message),
  });

  const sendContract = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ contract: ContractDto; deliveries: NotificationDeliveryLogDto[] }>(`/api/v1/contracts/${id}/send`, { method: 'POST' }),
    onSuccess: ({ deliveries }) => {
      invalidateContracts();
      toast(documentSendFeedback('Contract', deliveries));
    },
    onError: (e: Error) => toast(e.message),
  });

  const countersignContract = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
      apiFetch<{ contract: ContractDto }>(`/api/v1/contracts/${id}/countersign`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      invalidateContracts();
      toast('Contract countersigned & active');
    },
    onError: (e: Error) => toast(e.message),
  });

  const terminateContract = useMutation({
    mutationFn: (id: string) => apiFetch<{ contract: ContractDto }>(`/api/v1/contracts/${id}/terminate`, { method: 'POST' }),
    onSuccess: () => {
      invalidateContracts();
      toast('Contract terminated');
    },
    onError: (e: Error) => toast(e.message),
  });

  const checkRenewals = useMutation({
    mutationFn: () =>
      apiFetch<{ expiring: ContractDto[]; expired: ContractDto[]; alerts: ContractRenewalAlertDto[] }>('/api/v1/contracts/check-renewals', {
        method: 'POST',
        body: JSON.stringify({}),
      }),
    onSuccess: res => {
      invalidateContracts();
      toast(`Renewal check: ${res.expiring.length} expiring, ${res.expired.length} expired, ${res.alerts.length} new alert(s)`);
    },
    onError: (e: Error) => toast(e.message),
  });

  const configureContactPortal = useMutation({
    mutationFn: ({
      contactId,
      body,
    }: {
      contactId: string;
      body: { portalEnabled: boolean; revoke?: boolean; password?: string; permissions?: Record<string, boolean> };
    }) => apiFetch<{ contact: ContactDto }>(`/api/v1/contacts/${contactId}/portal`, { method: 'PUT', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.crm.customer360() });
      toast('Client portal access updated');
    },
    onError: (e: Error) => toast(e.message),
  });

  const generateContactMagicLink = useMutation({
    mutationFn: (contactId: string) =>
      apiFetch<{ sent: true }>(`/api/v1/contacts/${contactId}/portal/magic-link`, {
        method: 'POST',
      }),
    onError: (e: Error) => toast(e.message),
  });

  const updateProjectPortalVisibility = useMutation({
    mutationFn: ({ projectId, body }: { projectId: string; body: Record<string, boolean> }) =>
      apiFetch(`/api/v1/projects/${projectId}/portal-visibility`, { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.workspace.bootstrap });
      toast('Project portal visibility updated');
    },
    onError: (e: Error) => toast(e.message),
  });

  const postProjectDiscussion = useMutation({
    mutationFn: ({ projectId, body, visibleToClient }: { projectId: string; body: string; visibleToClient: boolean }) =>
      apiFetch<{ discussion: ProjectDiscussionDto }>(`/api/v1/projects/${projectId}/discussions`, {
        method: 'POST',
        body: JSON.stringify({ body, visibleToClient }),
      }),
    onSuccess: (_, vars) => {
      void qc.invalidateQueries({ queryKey: ['project-discussions', vars.projectId] });
      toast('Discussion message posted');
    },
    onError: (e: Error) => toast(e.message),
  });

  return {
    createProposalTemplate,
    deleteProposalTemplate,
    createProposal,
    updateProposal,
    deleteProposal,
    sendProposal,
    duplicateProposal,
    convertProposal,
    createContractTemplate,
    deleteContractTemplate,
    createContract,
    updateContract,
    sendContract,
    countersignContract,
    terminateContract,
    checkRenewals,
    configureContactPortal,
    generateContactMagicLink,
    updateProjectPortalVisibility,
    postProjectDiscussion,
  };
}
