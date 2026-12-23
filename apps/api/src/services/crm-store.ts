import { correctionBlock } from './correction-guard.js';
import { allowsOwner, deniedFields, maskCustomer, recordAccess, scopedSales } from './record-access.js';
import { validPaymentBank } from './payment-mapping.js';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import {
  activityLogs,
  brokerageRecords,
  and,
  asc,
  contacts,
  customerGroups,
  customers,
  customerVaultItems,
  customFieldDefinitions,
  desc,
  eq,
  suppliers,
  purchaseOrders,
  expenseApprovalPolicies,
  notifications,
  expenseCategories,
  expenses,
  inArray,
  isNull,
  or,
  salesEntries,
  salesActivities,
  leadPipelines,
  leads,
  leadSources,
  leadStages,
  projects,
  timeEntries,
  webToLeadForms,
  workspaces,
  type DbClient,
  sql,
} from '@crm-studio/db';
import {
  supplierKey,
  type PurchaseLink,
  type ProcurementData,
  type Supplier,
  type PurchaseOrder,
  type SalesEntry,
  type SalesPipeline,
  computeExpenseTax,
  type AddressDto,
  type ContactDto,
  type ClientPortalPreferencesDto,
  contactPortalPreferences,
  type CustomerDto,
  ALL_GROUP,
  type CustomerGroupDto,
  type CustomerStatus,
  type CustomerType,
  type CustomerVaultItemDto,
  type CustomFieldDefinitionDto,
  type CustomFieldEntity,
  type CustomFieldType,
  type ExpenseCategoryDto,
  type ExpenseDto,
  type ExpensePolicy,
  type ExpenseRecurringFrequency,
  type ExpenseStatus,
  type ExpenseVendorPaymentInput,
  type ExpenseVendorPaymentDto,
  type LeadDto,
  type LeadSourceDto,
  type LeadStageDto,
  type LeadStatus,
  type ProjectFinancialSummaryDto,
  type TimeEntryDto,
  type WebToLeadFormDto,
} from '@crm-studio/shared';
import { decryptSecret, encryptSecret, generateOpaqueToken } from '../lib/crypto.js';
import { can, digest, assignLead, ensure, stageState, type PipelineChange, type Directory } from './sales-rules.js';
import { expenseDecision, ExpenseWorkflowError, reminderRecipients, resetReview, startApproval, validatePolicy } from './expense-approvals.js';
export { ExpenseWorkflowError } from './expense-approvals.js';
import { DrizzlePmStore, type PmStore } from './pm-store.js';

function ownerCondition(ws: string) {
  const owners = recordAccess(ws)?.customerOwners;
  return owners ? inArray(customers.ownerId, [...owners]) : undefined;
}
function customerOnly(customer: CustomerDto): Customer360Payload {
  return { customer, contacts: [], vaultItems: [], projects: [], expenses: [], activity: [] };
}
export interface Customer360Payload {
  customer: CustomerDto;
  contacts: ContactDto[];
  vaultItems: CustomerVaultItemDto[];
  projects: Array<{ id: string; key: string; name: string; status: string; billingType: string; dueDate: string | null }>;
  expenses: ExpenseDto[];
  activity: Array<{ id: string; verb: string; entityType: string; metadataJson: Record<string, unknown>; createdAt: string }>;
}

export interface PipelineBootstrapPayload {
  pipelines: SalesPipeline[];
  pipeline: { id: string; name: string };
  stages: LeadStageDto[];
  sources: LeadSourceDto[];
  leads: LeadDto[];
  forms: WebToLeadFormDto[];
}

export type InboxContact = Pick<
  ContactDto,
  'id' | 'customerId' | 'firstName' | 'lastName' | 'email' | 'phone' | 'whatsappPhone' | 'emailOptIn' | 'whatsappOptIn' | 'whatsappVerified'
>;
type CampaignContact = Pick<ContactDto, 'id' | 'customerId' | 'firstName' | 'lastName' | 'email' | 'emailOptIn'>;

const emptyPolicy: ExpensePolicy = { version: 0, bands: [] };
function reminder(workspaceId: string, recipientId: string, expense: ExpenseDto) {
  return { workspaceId, recipientId, kind: 'update', title: 'Expense review overdue', body: expense.title, entityType: 'expense', entityId: expense.id };
}

function expenseTotals(amount: number, bps: number, inclusive: boolean) {
  const totals = computeExpenseTax(amount, bps, inclusive);
  if (!Number.isSafeInteger(amount) || amount < 1 || !Number.isSafeInteger(totals.totalMinor))
    throw new ExpenseWorkflowError(400, 'Expense amount is outside the supported range');
  return totals;
}

function validateVendorBill(expense: { paymentMode: string; vendor?: string; dueOn?: string | null; expenseDate: string; reimbursable?: boolean }) {
  if (
    expense.paymentMode === 'accounts_payable' &&
    (!expense.vendor?.trim() || !expense.dueOn || expense.dueOn < expense.expenseDate || expense.reimbursable)
  ) {
    throw new ExpenseWorkflowError(400, 'Vendor bills require a supplier and a due date on or after the expense date, and cannot be staff reimbursable');
  }
}

function recordVendorPayment(
  expense: { status: string; paymentMode: string; amountMinor: number; expenseDate: string; vendorPayments?: ExpenseVendorPaymentDto[] },
  actorId: string,
  input: ExpenseVendorPaymentInput,
) {
  if (expense.status !== 'approved' || expense.paymentMode !== 'accounts_payable')
    throw new ExpenseWorkflowError(409, 'Only approved vendor bills accept payments');
  const history = expense.vendorPayments ?? [];
  const existing = history.find(payment => payment.requestId === input.requestId);
  if (existing) {
    if (
      existing.amountMinor !== input.amountMinor ||
      existing.reference !== input.reference ||
      (existing.bankAccountId ?? null) !== (input.bankAccountId ?? null) ||
      existing.method !== input.method ||
      existing.settlementRateMicros !== input.settlementRateMicros ||
      existing.postingDate !== input.postingDate
    ) {
      throw new ExpenseWorkflowError(409, 'This payment request ID is already in use');
    }
    return history;
  }
  if (history.length >= 500) throw new ExpenseWorkflowError(409, 'This bill has reached its settlement limit');
  if (input.postingDate < expense.expenseDate) throw new ExpenseWorkflowError(400, 'Payment date must be on or after the bill date');
  const paid = history.reduce((sum, payment) => sum + payment.amountMinor, 0);
  if (input.amountMinor > expense.amountMinor - paid) throw new ExpenseWorkflowError(409, 'Payment exceeds the outstanding bill balance');
  return [...history, { ...input, actorId, recordedAt: new Date().toISOString() }];
}

export class PortalIdentityPermissionError extends Error {}

interface PurchaseTransaction {
  data: ProcurementData;
  store: CrmStore;
  saveOrder: (order: PurchaseOrder) => Promise<void>;
  saveSupplier: (supplier: Supplier) => Promise<void>;
}
async function memberships(store: CrmStore, workspaceId: string, input: Partial<CustomerDto>) {
  const ids = [...new Set(input.groupIds ?? (input.groupId ? [input.groupId] : []))].filter(id => id !== ALL_GROUP.id);
  if (ids.length) {
    const allowed = new Set((await store.listCustomerGroups(workspaceId)).map(group => group.id));
    ensure(ids.length <= 100 && ids.every(id => allowed.has(id)), 'Invalid customer group');
  }
  return { groupId: ids[0] ?? null, groupIds: [ALL_GROUP.id, ...ids] };
}
export interface CrmStore {
  procurementData(ws: string): Promise<ProcurementData>;
  purchaseTransaction<T>(ws: string, fn: (tx: PurchaseTransaction) => Promise<T>): Promise<T>;
  salesTransaction<T>(ws: string, fn: (store: CrmStore) => Promise<T>): Promise<T>;
  salesEntry(ws: string, key: string): Promise<SalesEntry | undefined>;
  allSalesEntries(ws: string): Promise<SalesEntry[]>;
  saveSalesEntry(ws: string, key: string, data: SalesEntry): Promise<void>;
  createPipeline(ws: string, name: string): Promise<string>;
  applyPipeline(ws: string, change: PipelineChange): Promise<void>;
  moveLead(ws: string, leadId: string, fromStageId: string, stage: LeadStageDto): Promise<boolean>;
  hasPolicies(ws: string, ids: string[]): Promise<boolean>;
  lockCustomers(ws: string, ids: string[]): Promise<void>;
  moveCustomerActivities(ws: string, from: string, to: string): Promise<void>;

  listCustomerGroups(workspaceId: string): Promise<CustomerGroupDto[]>;
  createCustomerGroup(workspaceId: string, input: { name: string; color: string; description: string }): Promise<CustomerGroupDto>;

  listCustomers(workspaceId: string): Promise<CustomerDto[]>;
  listInboxContacts(workspaceId: string): Promise<InboxContact[]>;
  listCampaignContacts(workspaceId: string): Promise<CampaignContact[]>;
  findCustomersByEmail(workspaceId: string, emailQuery: string): Promise<CustomerDto[]>;
  getCustomer360(workspaceId: string, customerId: string): Promise<Customer360Payload | null>;
  createCustomer(workspaceId: string, actorId: string, input: Partial<CustomerDto> & { companyName: string }): Promise<CustomerDto>;
  updateCustomer(workspaceId: string, customerId: string, patch: Partial<CustomerDto>): Promise<CustomerDto | null>;
  deleteCustomer(workspaceId: string, customerId: string): Promise<boolean>;

  createContact(workspaceId: string, customerId: string, input: Omit<ContactDto, 'id' | 'customerId' | 'createdAt'>): Promise<ContactDto | null>;
  updateContact(workspaceId: string, contactId: string, patch: Partial<ContactDto>, protectPortalIdentity?: boolean): Promise<ContactDto | null>;
  deleteContact(workspaceId: string, contactId: string): Promise<boolean>;
  getContactAuthRecord(workspaceId: string, contactId: string): Promise<{ workspaceId: string; contact: ContactDto; portalPasswordHash: string | null } | null>;
  findContactByEmailForPortal(email: string): Promise<{ workspaceId: string; contact: ContactDto; portalPasswordHash: string | null } | null>;
  savePortalPreferences(workspaceId: string, customerId: string, contactId: string, preferences: Partial<ClientPortalPreferencesDto>): Promise<void>;
  updateContactPortalAccess(
    workspaceId: string,
    contactId: string,
    input: { portalEnabled?: boolean; portalPasswordHash?: string | null; portalPermissions?: Record<string, boolean> },
  ): Promise<ContactDto | null>;

  createVaultItem(
    workspaceId: string,
    customerId: string,
    actorId: string,
    input: { label: string; serverAddress: string; username: string; secret: string; notes: string; visibleToClient: boolean },
  ): Promise<CustomerVaultItemDto | null>;
  revealVaultSecret(workspaceId: string, itemId: string): Promise<{ secret: string } | null>;
  deleteVaultItem(workspaceId: string, itemId: string): Promise<boolean>;

  listCustomFields(workspaceId: string, entityType?: CustomFieldEntity): Promise<CustomFieldDefinitionDto[]>;
  createCustomField(
    workspaceId: string,
    input: {
      entityType: CustomFieldEntity;
      key: string;
      label: string;
      fieldType: CustomFieldType;
      options: string[];
      isRequired: boolean;
      placeholder?: string;
      helpText?: string;
      defaultValue?: string;
      showInTable?: boolean;
      showInPortal?: boolean;
      showOnPdf?: boolean;
      isActive?: boolean;
      sortOrder?: number;
    },
  ): Promise<CustomFieldDefinitionDto>;
  updateCustomField(
    workspaceId: string,
    fieldId: string,
    patch: Partial<{
      label: string;
      fieldType: CustomFieldType;
      options: string[];
      isRequired: boolean;
      placeholder: string;
      helpText: string;
      defaultValue: string;
      showInTable: boolean;
      showInPortal: boolean;
      showOnPdf: boolean;
      isActive: boolean;
      sortOrder: number;
    }>,
  ): Promise<CustomFieldDefinitionDto | null>;
  deleteCustomField(workspaceId: string, fieldId: string): Promise<boolean>;

  getPipelineBootstrap(workspaceId: string): Promise<PipelineBootstrapPayload>;
  createLeadStage(
    workspaceId: string,
    input: { pipelineId: string; name: string; color: string; probability: number; isWon: boolean; isLost: boolean },
  ): Promise<LeadStageDto>;
  createLead(
    workspaceId: string,
    actorId: string | null,
    input: {
      pipelineId?: string;
      stageId: string;
      sourceId?: string | null;
      assignedToId?: string | null;
      name: string;
      company: string;
      email: string;
      phone: string;
      whatsappPhone: string;
      valueMinor: number;
      currency: string;
      notes: string;
      nextFollowUpAt?: string | null;
      customFields: Record<string, unknown>;
    },
  ): Promise<LeadDto | null>;
  updateLead(workspaceId: string, leadId: string, patch: Partial<LeadDto>): Promise<LeadDto | null>;
  deleteLead(workspaceId: string, leadId: string): Promise<boolean>;
  convertLead(
    workspaceId: string,
    leadId: string,
    actorId: string,
    opts: { createProject: boolean; projectName?: string; projectKey?: string },
  ): Promise<{ lead: LeadDto; customer: CustomerDto; projectId: string | null; repeated?: boolean } | null>;

  createWebToLeadForm(
    workspaceId: string,
    input: {
      name: string;
      pipelineId: string;
      defaultStageId: string;
      defaultSourceId?: string | null;
      assignedToId?: string | null;
      successMessage: string;
    },
  ): Promise<WebToLeadFormDto>;
  getPublicWebForm(token: string): Promise<{ id: string; name: string; successMessage: string } | null>;
  submitPublicWebForm(
    token: string,
    input: { requestId?: string; name: string; company: string; email: string; phone: string; notes: string },
  ): Promise<{ lead: LeadDto; successMessage: string } | null>;

  listTimeEntries(workspaceId: string, projectId?: string): Promise<TimeEntryDto[]>;
  startTimer(
    workspaceId: string,
    userId: string,
    input: { projectId: string; taskId?: string | null; description: string; isBillable: boolean; hourlyRateMinor?: number | null },
  ): Promise<TimeEntryDto | null>;
  stopTimer(workspaceId: string, userId: string, entryId: string): Promise<TimeEntryDto | null>;
  createManualTimeEntry(
    workspaceId: string,
    userId: string,
    input: {
      projectId: string;
      taskId?: string | null;
      description: string;
      startedAt: string;
      endedAt: string;
      durationMinutes: number;
      isBillable: boolean;
      hourlyRateMinor?: number | null;
      currency: string;
    },
  ): Promise<TimeEntryDto | null>;
  deleteTimeEntry(workspaceId: string, entryId: string): Promise<boolean>;

  listExpenseCategories(workspaceId: string): Promise<ExpenseCategoryDto[]>;
  createExpenseCategory(workspaceId: string, input: { name: string; color: string }): Promise<ExpenseCategoryDto>;
  getExpensePolicy(workspaceId: string): Promise<ExpensePolicy>;
  saveExpensePolicy(workspaceId: string, actorId: string, policy: ExpensePolicy): Promise<ExpensePolicy>;
  remindExpenseApprovals(now?: Date): Promise<number>;
  listExpenses(workspaceId: string, filters?: { projectId?: string; customerId?: string; status?: ExpenseStatus }): Promise<ExpenseDto[]>;
  getExpense(workspaceId: string, expenseId: string): Promise<ExpenseDto | null>;
  createExpense(
    workspaceId: string,
    userId: string,
    input: {
      documentDraftId?: string;
      purchase?: PurchaseLink;
      categoryId?: string | null;
      customerId?: string | null;
      projectId?: string | null;
      vendor?: string;
      title: string;
      notes: string;
      amountMinor: number;
      taxRateId?: string | null;
      taxName?: string;
      taxRateBps?: number;
      taxInclusive?: boolean;
      currency: string;
      expenseDate: string;
      dueOn?: string | null;
      postingAccountId?: string | null;
      bankAccountId?: string | null;
      paymentMode: string;
      reference: string;
      status?: ExpenseStatus;
      isBillable: boolean;
      reimbursable?: boolean;
      markupBps?: number;
      recurringFrequency?: ExpenseRecurringFrequency | null;
      receiptFileName?: string | null;
      historicalImport?: boolean;
      customFields?: Record<string, unknown>;
    },
  ): Promise<ExpenseDto>;
  updateExpense(
    workspaceId: string,
    expenseId: string,
    patch: Partial<{
      categoryId: string | null;
      customerId: string | null;
      projectId: string | null;
      vendor: string;
      title: string;
      notes: string;
      amountMinor: number;
      taxRateId: string | null;
      taxName: string;
      taxRateBps: number;
      taxInclusive: boolean;
      currency: string;
      expenseDate: string;
      dueOn?: string | null;
      postingAccountId?: string | null;
      bankAccountId?: string | null;
      paymentMode: string;
      reference: string;
      status: ExpenseStatus;
      isBillable: boolean;
      reimbursable: boolean;
      markupBps: number;
      recurringFrequency: ExpenseRecurringFrequency | null;
      billedInvoiceId: string | null;
      receiptFileName: string | null;
      customFields: Record<string, unknown>;
    }>,
    actorId?: string,
    revision?: ExpenseRevision,
  ): Promise<ExpenseDto | null>;
  recordExpenseVendorPayment(workspaceId: string, expenseId: string, actorId: string, input: ExpenseVendorPaymentInput): Promise<ExpenseDto | null>;
  updateExpenseStatus(
    workspaceId: string,
    expenseId: string,
    actorId: string,
    status: ExpenseStatus,
    rejectionReason?: string,
    reviewToken?: string,
    delegateId?: string,
    varianceReason?: string,
    approveNow?: boolean,
  ): Promise<{ expense: ExpenseDto; changed: boolean } | null>;
  attachExpenseReceipt(
    workspaceId: string,
    expenseId: string,
    receipt: { fileName: string; storageKey: string; mimeType: string; actorId?: string },
  ): Promise<ExpenseDto | null>;
  getExpenseReceiptMeta(workspaceId: string, expenseId: string): Promise<{ fileName: string; storageKey: string; mimeType: string } | null>;
  deleteExpense(workspaceId: string, expenseId: string): Promise<boolean>;

  getProjectFinancials(workspaceId: string, projectId: string): Promise<ProjectFinancialSummaryDto | null>;
  getCustomerById(workspaceId: string, customerId: string): Promise<CustomerDto | null>;
  markTimeEntriesBilled(workspaceId: string, entryIds: string[], invoiceId: string): Promise<TimeEntryDto[]>;
  markExpensesBilled(workspaceId: string, expenseIds: string[], invoiceId: string): Promise<ExpenseDto[]>;
}

const DEFAULT_STAGES = [
  { name: 'New Lead', color: '#6B6760', probability: 10, sortOrder: 1, isWon: false, isLost: false },
  { name: 'Qualified', color: '#3B82C4', probability: 30, sortOrder: 2, isWon: false, isLost: false },
  { name: 'Proposal Sent', color: '#8662C9', probability: 60, sortOrder: 3, isWon: false, isLost: false },
  { name: 'Negotiation', color: '#C48A1E', probability: 80, sortOrder: 4, isWon: false, isLost: false },
  { name: 'Won', color: '#3D8E5F', probability: 100, sortOrder: 5, isWon: true, isLost: false },
  { name: 'Lost', color: '#B23C30', probability: 0, sortOrder: 6, isWon: false, isLost: true },
];

const DEFAULT_SOURCES = ['Website', 'Referral', 'WhatsApp', 'LinkedIn', 'Direct'];
const DEFAULT_EXPENSE_CATS = [
  { name: 'Software & Cloud', color: '#3B82C4' },
  { name: 'Subcontractors', color: '#8662C9' },
  { name: 'Travel & Logistics', color: '#C48A1E' },
  { name: 'Marketing', color: '#C54B78' },
];

function computeFinancials(
  project: { id: string; billingType: string; fixedRateMinor: number | null; hourlyRateMinor: number | null },
  currency: string,
  entries: TimeEntryDto[],
  expList: ExpenseDto[],
): ProjectFinancialSummaryDto {
  let totalMinutes = 0;
  let billableMinutes = 0;
  let nonBillableMinutes = 0;
  let unbilledTimeAmountMinor = 0;
  const unbilledTimeEntries: TimeEntryDto[] = [];

  for (const e of entries) {
    totalMinutes += e.durationMinutes;
    if (e.isBillable) {
      billableMinutes += e.durationMinutes;
      if (!e.billedInvoiceId && e.durationMinutes > 0) {
        const rate = e.hourlyRateMinor ?? project.hourlyRateMinor ?? 0;
        unbilledTimeAmountMinor += Math.round((e.durationMinutes / 60) * rate);
        unbilledTimeEntries.push(e);
      }
    } else {
      nonBillableMinutes += e.durationMinutes;
    }
  }

  let totalExpensesMinor = 0;
  let billableExpensesMinor = 0;
  let unbilledExpensesMinor = 0;
  const unbilledExpenses: ExpenseDto[] = [];

  for (const ex of expList) {
    totalExpensesMinor += ex.amountMinor;
    if (ex.isBillable) {
      billableExpensesMinor += ex.amountMinor;
      if (!ex.billedInvoiceId) {
        unbilledExpensesMinor += ex.amountMinor;
        unbilledExpenses.push(ex);
      }
    }
  }

  const baseRevenue =
    project.billingType === 'fixed_rate'
      ? (project.fixedRateMinor ?? 0)
      : project.billingType === 'project_hours' || project.billingType === 'task_hours'
        ? unbilledTimeAmountMinor
        : 0;
  const estimatedRevenueMinor = baseRevenue + billableExpensesMinor;
  const estimatedMarginMinor = estimatedRevenueMinor - totalExpensesMinor;

  return {
    projectId: project.id,
    currency,
    billingType: project.billingType,
    fixedRateMinor: project.fixedRateMinor,
    hourlyRateMinor: project.hourlyRateMinor,
    totalMinutes,
    billableMinutes,
    nonBillableMinutes,
    unbilledTimeAmountMinor,
    totalExpensesMinor,
    billableExpensesMinor,
    unbilledExpensesMinor,
    estimatedRevenueMinor,
    estimatedMarginMinor,
    unbilledTimeEntries,
    unbilledExpenses,
  };
}

function makeCode(name: string): string {
  return (
    name
      .replace(/[^A-Za-z0-9]/g, '')
      .toUpperCase()
      .slice(0, 4) || 'CUST'
  );
}

type ExpenseRevision = { reason: string; approvedAt: string | null };
function revisionDecision(e: ExpenseDto, actorId: string | undefined, revision: ExpenseRevision | undefined, patch: Record<string, unknown>) {
  if (
    e.historicalImport ||
    !actorId ||
    !revision?.reason.trim() ||
    revision.approvedAt !== e.approvedAt ||
    e.status !== 'approved' ||
    e.billedInvoiceId ||
    e.vendorPayments?.length ||
    e.purchase
  )
    throw new ExpenseWorkflowError(409, 'Only unbilled, unpaid approved expenses can be revised. Refresh and give a revision reason.');
  const changes: Record<string, { before: unknown; after: unknown }> = {};
  for (const [key, after] of Object.entries(patch)) {
    const before = e[key as keyof ExpenseDto];
    if (!isDeepStrictEqual(before, after)) changes[key] = { before, after };
  }
  if (!Object.keys(changes).length) throw new ExpenseWorkflowError(409, 'Change at least one field before revising.');
  return {
    status: 'draft' as const,
    approval: null,
    approvedAt: null,
    approvedById: null,
    decisions: [
      ...(e.decisions ?? []),
      {
        action: 'reset' as const,
        from: 'approved' as const,
        to: 'draft' as const,
        actorId,
        at: new Date().toISOString(),
        reason: revision.reason,
        revision: { changes, approvedAt: e.approvedAt, approvedById: e.approvedById ?? null },
      },
    ],
  };
}

export class DrizzleCrmStore implements CrmStore {
  constructor(
    private readonly db: DbClient,
    private readonly pmStore: PmStore,
    private readonly encryptionKey: string,
    private readonly directory?: Directory,
    private readonly locked = false,
  ) {}

  async procurementData(ws: string): Promise<ProcurementData> {
    const [profiles, orders, bills] = await Promise.all([
      this.db.select().from(suppliers).where(eq(suppliers.workspaceId, ws)),
      this.db.select().from(purchaseOrders).where(eq(purchaseOrders.workspaceId, ws)),
      this.db
        .select()
        .from(expenses)
        .where(and(eq(expenses.workspaceId, ws), eq(expenses.paymentMode, 'accounts_payable'))),
    ]);
    return { suppliers: profiles.map(s => s.profile), orders: orders.map(o => o.document), bills: bills.map(b => this.mapExpenseRow(b)) };
  }
  async purchaseTransaction<T>(ws: string, fn: (ctx: PurchaseTransaction) => Promise<T>): Promise<T> {
    return this.db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'procurement:' + ws},0))`);
      const store = new DrizzleCrmStore(tx, this.pmStore, this.encryptionKey, this.directory);
      const data = await store.procurementData(ws);
      return fn({
        store,
        data,
        saveSupplier: async profile => {
          await tx.insert(suppliers).values({ workspaceId: ws, id: profile.id, nameKey: supplierKey(profile.name), profile });
        },
        saveOrder: async document => {
          if (data.orders.some(o => o.id === document.id))
            await tx
              .update(purchaseOrders)
              .set({ document })
              .where(and(eq(purchaseOrders.workspaceId, ws), eq(purchaseOrders.id, document.id)));
          else
            await tx
              .insert(purchaseOrders)
              .values({ workspaceId: ws, id: document.id, supplierId: document.supplierId, requestId: document.requestId, document });
        },
      });
    });
  }
  async salesTransaction<T>(ws: string, fn: (store: CrmStore) => Promise<T>): Promise<T> {
    if (this.locked) return fn(this);
    return this.db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'sales:' + ws}, 0))`);
      const db = tx as unknown as DbClient;
      return fn(new DrizzleCrmStore(db, new DrizzlePmStore(db), this.encryptionKey, this.directory, true));
    });
  }
  async moveCustomerActivities(ws: string, from: string, to: string) {
    await this.db
      .update(salesActivities)
      .set({ customerId: to, version: sql`${salesActivities.version}+1` })
      .where(and(eq(salesActivities.workspaceId, ws), eq(salesActivities.customerId, from)));
  }
  async hasPolicies(ws: string, ids: string[]) {
    const t = brokerageRecords;
    return !!(
      await this.db
        .select({ id: t.entityId })
        .from(t)
        .where(and(eq(t.workspaceId, ws), inArray(t.customerId, ids)))
        .limit(1)
    )[0];
  }
  async lockCustomers(ws: string, ids: string[]) {
    await this.db
      .select({ id: customers.id })
      .from(customers)
      .where(and(eq(customers.workspaceId, ws), inArray(customers.id, ids)))
      .orderBy(customers.id)
      .for('update');
  }
  async salesEntry(ws: string, key: string): Promise<SalesEntry | undefined> {
    const [row] = await this.db
      .select()
      .from(salesEntries)
      .where(and(eq(salesEntries.workspaceId, ws), eq(salesEntries.key, key)));
    return row?.data && recordAccess(ws) ? (await scopedSales(this, ws, [row.data]))[0] : row?.data;
  }
  async allSalesEntries(ws: string) {
    return scopedSales(
      this,
      ws,
      (await this.db.select({ data: salesEntries.data }).from(salesEntries).where(eq(salesEntries.workspaceId, ws))).map(r => r.data),
    );
  }
  async saveSalesEntry(workspaceId: string, key: string, data: SalesEntry) {
    await this.db
      .insert(salesEntries)
      .values({ workspaceId, key, data })
      .onConflictDoUpdate({ target: [salesEntries.workspaceId, salesEntries.key], set: { data } });
  }
  async createPipeline(workspaceId: string, name: string) {
    await this.ensureDefaultPipeline(workspaceId);
    const pipelineId = randomUUID();
    await this.db.insert(leadPipelines).values({ id: pipelineId, workspaceId, name });
    await this.db.insert(leadStages).values(DEFAULT_STAGES.map(s => ({ workspaceId, pipelineId, ...s })));
    return pipelineId;
  }
  async applyPipeline(workspaceId: string, { pipeline, stages, replacements }: PipelineChange) {
    const updated = await this.db
      .update(leadPipelines)
      .set({ name: pipeline.name, version: pipeline.version, archived: pipeline.archived })
      .where(and(eq(leadPipelines.workspaceId, workspaceId), eq(leadPipelines.id, pipeline.id), eq(leadPipelines.version, pipeline.version - 1)))
      .returning({ id: leadPipelines.id });
    ensure(updated.length, 'Pipeline changed');
    for (const stage of stages) {
      const { id, pipelineId, ...fields } = stage;
      await this.db
        .insert(leadStages)
        .values({ workspaceId, id, pipelineId, ...fields })
        .onConflictDoUpdate({ target: leadStages.id, set: fields });
    }
    for (const [old, stageId] of Object.entries(replacements)) {
      await this.db
        .update(leads)
        .set({ stageId })
        .where(and(eq(leads.workspaceId, workspaceId), eq(leads.stageId, old)));
      await this.db
        .update(webToLeadForms)
        .set({ defaultStageId: stageId })
        .where(and(eq(webToLeadForms.workspaceId, workspaceId), eq(webToLeadForms.defaultStageId, old)));
      await this.db.delete(leadStages).where(and(eq(leadStages.workspaceId, workspaceId), eq(leadStages.id, old)));
    }
  }
  async moveLead(ws: string, id: string, fromStageId: string, stage: LeadStageDto) {
    const rows = await this.db
      .update(leads)
      .set({ stageId: stage.id, pipelineId: stage.pipelineId, status: stageState(stage), updatedAt: new Date() })
      .where(and(eq(leads.workspaceId, ws), eq(leads.id, id), eq(leads.stageId, fromStageId)))
      .returning({ id: leads.id });
    return !!rows.length;
  }

  async listCustomerGroups(workspaceId: string): Promise<CustomerGroupDto[]> {
    const rows = await this.db.select().from(customerGroups).where(eq(customerGroups.workspaceId, workspaceId)).orderBy(asc(customerGroups.name));
    return [ALL_GROUP, ...rows.map(r => ({ id: r.id, name: r.name, color: r.color, description: r.description }))];
  }

  async createCustomerGroup(workspaceId: string, input: { name: string; color: string; description: string }): Promise<CustomerGroupDto> {
    const [r] = await this.db
      .insert(customerGroups)
      .values({ workspaceId, ...input })
      .returning();
    if (!r) throw new Error('Failed to create customer group');
    return { id: r.id, name: r.name, color: r.color, description: r.description };
  }

  async listInboxContacts(workspaceId: string) {
    const { id, customerId, firstName, lastName, email, phone, whatsappPhone, emailOptIn, whatsappOptIn, whatsappVerified } = contacts;
    return this.db
      .select({ id, customerId, firstName, lastName, email, phone, whatsappPhone, emailOptIn, whatsappOptIn, whatsappVerified })
      .from(contacts)
      .where(eq(contacts.workspaceId, workspaceId));
  }

  async listCampaignContacts(workspaceId: string): Promise<CampaignContact[]> {
    return this.db
      .select({
        id: contacts.id,
        customerId: contacts.customerId,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        email: contacts.email,
        emailOptIn: contacts.emailOptIn,
      })
      .from(contacts)
      .where(eq(contacts.workspaceId, workspaceId));
  }

  async listCustomers(workspaceId: string): Promise<CustomerDto[]> {
    if (recordAccess(workspaceId)) {
      const rows = await this.db
        .select()
        .from(customers)
        .where(and(eq(customers.workspaceId, workspaceId), ownerCondition(workspaceId)))
        .orderBy(desc(customers.createdAt));
      return rows.map(c => this.mapCustomerRow(c, 0, 0));
    }
    const [custRows, contactRows, projRows] = await Promise.all([
      this.db
        .select()
        .from(customers)
        .where(and(eq(customers.workspaceId, workspaceId), ownerCondition(workspaceId)))
        .orderBy(desc(customers.createdAt)),
      this.db
        .select({
          customerId: contacts.customerId,
          email: contacts.email,
          firstName: contacts.firstName,
          lastName: contacts.lastName,
        })
        .from(contacts)
        .where(eq(contacts.workspaceId, workspaceId)),
      this.db.select({ customerId: projects.customerId }).from(projects).where(eq(projects.workspaceId, workspaceId)),
    ]);

    const cCounts = new Map<string, number>();
    const cEmails = new Map<string, Set<string>>();
    const cNames = new Map<string, Set<string>>();
    for (const c of contactRows) {
      cCounts.set(c.customerId, (cCounts.get(c.customerId) ?? 0) + 1);
      const em = (c.email || '').trim().toLowerCase();
      if (em) {
        let set = cEmails.get(c.customerId);
        if (!set) {
          set = new Set();
          cEmails.set(c.customerId, set);
        }
        set.add(em);
      }
      const fullName = `${c.firstName || ''} ${c.lastName || ''}`.trim();
      if (fullName) {
        let set = cNames.get(c.customerId);
        if (!set) {
          set = new Set();
          cNames.set(c.customerId, set);
        }
        set.add(fullName);
      }
    }
    const pCounts = new Map<string, number>();
    for (const p of projRows) if (p.customerId) pCounts.set(p.customerId, (pCounts.get(p.customerId) ?? 0) + 1);

    return custRows.map(c =>
      this.mapCustomerRow(c, cCounts.get(c.id) ?? 0, pCounts.get(c.id) ?? 0, Array.from(cEmails.get(c.id) ?? []), Array.from(cNames.get(c.id) ?? [])),
    );
  }

  async findCustomersByEmail(workspaceId: string, emailQuery: string): Promise<CustomerDto[]> {
    const needle = emailQuery.trim().toLowerCase();
    if (!needle) return [];
    const all = await this.listCustomers(workspaceId);
    const exact: CustomerDto[] = [];
    const partial: CustomerDto[] = [];
    for (const c of all) {
      const custEmail = (c.email || '').trim().toLowerCase();
      const ctEmails = (c.contactEmails ?? []).map(e => e.trim().toLowerCase());
      if (custEmail === needle || ctEmails.includes(needle)) {
        exact.push(c);
      } else if (custEmail.includes(needle) || ctEmails.some(e => e.includes(needle))) {
        partial.push(c);
      }
    }
    return [...exact, ...partial];
  }

  private mapCustomerRow(
    c: typeof customers.$inferSelect,
    contactCount: number,
    projectCount: number,
    contactEmails: string[] = [],
    contactNames: string[] = [],
  ): CustomerDto {
    const rawCf = (c.customFieldsJson ?? {}) as Record<string, unknown>;
    const legacyJoined = typeof rawCf.__joinedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawCf.__joinedDate) ? rawCf.__joinedDate : null;
    const joinedDate = c.joinedDate ?? legacyJoined ?? c.createdAt.toISOString().slice(0, 10);
    const cf: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawCf)) {
      if (k !== '__joinedDate') cf[k] = v;
    }
    return maskCustomer({
      id: c.id,
      ownerId: c.ownerId,
      type: c.type as CustomerType,
      companyName: c.companyName,
      code: c.code,
      email: c.email,
      phone: c.phone,
      whatsappPhone: c.whatsappPhone,
      website: c.website,
      taxId: c.taxId,
      currency: c.currency,
      groupId: c.groupId,
      groupIds: [ALL_GROUP.id, ...(c.groupId ? [c.groupId] : []), ...c.additionalGroupIds],
      billingAddress: c.billingAddressJson as AddressDto,
      shippingAddress: c.shippingAddressJson as AddressDto,
      notes: c.notes,
      status: c.status as CustomerStatus,
      joinedDate,
      customFields: cf,
      contactCount,
      projectCount,
      contactEmails,
      contactNames,
      createdAt: c.createdAt.toISOString(),
    });
  }

  async getCustomer360(workspaceId: string, customerId: string): Promise<Customer360Payload | null> {
    if (recordAccess(workspaceId)) {
      const customer = await this.getCustomerById(workspaceId, customerId);
      return customer ? customerOnly(customer) : null;
    }
    const [[custRow], contactRows, vaultRows, projRows, expRows, actRows] = await Promise.all([
      this.db
        .select()
        .from(customers)
        .where(and(eq(customers.workspaceId, workspaceId), eq(customers.id, customerId)))
        .limit(1),
      this.db
        .select()
        .from(contacts)
        .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.customerId, customerId)))
        .orderBy(desc(contacts.isPrimary), asc(contacts.firstName)),
      this.db
        .select()
        .from(customerVaultItems)
        .where(and(eq(customerVaultItems.workspaceId, workspaceId), eq(customerVaultItems.customerId, customerId)))
        .orderBy(desc(customerVaultItems.createdAt)),
      this.db
        .select()
        .from(projects)
        .where(and(eq(projects.workspaceId, workspaceId), eq(projects.customerId, customerId))),
      this.db
        .select()
        .from(expenses)
        .where(and(eq(expenses.workspaceId, workspaceId), eq(expenses.customerId, customerId)))
        .orderBy(desc(expenses.expenseDate)),
      this.db
        .select()
        .from(activityLogs)
        .where(and(eq(activityLogs.workspaceId, workspaceId), eq(activityLogs.entityId, customerId)))
        .orderBy(desc(activityLogs.createdAt))
        .limit(30),
    ]);
    if (!custRow) return null;
    const customer = this.mapCustomerRow(custRow, contactRows.length, projRows.length);

    return {
      customer,
      contacts: contactRows.map(c => ({
        id: c.id,
        customerId: c.customerId,
        firstName: c.firstName,
        lastName: c.lastName,
        email: c.email,
        phone: c.phone,
        whatsappPhone: c.whatsappPhone,
        title: c.title,
        isPrimary: c.isPrimary,
        portalEnabled: c.portalEnabled,
        portalPermissions: c.portalPermissionsJson ?? {},
        hasPortalPassword: Boolean(c.portalPasswordHash),
        emailOptIn: c.emailOptIn,
        whatsappOptIn: c.whatsappOptIn,
        whatsappVerified: c.whatsappVerified,
        whatsappConsentAt: c.whatsappConsentAt,
        whatsappConsentSource: c.whatsappConsentSource,
        createdAt: c.createdAt.toISOString(),
      })),
      vaultItems: vaultRows.map(v => ({
        id: v.id,
        customerId: v.customerId,
        label: v.label,
        serverAddress: v.serverAddress,
        username: v.username,
        notes: v.notes,
        visibleToClient: v.visibleToClient,
        createdAt: v.createdAt.toISOString(),
      })),
      projects: projRows.map(p => ({
        id: p.id,
        key: p.key,
        name: p.name,
        status: p.status,
        billingType: p.billingType,
        dueDate: p.dueDate,
      })),
      expenses: expRows.map(e => this.mapExpenseRow(e)),
      activity: actRows.map(a => ({
        id: a.id,
        verb: a.verb,
        entityType: a.entityType,
        metadataJson: a.metadataJson,
        createdAt: a.createdAt.toISOString(),
      })),
    };
  }

  async createCustomer(workspaceId: string, actorId: string, input: Partial<CustomerDto> & { companyName: string }): Promise<CustomerDto> {
    const groups = await memberships(this, workspaceId, input);
    const joinedDateVal = typeof input.joinedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.joinedDate) ? input.joinedDate : null;
    const cleanCf: Record<string, unknown> = { ...(input.customFields ?? {}) };
    delete cleanCf.__joinedDate;

    const [c] = await this.db
      .insert(customers)
      .values({
        workspaceId,
        ownerId: actorId || null,
        type: input.type ?? 'company',
        companyName: input.companyName,
        code: input.code || makeCode(input.companyName),
        email: input.email ?? '',
        phone: input.phone ?? '',
        whatsappPhone: input.whatsappPhone ?? '',
        website: input.website ?? '',
        taxId: input.taxId ?? '',
        currency: (input.currency ?? 'NGN').toUpperCase(),
        groupId: groups.groupId,
        additionalGroupIds: groups.groupIds.slice(2),
        billingAddressJson: (input.billingAddress ?? {}) as Record<string, string>,
        shippingAddressJson: (input.shippingAddress ?? {}) as Record<string, string>,
        notes: input.notes ?? '',
        status: input.status ?? 'active',
        joinedDate: joinedDateVal,
        customFieldsJson: cleanCf,
      })
      .returning();
    if (!c) throw new Error('Failed to create customer');

    await this.db.insert(activityLogs).values({
      workspaceId,
      actorId,
      actorType: 'user',
      verb: 'created customer',
      entityType: 'customer',
      entityId: c.id,
      metadataJson: { name: c.companyName, code: c.code },
    });

    return this.mapCustomerRow(c, 0, 0);
  }

  async updateCustomer(workspaceId: string, customerId: string, patch: Partial<CustomerDto>): Promise<CustomerDto | null> {
    if (deniedFields(patch)) return null;
    const groups = patch.groupIds !== undefined || patch.groupId !== undefined ? await memberships(this, workspaceId, patch) : null;
    let nextCustomFields: Record<string, unknown> | undefined;
    if (patch.customFields !== undefined) {
      const [existing] = await this.db
        .select({ customFieldsJson: customers.customFieldsJson })
        .from(customers)
        .where(and(eq(customers.id, customerId), eq(customers.workspaceId, workspaceId), ownerCondition(workspaceId)))
        .limit(1);
      if (!existing) return null;
      nextCustomFields = {
        ...(existing.customFieldsJson ?? {}),
        ...patch.customFields,
      };
      delete nextCustomFields.__joinedDate;
    }

    const joinedDatePatch =
      patch.joinedDate !== undefined
        ? {
            joinedDate: typeof patch.joinedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(patch.joinedDate) ? patch.joinedDate : null,
          }
        : {};

    const [c] = await this.db
      .update(customers)
      .set({
        ...(patch.ownerId !== undefined ? { ownerId: patch.ownerId } : {}),
        ...(patch.type !== undefined ? { type: patch.type } : {}),
        ...(patch.companyName !== undefined ? { companyName: patch.companyName } : {}),
        ...(patch.code !== undefined ? { code: patch.code } : {}),
        ...(patch.email !== undefined ? { email: patch.email } : {}),
        ...(patch.phone !== undefined ? { phone: patch.phone } : {}),
        ...(patch.whatsappPhone !== undefined ? { whatsappPhone: patch.whatsappPhone } : {}),
        ...(patch.website !== undefined ? { website: patch.website } : {}),
        ...(patch.taxId !== undefined ? { taxId: patch.taxId } : {}),
        ...(patch.currency !== undefined ? { currency: patch.currency.toUpperCase() } : {}),
        ...(groups ? { groupId: groups.groupId, additionalGroupIds: groups.groupIds.slice(2) } : {}),
        ...(patch.billingAddress !== undefined ? { billingAddressJson: patch.billingAddress as Record<string, string> } : {}),
        ...(patch.shippingAddress !== undefined ? { shippingAddressJson: patch.shippingAddress as Record<string, string> } : {}),
        ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...joinedDatePatch,
        ...(nextCustomFields !== undefined ? { customFieldsJson: nextCustomFields } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(customers.id, customerId), eq(customers.workspaceId, workspaceId), ownerCondition(workspaceId)))
      .returning();
    if (!c) return null;
    const [cRows, pRows] = await Promise.all([
      this.db
        .select({ id: contacts.id })
        .from(contacts)
        .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.customerId, c.id))),
      this.db
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.workspaceId, workspaceId), eq(projects.customerId, c.id))),
    ]);
    return this.mapCustomerRow(c, cRows.length, pRows.length);
  }

  async deleteCustomer(workspaceId: string, customerId: string): Promise<boolean> {
    const del = await this.db
      .delete(customers)
      .where(and(eq(customers.id, customerId), eq(customers.workspaceId, workspaceId), ownerCondition(workspaceId)))
      .returning({ id: customers.id });
    return del.length > 0;
  }

  async createContact(workspaceId: string, customerId: string, input: Omit<ContactDto, 'id' | 'customerId' | 'createdAt'>): Promise<ContactDto | null> {
    const [cust] = await this.db
      .select({ id: customers.id })
      .from(customers)
      .where(and(eq(customers.id, customerId), eq(customers.workspaceId, workspaceId), ownerCondition(workspaceId)))
      .limit(1);
    if (!cust) return null;

    if (input.isPrimary) {
      await this.db
        .update(contacts)
        .set({ isPrimary: false })
        .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.customerId, customerId)));
    }

    const { portalPermissions, hasPortalPassword: _hp, ...restInput } = input;
    const [c] = await this.db
      .insert(contacts)
      .values({
        workspaceId,
        customerId,
        ...restInput,
        email: restInput.email.trim().toLowerCase(),
        ...(portalPermissions ? { portalPermissionsJson: portalPermissions } : {}),
      })
      .returning();
    if (!c) return null;
    return {
      id: c.id,
      customerId: c.customerId,
      firstName: c.firstName,
      lastName: c.lastName,
      email: c.email,
      phone: c.phone,
      whatsappPhone: c.whatsappPhone,
      title: c.title,
      isPrimary: c.isPrimary,
      portalEnabled: c.portalEnabled,
      portalPermissions: c.portalPermissionsJson ?? {},
      hasPortalPassword: Boolean(c.portalPasswordHash),
      emailOptIn: c.emailOptIn,
      whatsappOptIn: c.whatsappOptIn,
      whatsappVerified: c.whatsappVerified,
      whatsappConsentAt: c.whatsappConsentAt,
      whatsappConsentSource: c.whatsappConsentSource,
      createdAt: c.createdAt.toISOString(),
    };
  }

  async updateContact(workspaceId: string, contactId: string, patch: Partial<ContactDto>, protectPortalIdentity = false): Promise<ContactDto | null> {
    const [existing] = await this.db
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, contactId), eq(contacts.workspaceId, workspaceId)))
      .limit(1);
    if (!existing) return null;
    const guardedEmail = protectPortalIdentity && patch.email !== undefined;
    if (guardedEmail && patch.email !== existing.email && (existing.portalEnabled || existing.portalPasswordHash)) {
      throw new PortalIdentityPermissionError();
    }

    if (patch.isPrimary) {
      await this.db
        .update(contacts)
        .set({ isPrimary: false })
        .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.customerId, existing.customerId)));
    }

    const { id: _id, customerId: _cid, createdAt: _ca, portalPermissions, hasPortalPassword: _hp, ...safePatch } = patch;
    const [c] = await this.db
      .update(contacts)
      .set({
        ...safePatch,
        ...(safePatch.whatsappPhone !== undefined && safePatch.whatsappConsentAt === undefined
          ? {
              whatsappConsentAt: sql`case when ${contacts.whatsappPhone} is distinct from ${safePatch.whatsappPhone} then null else ${contacts.whatsappConsentAt} end`,
              whatsappConsentSource: sql`case when ${contacts.whatsappPhone} is distinct from ${safePatch.whatsappPhone} then null else ${contacts.whatsappConsentSource} end`,
            }
          : {}),
        ...(safePatch.whatsappPhone !== undefined && safePatch.whatsappVerified !== true
          ? {
              whatsappVerified: sql`case when ${contacts.whatsappPhone} is distinct from ${safePatch.whatsappPhone} then false else ${contacts.whatsappVerified} end`,
            }
          : {}),
        ...(portalPermissions !== undefined ? { portalPermissionsJson: portalPermissions } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(contacts.id, contactId),
          eq(contacts.workspaceId, workspaceId),
          guardedEmail ? or(eq(contacts.email, patch.email!), and(eq(contacts.portalEnabled, false), isNull(contacts.portalPasswordHash))) : undefined,
        ),
      )
      .returning();
    if (!c && guardedEmail) throw new PortalIdentityPermissionError();
    if (!c) return null;
    return {
      id: c.id,
      customerId: c.customerId,
      firstName: c.firstName,
      lastName: c.lastName,
      email: c.email,
      phone: c.phone,
      whatsappPhone: c.whatsappPhone,
      title: c.title,
      isPrimary: c.isPrimary,
      portalEnabled: c.portalEnabled,
      portalPermissions: c.portalPermissionsJson ?? {},
      hasPortalPassword: Boolean(c.portalPasswordHash),
      emailOptIn: c.emailOptIn,
      whatsappOptIn: c.whatsappOptIn,
      whatsappVerified: c.whatsappVerified,
      whatsappConsentAt: c.whatsappConsentAt,
      whatsappConsentSource: c.whatsappConsentSource,
      createdAt: c.createdAt.toISOString(),
    };
  }

  async deleteContact(workspaceId: string, contactId: string): Promise<boolean> {
    const del = await this.db
      .delete(contacts)
      .where(and(eq(contacts.id, contactId), eq(contacts.workspaceId, workspaceId)))
      .returning({ id: contacts.id });
    return del.length > 0;
  }

  async getContactAuthRecord(
    workspaceId: string,
    contactId: string,
  ): Promise<{ workspaceId: string; contact: ContactDto; portalPasswordHash: string | null } | null> {
    const [c] = await this.db
      .select()
      .from(contacts)
      .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.id, contactId)))
      .limit(1);
    if (!c) return null;
    return {
      workspaceId: c.workspaceId,
      portalPasswordHash: c.portalPasswordHash,
      contact: {
        id: c.id,
        customerId: c.customerId,
        firstName: c.firstName,
        lastName: c.lastName,
        email: c.email,
        phone: c.phone,
        whatsappPhone: c.whatsappPhone,
        title: c.title,
        isPrimary: c.isPrimary,
        portalEnabled: c.portalEnabled,
        portalPermissions: c.portalPermissionsJson ?? {},
        hasPortalPassword: Boolean(c.portalPasswordHash),
        emailOptIn: c.emailOptIn,
        whatsappOptIn: c.whatsappOptIn,
        whatsappVerified: c.whatsappVerified,
        whatsappConsentAt: c.whatsappConsentAt,
        whatsappConsentSource: c.whatsappConsentSource,
        createdAt: c.createdAt.toISOString(),
      },
    };
  }

  async findContactByEmailForPortal(email: string): Promise<{ workspaceId: string; contact: ContactDto; portalPasswordHash: string | null } | null> {
    const normalized = email.trim().toLowerCase();
    const [c] = await this.db.select().from(contacts).where(eq(contacts.email, normalized)).limit(1);
    if (!c) return null;
    return {
      workspaceId: c.workspaceId,
      portalPasswordHash: c.portalPasswordHash,
      contact: {
        id: c.id,
        customerId: c.customerId,
        firstName: c.firstName,
        lastName: c.lastName,
        email: c.email,
        phone: c.phone,
        whatsappPhone: c.whatsappPhone,
        title: c.title,
        isPrimary: c.isPrimary,
        portalEnabled: c.portalEnabled,
        portalPermissions: c.portalPermissionsJson ?? {},
        hasPortalPassword: Boolean(c.portalPasswordHash),
        emailOptIn: c.emailOptIn,
        whatsappOptIn: c.whatsappOptIn,
        whatsappVerified: c.whatsappVerified,
        whatsappConsentAt: c.whatsappConsentAt,
        whatsappConsentSource: c.whatsappConsentSource,
        createdAt: c.createdAt.toISOString(),
      },
    };
  }

  async savePortalPreferences(workspaceId: string, customerId: string, contactId: string, preferences: Partial<ClientPortalPreferencesDto>) {
    // Merge only this contact's keys in the database so simultaneous profile saves cannot overwrite siblings.
    const fields = customers.customFieldsJson;
    await this.db
      .update(customers)
      .set({
        customFieldsJson: sql`jsonb_set(${fields}, '{__portalPrefs}', coalesce(${fields}->'__portalPrefs', '{}'::jsonb) ||
        jsonb_build_object(${contactId}::text, coalesce(${fields}->'__portalPrefs'->${contactId}::text, '{}'::jsonb) || ${JSON.stringify(preferences)}::jsonb))`,
        updatedAt: new Date(),
      })
      .where(and(eq(customers.workspaceId, workspaceId), eq(customers.id, customerId)));
  }

  async updateContactPortalAccess(
    workspaceId: string,
    contactId: string,
    input: { portalEnabled?: boolean; portalPasswordHash?: string | null; portalPermissions?: Record<string, boolean> },
  ): Promise<ContactDto | null> {
    const [c] = await this.db
      .update(contacts)
      .set({
        portalEnabled: input.portalEnabled,
        ...(input.portalPasswordHash !== undefined ? { portalPasswordHash: input.portalPasswordHash } : {}),
        ...(input.portalPermissions !== undefined ? { portalPermissionsJson: input.portalPermissions } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(contacts.id, contactId),
          eq(contacts.workspaceId, workspaceId),
          input.portalEnabled === undefined ? eq(contacts.portalEnabled, true) : undefined,
        ),
      )
      .returning();
    if (!c) return null;
    return {
      id: c.id,
      customerId: c.customerId,
      firstName: c.firstName,
      lastName: c.lastName,
      email: c.email,
      phone: c.phone,
      whatsappPhone: c.whatsappPhone,
      title: c.title,
      isPrimary: c.isPrimary,
      portalEnabled: c.portalEnabled,
      portalPermissions: c.portalPermissionsJson ?? {},
      hasPortalPassword: Boolean(c.portalPasswordHash),
      emailOptIn: c.emailOptIn,
      whatsappOptIn: c.whatsappOptIn,
      whatsappVerified: c.whatsappVerified,
      whatsappConsentAt: c.whatsappConsentAt,
      whatsappConsentSource: c.whatsappConsentSource,
      createdAt: c.createdAt.toISOString(),
    };
  }

  async createVaultItem(
    workspaceId: string,
    customerId: string,
    actorId: string,
    input: { label: string; serverAddress: string; username: string; secret: string; notes: string; visibleToClient: boolean },
  ): Promise<CustomerVaultItemDto | null> {
    const [cust] = await this.db
      .select({ id: customers.id })
      .from(customers)
      .where(and(eq(customers.id, customerId), eq(customers.workspaceId, workspaceId), ownerCondition(workspaceId)))
      .limit(1);
    if (!cust) return null;

    const [v] = await this.db
      .insert(customerVaultItems)
      .values({
        workspaceId,
        customerId,
        label: input.label,
        serverAddress: input.serverAddress,
        username: input.username,
        secretEnc: encryptSecret(input.secret, this.encryptionKey),
        notes: input.notes,
        visibleToClient: input.visibleToClient,
        createdById: actorId,
      })
      .returning();
    if (!v) return null;
    return {
      id: v.id,
      customerId: v.customerId,
      label: v.label,
      serverAddress: v.serverAddress,
      username: v.username,
      notes: v.notes,
      visibleToClient: v.visibleToClient,
      createdAt: v.createdAt.toISOString(),
    };
  }

  async revealVaultSecret(workspaceId: string, itemId: string): Promise<{ secret: string } | null> {
    const [v] = await this.db
      .select()
      .from(customerVaultItems)
      .where(and(eq(customerVaultItems.id, itemId), eq(customerVaultItems.workspaceId, workspaceId)))
      .limit(1);
    if (!v) return null;
    return { secret: decryptSecret(v.secretEnc, this.encryptionKey) };
  }

  async deleteVaultItem(workspaceId: string, itemId: string): Promise<boolean> {
    const del = await this.db
      .delete(customerVaultItems)
      .where(and(eq(customerVaultItems.id, itemId), eq(customerVaultItems.workspaceId, workspaceId)))
      .returning({ id: customerVaultItems.id });
    return del.length > 0;
  }

  async listCustomFields(workspaceId: string, entityType?: CustomFieldEntity): Promise<CustomFieldDefinitionDto[]> {
    const rows = await this.db
      .select()
      .from(customFieldDefinitions)
      .where(
        entityType
          ? and(eq(customFieldDefinitions.workspaceId, workspaceId), eq(customFieldDefinitions.entityType, entityType))
          : eq(customFieldDefinitions.workspaceId, workspaceId),
      )
      .orderBy(asc(customFieldDefinitions.sortOrder), asc(customFieldDefinitions.createdAt));
    return rows.map(r => ({
      id: r.id,
      entityType: r.entityType as CustomFieldEntity,
      key: r.key,
      label: r.label,
      fieldType: r.fieldType as CustomFieldType,
      options: r.optionsJson,
      isRequired: r.isRequired,
      placeholder: r.placeholder,
      helpText: r.helpText,
      defaultValue: r.defaultValue,
      showInTable: r.showInTable,
      showInPortal: r.showInPortal,
      showOnPdf: r.showOnPdf,
      isActive: r.isActive,
      sortOrder: r.sortOrder,
    }));
  }

  async createCustomField(
    workspaceId: string,
    input: {
      entityType: CustomFieldEntity;
      key: string;
      label: string;
      fieldType: CustomFieldType;
      options: string[];
      isRequired: boolean;
      placeholder?: string;
      helpText?: string;
      defaultValue?: string;
      showInTable?: boolean;
      showInPortal?: boolean;
      showOnPdf?: boolean;
      isActive?: boolean;
      sortOrder?: number;
    },
  ): Promise<CustomFieldDefinitionDto> {
    const [r] = await this.db
      .insert(customFieldDefinitions)
      .values({
        workspaceId,
        entityType: input.entityType,
        key: input.key,
        label: input.label,
        fieldType: input.fieldType,
        optionsJson: input.options,
        isRequired: input.isRequired,
        placeholder: input.placeholder ?? '',
        helpText: input.helpText ?? '',
        defaultValue: input.defaultValue ?? '',
        showInTable: input.showInTable ?? false,
        showInPortal: input.showInPortal ?? false,
        showOnPdf: input.showOnPdf ?? false,
        isActive: input.isActive ?? true,
        sortOrder: input.sortOrder ?? 0,
      })
      .returning();
    if (!r) throw new Error('Failed to create custom field');
    return {
      id: r.id,
      entityType: r.entityType as CustomFieldEntity,
      key: r.key,
      label: r.label,
      fieldType: r.fieldType as CustomFieldType,
      options: r.optionsJson,
      isRequired: r.isRequired,
      placeholder: r.placeholder,
      helpText: r.helpText,
      defaultValue: r.defaultValue,
      showInTable: r.showInTable,
      showInPortal: r.showInPortal,
      showOnPdf: r.showOnPdf,
      isActive: r.isActive,
      sortOrder: r.sortOrder,
    };
  }

  async updateCustomField(
    workspaceId: string,
    fieldId: string,
    patch: Partial<{
      label: string;
      fieldType: CustomFieldType;
      options: string[];
      isRequired: boolean;
      placeholder: string;
      helpText: string;
      defaultValue: string;
      showInTable: boolean;
      showInPortal: boolean;
      showOnPdf: boolean;
      isActive: boolean;
      sortOrder: number;
    }>,
  ): Promise<CustomFieldDefinitionDto | null> {
    const { options, ...rest } = patch;
    const [r] = await this.db
      .update(customFieldDefinitions)
      .set({
        ...rest,
        ...(options !== undefined ? { optionsJson: options } : {}),
      })
      .where(and(eq(customFieldDefinitions.id, fieldId), eq(customFieldDefinitions.workspaceId, workspaceId)))
      .returning();
    if (!r) return null;
    return {
      id: r.id,
      entityType: r.entityType as CustomFieldEntity,
      key: r.key,
      label: r.label,
      fieldType: r.fieldType as CustomFieldType,
      options: r.optionsJson,
      isRequired: r.isRequired,
      placeholder: r.placeholder,
      helpText: r.helpText,
      defaultValue: r.defaultValue,
      showInTable: r.showInTable,
      showInPortal: r.showInPortal,
      showOnPdf: r.showOnPdf,
      isActive: r.isActive,
      sortOrder: r.sortOrder,
    };
  }

  async deleteCustomField(workspaceId: string, fieldId: string): Promise<boolean> {
    const del = await this.db
      .delete(customFieldDefinitions)
      .where(and(eq(customFieldDefinitions.id, fieldId), eq(customFieldDefinitions.workspaceId, workspaceId)))
      .returning({ id: customFieldDefinitions.id });
    return del.length > 0;
  }

  private async ensureDefaultPipeline(workspaceId: string) {
    let [pipeline] = await this.db
      .select()
      .from(leadPipelines)
      .where(eq(leadPipelines.workspaceId, workspaceId))
      .orderBy(desc(leadPipelines.isDefault), asc(leadPipelines.createdAt))
      .limit(1);
    if (!pipeline) {
      [pipeline] = await this.db.insert(leadPipelines).values({ workspaceId, name: 'Default Sales Pipeline', isDefault: true }).returning();
      if (!pipeline) throw new Error('Failed to create default pipeline');
      await this.db.insert(leadStages).values(DEFAULT_STAGES.map(s => ({ workspaceId, pipelineId: pipeline!.id, ...s })));
    }
    const existingSources = await this.db.select().from(leadSources).where(eq(leadSources.workspaceId, workspaceId));
    if (existingSources.length === 0) {
      await this.db.insert(leadSources).values(DEFAULT_SOURCES.map(name => ({ workspaceId, name })));
    }
    return pipeline;
  }

  async getPipelineBootstrap(workspaceId: string): Promise<PipelineBootstrapPayload> {
    if (!this.locked) {
      const [existing] = await this.db.select({ id: leadPipelines.id }).from(leadPipelines).where(eq(leadPipelines.workspaceId, workspaceId)).limit(1);
      if (!existing) return this.salesTransaction(workspaceId, tx => tx.getPipelineBootstrap(workspaceId));
    }
    const pipeline = await this.ensureDefaultPipeline(workspaceId);
    const [stagesRows, sourceRows, leadRows, formRows, pipelineRows] = await Promise.all([
      this.db.select().from(leadStages).where(eq(leadStages.workspaceId, workspaceId)).orderBy(asc(leadStages.sortOrder)),
      this.db.select().from(leadSources).where(eq(leadSources.workspaceId, workspaceId)).orderBy(asc(leadSources.name)),
      this.db.select().from(leads).where(eq(leads.workspaceId, workspaceId)).orderBy(asc(leads.sortOrder), desc(leads.createdAt)),
      this.db.select().from(webToLeadForms).where(eq(webToLeadForms.workspaceId, workspaceId)).orderBy(desc(webToLeadForms.createdAt)),
      this.db.select().from(leadPipelines).where(eq(leadPipelines.workspaceId, workspaceId)).orderBy(asc(leadPipelines.createdAt)),
    ]);

    return {
      pipelines: pipelineRows.map(({ id, name, version, archived }) => ({ id, name, version, archived })),
      pipeline: { id: pipeline.id, name: pipeline.name },
      stages: stagesRows
        .sort((a, b) => Number(b.pipelineId === pipeline.id) - Number(a.pipelineId === pipeline.id))
        .map(s => ({
          id: s.id,
          pipelineId: s.pipelineId,
          name: s.name,
          color: s.color,
          probability: s.probability,
          sortOrder: s.sortOrder,
          isWon: s.isWon,
          isLost: s.isLost,
        })),
      sources: sourceRows.map(s => ({ id: s.id, name: s.name })),
      leads: leadRows.map(l => ({
        id: l.id,
        pipelineId: l.pipelineId,
        stageId: l.stageId,
        sourceId: l.sourceId,
        assignedToId: l.assignedToId,
        name: l.name,
        company: l.company,
        email: l.email,
        phone: l.phone,
        whatsappPhone: l.whatsappPhone,
        valueMinor: l.valueMinor,
        currency: l.currency,
        status: l.status as LeadStatus,
        notes: l.notes,
        nextFollowUpAt: l.nextFollowUpAt?.toISOString() ?? null,
        convertedCustomerId: l.convertedCustomerId,
        convertedProjectId: l.convertedProjectId,
        customFields: l.customFieldsJson,
        sortOrder: l.sortOrder,
        createdAt: l.createdAt.toISOString(),
      })),
      forms: formRows.map(f => ({
        id: f.id,
        publicToken: f.publicToken,
        name: f.name,
        pipelineId: f.pipelineId,
        defaultStageId: f.defaultStageId,
        defaultSourceId: f.defaultSourceId,
        assignedToId: f.assignedToId,
        successMessage: f.successMessage,
        isActive: f.isActive,
        submissionCount: f.submissionCount,
        createdAt: f.createdAt.toISOString(),
      })),
    };
  }

  async createLeadStage(
    workspaceId: string,
    input: { pipelineId: string; name: string; color: string; probability: number; isWon: boolean; isLost: boolean },
  ): Promise<LeadStageDto> {
    if (!this.locked) return this.salesTransaction(workspaceId, tx => tx.createLeadStage(workspaceId, input));
    const rows = await this.db
      .update(leadPipelines)
      .set({ version: sql`${leadPipelines.version}+1` })
      .where(and(eq(leadPipelines.workspaceId, workspaceId), eq(leadPipelines.id, input.pipelineId), eq(leadPipelines.archived, false)))
      .returning();
    ensure(rows.length && !(input.isWon && input.isLost), 'Invalid stage or pipeline');
    const existing = await this.db.select().from(leadStages).where(eq(leadStages.pipelineId, input.pipelineId));
    const [s] = await this.db
      .insert(leadStages)
      .values({ workspaceId, ...input, sortOrder: existing.length + 1 })
      .returning();
    if (!s) throw new Error('Failed to create stage');
    return {
      id: s.id,
      pipelineId: s.pipelineId,
      name: s.name,
      color: s.color,
      probability: s.probability,
      sortOrder: s.sortOrder,
      isWon: s.isWon,
      isLost: s.isLost,
    };
  }

  async createLead(
    workspaceId: string,
    actorId: string | null,
    input: {
      pipelineId?: string;
      stageId: string;
      sourceId?: string | null;
      assignedToId?: string | null;
      name: string;
      company: string;
      email: string;
      phone: string;
      whatsappPhone: string;
      valueMinor: number;
      currency: string;
      notes: string;
      nextFollowUpAt?: string | null;
      customFields: Record<string, unknown>;
    },
  ): Promise<LeadDto | null> {
    if (!this.locked) return this.salesTransaction(workspaceId, tx => tx.createLead(workspaceId, actorId, input));
    if (input.assignedToId && this.directory)
      ensure(
        (await this.directory(workspaceId)).some(u => u.id === input.assignedToId && u.status === 'active' && can(u, 'leads:read')),
        'Unknown or inactive owner',
      );
    if (
      input.sourceId &&
      !(
        await this.db
          .select({ id: leadSources.id })
          .from(leadSources)
          .where(and(eq(leadSources.workspaceId, workspaceId), eq(leadSources.id, input.sourceId)))
      ).length
    )
      return null;
    const [stage] = await this.db
      .select()
      .from(leadStages)
      .where(and(eq(leadStages.id, input.stageId), eq(leadStages.workspaceId, workspaceId)))
      .limit(1);
    if (!stage || (input.pipelineId && input.pipelineId !== stage.pipelineId)) return null;

    const [pipeline] = await this.db
      .select()
      .from(leadPipelines)
      .where(and(eq(leadPipelines.id, stage.pipelineId), eq(leadPipelines.workspaceId, workspaceId)));
    if (!pipeline || pipeline.archived) return null;
    const status: LeadStatus = stage.isWon ? 'won' : stage.isLost ? 'lost' : 'open';
    const [l] = await this.db
      .insert(leads)
      .values({
        workspaceId,
        pipelineId: input.pipelineId ?? stage.pipelineId,
        stageId: stage.id,
        sourceId: input.sourceId ?? null,
        assignedToId: input.assignedToId ?? actorId,
        name: input.name,
        company: input.company,
        email: input.email,
        phone: input.phone,
        whatsappPhone: input.whatsappPhone,
        valueMinor: input.valueMinor,
        currency: input.currency.toUpperCase(),
        status,
        notes: input.notes,
        nextFollowUpAt: input.nextFollowUpAt ? new Date(input.nextFollowUpAt) : null,
        customFieldsJson: input.customFields,
      })
      .returning();
    if (!l) return null;
    const lead: LeadDto = {
      id: l.id,
      pipelineId: l.pipelineId,
      stageId: l.stageId,
      sourceId: l.sourceId,
      assignedToId: l.assignedToId,
      name: l.name,
      company: l.company,
      email: l.email,
      phone: l.phone,
      whatsappPhone: l.whatsappPhone,
      valueMinor: l.valueMinor,
      currency: l.currency,
      status: l.status as LeadStatus,
      notes: l.notes,
      nextFollowUpAt: l.nextFollowUpAt?.toISOString() ?? null,
      convertedCustomerId: l.convertedCustomerId,
      convertedProjectId: l.convertedProjectId,
      customFields: l.customFieldsJson,
      sortOrder: l.sortOrder,
      createdAt: l.createdAt.toISOString(),
    };
    return input.assignedToId
      ? lead
      : assignLead(this, workspaceId, lead, this.directory, async () => (await this.pmStore.getBootstrap(workspaceId, actorId ?? '')).teams);
  }

  async updateLead(workspaceId: string, leadId: string, patch: Partial<LeadDto>): Promise<LeadDto | null> {
    if (!this.locked) return this.salesTransaction(workspaceId, tx => tx.updateLead(workspaceId, leadId, patch));
    if (
      patch.sourceId &&
      !(
        await this.db
          .select({ id: leadSources.id })
          .from(leadSources)
          .where(and(eq(leadSources.workspaceId, workspaceId), eq(leadSources.id, patch.sourceId)))
      ).length
    )
      return null;
    const [pipeline] = await this.db
      .select({ id: leadPipelines.id, archived: leadPipelines.archived })
      .from(leads)
      .innerJoin(leadPipelines, eq(leadPipelines.id, leads.pipelineId))
      .where(and(eq(leads.id, leadId), eq(leads.workspaceId, workspaceId)));
    if (!pipeline || pipeline.archived || (patch.pipelineId && patch.pipelineId !== pipeline.id)) return null;
    let derivedStatus = patch.status;
    let pipelineId: string | undefined;
    if (patch.stageId) {
      const [stage] = await this.db
        .select()
        .from(leadStages)
        .where(and(eq(leadStages.id, patch.stageId), eq(leadStages.workspaceId, workspaceId)))
        .limit(1);
      if (!stage) return null;
      pipelineId = stage.pipelineId;
      derivedStatus ??= stage.isWon ? 'won' : stage.isLost ? 'lost' : 'open';
    }

    const [l] = await this.db
      .update(leads)
      .set({
        ...(patch.stageId !== undefined ? { stageId: patch.stageId } : {}),
        ...(patch.sourceId !== undefined ? { sourceId: patch.sourceId } : {}),
        ...(patch.assignedToId !== undefined ? { assignedToId: patch.assignedToId } : {}),
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.company !== undefined ? { company: patch.company } : {}),
        ...(patch.email !== undefined ? { email: patch.email } : {}),
        ...(patch.phone !== undefined ? { phone: patch.phone } : {}),
        ...(patch.whatsappPhone !== undefined ? { whatsappPhone: patch.whatsappPhone } : {}),
        ...(patch.valueMinor !== undefined ? { valueMinor: patch.valueMinor } : {}),
        ...(patch.currency !== undefined ? { currency: patch.currency.toUpperCase() } : {}),
        ...(derivedStatus !== undefined ? { status: derivedStatus } : {}),
        ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        ...(patch.nextFollowUpAt !== undefined ? { nextFollowUpAt: patch.nextFollowUpAt ? new Date(patch.nextFollowUpAt) : null } : {}),
        ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(leads.id, leadId), eq(leads.workspaceId, workspaceId), pipelineId ? eq(leads.pipelineId, pipelineId) : undefined))
      .returning();
    if (!l) return null;
    return {
      id: l.id,
      pipelineId: l.pipelineId,
      stageId: l.stageId,
      sourceId: l.sourceId,
      assignedToId: l.assignedToId,
      name: l.name,
      company: l.company,
      email: l.email,
      phone: l.phone,
      whatsappPhone: l.whatsappPhone,
      valueMinor: l.valueMinor,
      currency: l.currency,
      status: l.status as LeadStatus,
      notes: l.notes,
      nextFollowUpAt: l.nextFollowUpAt?.toISOString() ?? null,
      convertedCustomerId: l.convertedCustomerId,
      convertedProjectId: l.convertedProjectId,
      customFields: l.customFieldsJson,
      sortOrder: l.sortOrder,
      createdAt: l.createdAt.toISOString(),
    };
  }

  async deleteLead(workspaceId: string, leadId: string): Promise<boolean> {
    const del = await this.db
      .delete(leads)
      .where(and(eq(leads.id, leadId), eq(leads.workspaceId, workspaceId)))
      .returning({ id: leads.id });
    return del.length > 0;
  }

  async convertLead(
    workspaceId: string,
    leadId: string,
    actorId: string,
    opts: { createProject: boolean; projectName?: string; projectKey?: string },
  ): Promise<{ lead: LeadDto; customer: CustomerDto; projectId: string | null; repeated?: boolean } | null> {
    if (!this.locked) return this.salesTransaction(workspaceId, tx => tx.convertLead(workspaceId, leadId, actorId, opts));
    const boot = await this.getPipelineBootstrap(workspaceId);
    const existing = boot.leads.find(l => l.id === leadId);
    if (existing?.convertedCustomerId) {
      const customer = await this.getCustomerById(workspaceId, existing.convertedCustomerId);
      ensure(customer, 'Converted customer is unavailable');
      return { lead: existing, customer, projectId: existing.convertedProjectId, repeated: true };
    }
    if (!existing || boot.pipelines.find(p => p.id === existing.pipelineId)?.archived) return null;
    const [l] = await this.db
      .select()
      .from(leads)
      .where(and(eq(leads.id, leadId), eq(leads.workspaceId, workspaceId)))
      .limit(1);
    if (!l) return null;

    const companyName = l.company || l.name;
    const customer = await this.createCustomer(workspaceId, actorId, {
      type: l.company ? 'company' : 'individual',
      companyName,
      email: l.email,
      phone: l.phone,
      whatsappPhone: l.whatsappPhone,
      currency: l.currency,
      notes: l.notes,
    });

    if (l.email) {
      const parts = l.name.trim().split(/\s+/);
      await this.createContact(workspaceId, customer.id, {
        firstName: parts[0] || l.name,
        lastName: parts.slice(1).join(' '),
        email: l.email,
        phone: l.phone,
        whatsappPhone: l.whatsappPhone,
        title: 'Primary Contact',
        isPrimary: true,
        portalEnabled: false,
        emailOptIn: true,
        whatsappOptIn: true,
      });
    }

    let projectId: string | null = null;
    if (opts.createProject) {
      const pName = opts.projectName?.trim() || `${companyName} Onboarding`;
      const pKey = (opts.projectKey?.trim() || makeCode(companyName)).slice(0, 8);
      const proj = await this.pmStore.createProject(workspaceId, actorId, {
        name: pName,
        key: pKey,
        description: `Converted from lead "${l.name}".`,
        icon: 'folder-kanban',
        color: 'indigo',
        status: 'active',
        billingType: l.valueMinor > 0 ? 'fixed_rate' : 'project_hours',
        fixedRateMinor: l.valueMinor > 0 ? l.valueMinor : null,
        customerId: customer.id,
        isPrivate: false,
      });
      projectId = proj.id;
    }

    const [wonStage] = await this.db
      .select()
      .from(leadStages)
      .where(and(eq(leadStages.pipelineId, l.pipelineId), eq(leadStages.isWon, true)))
      .limit(1);

    const [updated] = await this.db
      .update(leads)
      .set({
        status: 'won',
        ...(wonStage ? { stageId: wonStage.id } : {}),
        convertedCustomerId: customer.id,
        convertedProjectId: projectId,
        updatedAt: new Date(),
      })
      .where(eq(leads.id, l.id))
      .returning();

    if (!updated) return null;
    return {
      customer,
      projectId,
      lead: {
        id: updated.id,
        pipelineId: updated.pipelineId,
        stageId: updated.stageId,
        sourceId: updated.sourceId,
        assignedToId: updated.assignedToId,
        name: updated.name,
        company: updated.company,
        email: updated.email,
        phone: updated.phone,
        whatsappPhone: updated.whatsappPhone,
        valueMinor: updated.valueMinor,
        currency: updated.currency,
        status: updated.status as LeadStatus,
        notes: updated.notes,
        nextFollowUpAt: updated.nextFollowUpAt?.toISOString() ?? null,
        convertedCustomerId: updated.convertedCustomerId,
        convertedProjectId: updated.convertedProjectId,
        customFields: updated.customFieldsJson,
        sortOrder: updated.sortOrder,
        createdAt: updated.createdAt.toISOString(),
      },
    };
  }

  async createWebToLeadForm(
    workspaceId: string,
    input: {
      name: string;
      pipelineId: string;
      defaultStageId: string;
      defaultSourceId?: string | null;
      assignedToId?: string | null;
      successMessage: string;
    },
  ): Promise<WebToLeadFormDto> {
    if (!this.locked) return this.salesTransaction(workspaceId, tx => tx.createWebToLeadForm(workspaceId, input));
    const boot = await this.getPipelineBootstrap(workspaceId);
    ensure(
      boot.pipelines.some(p => p.id === input.pipelineId && !p.archived) &&
        boot.stages.some(s => s.id === input.defaultStageId && s.pipelineId === input.pipelineId) &&
        (!input.defaultSourceId || boot.sources.some(s => s.id === input.defaultSourceId)),
      'Invalid form destination',
    );
    const [f] = await this.db
      .insert(webToLeadForms)
      .values({
        workspaceId,
        publicToken: generateOpaqueToken(16),
        name: input.name,
        pipelineId: input.pipelineId,
        defaultStageId: input.defaultStageId,
        defaultSourceId: input.defaultSourceId ?? null,
        assignedToId: input.assignedToId ?? null,
        successMessage: input.successMessage,
      })
      .returning();
    if (!f) throw new Error('Failed to create form');
    return {
      id: f.id,
      publicToken: f.publicToken,
      name: f.name,
      pipelineId: f.pipelineId,
      defaultStageId: f.defaultStageId,
      defaultSourceId: f.defaultSourceId,
      assignedToId: f.assignedToId,
      successMessage: f.successMessage,
      isActive: f.isActive,
      submissionCount: f.submissionCount,
      createdAt: f.createdAt.toISOString(),
    };
  }

  async getPublicWebForm(token: string) {
    const [f] = await this.db.select().from(webToLeadForms).where(eq(webToLeadForms.publicToken, token)).limit(1);
    if (!f || !f.isActive) return null;
    return { id: f.id, name: f.name, successMessage: f.successMessage };
  }

  async submitPublicWebForm(token: string, input: { requestId?: string; name: string; company: string; email: string; phone: string; notes: string }) {
    const [f] = await this.db.select().from(webToLeadForms).where(eq(webToLeadForms.publicToken, token)).limit(1);
    if (!f || !f.isActive) return null;

    if (!this.locked) return this.salesTransaction(f.workspaceId, tx => tx.submitPublicWebForm(token, input));
    const key = 'form:' + digest([f.id, input.requestId]);
    const fingerprint = digest([input.name, input.company, input.email, input.phone, input.notes]);
    const prior = input.requestId ? await this.salesEntry(f.workspaceId, key) : null;
    if (prior?.kind === 'submission') {
      ensure(prior.fingerprint === fingerprint, 'Idempotency key already used for another submission');
      const lead = (await this.getPipelineBootstrap(f.workspaceId)).leads.find(l => l.id === prior.leadId);
      return lead ? { lead, successMessage: f.successMessage } : null;
    }
    const lead = await this.createLead(f.workspaceId, null, {
      pipelineId: f.pipelineId,
      stageId: f.defaultStageId,
      sourceId: f.defaultSourceId,
      assignedToId: f.assignedToId,
      name: input.name,
      company: input.company,
      email: input.email,
      phone: input.phone,
      whatsappPhone: input.phone,
      valueMinor: 0,
      currency: 'NGN',
      notes: input.notes,
      customFields: { formId: f.id },
    });
    if (!lead) return null;
    if (input.requestId) await this.saveSalesEntry(f.workspaceId, key, { kind: 'submission', fingerprint, leadId: lead.id });

    await this.db
      .update(webToLeadForms)
      .set({ submissionCount: sql`${webToLeadForms.submissionCount}+1` })
      .where(eq(webToLeadForms.id, f.id));

    return { lead, successMessage: f.successMessage };
  }

  async listTimeEntries(workspaceId: string, projectId?: string): Promise<TimeEntryDto[]> {
    const rows = await this.db
      .select()
      .from(timeEntries)
      .where(projectId ? and(eq(timeEntries.workspaceId, workspaceId), eq(timeEntries.projectId, projectId)) : eq(timeEntries.workspaceId, workspaceId))
      .orderBy(desc(timeEntries.startedAt));
    return rows.map(e => ({
      id: e.id,
      projectId: e.projectId,
      taskId: e.taskId,
      userId: e.userId,
      description: e.description,
      startedAt: e.startedAt.toISOString(),
      endedAt: e.endedAt?.toISOString() ?? null,
      durationMinutes: e.durationMinutes,
      isBillable: e.isBillable,
      hourlyRateMinor: e.hourlyRateMinor,
      currency: e.currency,
      billedInvoiceId: e.billedInvoiceId,
      createdAt: e.createdAt.toISOString(),
    }));
  }

  async startTimer(
    workspaceId: string,
    userId: string,
    input: { projectId: string; taskId?: string | null; description: string; isBillable: boolean; hourlyRateMinor?: number | null },
  ): Promise<TimeEntryDto | null> {
    const [proj] = await this.db
      .select()
      .from(projects)
      .where(and(eq(projects.id, input.projectId), eq(projects.workspaceId, workspaceId)))
      .limit(1);
    if (!proj) return null;

    const [ws] = await this.db.select({ defaultCurrency: workspaces.defaultCurrency }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);

    const [e] = await this.db
      .insert(timeEntries)
      .values({
        workspaceId,
        projectId: proj.id,
        taskId: input.taskId ?? null,
        userId,
        description: input.description,
        startedAt: new Date(),
        endedAt: null,
        durationMinutes: 0,
        isBillable: input.isBillable,
        hourlyRateMinor: input.hourlyRateMinor ?? proj.hourlyRateMinor ?? null,
        currency: ws?.defaultCurrency ?? 'NGN',
      })
      .returning();
    if (!e) return null;
    return {
      id: e.id,
      projectId: e.projectId,
      taskId: e.taskId,
      userId: e.userId,
      description: e.description,
      startedAt: e.startedAt.toISOString(),
      endedAt: null,
      durationMinutes: 0,
      isBillable: e.isBillable,
      hourlyRateMinor: e.hourlyRateMinor,
      currency: e.currency,
      billedInvoiceId: e.billedInvoiceId,
      createdAt: e.createdAt.toISOString(),
    };
  }

  async stopTimer(workspaceId: string, userId: string, entryId: string): Promise<TimeEntryDto | null> {
    const [existing] = await this.db
      .select()
      .from(timeEntries)
      .where(and(eq(timeEntries.id, entryId), eq(timeEntries.workspaceId, workspaceId), eq(timeEntries.userId, userId)))
      .limit(1);
    if (!existing) return null;
    const endedAt = new Date();
    const durationMinutes = Math.max(1, Math.round((endedAt.getTime() - existing.startedAt.getTime()) / 60_000));
    const [e] = await this.db.update(timeEntries).set({ endedAt, durationMinutes, updatedAt: new Date() }).where(eq(timeEntries.id, existing.id)).returning();
    if (!e) return null;
    return {
      id: e.id,
      projectId: e.projectId,
      taskId: e.taskId,
      userId: e.userId,
      description: e.description,
      startedAt: e.startedAt.toISOString(),
      endedAt: e.endedAt?.toISOString() ?? null,
      durationMinutes: e.durationMinutes,
      isBillable: e.isBillable,
      hourlyRateMinor: e.hourlyRateMinor,
      currency: e.currency,
      billedInvoiceId: e.billedInvoiceId,
      createdAt: e.createdAt.toISOString(),
    };
  }

  async createManualTimeEntry(
    workspaceId: string,
    userId: string,
    input: {
      projectId: string;
      taskId?: string | null;
      description: string;
      startedAt: string;
      endedAt: string;
      durationMinutes: number;
      isBillable: boolean;
      hourlyRateMinor?: number | null;
      currency: string;
    },
  ): Promise<TimeEntryDto | null> {
    const [proj] = await this.db
      .select()
      .from(projects)
      .where(and(eq(projects.id, input.projectId), eq(projects.workspaceId, workspaceId)))
      .limit(1);
    if (!proj) return null;

    const [e] = await this.db
      .insert(timeEntries)
      .values({
        workspaceId,
        projectId: proj.id,
        taskId: input.taskId ?? null,
        userId,
        description: input.description,
        startedAt: new Date(input.startedAt),
        endedAt: new Date(input.endedAt),
        durationMinutes: input.durationMinutes,
        isBillable: input.isBillable,
        hourlyRateMinor: input.hourlyRateMinor ?? proj.hourlyRateMinor ?? null,
        currency: input.currency.toUpperCase(),
      })
      .returning();
    if (!e) return null;
    return {
      id: e.id,
      projectId: e.projectId,
      taskId: e.taskId,
      userId: e.userId,
      description: e.description,
      startedAt: e.startedAt.toISOString(),
      endedAt: e.endedAt?.toISOString() ?? null,
      durationMinutes: e.durationMinutes,
      isBillable: e.isBillable,
      hourlyRateMinor: e.hourlyRateMinor,
      currency: e.currency,
      billedInvoiceId: e.billedInvoiceId,
      createdAt: e.createdAt.toISOString(),
    };
  }

  async deleteTimeEntry(workspaceId: string, entryId: string): Promise<boolean> {
    const del = await this.db
      .delete(timeEntries)
      .where(and(eq(timeEntries.id, entryId), eq(timeEntries.workspaceId, workspaceId)))
      .returning({ id: timeEntries.id });
    return del.length > 0;
  }

  async listExpenseCategories(workspaceId: string): Promise<ExpenseCategoryDto[]> {
    let rows = await this.db.select().from(expenseCategories).where(eq(expenseCategories.workspaceId, workspaceId)).orderBy(asc(expenseCategories.name));
    if (rows.length === 0) {
      rows = await this.db
        .insert(expenseCategories)
        .values(DEFAULT_EXPENSE_CATS.map(c => ({ workspaceId, ...c })))
        .returning();
    }
    return rows.map(r => ({ id: r.id, name: r.name, color: r.color }));
  }

  async createExpenseCategory(workspaceId: string, input: { name: string; color: string }): Promise<ExpenseCategoryDto> {
    const [r] = await this.db
      .insert(expenseCategories)
      .values({ workspaceId, ...input })
      .returning();
    if (!r) throw new Error('Failed to create expense category');
    return { id: r.id, name: r.name, color: r.color };
  }

  private mapExpenseRow(e: typeof expenses.$inferSelect): ExpenseDto {
    return {
      id: e.id,
      historicalImport: e.historicalImport,
      purchase: e.purchase,
      approval: e.approval,
      decisions: e.decisions,
      dueOn: e.dueOn,
      vendorPayments: e.vendorPayments,
      bookedExchangeRateMicros: e.bookedExchangeRateMicros,
      categoryId: e.categoryId,
      customerId: e.customerId,
      projectId: e.projectId,
      userId: e.userId,
      vendor: e.vendor,
      title: e.title,
      notes: e.notes,
      amountMinor: e.amountMinor,
      taxRateId: e.taxRateId ?? null,
      taxName: e.taxName,
      taxRateBps: e.taxRateBps,
      taxAmountMinor: e.taxAmountMinor,
      taxInclusive: e.taxInclusive,
      currency: e.currency,
      expenseDate: e.expenseDate,
      postingAccountId: e.postingAccountId,
      bankAccountId: e.bankAccountId,
      paymentMode: e.paymentMode,
      reference: e.reference,
      status: e.status as ExpenseStatus,
      isBillable: e.isBillable,
      reimbursable: e.reimbursable,
      markupBps: e.markupBps,
      recurringFrequency: (e.recurringFrequency as ExpenseRecurringFrequency | null) ?? null,
      billedInvoiceId: e.billedInvoiceId,
      receiptFileName: e.receiptFileName,
      receiptUrl: e.receiptStorageKey ? `/api/v1/expenses/${e.id}/receipt` : null,
      approvedById: e.approvedById ?? null,
      approvedAt: e.approvedAt?.toISOString() ?? null,
      rejectionReason: e.rejectionReason,
      customFields: e.customFieldsJson ?? {},
      createdAt: e.createdAt.toISOString(),
    };
  }

  async getExpensePolicy(workspaceId: string, db: Pick<DbClient, 'select'> = this.db): Promise<ExpensePolicy> {
    const p = expenseApprovalPolicies;
    const [row] = await db.select({ version: p.version, bands: p.bands }).from(p).where(eq(p.workspaceId, workspaceId)).orderBy(desc(p.version)).limit(1);
    return row ?? emptyPolicy;
  }

  async saveExpensePolicy(workspaceId: string, actorId: string, policy: ExpensePolicy) {
    validatePolicy(policy, (await this.directory?.(workspaceId)) ?? []);
    const current = await this.getExpensePolicy(workspaceId);
    if (current.version !== policy.version) throw new ExpenseWorkflowError(409, 'Policy changed. Reload before saving.');
    const next = { bands: policy.bands, version: policy.version + 1 };
    const [saved] = await this.db
      .insert(expenseApprovalPolicies)
      .values({ ...next, workspaceId, createdBy: actorId })
      .onConflictDoNothing()
      .returning();
    if (!saved) throw new ExpenseWorkflowError(409, 'Policy changed. Reload before saving.');
    return next;
  }

  async remindExpenseApprovals(now = new Date()) {
    const iso = now.toISOString();
    const due = and(eq(expenses.status, 'submitted'), sql`${expenses.approval}->>'dueAt' <= ${iso} and ${expenses.approval}->>'remindedAt' is null`);
    const work = await this.db.selectDistinct({ id: expenses.workspaceId }).from(expenses).where(due).limit(30);
    let count = 0;
    for (const { id } of work) {
      const members = (await this.directory?.(id)) ?? [];
      count += await this.db.transaction(async tx => {
        const rows = await tx
          .select()
          .from(expenses)
          .where(and(eq(expenses.workspaceId, id), due))
          .limit(100)
          .for('update', { skipLocked: true });
        let sent = 0;
        for (const row of rows) {
          const recipients = reminderRecipients(row, members);
          if (!recipients.length) continue;
          await tx.insert(notifications).values(recipients.map(user => reminder(id, user, this.mapExpenseRow(row))));
          await tx
            .update(expenses)
            .set({ approval: { ...row.approval!, remindedAt: iso } })
            .where(eq(expenses.id, row.id));
          sent += recipients.length;
        }
        return sent;
      });
    }
    return count;
  }

  async listExpenses(workspaceId: string, filters?: { projectId?: string; customerId?: string; status?: ExpenseStatus }): Promise<ExpenseDto[]> {
    const conditions = [eq(expenses.workspaceId, workspaceId)];
    if (filters?.projectId) conditions.push(eq(expenses.projectId, filters.projectId));
    if (filters?.customerId) conditions.push(eq(expenses.customerId, filters.customerId));
    if (filters?.status) conditions.push(eq(expenses.status, filters.status));
    const rows = await this.db
      .select()
      .from(expenses)
      .where(and(...conditions))
      .orderBy(desc(expenses.expenseDate), desc(expenses.createdAt));
    return rows.map(e => this.mapExpenseRow(e));
  }

  async getExpense(workspaceId: string, expenseId: string): Promise<ExpenseDto | null> {
    const [e] = await this.db
      .select()
      .from(expenses)
      .where(and(eq(expenses.id, expenseId), eq(expenses.workspaceId, workspaceId)))
      .limit(1);
    return e ? this.mapExpenseRow(e) : null;
  }

  async createExpense(
    workspaceId: string,
    userId: string,
    input: {
      documentDraftId?: string;
      purchase?: PurchaseLink;
      categoryId?: string | null;
      customerId?: string | null;
      projectId?: string | null;
      vendor?: string;
      title: string;
      notes: string;
      amountMinor: number;
      taxRateId?: string | null;
      taxName?: string;
      taxRateBps?: number;
      taxInclusive?: boolean;
      currency: string;
      expenseDate: string;
      dueOn?: string | null;
      postingAccountId?: string | null;
      bankAccountId?: string | null;
      paymentMode: string;
      reference: string;
      status?: ExpenseStatus;
      isBillable: boolean;
      reimbursable?: boolean;
      markupBps?: number;
      recurringFrequency?: ExpenseRecurringFrequency | null;
      receiptFileName?: string | null;
      historicalImport?: boolean;
      customFields?: Record<string, unknown>;
    },
  ): Promise<ExpenseDto> {
    validateVendorBill(input);
    if (!(await validPaymentBank(this.db, workspaceId, input.bankAccountId, input.paymentMode)))
      throw new ExpenseWorkflowError(400, 'Choose a mapped bank for bank transfers.');
    const taxCalc = expenseTotals(input.amountMinor, input.taxRateBps ?? 0, Boolean(input.taxInclusive));
    const policy = (input.status ?? 'submitted') === 'submitted' ? await this.getExpensePolicy(workspaceId) : emptyPolicy;
    const approval = policy.bands.length
      ? startApproval(policy, (await this.directory?.(workspaceId)) ?? [], userId, userId, input.currency, taxCalc.totalMinor)
      : null;
    const [e] = await this.db
      .insert(expenses)
      .values({
        id: input.documentDraftId,
        workspaceId,
        userId,
        categoryId: input.categoryId ?? null,
        customerId: input.customerId ?? null,
        projectId: input.projectId ?? null,
        vendor: input.vendor ?? '',
        purchase: input.purchase,
        title: input.title,
        notes: input.notes,
        amountMinor: taxCalc.totalMinor,
        taxRateId: input.taxRateId ?? null,
        taxName: input.taxName ?? '',
        taxRateBps: input.taxRateBps ?? 0,
        taxAmountMinor: taxCalc.taxAmountMinor,
        taxInclusive: Boolean(input.taxInclusive),
        currency: input.currency.toUpperCase(),
        expenseDate: input.expenseDate,
        dueOn: input.paymentMode === 'accounts_payable' ? input.dueOn : null,
        postingAccountId: input.postingAccountId ?? null,
        bankAccountId: input.bankAccountId ?? null,
        paymentMode: input.paymentMode,
        reference: input.reference,
        approval,
        status: input.status ?? 'submitted',
        historicalImport: Boolean(input.historicalImport),
        isBillable: input.isBillable,
        reimbursable: Boolean(input.reimbursable),
        markupBps: input.markupBps ?? 0,
        recurringFrequency: input.recurringFrequency ?? null,
        receiptFileName: input.receiptFileName ?? null,
        customFieldsJson: input.customFields ?? {},
      })
      .returning();
    if (!e) throw new Error('Failed to create expense');
    return this.mapExpenseRow(e);
  }

  async updateExpense(
    workspaceId: string,
    expenseId: string,
    patch: Partial<{
      categoryId: string | null;
      customerId: string | null;
      projectId: string | null;
      vendor: string;
      title: string;
      notes: string;
      amountMinor: number;
      taxRateId: string | null;
      taxName: string;
      taxRateBps: number;
      taxInclusive: boolean;
      currency: string;
      expenseDate: string;
      dueOn?: string | null;
      postingAccountId?: string | null;
      bankAccountId?: string | null;
      paymentMode: string;
      reference: string;
      status: ExpenseStatus;
      isBillable: boolean;
      reimbursable: boolean;
      markupBps: number;
      recurringFrequency: ExpenseRecurringFrequency | null;
      billedInvoiceId: string | null;
      receiptFileName: string | null;
      customFields: Record<string, unknown>;
    }>,
    actorId?: string,
    revision?: ExpenseRevision,
  ): Promise<ExpenseDto | null> {
    return this.db.transaction(async tx => {
      const [existing] = await tx
        .select()
        .from(expenses)
        .where(and(eq(expenses.id, expenseId), eq(expenses.workspaceId, workspaceId)))
        .limit(1)
        .for('update');
      if (!existing) return null;

      if (existing.purchase) throw new ExpenseWorkflowError(409, 'Linked bills cannot be edited. Reject and replace the bill.');
      const { customFields, ...rest } = patch;
      if (patch.status !== undefined) throw new ExpenseWorkflowError(400, 'Use the expense approval action to change status');
      if (
        !revision &&
        (existing.status === 'approved' || existing.status === 'reimbursed') &&
        (customFields !== undefined || Object.keys(rest).some(key => key !== 'billedInvoiceId'))
      ) {
        throw new ExpenseWorkflowError(409, 'Posted expenses cannot be edited');
      }
      validateVendorBill({ ...existing, ...patch });
      if (!(await validPaymentBank(tx, workspaceId, { ...existing, ...patch }.bankAccountId, { ...existing, ...patch }.paymentMode)))
        throw new ExpenseWorkflowError(400, 'Choose a mapped bank for bank transfers.');
      const nextAmount = patch.amountMinor ?? existing.amountMinor - (existing.taxInclusive ? 0 : existing.taxAmountMinor);
      const nextBps = patch.taxRateBps ?? existing.taxRateBps;
      const nextIncl = patch.taxInclusive ?? existing.taxInclusive;
      const recalcTax = patch.amountMinor !== undefined || patch.taxRateBps !== undefined || patch.taxInclusive !== undefined;
      const taxCalc = recalcTax ? expenseTotals(nextAmount, nextBps, nextIncl) : null;

      if (revision) {
        const decision = revisionDecision(this.mapExpenseRow(existing), actorId, revision, {
          ...patch,
          ...(taxCalc ? { amountMinor: taxCalc.totalMinor, taxAmountMinor: taxCalc.taxAmountMinor } : {}),
        });
        const block = await correctionBlock(tx, workspaceId, 'expense', expenseId, existing.expenseDate);
        if (block) throw new ExpenseWorkflowError(409, block);
        // Reverse the approved values at their original exchange rate and bank before changing the draft.
        await tx
          .update(expenses)
          .set(decision)
          .where(and(eq(expenses.workspaceId, workspaceId), eq(expenses.id, expenseId)));
      }
      const [updated] = await tx
        .update(expenses)
        .set({
          ...rest,
          ...(revision ? { bookedExchangeRateMicros: null } : {}),
          ...(Object.keys(patch).length ? resetReview(existing, actorId) : {}),
          ...(rest.currency ? { currency: rest.currency.toUpperCase() } : {}),
          ...(taxCalc ? { amountMinor: taxCalc.totalMinor, taxAmountMinor: taxCalc.taxAmountMinor } : {}),
          ...(customFields !== undefined ? { customFieldsJson: customFields } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(expenses.id, expenseId), eq(expenses.workspaceId, workspaceId), eq(expenses.status, revision ? 'draft' : existing.status)))
        .returning();
      return updated ? this.mapExpenseRow(updated) : null;
    });
  }

  async recordExpenseVendorPayment(workspaceId: string, expenseId: string, actorId: string, input: ExpenseVendorPaymentInput) {
    const scope = and(eq(expenses.id, expenseId), eq(expenses.workspaceId, workspaceId));
    return this.db.transaction(async tx => {
      const [expense] = await tx.select().from(expenses).where(scope).for('update').limit(1);
      if (!expense) return null;
      const vendorPayments = recordVendorPayment(expense, actorId, input);
      if (!(await validPaymentBank(tx, workspaceId, input.bankAccountId, input.method)))
        throw new ExpenseWorkflowError(400, 'Choose a mapped bank for bank transfers.');
      if (vendorPayments === expense.vendorPayments) return this.mapExpenseRow(expense);
      const [updated] = await tx.update(expenses).set({ vendorPayments, updatedAt: new Date() }).where(scope).returning();
      return this.mapExpenseRow(updated!);
    });
  }

  async updateExpenseStatus(
    workspaceId: string,
    expenseId: string,
    actorId: string,
    status: ExpenseStatus,
    rejectionReason = '',
    reviewToken?: string,
    delegateId?: string,
    varianceReason?: string,
    approveNow?: boolean,
  ): Promise<{ expense: ExpenseDto; changed: boolean } | null> {
    const members = (await this.directory?.(workspaceId)) ?? [];
    const scope = and(eq(expenses.id, expenseId), eq(expenses.workspaceId, workspaceId));
    return this.db.transaction(async tx => {
      const [current] = await tx.select().from(expenses).where(scope).for('update').limit(1);
      if (!current) return null;
      const policy = status === 'submitted' && !delegateId ? await this.getExpensePolicy(workspaceId, tx) : emptyPolicy;
      const decision = expenseDecision(current, actorId, status, rejectionReason, policy, members, reviewToken, delegateId, varianceReason, approveNow);
      if (!decision) return { expense: this.mapExpenseRow(current), changed: false };
      const [updated] = await tx
        .update(expenses)
        .set({
          ...decision,
          ...(decision.status === 'approved' ? { approvedById: actorId, approvedAt: new Date() } : {}),
          updatedAt: new Date(),
        })
        .where(scope)
        .returning();
      return { expense: this.mapExpenseRow(updated!), changed: true };
    });
  }

  async attachExpenseReceipt(
    workspaceId: string,
    expenseId: string,
    receipt: { fileName: string; storageKey: string; mimeType: string; actorId?: string },
  ): Promise<ExpenseDto | null> {
    return this.db.transaction(async tx => {
      const [current] = await tx
        .select()
        .from(expenses)
        .where(and(eq(expenses.id, expenseId), eq(expenses.workspaceId, workspaceId)))
        .limit(1)
        .for('update');
      if (!current) return null;
      if (current.approval && ['approved', 'reimbursed'].includes(current.status)) throw new ExpenseWorkflowError(409, 'Posted expenses cannot be edited');
      const [updated] = await tx
        .update(expenses)
        .set({
          ...(current.approval ? resetReview(current, receipt.actorId) : {}),
          receiptFileName: receipt.fileName,
          receiptStorageKey: receipt.storageKey,
          receiptMimeType: receipt.mimeType,
          updatedAt: new Date(),
        })
        .where(and(eq(expenses.id, expenseId), eq(expenses.workspaceId, workspaceId)))
        .returning();
      return updated ? this.mapExpenseRow(updated) : null;
    });
  }

  async getExpenseReceiptMeta(workspaceId: string, expenseId: string): Promise<{ fileName: string; storageKey: string; mimeType: string } | null> {
    const [e] = await this.db
      .select({ fileName: expenses.receiptFileName, storageKey: expenses.receiptStorageKey, mimeType: expenses.receiptMimeType })
      .from(expenses)
      .where(and(eq(expenses.id, expenseId), eq(expenses.workspaceId, workspaceId)))
      .limit(1);
    if (!e || !e.storageKey) return null;
    return {
      fileName: e.fileName ?? 'receipt.bin',
      storageKey: e.storageKey,
      mimeType: e.mimeType ?? 'application/octet-stream',
    };
  }

  async deleteExpense(workspaceId: string, expenseId: string): Promise<boolean> {
    const scope = and(eq(expenses.id, expenseId), eq(expenses.workspaceId, workspaceId));
    return this.db.transaction(async tx => {
      const [expense] = await tx
        .select({ decisions: expenses.decisions, purchase: expenses.purchase, status: expenses.status, billed: expenses.billedInvoiceId })
        .from(expenses)
        .where(scope)
        .for('update');
      if (!expense) return false;
      if (expense.decisions?.some(d => d.revision) || expense.purchase || expense.status === 'approved' || expense.status === 'reimbursed' || expense.billed)
        throw new ExpenseWorkflowError(409, 'Posted or billed expenses cannot be deleted, including purchase order bills');
      await tx.delete(expenses).where(scope);
      return true;
    });
  }

  async getProjectFinancials(workspaceId: string, projectId: string): Promise<ProjectFinancialSummaryDto | null> {
    const [[proj], [ws], entries, expList] = await Promise.all([
      this.db
        .select()
        .from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
        .limit(1),
      this.db.select({ defaultCurrency: workspaces.defaultCurrency }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1),
      this.listTimeEntries(workspaceId, projectId),
      this.listExpenses(workspaceId, { projectId }),
    ]);
    if (!proj) return null;
    return computeFinancials(proj, ws?.defaultCurrency ?? 'NGN', entries, expList);
  }

  async getCustomerById(workspaceId: string, customerId: string): Promise<CustomerDto | null> {
    if (recordAccess(workspaceId)) {
      const [row] = await this.db
        .select()
        .from(customers)
        .where(and(eq(customers.id, customerId), eq(customers.workspaceId, workspaceId), ownerCondition(workspaceId)))
        .limit(1);
      return row ? this.mapCustomerRow(row, 0, 0) : null;
    }
    const [[c], contactRows] = await Promise.all([
      this.db
        .select()
        .from(customers)
        .where(and(eq(customers.id, customerId), eq(customers.workspaceId, workspaceId), ownerCondition(workspaceId)))
        .limit(1),
      this.db
        .select({ email: contacts.email, firstName: contacts.firstName, lastName: contacts.lastName })
        .from(contacts)
        .where(and(eq(contacts.customerId, customerId), eq(contacts.workspaceId, workspaceId))),
    ]);
    if (!c) return null;
    const contactEmails = Array.from(new Set(contactRows.map(ct => (ct.email || '').trim().toLowerCase()).filter(Boolean)));
    const contactNames = Array.from(new Set(contactRows.map(ct => `${ct.firstName || ''} ${ct.lastName || ''}`.trim()).filter(Boolean)));
    return this.mapCustomerRow(c, contactRows.length, 0, contactEmails, contactNames);
  }

  async markTimeEntriesBilled(workspaceId: string, entryIds: string[], invoiceId: string): Promise<TimeEntryDto[]> {
    if (entryIds.length === 0) return [];
    const updated = await this.db
      .update(timeEntries)
      .set({ billedInvoiceId: invoiceId, updatedAt: new Date() })
      .where(and(eq(timeEntries.workspaceId, workspaceId), inArray(timeEntries.id, entryIds), isNull(timeEntries.billedInvoiceId)))
      .returning();
    return updated.map(e => ({
      id: e.id,
      projectId: e.projectId,
      taskId: e.taskId,
      userId: e.userId,
      description: e.description,
      startedAt: e.startedAt.toISOString(),
      endedAt: e.endedAt?.toISOString() ?? null,
      durationMinutes: e.durationMinutes,
      isBillable: e.isBillable,
      hourlyRateMinor: e.hourlyRateMinor,
      currency: e.currency,
      billedInvoiceId: e.billedInvoiceId,
      createdAt: e.createdAt.toISOString(),
    }));
  }

  async markExpensesBilled(workspaceId: string, expenseIds: string[], invoiceId: string): Promise<ExpenseDto[]> {
    if (expenseIds.length === 0) return [];
    const updated = await this.db
      .update(expenses)
      .set({ billedInvoiceId: invoiceId, updatedAt: new Date() })
      .where(
        and(
          eq(expenses.workspaceId, workspaceId),
          inArray(expenses.id, expenseIds),
          inArray(expenses.status, ['approved', 'reimbursed']),
          isNull(expenses.billedInvoiceId),
        ),
      )
      .returning();
    return updated.map(e => this.mapExpenseRow(e));
  }
}

/** Deterministic in-memory CrmStore for fast API integration testing. */
export class MemoryCrmStore implements CrmStore {
  fx?: { store: import('./accounting-store.js').MemoryAccountingStore; currencies: import('./billing-store.js').BillingStore['listCurrencies'] };
  private async foreignRate(ws: string, currency: string) {
    if (!this.fx) return null;
    if (currency === (await this.pmStore.getBootstrap(ws, '')).workspace.defaultCurrency) return 1000000;
    const rate = (await this.fx.currencies(ws)).find(row => row.code === currency)?.exchangeRateMicros;
    if (!rate) throw new ExpenseWorkflowError(409, 'Configure an exchange rate for this expense currency before approval or payment.');
    return rate;
  }
  private captureExpense(e: ExpenseDto & { workspaceId: string }, payment?: ExpenseVendorPaymentInput, reverse = false) {
    if (!e.bookedExchangeRateMicros || !this.fx) return;
    const cash = (payment?.method ?? e.paymentMode) === 'cash' ? 'cash' : 'bank';
    const before = e.amountMinor - (e.vendorPayments ?? []).reduce((sum, p) => sum + p.amountMinor, 0);
    const after = before - (payment?.amountMinor ?? 0);
    const effects = payment
      ? [
          { account: 'payable', amount: String(payment.amountMinor), balanceBefore: String(-before), balanceAfter: String(-after) },
          {
            account: cash,
            amount: String(-payment.amountMinor),
            ...(payment.settlementRateMicros
              ? { rateMicros: String(payment.settlementRateMicros), allocationId: payment.requestId }
              : { balanceBefore: String(before), balanceAfter: String(after) }),
          },
        ]
      : e.status === 'reimbursed'
        ? [
            { account: 'reimbursement', amount: String(e.amountMinor) },
            { account: cash, amount: String(-e.amountMinor) },
          ]
        : [
            { account: 'expense', ...(e.postingAccountId ? { ledgerId: e.postingAccountId } : {}), amount: String(e.amountMinor - e.taxAmountMinor) },
            { account: 'taxReceivable', amount: String(e.taxAmountMinor) },
            { account: e.reimbursable ? 'reimbursement' : e.paymentMode === 'accounts_payable' ? 'payable' : cash, amount: String(-e.amountMinor) },
          ];
    if (reverse) for (const leg of effects) leg.amount = String(-Number(leg.amount));
    const selectedBank = payment ? payment.bankAccountId : e.bankAccountId;
    if (selectedBank) for (const leg of effects) if (leg.account === 'bank') Object.assign(leg, { ledgerId: selectedBank });
    this.fx.store.enqueue({
      id: randomUUID(),
      workspaceId: e.workspaceId,
      sourceId: e.id,
      sourceType: 'expense',
      voucher: payment?.reference || e.reference || 'EXP-' + e.id,
      currency: e.currency,
      postingDate: payment?.postingDate ?? (reverse || e.status === 'reimbursed' ? new Date().toISOString().slice(0, 10) : e.expenseDate),
      exchangeRateMicros: String(e.bookedExchangeRateMicros),
      effects,
      createdAt: new Date().toISOString(),
      processedAt: null,
      effectivePostingDate: null,
      error: null,
    });
  }

  private groups: Array<CustomerGroupDto & { workspaceId: string }> = [];
  private custs: Array<CustomerDto & { workspaceId: string }> = [];
  private contactsList: Array<ContactDto & { workspaceId: string; portalPasswordHash: string | null }> = [];

  privacyContacts(ws: string, id?: string) {
    return this.contactsList.filter(c => c.workspaceId === ws && (!id || c.id === id));
  }

  private vaultList: Array<CustomerVaultItemDto & { workspaceId: string; secretEnc: string }> = [];
  private customFields: Array<CustomFieldDefinitionDto & { workspaceId: string }> = [];
  private pipelines: Array<SalesPipeline & { workspaceId: string }> = [];
  private stages: Array<LeadStageDto & { workspaceId: string }> = [];
  private sources: Array<LeadSourceDto & { workspaceId: string }> = [];
  private leadsList: Array<LeadDto & { workspaceId: string }> = [];
  private formsList: Array<WebToLeadFormDto & { workspaceId: string }> = [];
  private timesList: Array<TimeEntryDto & { workspaceId: string }> = [];
  private expCats: Array<ExpenseCategoryDto & { workspaceId: string }> = [];
  private expList: Array<ExpenseDto & { workspaceId: string; receiptStorageKey?: string | null; receiptMimeType?: string | null }> = [];

  constructor(
    private readonly pmStore: PmStore,
    private readonly encryptionKey: string,
    private readonly directory?: Directory,
    private readonly locked = false,
  ) {}

  activityRows = new Map<string, typeof salesActivities.$inferSelect>();
  async moveCustomerActivities(ws: string, from: string, to: string) {
    for (const row of this.activityRows.values())
      if (row.workspaceId === ws && row.customerId === from) {
        row.customerId = to;
        row.version++;
      }
  }
  private salesData = new Map<string, SalesEntry>();
  private purchaseData = new Map<string, Pick<ProcurementData, 'suppliers' | 'orders'>>();
  private pendingPurchase = Promise.resolve();
  async procurementData(ws: string): Promise<ProcurementData> {
    const data = this.purchaseData.get(ws) ?? { suppliers: [], orders: [] };
    return {
      ...structuredClone(data),
      bills: this.expList.filter(e => e.workspaceId === ws && e.paymentMode === 'accounts_payable').map(e => this.stripMemExpense(e)),
    };
  }
  async purchaseTransaction<T>(ws: string, fn: (ctx: PurchaseTransaction) => Promise<T>): Promise<T> {
    const run = this.pendingPurchase.then(async () => {
      const data = await this.procurementData(ws);
      const result = await fn({
        store: this,
        data,
        saveSupplier: async profile => {
          data.suppliers.push(profile);
        },
        saveOrder: async order => {
          if (!data.orders.some(o => o.id === order.id)) data.orders.push(order);
        },
      });
      this.purchaseData.set(ws, structuredClone({ suppliers: data.suppliers, orders: data.orders }));
      return result;
    });
    this.pendingPurchase = run.then(
      () => {},
      () => {},
    );
    return run;
  }
  private pendingSales = Promise.resolve();
  async salesTransaction<T>(_ws: string, fn: (store: CrmStore) => Promise<T>): Promise<T> {
    if (this.locked) return fn(this);
    // Stage the changes so a failed operation has no visible partial writes.
    const run = this.pendingSales.then(async () => {
      const tx = new MemoryCrmStore(this.pmStore, this.encryptionKey, this.directory, true);
      const state = () => ({
        custs: this.custs,
        contactsList: this.contactsList,
        pipelines: this.pipelines,
        stages: this.stages,
        sources: this.sources,
        leadsList: this.leadsList,
        formsList: this.formsList,
        salesData: this.salesData,
        activityRows: this.activityRows,
      });
      const before = structuredClone(state());
      Object.assign(tx, this, structuredClone(before), { locked: true });
      const result = await fn(tx);
      for (const key of Object.keys(before) as (keyof typeof before)[]) {
        if (!isDeepStrictEqual(before[key], tx[key])) {
          ensure(isDeepStrictEqual(before[key], this[key]), 'Sales data changed. Retry the operation.');
        }
      }
      for (const key of Object.keys(before) as (keyof typeof before)[]) if (!isDeepStrictEqual(before[key], tx[key])) Object.assign(this, { [key]: tx[key] });
      return result;
    });
    this.pendingSales = run.then(
      () => {},
      () => {},
    );
    return run;
  }
  async hasPolicies(ws: string, ids: string[]) {
    return !!(await this.fx?.store.read(ws, 'configuration'))?.brokerage?.records?.some(r => r.customerId && ids.includes(r.customerId));
  }
  // Memory backups usually contain only workspace metadata. Carry the CRM
  // identities required by policy links, without any portal credentials.
  async restorePolicyCustomers(
    ws: string,
    ids: Set<string>,
    users: Map<string, string>,
    customers: Record<string, unknown>[],
    contacts: Record<string, unknown>[],
  ) {
    for (const row of customers) {
      const id = String(row.id);
      if (!ids.has(id)) continue;
      const ownerId = users.get(String(row.ownerId)) ?? null;
      let customer = this.custs.find(c => c.id === id && c.workspaceId === ws);
      if (!customer) {
        await this.createCustomer(ws, ownerId ?? '', { companyName: String(row.companyName) });
        customer = this.custs[0]!;
        customer.id = id;
      }
      Object.assign(customer, { companyName: String(row.companyName), currency: String(row.currency), status: String(row.status), ownerId });
    }
    for (const row of contacts) {
      const customerId = String(row.customerId);
      if (!ids.has(customerId) || this.contactsList.some(c => c.id === row.id && c.workspaceId === ws)) continue;
      this.contactsList.push({
        workspaceId: ws,
        id: String(row.id),
        customerId,
        firstName: String(row.firstName),
        lastName: String(row.lastName),
        email: '',
        phone: '',
        whatsappPhone: '',
        title: '',
        isPrimary: false,
        portalEnabled: false,
        portalPasswordHash: null,
        emailOptIn: false,
        whatsappOptIn: false,
        createdAt: new Date().toISOString(),
      });
    }
  }
  policyDirectory(ws: string) {
    return {
      customers: this.custs
        .filter(c => c.workspaceId === ws)
        .map(({ id, companyName, ownerId, status, currency }) => ({ id, companyName, ownerId: ownerId ?? null, status, currency })),
      contacts: this.contactsList
        .filter(c => c.workspaceId === ws)
        .map(({ id, customerId, firstName, lastName, email, portalEnabled, emailOptIn, whatsappOptIn, whatsappConsentAt, whatsappPhone }) => ({
          id,
          customerId,
          firstName,
          lastName,
          email,
          portalEnabled,
          emailOptIn,
          whatsappOptIn,
          whatsappPhone,
          whatsappConsentAt: whatsappConsentAt ?? null,
        })),
    };
  }
  async lockCustomers(_ws: string, _ids: string[]) {}
  async salesEntry(ws: string, key: string): Promise<SalesEntry | undefined> {
    const row = structuredClone(this.salesData.get(ws + ':' + key));
    return row && recordAccess(ws) ? (await scopedSales(this, ws, [row]))[0] : row;
  }
  async allSalesEntries(ws: string) {
    return scopedSales(this, ws, structuredClone([...this.salesData].filter(([key]) => key.startsWith(ws + ':')).map(([, data]) => data)));
  }
  async saveSalesEntry(ws: string, key: string, data: SalesEntry) {
    this.salesData.set(ws + ':' + key, structuredClone(data));
  }
  async createPipeline(workspaceId: string, name: string) {
    this.ensurePipeline(workspaceId);
    const pipelineId = randomUUID();
    this.pipelines.push({ id: pipelineId, workspaceId, name, archived: false, version: 1 });
    this.stages.push(...DEFAULT_STAGES.map(s => ({ workspaceId, pipelineId, id: randomUUID(), ...s })));
    return pipelineId;
  }
  async applyPipeline(workspaceId: string, { pipeline, stages, replacements }: PipelineChange) {
    const row = this.pipelines.find(p => p.workspaceId === workspaceId && p.id === pipeline.id);
    ensure(row && row.version === pipeline.version - 1, 'Pipeline changed');
    Object.assign(row, pipeline);
    this.stages = this.stages.filter(s => s.pipelineId !== pipeline.id).concat(stages.map(s => ({ ...s, workspaceId })));
    for (const l of this.leadsList) if (l.workspaceId === workspaceId) l.stageId = replacements[l.stageId] ?? l.stageId;
    for (const f of this.formsList) if (f.workspaceId === workspaceId) f.defaultStageId = replacements[f.defaultStageId] ?? f.defaultStageId;
  }
  async moveLead(ws: string, id: string, fromStageId: string, stage: LeadStageDto) {
    const l = this.leadsList.find(l => l.workspaceId === ws && l.id === id && l.stageId === fromStageId);
    if (!l) return false;
    Object.assign(l, { stageId: stage.id, pipelineId: stage.pipelineId, status: stageState(stage) });
    return true;
  }

  async listCustomerGroups(workspaceId: string) {
    return [ALL_GROUP, ...this.groups.filter(g => g.workspaceId === workspaceId).map(({ workspaceId: _w, ...g }) => g)];
  }

  async createCustomerGroup(workspaceId: string, input: { name: string; color: string; description: string }) {
    const g = { id: randomUUID(), workspaceId, ...input };
    this.groups.push(g);
    const { workspaceId: _w, ...dto } = g;
    return dto;
  }

  async listInboxContacts(workspaceId: string) {
    return this.contactsList
      .filter(c => c.workspaceId === workspaceId)
      .map(({ id, customerId, firstName, lastName, email, phone, whatsappPhone, emailOptIn, whatsappOptIn, whatsappVerified }) => ({
        id,
        customerId,
        firstName,
        lastName,
        email,
        phone,
        whatsappPhone,
        emailOptIn,
        whatsappOptIn,
        whatsappVerified,
      }));
  }

  async listCampaignContacts(workspaceId: string): Promise<CampaignContact[]> {
    return this.contactsList
      .filter(contact => contact.workspaceId === workspaceId)
      .map(({ id, customerId, firstName, lastName, email, emailOptIn }) => ({ id, customerId, firstName, lastName, email, emailOptIn }));
  }

  async listCustomers(workspaceId: string) {
    const boot = recordAccess(workspaceId) ? null : await this.pmStore.getBootstrap(workspaceId, '');
    return this.custs
      .filter(c => c.workspaceId === workspaceId && allowsOwner(recordAccess(workspaceId)?.customerOwners, c.ownerId))
      .map(({ workspaceId: _w, ...c }) => {
        if (!boot) return maskCustomer(c);
        const cts = this.contactsList.filter(ct => ct.workspaceId === workspaceId && ct.customerId === c.id);
        const contactEmails = Array.from(new Set(cts.map(ct => (ct.email || '').trim().toLowerCase()).filter(Boolean)));
        const contactNames = Array.from(new Set(cts.map(ct => `${ct.firstName || ''} ${ct.lastName || ''}`.trim()).filter(Boolean)));
        return maskCustomer({
          ...c,
          contactCount: cts.length,
          projectCount: boot.projects.filter(p => p.customerId === c.id).length,
          contactEmails,
          contactNames,
        });
      });
  }

  async findCustomersByEmail(workspaceId: string, emailQuery: string): Promise<CustomerDto[]> {
    const needle = emailQuery.trim().toLowerCase();
    if (!needle) return [];
    const all = await this.listCustomers(workspaceId);
    const exact: CustomerDto[] = [];
    const partial: CustomerDto[] = [];
    for (const c of all) {
      const custEmail = (c.email || '').trim().toLowerCase();
      const ctEmails = (c.contactEmails ?? []).map(e => e.trim().toLowerCase());
      if (custEmail === needle || ctEmails.includes(needle)) {
        exact.push(c);
      } else if (custEmail.includes(needle) || ctEmails.some(e => e.includes(needle))) {
        partial.push(c);
      }
    }
    return [...exact, ...partial];
  }

  async getCustomer360(workspaceId: string, customerId: string): Promise<Customer360Payload | null> {
    const list = await this.listCustomers(workspaceId);
    const customer = list.find(c => c.id === customerId);
    if (!customer) return null;
    if (recordAccess(workspaceId)) return customerOnly(customer);
    const boot = await this.pmStore.getBootstrap(workspaceId, '');
    return {
      customer,
      contacts: this.contactsList
        .filter(c => c.workspaceId === workspaceId && c.customerId === customerId)
        .map(({ workspaceId: _w, portalPasswordHash, ...c }) => ({
          ...c,
          portalPermissions: c.portalPermissions ?? {},
          hasPortalPassword: Boolean(portalPasswordHash),
        })),
      vaultItems: this.vaultList.filter(v => v.workspaceId === workspaceId && v.customerId === customerId).map(({ workspaceId: _w, secretEnc: _s, ...v }) => v),
      projects: boot.projects
        .filter(p => p.customerId === customerId)
        .map(p => ({ id: p.id, key: p.key, name: p.name, status: p.status, billingType: p.billingType, dueDate: p.dueDate })),
      expenses: this.expList.filter(e => e.workspaceId === workspaceId && e.customerId === customerId).map(({ workspaceId: _w, ...e }) => e),
      activity: [],
    };
  }

  async createCustomer(workspaceId: string, _actorId: string, input: Partial<CustomerDto> & { companyName: string }): Promise<CustomerDto> {
    const c = {
      id: randomUUID(),
      workspaceId,
      ownerId: _actorId || null,
      type: input.type ?? ('company' as CustomerType),
      companyName: input.companyName,
      code: input.code || makeCode(input.companyName),
      email: input.email ?? '',
      phone: input.phone ?? '',
      whatsappPhone: input.whatsappPhone ?? '',
      website: input.website ?? '',
      taxId: input.taxId ?? '',
      currency: (input.currency ?? 'NGN').toUpperCase(),
      ...(await memberships(this, workspaceId, input)),
      billingAddress: input.billingAddress ?? { street: '', city: '', state: '', postalCode: '', country: '' },
      shippingAddress: input.shippingAddress ?? { street: '', city: '', state: '', postalCode: '', country: '' },
      notes: input.notes ?? '',
      status: input.status ?? ('active' as CustomerStatus),
      joinedDate: input.joinedDate ?? new Date().toISOString().slice(0, 10),
      customFields: input.customFields ?? {},
      contactCount: 0,
      projectCount: 0,
      createdAt: new Date().toISOString(),
    };
    this.custs.unshift(c);
    const { workspaceId: _w, ...dto } = c;
    return maskCustomer(dto);
  }

  async updateCustomer(workspaceId: string, customerId: string, patch: Partial<CustomerDto>) {
    const c = this.custs.find(x => x.id === customerId && x.workspaceId === workspaceId);
    if (!c || deniedFields(patch) || !allowsOwner(recordAccess(workspaceId)?.customerOwners, c.ownerId)) return null;
    const groups = patch.groupIds !== undefined || patch.groupId !== undefined ? await memberships(this, workspaceId, patch) : {};
    Object.assign(c, patch, groups);
    const { workspaceId: _w, ...dto } = c;
    return maskCustomer(dto);
  }

  async deleteCustomer(workspaceId: string, customerId: string) {
    const before = this.custs.length;
    this.custs = this.custs.filter(
      c => !(c.id === customerId && c.workspaceId === workspaceId && allowsOwner(recordAccess(workspaceId)?.customerOwners, c.ownerId)),
    );
    return this.custs.length < before;
  }

  async createContact(workspaceId: string, customerId: string, input: Omit<ContactDto, 'id' | 'customerId' | 'createdAt'>) {
    if (!this.custs.some(c => c.id === customerId && c.workspaceId === workspaceId)) return null;
    if (input.isPrimary) {
      for (const ct of this.contactsList) if (ct.customerId === customerId) ct.isPrimary = false;
    }
    const c = {
      id: randomUUID(),
      workspaceId,
      customerId,
      ...input,
      email: input.email.trim().toLowerCase(),
      portalPermissions: input.portalPermissions ?? {},
      portalPasswordHash: null as string | null,
      hasPortalPassword: false,
      createdAt: new Date().toISOString(),
    };
    this.contactsList.push(c);
    const { workspaceId: _w, portalPasswordHash: _ph, ...dto } = c;
    return dto;
  }

  async updateContact(workspaceId: string, contactId: string, patch: Partial<ContactDto>, protectPortalIdentity = false) {
    const c = this.contactsList.find(x => x.id === contactId && x.workspaceId === workspaceId);
    if (!c) return null;
    if (protectPortalIdentity && patch.email !== undefined && patch.email !== c.email && (c.portalEnabled || c.portalPasswordHash)) {
      throw new PortalIdentityPermissionError();
    }
    if (patch.isPrimary) {
      for (const ct of this.contactsList) if (ct.customerId === c.customerId) ct.isPrimary = false;
    }
    if (patch.whatsappPhone !== undefined && patch.whatsappPhone !== c.whatsappPhone && patch.whatsappVerified !== true) {
      c.whatsappVerified = false;
    }
    if (patch.whatsappPhone !== undefined && patch.whatsappPhone !== c.whatsappPhone && patch.whatsappConsentAt === undefined) {
      c.whatsappConsentAt = null;
      c.whatsappConsentSource = null;
    }
    Object.assign(c, patch);
    if (patch.email) c.email = patch.email.trim().toLowerCase();
    const { workspaceId: _w, portalPasswordHash, ...dto } = c;
    return { ...dto, hasPortalPassword: Boolean(portalPasswordHash) };
  }

  async deleteContact(workspaceId: string, contactId: string) {
    const before = this.contactsList.length;
    this.contactsList = this.contactsList.filter(c => !(c.id === contactId && c.workspaceId === workspaceId));
    return this.contactsList.length < before;
  }

  async getContactAuthRecord(
    workspaceId: string,
    contactId: string,
  ): Promise<{ workspaceId: string; contact: ContactDto; portalPasswordHash: string | null } | null> {
    const c = this.contactsList.find(x => x.workspaceId === workspaceId && x.id === contactId);
    if (!c) return null;
    const { workspaceId: wsId, portalPasswordHash, ...dto } = c;
    return { workspaceId: wsId, portalPasswordHash, contact: { ...dto, hasPortalPassword: Boolean(portalPasswordHash) } };
  }

  async findContactByEmailForPortal(email: string): Promise<{ workspaceId: string; contact: ContactDto; portalPasswordHash: string | null } | null> {
    const normalized = email.trim().toLowerCase();
    const c = this.contactsList.find(x => x.email.toLowerCase() === normalized);
    if (!c) return null;
    const { workspaceId: wsId, portalPasswordHash, ...dto } = c;
    return { workspaceId: wsId, portalPasswordHash, contact: { ...dto, hasPortalPassword: Boolean(portalPasswordHash) } };
  }

  async savePortalPreferences(workspaceId: string, customerId: string, contactId: string, preferences: Partial<ClientPortalPreferencesDto>) {
    const customer = this.custs.find(c => c.workspaceId === workspaceId && c.id === customerId);
    if (!customer) return;
    const bag = customer.customFields?.__portalPrefs;
    customer.customFields = {
      ...customer.customFields,
      __portalPrefs: {
        ...(bag && typeof bag === 'object' ? bag : {}),
        [contactId]: { ...contactPortalPreferences(customer.customFields, contactId), ...preferences },
      },
    };
  }

  async updateContactPortalAccess(
    workspaceId: string,
    contactId: string,
    input: { portalEnabled?: boolean; portalPasswordHash?: string | null; portalPermissions?: Record<string, boolean> },
  ): Promise<ContactDto | null> {
    const c = this.contactsList.find(x => x.workspaceId === workspaceId && x.id === contactId);
    if (!c || (input.portalEnabled === undefined && !c.portalEnabled)) return null;
    if (input.portalEnabled !== undefined) c.portalEnabled = input.portalEnabled;
    if (input.portalPasswordHash !== undefined) c.portalPasswordHash = input.portalPasswordHash;
    if (input.portalPermissions !== undefined) c.portalPermissions = input.portalPermissions;
    c.hasPortalPassword = Boolean(c.portalPasswordHash);
    const { workspaceId: _w, portalPasswordHash: _ph, ...dto } = c;
    return dto;
  }

  async createVaultItem(
    workspaceId: string,
    customerId: string,
    _actorId: string,
    input: { label: string; serverAddress: string; username: string; secret: string; notes: string; visibleToClient: boolean },
  ) {
    if (!this.custs.some(c => c.id === customerId && c.workspaceId === workspaceId)) return null;
    const item = {
      id: randomUUID(),
      workspaceId,
      customerId,
      label: input.label,
      serverAddress: input.serverAddress,
      username: input.username,
      secretEnc: encryptSecret(input.secret, this.encryptionKey),
      notes: input.notes,
      visibleToClient: input.visibleToClient,
      createdAt: new Date().toISOString(),
    };
    this.vaultList.push(item);
    const { workspaceId: _w, secretEnc: _s, ...dto } = item;
    return dto;
  }

  async revealVaultSecret(workspaceId: string, itemId: string) {
    const v = this.vaultList.find(x => x.id === itemId && x.workspaceId === workspaceId);
    if (!v) return null;
    return { secret: decryptSecret(v.secretEnc, this.encryptionKey) };
  }

  async deleteVaultItem(workspaceId: string, itemId: string) {
    const before = this.vaultList.length;
    this.vaultList = this.vaultList.filter(v => !(v.id === itemId && v.workspaceId === workspaceId));
    return this.vaultList.length < before;
  }

  async listCustomFields(workspaceId: string, entityType?: CustomFieldEntity) {
    return this.customFields
      .filter(f => f.workspaceId === workspaceId && (!entityType || f.entityType === entityType))
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map(({ workspaceId: _w, ...f }) => f);
  }

  async createCustomField(
    workspaceId: string,
    input: {
      entityType: CustomFieldEntity;
      key: string;
      label: string;
      fieldType: CustomFieldType;
      options: string[];
      isRequired: boolean;
      placeholder?: string;
      helpText?: string;
      defaultValue?: string;
      showInTable?: boolean;
      showInPortal?: boolean;
      showOnPdf?: boolean;
      isActive?: boolean;
      sortOrder?: number;
    },
  ) {
    const f = {
      id: randomUUID(),
      workspaceId,
      entityType: input.entityType,
      key: input.key,
      label: input.label,
      fieldType: input.fieldType,
      options: input.options,
      isRequired: input.isRequired,
      placeholder: input.placeholder ?? '',
      helpText: input.helpText ?? '',
      defaultValue: input.defaultValue ?? '',
      showInTable: input.showInTable ?? false,
      showInPortal: input.showInPortal ?? false,
      showOnPdf: input.showOnPdf ?? false,
      isActive: input.isActive ?? true,
      sortOrder: input.sortOrder ?? this.customFields.length + 1,
    };
    this.customFields.push(f);
    const { workspaceId: _w, ...dto } = f;
    return dto;
  }

  async updateCustomField(
    workspaceId: string,
    fieldId: string,
    patch: Partial<{
      label: string;
      fieldType: CustomFieldType;
      options: string[];
      isRequired: boolean;
      placeholder: string;
      helpText: string;
      defaultValue: string;
      showInTable: boolean;
      showInPortal: boolean;
      showOnPdf: boolean;
      isActive: boolean;
      sortOrder: number;
    }>,
  ) {
    const f = this.customFields.find(x => x.id === fieldId && x.workspaceId === workspaceId);
    if (!f) return null;
    Object.assign(f, patch);
    const { workspaceId: _w, ...dto } = f;
    return dto;
  }

  async deleteCustomField(workspaceId: string, fieldId: string) {
    const before = this.customFields.length;
    this.customFields = this.customFields.filter(f => !(f.id === fieldId && f.workspaceId === workspaceId));
    return this.customFields.length < before;
  }

  private ensurePipeline(workspaceId: string) {
    let p = this.pipelines.find(x => x.workspaceId === workspaceId);
    if (!p) {
      p = { id: randomUUID(), workspaceId, name: 'Default Sales Pipeline', version: 1, archived: false };
      this.pipelines.push(p);
      for (const s of DEFAULT_STAGES) {
        this.stages.push({ id: randomUUID(), workspaceId, pipelineId: p.id, ...s });
      }
      for (const name of DEFAULT_SOURCES) {
        this.sources.push({ id: randomUUID(), workspaceId, name });
      }
    }
    return p;
  }

  async getPipelineBootstrap(workspaceId: string): Promise<PipelineBootstrapPayload> {
    const p = this.ensurePipeline(workspaceId);
    return {
      pipelines: this.pipelines.filter(x => x.workspaceId === workspaceId).map(({ workspaceId: _w, ...row }) => row),
      pipeline: { id: p.id, name: p.name },
      stages: this.stages
        .filter(s => s.workspaceId === workspaceId)
        .sort((a, b) => Number(b.pipelineId === p.id) - Number(a.pipelineId === p.id) || a.sortOrder - b.sortOrder)
        .map(({ workspaceId: _w, ...s }) => s),
      sources: this.sources.filter(s => s.workspaceId === workspaceId).map(({ workspaceId: _w, ...s }) => s),
      leads: this.leadsList.filter(l => l.workspaceId === workspaceId).map(({ workspaceId: _w, ...l }) => l),
      forms: this.formsList.filter(f => f.workspaceId === workspaceId).map(({ workspaceId: _w, ...f }) => f),
    };
  }

  async createLeadStage(workspaceId: string, input: { pipelineId: string; name: string; color: string; probability: number; isWon: boolean; isLost: boolean }) {
    if (!this.locked) return this.salesTransaction(workspaceId, tx => tx.createLeadStage(workspaceId, input));
    const pipeline = this.pipelines.find(p => p.id === input.pipelineId && p.workspaceId === workspaceId && !p.archived);
    ensure(pipeline && !(input.isWon && input.isLost), 'Invalid stage or pipeline');
    pipeline.version++;
    const s = { id: randomUUID(), workspaceId, ...input, sortOrder: this.stages.length + 1 };
    this.stages.push(s);
    const { workspaceId: _w, ...dto } = s;
    return dto;
  }

  async createLead(
    workspaceId: string,
    actorId: string | null,
    input: {
      pipelineId?: string;
      stageId: string;
      sourceId?: string | null;
      assignedToId?: string | null;
      name: string;
      company: string;
      email: string;
      phone: string;
      whatsappPhone: string;
      valueMinor: number;
      currency: string;
      notes: string;
      nextFollowUpAt?: string | null;
      customFields: Record<string, unknown>;
    },
  ): Promise<LeadDto | null> {
    if (!this.locked) return this.salesTransaction(workspaceId, tx => tx.createLead(workspaceId, actorId, input));
    if (input.assignedToId && this.directory)
      ensure(
        (await this.directory(workspaceId)).some(u => u.id === input.assignedToId && u.status === 'active' && can(u, 'leads:read')),
        'Unknown or inactive owner',
      );
    if (input.sourceId && !this.sources.some(s => s.id === input.sourceId && s.workspaceId === workspaceId)) return null;
    const st = this.stages.find(s => s.id === input.stageId && s.workspaceId === workspaceId);
    if (!st || !this.pipelines.some(p => p.id === st.pipelineId && !p.archived) || (input.pipelineId && input.pipelineId !== st.pipelineId)) return null;
    const l = {
      id: randomUUID(),
      workspaceId,
      pipelineId: input.pipelineId ?? st.pipelineId,
      stageId: st.id,
      sourceId: input.sourceId ?? null,
      assignedToId: input.assignedToId ?? actorId,
      name: input.name,
      company: input.company,
      email: input.email,
      phone: input.phone,
      whatsappPhone: input.whatsappPhone,
      valueMinor: input.valueMinor,
      currency: input.currency.toUpperCase(),
      status: (st.isWon ? 'won' : st.isLost ? 'lost' : 'open') as LeadStatus,
      notes: input.notes,
      nextFollowUpAt: input.nextFollowUpAt ?? null,
      convertedCustomerId: null,
      convertedProjectId: null,
      customFields: input.customFields,
      sortOrder: this.leadsList.length + 1,
      createdAt: new Date().toISOString(),
    };
    this.leadsList.unshift(l);
    const { workspaceId: _w, ...dto } = l;
    return input.assignedToId
      ? dto
      : assignLead(this, workspaceId, dto, this.directory, async () => (await this.pmStore.getBootstrap(workspaceId, actorId ?? '')).teams);
  }

  async updateLead(workspaceId: string, leadId: string, patch: Partial<LeadDto>): Promise<LeadDto | null> {
    if (!this.locked) return this.salesTransaction(workspaceId, tx => tx.updateLead(workspaceId, leadId, patch));
    if (patch.sourceId && !this.sources.some(s => s.id === patch.sourceId && s.workspaceId === workspaceId)) return null;
    const l = this.leadsList.find(x => x.id === leadId && x.workspaceId === workspaceId);
    if (!l) return null;
    if (!this.pipelines.some(p => p.id === l.pipelineId && !p.archived) || (patch.pipelineId && patch.pipelineId !== l.pipelineId)) return null;
    const stage = patch.stageId ? this.stages.find(s => s.id === patch.stageId && s.workspaceId === workspaceId && s.pipelineId === l.pipelineId) : undefined;
    if (patch.stageId && !stage) return null;
    Object.assign(l, patch);
    if (stage && !patch.status) {
      l.status = stage.isWon ? 'won' : stage.isLost ? 'lost' : 'open';
    }
    const { workspaceId: _w, ...dto } = l;
    return dto;
  }

  async deleteLead(workspaceId: string, leadId: string) {
    const before = this.leadsList.length;
    this.leadsList = this.leadsList.filter(l => !(l.id === leadId && l.workspaceId === workspaceId));
    return this.leadsList.length < before;
  }

  async convertLead(workspaceId: string, leadId: string, actorId: string, opts: { createProject: boolean; projectName?: string; projectKey?: string }) {
    if (!this.locked) return this.salesTransaction(workspaceId, tx => tx.convertLead(workspaceId, leadId, actorId, opts));
    const boot = await this.getPipelineBootstrap(workspaceId);
    const existing = boot.leads.find(l => l.id === leadId);
    if (existing?.convertedCustomerId) {
      const customer = await this.getCustomerById(workspaceId, existing.convertedCustomerId);
      ensure(customer, 'Converted customer is unavailable');
      return { lead: existing, customer, projectId: existing.convertedProjectId, repeated: true };
    }
    if (!existing || boot.pipelines.find(p => p.id === existing.pipelineId)?.archived) return null;
    const l = this.leadsList.find(x => x.id === leadId && x.workspaceId === workspaceId);
    if (!l) return null;
    const companyName = l.company || l.name;
    const customer = await this.createCustomer(workspaceId, actorId, {
      type: l.company ? 'company' : 'individual',
      companyName,
      email: l.email,
      phone: l.phone,
      whatsappPhone: l.whatsappPhone,
      currency: l.currency,
      notes: l.notes,
    });
    if (l.email) {
      const parts = l.name.trim().split(/\s+/);
      await this.createContact(workspaceId, customer.id, {
        firstName: parts[0] || l.name,
        lastName: parts.slice(1).join(' '),
        email: l.email,
        phone: l.phone,
        whatsappPhone: l.whatsappPhone,
        title: 'Primary Contact',
        isPrimary: true,
        portalEnabled: false,
        emailOptIn: true,
        whatsappOptIn: true,
      });
    }
    let projectId: string | null = null;
    if (opts.createProject) {
      const proj = await this.pmStore.createProject(workspaceId, actorId, {
        name: opts.projectName?.trim() || `${companyName} Onboarding`,
        key: (opts.projectKey?.trim() || makeCode(companyName)).slice(0, 8),
        description: `Converted from lead "${l.name}".`,
        icon: 'folder-kanban',
        color: 'indigo',
        status: 'active',
        billingType: l.valueMinor > 0 ? 'fixed_rate' : 'project_hours',
        fixedRateMinor: l.valueMinor > 0 ? l.valueMinor : null,
        customerId: customer.id,
        isPrivate: false,
      });
      projectId = proj.id;
    }
    const won = this.stages.find(s => s.pipelineId === l.pipelineId && s.isWon);
    if (won) l.stageId = won.id;
    l.status = 'won';
    l.convertedCustomerId = customer.id;
    l.convertedProjectId = projectId;
    const { workspaceId: _w, ...leadDto } = l;
    return { lead: leadDto, customer, projectId };
  }

  async createWebToLeadForm(
    workspaceId: string,
    input: {
      name: string;
      pipelineId: string;
      defaultStageId: string;
      defaultSourceId?: string | null;
      assignedToId?: string | null;
      successMessage: string;
    },
  ) {
    if (!this.locked) return this.salesTransaction(workspaceId, tx => tx.createWebToLeadForm(workspaceId, input));
    const boot = await this.getPipelineBootstrap(workspaceId);
    ensure(
      boot.pipelines.some(p => p.id === input.pipelineId && !p.archived) &&
        boot.stages.some(s => s.id === input.defaultStageId && s.pipelineId === input.pipelineId) &&
        (!input.defaultSourceId || boot.sources.some(s => s.id === input.defaultSourceId)),
      'Invalid form destination',
    );
    const f = {
      id: randomUUID(),
      workspaceId,
      publicToken: generateOpaqueToken(16),
      name: input.name,
      pipelineId: input.pipelineId,
      defaultStageId: input.defaultStageId,
      defaultSourceId: input.defaultSourceId ?? null,
      assignedToId: input.assignedToId ?? null,
      successMessage: input.successMessage,
      isActive: true,
      submissionCount: 0,
      createdAt: new Date().toISOString(),
    };
    this.formsList.unshift(f);
    const { workspaceId: _w, ...dto } = f;
    return dto;
  }

  async getPublicWebForm(token: string) {
    const f = this.formsList.find(x => x.publicToken === token && x.isActive);
    return f ? { id: f.id, name: f.name, successMessage: f.successMessage } : null;
  }

  async submitPublicWebForm(token: string, input: { requestId?: string; name: string; company: string; email: string; phone: string; notes: string }) {
    const f = this.formsList.find(x => x.publicToken === token && x.isActive);
    if (!f) return null;
    if (!this.locked) return this.salesTransaction(f.workspaceId, tx => tx.submitPublicWebForm(token, input));
    const key = 'form:' + digest([f.id, input.requestId]);
    const fingerprint = digest([input.name, input.company, input.email, input.phone, input.notes]);
    const prior = input.requestId ? await this.salesEntry(f.workspaceId, key) : null;
    if (prior?.kind === 'submission') {
      ensure(prior.fingerprint === fingerprint, 'Idempotency key already used for another submission');
      const lead = (await this.getPipelineBootstrap(f.workspaceId)).leads.find(l => l.id === prior.leadId);
      return lead ? { lead, successMessage: f.successMessage } : null;
    }
    const lead = await this.createLead(f.workspaceId, null, {
      pipelineId: f.pipelineId,
      stageId: f.defaultStageId,
      sourceId: f.defaultSourceId,
      assignedToId: f.assignedToId,
      name: input.name,
      company: input.company,
      email: input.email,
      phone: input.phone,
      whatsappPhone: input.phone,
      valueMinor: 0,
      currency: 'NGN',
      notes: input.notes,
      customFields: { formId: f.id },
    });
    if (!lead) return null;
    if (input.requestId) await this.saveSalesEntry(f.workspaceId, key, { kind: 'submission', fingerprint, leadId: lead.id });
    f.submissionCount++;
    return { lead, successMessage: f.successMessage };
  }

  async listTimeEntries(workspaceId: string, projectId?: string) {
    return this.timesList.filter(t => t.workspaceId === workspaceId && (!projectId || t.projectId === projectId)).map(({ workspaceId: _w, ...t }) => t);
  }

  async startTimer(
    workspaceId: string,
    userId: string,
    input: { projectId: string; taskId?: string | null; description: string; isBillable: boolean; hourlyRateMinor?: number | null },
  ) {
    const boot = await this.pmStore.getBootstrap(workspaceId, userId);
    const proj = boot.projects.find(p => p.id === input.projectId);
    if (!proj) return null;
    const now = new Date().toISOString();
    const e = {
      id: randomUUID(),
      workspaceId,
      projectId: proj.id,
      taskId: input.taskId ?? null,
      userId,
      description: input.description,
      startedAt: now,
      endedAt: null,
      durationMinutes: 0,
      isBillable: input.isBillable,
      hourlyRateMinor: input.hourlyRateMinor ?? proj.hourlyRateMinor ?? null,
      currency: boot.workspace.defaultCurrency,
      billedInvoiceId: null,
      createdAt: now,
    };
    this.timesList.unshift(e);
    const { workspaceId: _w, ...dto } = e;
    return dto;
  }

  async stopTimer(workspaceId: string, userId: string, entryId: string) {
    const e = this.timesList.find(x => x.id === entryId && x.workspaceId === workspaceId && x.userId === userId);
    if (!e) return null;
    const ended = new Date();
    e.endedAt = ended.toISOString();
    e.durationMinutes = Math.max(1, Math.round((ended.getTime() - new Date(e.startedAt).getTime()) / 60_000));
    const { workspaceId: _w, ...dto } = e;
    return dto;
  }

  async createManualTimeEntry(
    workspaceId: string,
    userId: string,
    input: {
      projectId: string;
      taskId?: string | null;
      description: string;
      startedAt: string;
      endedAt: string;
      durationMinutes: number;
      isBillable: boolean;
      hourlyRateMinor?: number | null;
      currency: string;
    },
  ) {
    const boot = await this.pmStore.getBootstrap(workspaceId, userId);
    const proj = boot.projects.find(p => p.id === input.projectId);
    if (!proj) return null;
    const e = {
      id: randomUUID(),
      workspaceId,
      projectId: proj.id,
      taskId: input.taskId ?? null,
      userId,
      description: input.description,
      startedAt: input.startedAt,
      endedAt: input.endedAt,
      durationMinutes: input.durationMinutes,
      isBillable: input.isBillable,
      hourlyRateMinor: input.hourlyRateMinor ?? proj.hourlyRateMinor ?? null,
      currency: input.currency.toUpperCase(),
      billedInvoiceId: null,
      createdAt: new Date().toISOString(),
    };
    this.timesList.unshift(e);
    const { workspaceId: _w, ...dto } = e;
    return dto;
  }

  async deleteTimeEntry(workspaceId: string, entryId: string) {
    const before = this.timesList.length;
    this.timesList = this.timesList.filter(t => !(t.id === entryId && t.workspaceId === workspaceId));
    return this.timesList.length < before;
  }

  async listExpenseCategories(workspaceId: string) {
    const existing = this.expCats.filter(c => c.workspaceId === workspaceId);
    if (existing.length === 0) {
      for (const c of DEFAULT_EXPENSE_CATS) {
        this.expCats.push({ id: randomUUID(), workspaceId, ...c });
      }
    }
    return this.expCats.filter(c => c.workspaceId === workspaceId).map(({ workspaceId: _w, ...c }) => c);
  }

  async createExpenseCategory(workspaceId: string, input: { name: string; color: string }) {
    const c = { id: randomUUID(), workspaceId, ...input };
    this.expCats.push(c);
    const { workspaceId: _w, ...dto } = c;
    return dto;
  }

  private stripMemExpense(e: ExpenseDto & { workspaceId: string; receiptStorageKey?: string | null; receiptMimeType?: string | null }): ExpenseDto {
    const { workspaceId: _w, receiptStorageKey, receiptMimeType: _m, ...dto } = e;
    return structuredClone({ ...dto, receiptUrl: receiptStorageKey ? `/api/v1/expenses/${e.id}/receipt` : null });
  }

  private policies = new Map<string, ExpensePolicy>();
  async getExpensePolicy(workspaceId: string) {
    return structuredClone(this.policies.get(workspaceId) ?? emptyPolicy);
  }
  async saveExpensePolicy(workspaceId: string, _actorId: string, policy: ExpensePolicy) {
    validatePolicy(policy, (await this.directory?.(workspaceId)) ?? []);
    if ((this.policies.get(workspaceId)?.version ?? 0) !== policy.version) throw new ExpenseWorkflowError(409, 'Policy changed. Reload before saving.');
    const next = { bands: policy.bands, version: policy.version + 1 };
    this.policies.set(workspaceId, structuredClone(next));
    return next;
  }
  async remindExpenseApprovals(now = new Date()) {
    const iso = now.toISOString();
    let sent = 0;
    for (const ws of new Set(this.expList.map(e => e.workspaceId))) {
      const members = (await this.directory?.(ws)) ?? [];
      for (const e of this.expList) {
        if (e.workspaceId !== ws || e.status !== 'submitted' || !e.approval || e.approval.remindedAt || e.approval.dueAt > iso) continue;
        const recipients = reminderRecipients(e, members);
        if (!recipients.length) continue;
        e.approval = { ...e.approval, remindedAt: iso };
        for (const id of recipients) await this.pmStore.createNotification(reminder(ws, id, e));
        sent += recipients.length;
      }
    }
    return sent;
  }

  async listExpenses(workspaceId: string, filters?: { projectId?: string; customerId?: string; status?: ExpenseStatus }) {
    return this.expList
      .filter(
        e =>
          e.workspaceId === workspaceId &&
          (!filters?.projectId || e.projectId === filters.projectId) &&
          (!filters?.customerId || e.customerId === filters.customerId) &&
          (!filters?.status || e.status === filters.status),
      )
      .map(e => this.stripMemExpense(e));
  }

  async getExpense(workspaceId: string, expenseId: string) {
    const e = this.expList.find(x => x.id === expenseId && x.workspaceId === workspaceId);
    return e ? this.stripMemExpense(e) : null;
  }

  async createExpense(
    workspaceId: string,
    userId: string,
    input: {
      documentDraftId?: string;
      purchase?: PurchaseLink;
      categoryId?: string | null;
      customerId?: string | null;
      projectId?: string | null;
      vendor?: string;
      title: string;
      notes: string;
      amountMinor: number;
      taxRateId?: string | null;
      taxName?: string;
      taxRateBps?: number;
      taxInclusive?: boolean;
      currency: string;
      expenseDate: string;
      dueOn?: string | null;
      postingAccountId?: string | null;
      bankAccountId?: string | null;
      paymentMode: string;
      reference: string;
      status?: ExpenseStatus;
      isBillable: boolean;
      reimbursable?: boolean;
      markupBps?: number;
      recurringFrequency?: ExpenseRecurringFrequency | null;
      receiptFileName?: string | null;
      historicalImport?: boolean;
      customFields?: Record<string, unknown>;
    },
  ) {
    const members = (await this.directory?.(workspaceId)) ?? [];
    validateVendorBill(input);
    if (!(await validPaymentBank(this.fx?.store, workspaceId, input.bankAccountId, input.paymentMode)))
      throw new ExpenseWorkflowError(400, 'Choose a mapped bank for bank transfers.');
    const taxCalc = expenseTotals(input.amountMinor, input.taxRateBps ?? 0, Boolean(input.taxInclusive));
    const e = {
      historicalImport: Boolean(input.historicalImport),
      id: input.documentDraftId ?? randomUUID(),
      workspaceId,
      userId,
      categoryId: input.categoryId ?? null,
      customerId: input.customerId ?? null,
      projectId: input.projectId ?? null,
      vendor: input.vendor ?? '',
      purchase: input.purchase,
      title: input.title,
      notes: input.notes,
      amountMinor: taxCalc.totalMinor,
      taxRateId: input.taxRateId ?? null,
      taxName: input.taxName ?? '',
      taxRateBps: input.taxRateBps ?? 0,
      taxAmountMinor: taxCalc.taxAmountMinor,
      taxInclusive: Boolean(input.taxInclusive),
      currency: input.currency.toUpperCase(),
      expenseDate: input.expenseDate,
      dueOn: input.paymentMode === 'accounts_payable' ? input.dueOn : null,
      vendorPayments: [],
      postingAccountId: input.postingAccountId ?? null,
      bankAccountId: input.bankAccountId ?? null,
      paymentMode: input.paymentMode,
      reference: input.reference,
      approval:
        (input.status ?? 'submitted') === 'submitted'
          ? startApproval(this.policies.get(workspaceId) ?? emptyPolicy, members, userId, userId, input.currency, taxCalc.totalMinor)
          : null,
      status: input.status ?? ('submitted' as ExpenseStatus),
      isBillable: input.isBillable,
      reimbursable: Boolean(input.reimbursable),
      markupBps: input.markupBps ?? 0,
      recurringFrequency: input.recurringFrequency ?? null,
      billedInvoiceId: null,
      receiptFileName: input.receiptFileName ?? null,
      receiptStorageKey: null as string | null,
      receiptMimeType: null as string | null,
      approvedById: null as string | null,
      approvedAt: null as string | null,
      rejectionReason: '',
      customFields: input.customFields ?? {},
      createdAt: new Date().toISOString(),
    };
    if (e.status === 'approved' && !input.historicalImport) {
      Object.assign(e, { bookedExchangeRateMicros: await this.foreignRate(workspaceId, e.currency) });
      this.captureExpense(e);
    }
    this.expList.unshift(e);
    return this.stripMemExpense(e);
  }

  async updateExpense(
    workspaceId: string,
    expenseId: string,
    patch: Partial<{
      categoryId: string | null;
      customerId: string | null;
      projectId: string | null;
      vendor: string;
      title: string;
      notes: string;
      amountMinor: number;
      taxRateId: string | null;
      taxName: string;
      taxRateBps: number;
      taxInclusive: boolean;
      currency: string;
      expenseDate: string;
      dueOn?: string | null;
      postingAccountId?: string | null;
      bankAccountId?: string | null;
      paymentMode: string;
      reference: string;
      status: ExpenseStatus;
      isBillable: boolean;
      reimbursable: boolean;
      markupBps: number;
      recurringFrequency: ExpenseRecurringFrequency | null;
      billedInvoiceId: string | null;
      receiptFileName: string | null;
      customFields: Record<string, unknown>;
    }>,
    actorId?: string,
    revision?: ExpenseRevision,
  ) {
    const e = this.expList.find(x => x.id === expenseId && x.workspaceId === workspaceId);
    if (!e) return null;
    if (e.purchase) throw new ExpenseWorkflowError(409, 'Linked bills cannot be edited. Reject and replace the bill.');
    if (patch.status !== undefined) throw new ExpenseWorkflowError(400, 'Use the expense approval action to change status');
    if (!revision && (e.status === 'approved' || e.status === 'reimbursed') && Object.keys(patch).some(key => key !== 'billedInvoiceId')) {
      throw new ExpenseWorkflowError(409, 'Posted expenses cannot be edited');
    }
    const recalcTax = patch.amountMinor !== undefined || patch.taxRateBps !== undefined || patch.taxInclusive !== undefined;
    validateVendorBill({ ...e, ...patch });
    if (!(await validPaymentBank(this.fx?.store, workspaceId, { ...e, ...patch }.bankAccountId, { ...e, ...patch }.paymentMode)))
      throw new ExpenseWorkflowError(400, 'Choose a mapped bank for bank transfers.');
    const base = patch.amountMinor ?? e.amountMinor - (e.taxInclusive ? 0 : e.taxAmountMinor);
    const calc = recalcTax ? expenseTotals(base, patch.taxRateBps ?? e.taxRateBps, patch.taxInclusive ?? e.taxInclusive) : null;
    if (revision) {
      const block = await correctionBlock(this.fx?.store, workspaceId, 'expense', expenseId, e.expenseDate);
      if (block) throw new ExpenseWorkflowError(409, block);
      const decision = revisionDecision(e, actorId, revision, {
        ...patch,
        ...(calc ? { amountMinor: calc.totalMinor, taxAmountMinor: calc.taxAmountMinor } : {}),
      });
      this.captureExpense(e, undefined, true);
      Object.assign(e, decision, { bookedExchangeRateMicros: null });
    }
    Object.assign(e, patch, Object.keys(patch).length ? resetReview(e, actorId) : {});
    if (patch.currency) e.currency = patch.currency.toUpperCase();
    if (calc) {
      e.amountMinor = calc.totalMinor;
      e.taxAmountMinor = calc.taxAmountMinor;
    }
    return this.stripMemExpense(e);
  }

  async recordExpenseVendorPayment(workspaceId: string, expenseId: string, actorId: string, input: ExpenseVendorPaymentInput) {
    const expense = this.expList.find(row => row.workspaceId === workspaceId && row.id === expenseId);
    if (!expense) return null;
    const history = recordVendorPayment(expense, actorId, input);
    if (!(await validPaymentBank(this.fx?.store, workspaceId, input.bankAccountId, input.method)))
      throw new ExpenseWorkflowError(400, 'Choose a mapped bank for bank transfers.');
    if (history !== expense.vendorPayments) this.captureExpense(expense, input);
    expense.vendorPayments = history;
    return this.stripMemExpense(expense);
  }

  async updateExpenseStatus(
    workspaceId: string,
    expenseId: string,
    actorId: string,
    status: ExpenseStatus,
    rejectionReason = '',
    reviewToken?: string,
    delegateId?: string,
    varianceReason?: string,
    approveNow?: boolean,
  ) {
    const members = (await this.directory?.(workspaceId)) ?? [];
    const e = this.expList.find(x => x.id === expenseId && x.workspaceId === workspaceId);
    if (!e) return null;
    const rate = status === 'approved' || approveNow ? await this.foreignRate(workspaceId, e.currency) : null;
    const decision = expenseDecision(
      e,
      actorId,
      status,
      rejectionReason,
      this.policies.get(workspaceId) ?? emptyPolicy,
      members,
      reviewToken,
      delegateId,
      varianceReason,
      approveNow,
    );
    if (!decision) return { expense: this.stripMemExpense(e), changed: false };
    Object.assign(e, decision);
    if (decision.status === 'approved') e.bookedExchangeRateMicros = rate;
    if (decision.status === 'approved' || decision.status === 'reimbursed') this.captureExpense(e);
    if (decision.status === 'approved') {
      e.approvedById = actorId;
      e.approvedAt = decision.decisions.at(-1)!.at;
    }
    return { expense: this.stripMemExpense(e), changed: true };
  }

  async attachExpenseReceipt(workspaceId: string, expenseId: string, receipt: { fileName: string; storageKey: string; mimeType: string; actorId?: string }) {
    const e = this.expList.find(x => x.id === expenseId && x.workspaceId === workspaceId);
    if (!e) return null;
    if (e.approval && ['approved', 'reimbursed'].includes(e.status)) throw new ExpenseWorkflowError(409, 'Posted expenses cannot be edited');
    if (e.approval) Object.assign(e, resetReview(e, receipt.actorId));
    e.receiptFileName = receipt.fileName;
    e.receiptStorageKey = receipt.storageKey;
    e.receiptMimeType = receipt.mimeType;
    return this.stripMemExpense(e);
  }

  async getExpenseReceiptMeta(workspaceId: string, expenseId: string) {
    const e = this.expList.find(x => x.id === expenseId && x.workspaceId === workspaceId);
    if (!e || !e.receiptStorageKey) return null;
    return {
      fileName: e.receiptFileName ?? 'receipt.bin',
      storageKey: e.receiptStorageKey,
      mimeType: e.receiptMimeType ?? 'application/octet-stream',
    };
  }

  async deleteExpense(workspaceId: string, expenseId: string) {
    const expense = this.expList.find(row => row.workspaceId === workspaceId && row.id === expenseId);
    if (
      expense &&
      (expense.decisions?.some(d => d.revision) ||
        expense.purchase ||
        expense.status === 'approved' ||
        expense.status === 'reimbursed' ||
        expense.billedInvoiceId)
    ) {
      throw new ExpenseWorkflowError(409, 'Posted or billed expenses cannot be deleted, including purchase order bills');
    }
    const before = this.expList.length;
    this.expList = this.expList.filter(e => !(e.id === expenseId && e.workspaceId === workspaceId));
    return this.expList.length < before;
  }

  async getProjectFinancials(workspaceId: string, projectId: string): Promise<ProjectFinancialSummaryDto | null> {
    const boot = await this.pmStore.getBootstrap(workspaceId, '');
    const proj = boot.projects.find(p => p.id === projectId);
    if (!proj) return null;
    const entries = await this.listTimeEntries(workspaceId, projectId);
    const expList = await this.listExpenses(workspaceId, { projectId });
    return computeFinancials(proj, boot.workspace.defaultCurrency, entries, expList);
  }

  async getCustomerById(workspaceId: string, customerId: string): Promise<CustomerDto | null> {
    const found = this.custs.find(c => c.id === customerId && c.workspaceId === workspaceId);
    if (!found || !allowsOwner(recordAccess(workspaceId)?.customerOwners, found.ownerId)) return null;
    const { workspaceId: _w, ...dto } = found;
    const cts = this.contactsList.filter(ct => ct.workspaceId === workspaceId && ct.customerId === customerId);
    const contactEmails = Array.from(new Set(cts.map(ct => (ct.email || '').trim().toLowerCase()).filter(Boolean)));
    const contactNames = Array.from(new Set(cts.map(ct => `${ct.firstName || ''} ${ct.lastName || ''}`.trim()).filter(Boolean)));
    return maskCustomer({ ...dto, contactCount: cts.length, contactEmails, contactNames });
  }

  async markTimeEntriesBilled(workspaceId: string, entryIds: string[], invoiceId: string): Promise<TimeEntryDto[]> {
    const idSet = new Set(entryIds);
    const billed: TimeEntryDto[] = [];
    for (const entry of this.timesList) {
      if (entry.workspaceId === workspaceId && idSet.has(entry.id) && !entry.billedInvoiceId) {
        entry.billedInvoiceId = invoiceId;
        const { workspaceId: _w, ...dto } = entry;
        billed.push(dto);
      }
    }
    return billed;
  }

  async markExpensesBilled(workspaceId: string, expenseIds: string[], invoiceId: string): Promise<ExpenseDto[]> {
    const idSet = new Set(expenseIds);
    const billed: ExpenseDto[] = [];
    for (const exp of this.expList) {
      if (exp.workspaceId === workspaceId && idSet.has(exp.id) && ['approved', 'reimbursed'].includes(exp.status) && !exp.billedInvoiceId) {
        exp.billedInvoiceId = invoiceId;
        const { workspaceId: _w, ...dto } = exp;
        billed.push(dto);
      }
    }
    return billed;
  }
}
