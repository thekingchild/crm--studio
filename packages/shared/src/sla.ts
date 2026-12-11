import { z } from 'zod';
import { partialSchema } from './zod-helpers.js';
import type { PortalTicketPriority, PortalTicketStatus } from './engagement.js';

export const SLA_BUSINESS_HOURS_MODES = ['24x7', 'business_hours'] as const;
export type SlaBusinessHoursMode = (typeof SLA_BUSINESS_HOURS_MODES)[number];

export const SLA_CONTRACT_STATUSES = ['active', 'expiring_soon', 'expired', 'suspended'] as const;
export type SlaContractStatus = (typeof SLA_CONTRACT_STATUSES)[number];

export interface SlaPriorityTarget {
  firstResponseMinutes: number;
  resolutionMinutes: number;
}

export type SlaPriorityTargetsMap = Record<PortalTicketPriority, SlaPriorityTarget>;

export interface SlaBusinessHoursConfig {
  timezone: string;
  /** 0 = Sunday ... 6 = Saturday */
  workDays: number[];
  /** 0..23 */
  startHour: number;
  /** 1..24 (must be > startHour) */
  endHour: number;
}

export const DEFAULT_SLA_BUSINESS_HOURS: SlaBusinessHoursConfig = {
  timezone: 'UTC',
  workDays: [1, 2, 3, 4, 5],
  startHour: 9,
  endHour: 17,
};

export const DEFAULT_SLA_TARGETS: SlaPriorityTargetsMap = {
  urgent: { firstResponseMinutes: 60, resolutionMinutes: 240 },
  high: { firstResponseMinutes: 120, resolutionMinutes: 480 },
  medium: { firstResponseMinutes: 240, resolutionMinutes: 1440 },
  low: { firstResponseMinutes: 480, resolutionMinutes: 2880 },
};

const slaPriorityTargetSchema = z.object({
  firstResponseMinutes: z.coerce.number().int().min(5).max(43_200),
  resolutionMinutes: z.coerce.number().int().min(15).max(129_600),
});

export const slaBusinessHoursSchema = z.object({
  timezone: z.string().trim().min(2).max(64).default('UTC'),
  workDays: z.array(z.number().int().min(0).max(6)).min(1).default([1, 2, 3, 4, 5]),
  startHour: z.coerce.number().int().min(0).max(23).default(9),
  endHour: z.coerce.number().int().min(1).max(24).default(17),
});

export const createSlaPolicySchema = z.object({
  name: z.string().trim().min(2, 'SLA tier name is required').max(100),
  code: z.string().trim().max(32).optional().default(''),
  description: z.string().max(500).optional().default(''),
  isDefault: z.boolean().optional().default(false),
  isActive: z.boolean().optional().default(true),
  businessHoursMode: z.enum(SLA_BUSINESS_HOURS_MODES).optional().default('business_hours'),
  businessHours: slaBusinessHoursSchema.optional().default(DEFAULT_SLA_BUSINESS_HOURS),
  targets: z
    .object({
      urgent: slaPriorityTargetSchema,
      high: slaPriorityTargetSchema,
      medium: slaPriorityTargetSchema,
      low: slaPriorityTargetSchema,
    })
    .optional()
    .default(DEFAULT_SLA_TARGETS),
  warningThresholdPct: z.coerce.number().int().min(50).max(95).optional().default(80),
  pauseOnStatuses: z
    .array(z.enum(['open', 'in_progress', 'answered', 'on_hold', 'closed']))
    .optional()
    .default(['on_hold', 'answered']),
  escalationNotifyRoles: z.array(z.string().trim().min(1).max(40)).optional().default(['owner', 'admin']),
});

export const updateSlaPolicySchema = partialSchema(createSlaPolicySchema);

export interface SlaPolicyDto {
  id: string;
  name: string;
  code: string;
  description: string;
  isDefault: boolean;
  isActive: boolean;
  businessHoursMode: SlaBusinessHoursMode;
  businessHours: SlaBusinessHoursConfig;
  targets: SlaPriorityTargetsMap;
  warningThresholdPct: number;
  pauseOnStatuses: PortalTicketStatus[];
  escalationNotifyRoles: string[];
  createdAt: string;
  updatedAt: string;
}

export const createSlaContractSchema = z.object({
  slaPolicyId: z.string().uuid('SLA Policy / Tier is required'),
  customerId: z.string().uuid('Customer is required'),
  contractId: z.string().uuid().nullable().optional().default(null),
  name: z.string().trim().min(2, 'SLA contract title is required').max(140),
  /** Empty array = applies to all contacts under the customer; non-empty = scoped strictly to those contact IDs */
  contactIds: z.array(z.string().uuid()).optional().default([]),
  startsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Start date must be YYYY-MM-DD'),
  endsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'End date must be YYYY-MM-DD'),
  status: z.enum(SLA_CONTRACT_STATUSES).optional().default('active'),
  includedTicketsPerMonth: z.coerce.number().int().min(1).max(100_000).nullable().optional().default(null),
  includedSupportHours: z.coerce.number().int().min(1).max(100_000).nullable().optional().default(null),
  autoRenew: z.boolean().optional().default(false),
  notes: z.string().max(2000).optional().default(''),
});

export const updateSlaContractSchema = partialSchema(createSlaContractSchema);

export interface SlaContractDto {
  id: string;
  slaPolicyId: string;
  slaPolicyName?: string;
  customerId: string;
  customerName?: string;
  contractId: string | null;
  name: string;
  contactIds: string[];
  startsAt: string;
  endsAt: string;
  status: SlaContractStatus;
  effectiveStatus: SlaContractStatus;
  includedTicketsPerMonth: number | null;
  includedSupportHours: number | null;
  autoRenew: boolean;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export const DEFAULT_SLA_POLICY_PRESETS: Array<Omit<SlaPolicyDto, 'id' | 'createdAt' | 'updatedAt'>> = [
  {
    name: 'Standard (Business Hours)',
    code: 'STD',
    description: 'Default business-hours support tier for standard accounts (Mon–Fri, 09:00–17:00).',
    isDefault: true,
    isActive: true,
    businessHoursMode: 'business_hours',
    businessHours: { timezone: 'UTC', workDays: [1, 2, 3, 4, 5], startHour: 9, endHour: 17 },
    targets: {
      urgent: { firstResponseMinutes: 120, resolutionMinutes: 480 },
      high: { firstResponseMinutes: 240, resolutionMinutes: 960 },
      medium: { firstResponseMinutes: 480, resolutionMinutes: 2400 },
      low: { firstResponseMinutes: 960, resolutionMinutes: 4800 },
    },
    warningThresholdPct: 80,
    pauseOnStatuses: ['on_hold', 'answered'],
    escalationNotifyRoles: ['owner', 'admin'],
  },
  {
    name: 'Business Priority',
    code: 'BIZ',
    description: 'Accelerated response and resolution SLA for active retainer clients.',
    isDefault: false,
    isActive: true,
    businessHoursMode: 'business_hours',
    businessHours: { timezone: 'UTC', workDays: [1, 2, 3, 4, 5], startHour: 8, endHour: 18 },
    targets: {
      urgent: { firstResponseMinutes: 30, resolutionMinutes: 240 },
      high: { firstResponseMinutes: 60, resolutionMinutes: 480 },
      medium: { firstResponseMinutes: 180, resolutionMinutes: 1440 },
      low: { firstResponseMinutes: 360, resolutionMinutes: 2880 },
    },
    warningThresholdPct: 80,
    pauseOnStatuses: ['on_hold', 'answered'],
    escalationNotifyRoles: ['owner', 'admin'],
  },
  {
    name: 'Enterprise 24×7 Mission-Critical',
    code: 'ENT-247',
    description: 'Round-the-clock 24×7 SLA coverage with rapid P1 response and escalation.',
    isDefault: false,
    isActive: true,
    businessHoursMode: '24x7',
    businessHours: { timezone: 'UTC', workDays: [0, 1, 2, 3, 4, 5, 6], startHour: 0, endHour: 24 },
    targets: {
      urgent: { firstResponseMinutes: 15, resolutionMinutes: 120 },
      high: { firstResponseMinutes: 30, resolutionMinutes: 240 },
      medium: { firstResponseMinutes: 120, resolutionMinutes: 720 },
      low: { firstResponseMinutes: 240, resolutionMinutes: 1440 },
    },
    warningThresholdPct: 75,
    pauseOnStatuses: ['on_hold'],
    escalationNotifyRoles: ['owner', 'admin'],
  },
];

export function computeEffectiveSlaContractStatus(
  contract: { startsAt: string; endsAt: string; status: SlaContractStatus },
  now: Date = new Date(),
): SlaContractStatus {
  if (contract.status === 'suspended') return 'suspended';
  const today = now.toISOString().slice(0, 10);
  if (contract.endsAt < today) return 'expired';
  const in30Days = new Date(now.getTime() + 30 * 86400 * 1000).toISOString().slice(0, 10);
  if (contract.endsAt <= in30Days && contract.startsAt <= today) return 'expiring_soon';
  return 'active';
}

/**
 * Resolves the highest-precedence active SLA entitlement for a (customerId, contactId) pair:
 * 1) Active SLA contract explicitly listing contactId within [startsAt, endsAt]
 * 2) Active customer-wide SLA contract (contactIds empty) within [startsAt, endsAt]
 * 3) Workspace default active SLA policy (fallback; flags if customer had an expired contract)
 */
export function resolveCustomerSlaEntitlement(opts: {
  policies: SlaPolicyDto[];
  contracts: SlaContractDto[];
  customerId: string;
  contactId?: string | null;
  now?: Date;
}): {
  policy: SlaPolicyDto | null;
  contract: SlaContractDto | null;
  coverage: 'contact_contract' | 'customer_contract' | 'default_policy' | 'expired_contract_fallback' | 'none';
} {
  const now = opts.now ?? new Date();
  const today = now.toISOString().slice(0, 10);
  const policyMap = new Map(opts.policies.filter(p => p.isActive).map(p => [p.id, p]));

  const customerContracts = opts.contracts.filter(c => c.customerId === opts.customerId && c.status !== 'suspended');
  const activeContracts = customerContracts.filter(c => c.startsAt <= today && c.endsAt >= today && policyMap.has(c.slaPolicyId));

  // 1. Contact-specific active contract
  if (opts.contactId) {
    const contactHit = activeContracts.find(c => c.contactIds.length > 0 && c.contactIds.includes(opts.contactId!));
    if (contactHit) {
      return { policy: policyMap.get(contactHit.slaPolicyId)!, contract: contactHit, coverage: 'contact_contract' };
    }
  }

  // 2. Customer-wide active contract
  const customerHit = activeContracts.find(c => c.contactIds.length === 0);
  if (customerHit) {
    return { policy: policyMap.get(customerHit.slaPolicyId)!, contract: customerHit, coverage: 'customer_contract' };
  }

  // 3. Fallback to workspace default policy
  const defaultPolicy = opts.policies.find(p => p.isActive && p.isDefault) ?? opts.policies.find(p => p.isActive) ?? null;
  const hadExpired = customerContracts.some(c => c.endsAt < today);
  return {
    policy: defaultPolicy,
    contract: null,
    coverage: defaultPolicy ? (hadExpired ? 'expired_contract_fallback' : 'default_policy') : 'none',
  };
}

/**
 * Advances a start timestamp by `durationMinutes` respecting either 24x7 or configured business hours.
 * Iterates cleanly across working windows without losing sub-hour precision.
 */
export function addSlaMinutes(
  startDate: Date,
  durationMinutes: number,
  mode: SlaBusinessHoursMode = '24x7',
  businessHours: SlaBusinessHoursConfig = DEFAULT_SLA_BUSINESS_HOURS,
): Date {
  const mins = Math.max(1, Math.round(durationMinutes));
  if (mode === '24x7') {
    return new Date(startDate.getTime() + mins * 60_000);
  }

  const workDays = new Set(businessHours.workDays.length > 0 ? businessHours.workDays : [1, 2, 3, 4, 5]);
  const startHr = Math.max(0, Math.min(23, businessHours.startHour));
  const endHr = Math.max(startHr + 1, Math.min(24, businessHours.endHour));
  const dailyWorkMinutes = (endHr - startHr) * 60;

  // Compute UTC minute offset for timezone safely via Intl.DateTimeFormat
  const getLocalParts = (d: Date) => {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: businessHours.timezone || 'UTC',
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(d);
      const wdMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
      const wd = wdMap[parts.find(p => p.type === 'weekday')?.value ?? 'Mon'] ?? d.getUTCDay();
      const hr = Number(parts.find(p => p.type === 'hour')?.value ?? d.getUTCHours());
      const mn = Number(parts.find(p => p.type === 'minute')?.value ?? d.getUTCMinutes());
      return { wd, minuteOfDay: hr * 60 + mn };
    } catch {
      return { wd: d.getUTCDay(), minuteOfDay: d.getUTCHours() * 60 + d.getUTCMinutes() };
    }
  };

  let cursorMs = startDate.getTime();
  let remaining = mins;
  const startMin = startHr * 60;
  const endMin = endHr * 60;

  // Guard loop (max 366 days)
  for (let guard = 0; guard < 366 && remaining > 0; guard += 1) {
    const { wd, minuteOfDay } = getLocalParts(new Date(cursorMs));
    if (!workDays.has(wd) || minuteOfDay >= endMin) {
      // Jump to start of next day's window
      const minsUntilMidnight = 1440 - minuteOfDay;
      cursorMs += (minsUntilMidnight + startMin) * 60_000;
      continue;
    }
    if (minuteOfDay < startMin) {
      cursorMs += (startMin - minuteOfDay) * 60_000;
      continue;
    }
    const availableToday = Math.min(dailyWorkMinutes, endMin - minuteOfDay);
    if (remaining <= availableToday) {
      cursorMs += remaining * 60_000;
      remaining = 0;
      break;
    }
    remaining -= availableToday;
    cursorMs += (availableToday + (1440 - endMin) + startMin) * 60_000;
  }

  return new Date(cursorMs);
}
