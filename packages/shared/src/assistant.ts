import { z } from 'zod';

export const assistantSettingsSchema = z.strictObject({ enabled: z.boolean(), customerSummaries: z.boolean().optional() });
export const assistantReviewSchema = z.strictObject({ taskId: z.uuid() });
export const taskSuggestionSchema = z.enum(['assign', 'schedule', 'review', 'prioritize', 'check', 'complete']);

export const assistantEndpointSchema = z.strictObject({
  baseUrl: z
    .string()
    .trim()
    .max(1024)
    .regex(/^https:\/\/[^?#\\\s]+$/i)
    .refine(value => {
      try {
        const url = new URL(value);
        return !url.username && !url.password && !/\/chat\/completions\/*$/i.test(url.pathname);
      } catch {
        return false;
      }
    }),
  model: z.string().trim().min(1).max(256).regex(/^\S+$/),
  tokenParameter: z.enum(['max_completion_tokens', 'max_tokens']),
});
export const assistantConnectionSchema = z.discriminatedUnion('provider', [
  z.strictObject({ provider: z.literal('local') }),
  assistantEndpointSchema.extend({
    provider: z.literal('openai-compatible'),
    apiKey: z
      .string()
      .trim()
      .max(4096)
      .regex(/^[!-~]*$/)
      .optional(),
  }),
]);
export type AssistantEndpoint = z.infer<typeof assistantEndpointSchema>;
export type AssistantStatus = {
  remote?: boolean;
  connection?: AssistantEndpoint & { hasKey: boolean };
  enabled: boolean;
  customerSummaries?: boolean;
  used?: number;
  limit?: number;
};

export interface TaskReview {
  suggestion: z.infer<typeof taskSuggestionSchema>;
  source: { taskId: string; key: string };
  reviewRequired: true;
}

export const customerDraftSchema = z.strictObject({
  approvedMeetingIds: z
    .array(z.uuid())
    .max(3)
    .refine(ids => new Set(ids).size === ids.length),
});
export const confirmCustomerDraftSchema = customerDraftSchema.extend({
  confirmed: z.literal(true),
  reviewToken: z.uuid(),
  action: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('note'), text: z.string().trim().min(1).max(2000) }),
    z.strictObject({ kind: z.literal('task'), projectId: z.uuid(), title: z.string().trim().min(1).max(200) }),
  ]),
});
export interface CustomerSummaryOptions {
  remote?: boolean;
  enabled: boolean;
  meetings: Array<{ id: string; at: string; title: string; href: string }>;
}
export interface CustomerDraft {
  customerId: string;
  reviewToken: string;
  summary: string;
  nextActions: string[];
  missing: ('history' | 'meetingNotes' | 'nextActions')[];
  sources: Array<{ at: string; title: string; href: string; kind: 'activity' | 'meeting' | 'next' | 'invoice' | 'ticket' }>;
  reviewRequired: true;
}
