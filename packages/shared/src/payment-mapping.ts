import { z } from 'zod';
const gatewayRoute = z.strictObject({ bankId: z.uuid(), clearingId: z.uuid(), feeId: z.uuid() });
export const paymentRoutesSchema = z.strictObject({
  bankId: z.uuid(),
  offline: z.record(z.uuid(), z.uuid()),
  paystack: gatewayRoute,
  flutterwave: gatewayRoute,
});
export const savePaymentRoutesSchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  routes: paymentRoutesSchema,
  reason: z.string().trim().min(1).max(300),
});
export type PaymentRoutes = z.infer<typeof paymentRoutesSchema>;
export type PaymentMapping = z.infer<typeof savePaymentRoutesSchema> & {
  actor: string;
  updatedAt: string;
  bankIds: string[];
  clearingIds: string[];
  feeIds: string[];
};
export type ChannelRole = 'bank' | 'clearing' | 'fee';
export type PaymentBank = { id: string; number: string; name: string };
export function mappedRole(map: PaymentMapping | null | undefined, id: string): ChannelRole | undefined {
  return map?.bankIds.includes(id) ? 'bank' : map?.clearingIds.includes(id) ? 'clearing' : map?.feeIds.includes(id) ? 'fee' : undefined;
}
