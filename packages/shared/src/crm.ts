import type { ExpenseApproval } from './expense-approvals.js';
import { z } from 'zod';
import { partialSchema } from './zod-helpers.js';

export const CUSTOMER_TYPES = ['company', 'individual'] as const;
export type CustomerType = (typeof CUSTOMER_TYPES)[number];

export const CUSTOMER_STATUSES = ['active', 'inactive'] as const;
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number];

export const CUSTOM_FIELD_ENTITIES = [
  'customer',
  'contact',
  'lead',
  'project',
  'task',
  'invoice',
  'estimate',
  'proposal',
  'contract',
  'expense',
  'ticket',
] as const;
export type CustomFieldEntity = (typeof CUSTOM_FIELD_ENTITIES)[number];

export const CUSTOM_FIELD_TYPES = [
  'text',
  'textarea',
  'number',
  'currency',
  'date',
  'datetime',
  'select',
  'multiselect',
  'boolean',
  'url',
  'email',
  'phone',
] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export const EXPENSE_STATUSES = ['draft', 'submitted', 'approved', 'rejected', 'reimbursed'] as const;
export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];

export const EXPENSE_PAYMENT_MODES = ['bank_transfer', 'corporate_card', 'personal_card', 'cash', 'mobile_money', 'cheque', 'other'] as const;
export type ExpensePaymentMode = (typeof EXPENSE_PAYMENT_MODES)[number];

export const EXPENSE_RECURRING_FREQUENCIES = ['weekly', 'monthly', 'quarterly', 'yearly'] as const;
export type ExpenseRecurringFrequency = (typeof EXPENSE_RECURRING_FREQUENCIES)[number];

/** Computes net, tax, and gross minor units for an expense given a tax rate in basis points (e.g. 750 = 7.5%). */
export function computeExpenseTax(amountMinor: number, taxRateBps = 0, taxInclusive = false): { netMinor: number; taxAmountMinor: number; totalMinor: number } {
  const amt = Math.max(0, Math.round(amountMinor));
  const bps = Math.max(0, Math.round(taxRateBps));
  if (bps === 0) return { netMinor: amt, taxAmountMinor: 0, totalMinor: amt };
  if (taxInclusive) {
    const divisor = 10000n + BigInt(bps);
    const netMinor = Number((BigInt(amt) * 10000n + divisor / 2n) / divisor);
    return { netMinor, taxAmountMinor: amt - netMinor, totalMinor: amt };
  }
  const taxAmountMinor = Number((BigInt(amt) * BigInt(bps) + 5000n) / 10000n);
  return { netMinor: amt, taxAmountMinor, totalMinor: amt + taxAmountMinor };
}

export const LEAD_STATUSES = ['open', 'won', 'lost'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const addressSchema = z
  .object({
    street: z.string().max(200).optional().default(''),
    city: z.string().max(100).optional().default(''),
    state: z.string().max(100).optional().default(''),
    postalCode: z.string().max(40).optional().default(''),
    country: z.string().max(100).optional().default(''),
  })
  .default({ street: '', city: '', state: '', postalCode: '', country: '' });
export type AddressDto = z.infer<typeof addressSchema>;

// A virtual membership covers imports, existing records and future customers alike.
export const ALL_GROUP = { id: '00000000-0000-4000-8000-000000000000', name: 'All Group', color: '#64748b', description: 'Every customer' } as const;
export const audienceNameSchema = z
  .string()
  .trim()
  .min(1, 'Name is required')
  .max(80)
  .refine(name => name.toLowerCase() !== 'all group', 'All Group is reserved');
export const createCustomerGroupSchema = z.object({
  name: audienceNameSchema,
  color: z.string().max(24).optional().default('#5A67D8'),
  description: z.string().max(300).optional().default(''),
});

/** Normalizes phone/WhatsApp numbers toward international E.164 format (+[country][number]). */
export function normalizePhoneE164(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('+')) {
    const digits = trimmed.slice(1).replace(/\D/g, '');
    return digits ? `+${digits}` : '';
  }
  if (trimmed.startsWith('00')) {
    const digits = trimmed.slice(2).replace(/\D/g, '');
    return digits ? `+${digits}` : '';
  }
  const digits = trimmed.replace(/\D/g, '');
  return digits ? `+${digits}` : '';
}

export const createCustomerSchema = z.object({
  type: z.enum(CUSTOMER_TYPES).optional().default('company'),
  companyName: z.string().trim().min(1, 'Customer/company name is required').max(160),
  code: z.string().trim().max(24).optional().default(''),
  email: z.string().trim().email('Valid email required').or(z.literal('')).optional().default(''),
  phone: z.string().trim().max(40).optional().default(''),
  whatsappPhone: z.string().trim().max(40).optional().default(''),
  website: z.string().trim().max(200).optional().default(''),
  taxId: z.string().trim().max(60).optional().default(''),
  currency: z.string().trim().length(3).optional().default('NGN'),
  groupIds: z.array(z.string().uuid()).max(101).optional(),
  groupId: z.string().uuid().nullable().optional(),
  billingAddress: addressSchema.optional(),
  shippingAddress: addressSchema.optional(),
  notes: z.string().max(5000).optional().default(''),
  status: z.enum(CUSTOMER_STATUSES).optional().default('active'),
  joinedDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Joining date must be YYYY-MM-DD')
    .optional(),
  customFields: z.record(z.string(), z.unknown()).optional().default({}),
});

export const updateCustomerSchema = partialSchema(createCustomerSchema);

export const createContactSchema = z.object({
  firstName: z.string().trim().min(1, 'First name is required').max(80),
  lastName: z.string().trim().max(80).optional().default(''),
  email: z.string().trim().email('Valid email is required').toLowerCase(),
  phone: z.string().trim().max(40).optional().default(''),
  whatsappPhone: z.string().trim().max(40).optional().default(''),
  title: z.string().trim().max(80).optional().default(''),
  isPrimary: z.boolean().optional().default(false),
  portalEnabled: z.boolean().optional().default(false),
  portalPermissions: z.record(z.string(), z.boolean()).optional(),
  emailOptIn: z.boolean().optional().default(true),
  whatsappOptIn: z.boolean().optional().default(true),
  whatsappVerified: z.boolean().optional(),
  whatsappConsentRecorded: z.boolean().optional(),
});

export const updateContactSchema = partialSchema(createContactSchema);

export const createVaultItemSchema = z.object({
  label: z.string().trim().min(1, 'Label is required').max(120),
  serverAddress: z.string().trim().max(240).optional().default(''),
  username: z.string().trim().max(160).optional().default(''),
  secret: z.string().min(1, 'Password or secret value is required').max(4000),
  notes: z.string().max(2000).optional().default(''),
  visibleToClient: z.boolean().optional().default(false),
});

export const createCustomFieldSchema = z.object({
  entityType: z.enum(CUSTOM_FIELD_ENTITIES),
  key: z
    .string()
    .trim()
    .min(2)
    .max(48)
    .regex(/^[a-z][a-z0-9_]*$/, 'Key must be lowercase snake_case'),
  label: z.string().trim().min(1).max(80),
  fieldType: z.enum(CUSTOM_FIELD_TYPES).default('text'),
  options: z.array(z.string()).optional().default([]),
  isRequired: z.boolean().optional().default(false),
  placeholder: z.string().max(160).optional().default(''),
  helpText: z.string().max(300).optional().default(''),
  defaultValue: z.string().max(200).optional().default(''),
  showInTable: z.boolean().optional().default(false),
  showInPortal: z.boolean().optional().default(false),
  showOnPdf: z.boolean().optional().default(false),
  isActive: z.boolean().optional().default(true),
  sortOrder: z.coerce.number().int().min(0).max(9999).optional().default(0),
});

export const updateCustomFieldSchema = partialSchema(createCustomFieldSchema.omit({ entityType: true, key: true }));

export const createLeadStageSchema = z.object({
  pipelineId: z.string().uuid(),
  name: z.string().trim().min(1).max(60),
  color: z.string().max(24).optional().default('#5A67D8'),
  probability: z.number().int().min(0).max(100).optional().default(20),
  isWon: z.boolean().optional().default(false),
  isLost: z.boolean().optional().default(false),
});

export const createLeadSchema = z.object({
  pipelineId: z.string().uuid().optional(),
  stageId: z.string().uuid(),
  sourceId: z.string().uuid().nullable().optional(),
  assignedToId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1, 'Lead name is required').max(140),
  company: z.string().trim().max(140).optional().default(''),
  email: z.string().trim().email('Valid email required').or(z.literal('')).optional().default(''),
  phone: z.string().trim().max(40).optional().default(''),
  whatsappPhone: z.string().trim().max(40).optional().default(''),
  valueMinor: z.number().int().min(0).optional().default(0),
  currency: z.string().trim().length(3).optional().default('NGN'),
  notes: z.string().max(5000).optional().default(''),
  nextFollowUpAt: z.string().nullable().optional(),
  customFields: z.record(z.string(), z.unknown()).optional().default({}),
});

export const updateLeadSchema = partialSchema(createLeadSchema).extend({
  status: z.enum(LEAD_STATUSES).optional(),
  sortOrder: z.number().int().optional(),
});

export const convertLeadSchema = z.object({
  createProject: z.boolean().optional().default(false),
  projectName: z.string().trim().max(120).optional(),
  projectKey: z.string().trim().max(8).optional(),
});

export const createWebToLeadFormSchema = z.object({
  name: z.string().trim().min(2).max(100),
  pipelineId: z.string().uuid(),
  defaultStageId: z.string().uuid(),
  defaultSourceId: z.string().uuid().nullable().optional(),
  assignedToId: z.string().uuid().nullable().optional(),
  successMessage: z.string().max(400).optional().default('Thank you! Our team will reach out shortly.'),
});

export const publicWebLeadSubmitSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(140),
  company: z.string().trim().max(140).optional().default(''),
  email: z.string().trim().email('Valid email is required'),
  phone: z.string().trim().max(40).optional().default(''),
  notes: z.string().max(4000).optional().default(''),
  turnstileToken: z.string().max(2048).optional(),
});

export const startTimerSchema = z.object({
  projectId: z.string().uuid('Project is required'),
  taskId: z.string().uuid().nullable().optional(),
  description: z.string().max(500).optional().default(''),
  isBillable: z.boolean().optional().default(true),
  hourlyRateMinor: z.number().int().min(0).nullable().optional(),
});

export const createTimeEntrySchema = z.object({
  projectId: z.string().uuid('Project is required'),
  taskId: z.string().uuid().nullable().optional(),
  description: z.string().max(500).optional().default(''),
  startedAt: z.string(),
  endedAt: z.string(),
  durationMinutes: z.number().int().min(1, 'Duration must be at least 1 minute'),
  isBillable: z.boolean().optional().default(true),
  hourlyRateMinor: z.number().int().min(0).nullable().optional(),
  currency: z.string().trim().length(3).optional().default('NGN'),
});

export const createExpenseCategorySchema = z.object({
  name: z.string().trim().min(1).max(80),
  color: z.string().max(24).optional().default('#C48A1E'),
});

export const createExpenseSchema = z.object({
  postingAccountId: z.uuid().nullable().optional(),
  categoryId: z.string().uuid().nullable().optional(),
  customerId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  vendor: z.string().trim().max(160).optional().default(''),
  title: z.string().trim().min(1, 'Expense title is required').max(160),
  notes: z.string().max(4000).optional().default(''),
  amountMinor: z.number().int().min(1, 'Amount must be greater than zero'),
  currency: z
    .string()
    .trim()
    .regex(/^[a-zA-Z]{3}$/)
    .optional()
    .default('NGN'),
  expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expense date must be YYYY-MM-DD'),
  bankAccountId: z.uuid().nullable().optional(),
  paymentMode: z.string().max(60).optional().default('bank_transfer'),
  dueOn: z.iso.date().nullable().optional(),
  reference: z.string().max(120).optional().default(''),
  status: z.enum(EXPENSE_STATUSES).optional().default('submitted'),
  taxRateId: z.string().uuid().nullable().optional(),
  taxName: z.string().trim().max(80).optional().default(''),
  taxRateBps: z.coerce.number().int().min(0).max(5000).optional().default(0),
  taxInclusive: z.boolean().optional().default(false),
  isBillable: z.boolean().optional().default(false),
  reimbursable: z.boolean().optional().default(false),
  markupBps: z.coerce.number().int().min(0).max(50_000).optional().default(0),
  recurringFrequency: z.enum(EXPENSE_RECURRING_FREQUENCIES).nullable().optional().default(null),
  receiptFileName: z.string().max(200).nullable().optional(),
  customFields: z.record(z.string(), z.unknown()).optional().default({}),
});

export const updateExpenseSchema = partialSchema(createExpenseSchema).extend({
  revision: z.object({ reason: z.string().trim().min(3).max(500), approvedAt: z.iso.datetime().nullable() }).optional(),
});

export const expenseVendorPaymentSchema = z.object({
  bankAccountId: z.uuid().nullable().optional(),
  settlementRateMicros: z.number().int().positive().optional(),
  requestId: z.string().uuid(),
  amountMinor: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  postingDate: z.iso.date(),
  method: z.enum(['bank_transfer', 'cash']),
  reference: z.string().trim().min(1).max(120),
});
export type ExpenseVendorPaymentInput = z.output<typeof expenseVendorPaymentSchema>;
export interface ExpenseVendorPaymentDto extends ExpenseVendorPaymentInput {
  actorId: string;
  recordedAt: string;
}

export interface ExpenseDecisionDto {
  revision?: { changes: Record<string, { before: unknown; after: unknown }>; approvedById: string | null; approvedAt: string | null };
  action?: 'step' | 'delegated' | 'reset' | 'submitted' | 'approved' | 'rejected';
  step?: number;
  policyVersion?: number;
  delegateId?: string;
  from: ExpenseStatus;
  to: ExpenseStatus;
  actorId: string;
  at: string;
  reason?: string;
}

export function expenseStatusPermission(status: ExpenseStatus) {
  if (status === 'reimbursed') return 'expenses:reimburse' as const;
  if (status === 'approved' || status === 'rejected') return 'expenses:approve' as const;
  return 'expenses:write' as const;
}

export const updateExpenseStatusSchema = z.object({
  approveNow: z.boolean().optional(),
  varianceReason: z.string().trim().max(500).optional(),
  reviewToken: z.string().uuid().optional(),
  status: z.enum(EXPENSE_STATUSES),
  rejectionReason: z.string().max(500).optional().default(''),
});

// DTOs
export interface CustomerGroupDto {
  id: string;
  name: string;
  color: string;
  description: string;
}

export interface ContactDto {
  id: string;
  customerId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  whatsappPhone: string;
  title: string;
  isPrimary: boolean;
  portalEnabled: boolean;
  portalPermissions?: Record<string, boolean>;
  hasPortalPassword?: boolean;
  emailOptIn: boolean;
  whatsappOptIn: boolean;
  whatsappVerified?: boolean;
  whatsappConsentAt?: string | null;
  whatsappConsentSource?: string | null;
  createdAt: string;
}

export interface CustomerVaultItemDto {
  id: string;
  customerId: string;
  label: string;
  serverAddress: string;
  username: string;
  notes: string;
  visibleToClient: boolean;
  createdAt: string;
}

export interface CustomerDto {
  ownerId?: string | null;
  id: string;
  type: CustomerType;
  companyName: string;
  code: string;
  email: string;
  phone: string;
  whatsappPhone: string;
  website: string;
  taxId: string;
  currency: string;
  groupId: string | null;
  groupIds?: string[];
  billingAddress: AddressDto;
  shippingAddress: AddressDto;
  notes: string;
  status: CustomerStatus;
  joinedDate: string;
  customFields: Record<string, unknown>;
  contactCount: number;
  projectCount: number;
  contactEmails?: string[];
  contactNames?: string[];
  createdAt: string;
}

export interface CustomFieldDefinitionDto {
  id: string;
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
  sortOrder: number;
}

export interface LeadStageDto {
  id: string;
  pipelineId: string;
  name: string;
  color: string;
  probability: number;
  sortOrder: number;
  isWon: boolean;
  isLost: boolean;
}

export interface LeadSourceDto {
  id: string;
  name: string;
}

export interface LeadDto {
  id: string;
  pipelineId: string;
  stageId: string;
  sourceId: string | null;
  assignedToId: string | null;
  name: string;
  company: string;
  email: string;
  phone: string;
  whatsappPhone: string;
  valueMinor: number;
  currency: string;
  status: LeadStatus;
  notes: string;
  nextFollowUpAt: string | null;
  convertedCustomerId: string | null;
  convertedProjectId: string | null;
  customFields: Record<string, unknown>;
  sortOrder: number;
  createdAt: string;
}

export interface WebToLeadFormDto {
  id: string;
  publicToken: string;
  name: string;
  pipelineId: string;
  defaultStageId: string;
  defaultSourceId: string | null;
  assignedToId: string | null;
  successMessage: string;
  isActive: boolean;
  submissionCount: number;
  createdAt: string;
}

export interface TimeEntryDto {
  id: string;
  projectId: string;
  taskId: string | null;
  userId: string;
  description: string;
  startedAt: string;
  endedAt: string | null;
  durationMinutes: number;
  isBillable: boolean;
  hourlyRateMinor: number | null;
  currency: string;
  billedInvoiceId: string | null;
  createdAt: string;
}

export interface ExpenseCategoryDto {
  id: string;
  name: string;
  color: string;
}

export interface ExpenseDto {
  postingAccountId?: string | null;
  historicalImport?: boolean;
  bookedExchangeRateMicros?: number | null;
  purchase?: import('./procurement.js').PurchaseLink | null;
  approval?: ExpenseApproval | null;
  decisions?: ExpenseDecisionDto[];
  dueOn?: string | null;
  vendorPayments?: ExpenseVendorPaymentDto[];
  id: string;
  categoryId: string | null;
  customerId: string | null;
  projectId: string | null;
  userId: string | null;
  vendor: string;
  title: string;
  notes: string;
  amountMinor: number;
  taxRateId: string | null;
  taxName: string;
  taxRateBps: number;
  taxAmountMinor: number;
  taxInclusive: boolean;
  currency: string;
  expenseDate: string;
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
  receiptUrl?: string | null;
  approvedById?: string | null;
  approvedAt?: string | null;
  rejectionReason?: string;
  customFields?: Record<string, unknown>;
  createdAt: string;
}

export interface ProjectFinancialSummaryDto {
  projectId: string;
  currency: string;
  billingType: string;
  fixedRateMinor: number | null;
  hourlyRateMinor: number | null;
  totalMinutes: number;
  billableMinutes: number;
  nonBillableMinutes: number;
  unbilledTimeAmountMinor: number;
  totalExpensesMinor: number;
  billableExpensesMinor: number;
  unbilledExpensesMinor: number;
  estimatedRevenueMinor: number;
  estimatedMarginMinor: number;
  unbilledTimeEntries: TimeEntryDto[];
  unbilledExpenses: ExpenseDto[];
}
