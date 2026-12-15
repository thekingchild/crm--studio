import { z } from 'zod';

export const reminderDays = z
  .array(z.int().min(1).max(365))
  .max(12)
  .refine(days => new Set(days).size === days.length);
export const deliveryChannel = z.enum(['email', 'whatsapp', 'manual']);
export const deliveryTarget = z.strictObject({ documentId: z.uuid(), contactId: z.uuid(), channel: deliveryChannel });
export type DeliveryTarget = z.infer<typeof deliveryTarget>;
const change = { requestId: z.uuid(), setupRevision: z.int().positive(), revision: z.int().nonnegative() };
const evidence = { evidence: z.string().trim().min(1).max(300), deliveredAt: z.iso.datetime({ offset: true }) };
export const insuranceDeliveryCommand = z.discriminatedUnion('action', [
  z.strictObject({ ...change, action: z.literal('schedule'), days: reminderDays }),
  z.strictObject({ ...change, action: z.literal('file'), policyId: z.uuid(), policyRevision: z.int().positive(), pdf: z.string().max(7000000).base64() }),
  z.strictObject({ ...change, action: z.literal('access'), documentId: z.uuid(), contactId: z.uuid(), released: z.boolean() }),
  z.strictObject({ ...change, action: z.literal('send'), target: deliveryTarget, preview: z.string().length(64) }),
  z.strictObject({ ...change, action: z.literal('evidence'), target: deliveryTarget, outcome: z.enum(['sent', 'failed']), ...evidence }),
]);
export type InsuranceDeliveryCommand = z.infer<typeof insuranceDeliveryCommand>;
export interface ClientPolicyDocument {
  id: string;
  kind: 'debit' | 'receipt' | 'policy' | 'coverNote';
  number: string;
  issuedAt: string;
}
export interface InsuranceDeliveryPreview {
  recipient: string;
  message: string;
  token: string;
}
export type DispatchState = 'queued' | 'sending' | 'uncertain' | 'sent' | 'failed' | 'blocked';
export interface DeliveryDesk {
  schedule: { days: number[]; revision: number };
  reminders: { policyId: string; days: number; remaining: number }[];
  files: { policyId: string; revision: number }[];
  documents: (ClientPolicyDocument & { policyId: string; access: { contactId: string; revision: number; released: boolean }[] })[];
  history: (DeliveryTarget & {
    revision: number;
    state: DispatchState;
    at: string;
    number: string;
    policyId: string;
    evidence?: string;
    deliveredAt?: string;
    reason?: string;
  })[];
}
