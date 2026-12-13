import { z } from 'zod';
import { communicationKinds, type CommunicationKind, TASK_PRIORITIES, TASK_STATUSES, taskSuggestionSchema, type TaskReview } from '@crm-studio/shared';
import { storedConnection } from './assistant-provider.js';
import type { AuthService } from './auth-service.js';

const dailyLimit = 100;
const stateSchema = z.strictObject({
  enabled: z.boolean(),
  connection: storedConnection.nullable().default(null),
  communications: z.array(z.enum(communicationKinds)).default([]),
  reportQuestions: z.boolean().default(false),
  overdueReview: z.boolean().default(false),
  documentExtraction: z.boolean().default(false),
  customerSummaries: z.boolean().default(false),
  drafts: z.array(z.string().length(64)).max(dailyLimit).default([]),
  day: z.iso.date(),
  used: z.int().nonnegative(),
  revision: z.int().nonnegative(),
});

export function assistantState(settings?: Record<string, unknown>) {
  const day = new Date().toISOString().slice(0, 10);
  const parsed = stateSchema.safeParse(settings?.assistant);
  if (!parsed.success)
    return {
      communications: [] as CommunicationKind[],
      connection: null,
      enabled: false,
      customerSummaries: false,
      documentExtraction: false,
      reportQuestions: false,
      overdueReview: false,
      drafts: [] as string[],
      day,
      used: 0,
      revision: 0,
    };
  return { ...parsed.data, day, drafts: parsed.data.day === day ? parsed.data.drafts : [], used: parsed.data.day === day ? parsed.data.used : 0 };
}

export function assistantStatus(state: ReturnType<typeof assistantState>, owner: boolean) {
  const status = { enabled: state.enabled, ...(state.connection && { remote: true }) };
  if (!owner) return status;
  const { connection } = state;
  return {
    ...status,
    customerSummaries: state.customerSummaries,
    documentExtraction: state.documentExtraction,
    reportQuestions: state.reportQuestions,
    overdueReview: state.overdueReview,
    communications: state.communications,
    used: state.used,
    limit: dailyLimit,
    ...(connection && {
      connection: { baseUrl: connection.baseUrl, model: connection.model, tokenParameter: connection.tokenParameter, hasKey: !!connection.apiKeyEnc },
    }),
  };
}

// Both auth stores serialize this update. Reserve before calling the provider so
// failed attempts and concurrent requests cannot overspend the workspace limit.
export async function reserveReview(auth: AuthService, ws: string, revision: number, draftHash?: string): Promise<'disabled' | 'limit' | 'reserved'> {
  let result: 'disabled' | 'limit' | 'reserved' = 'disabled';
  await auth.updateWorkspaceSettings(ws, current => {
    const state = assistantState(current);
    if (!state.enabled || (draftHash && !state.customerSummaries) || revision !== state.revision) return current;
    if (state.used >= dailyLimit) {
      result = 'limit';
      return current;
    }
    result = 'reserved';
    return { ...current, assistant: { ...state, drafts: draftHash ? [...state.drafts, draftHash] : state.drafts, used: state.used + 1 } };
  });
  return result;
}

// No free text, identifiers, dates, tools or record handles cross this boundary.
export const taskContext = z.object({
  status: z.enum(TASK_STATUSES),
  priority: z.enum(TASK_PRIORITIES),
  assigned: z.boolean(),
  scheduled: z.boolean(),
});
type Context = Readonly<z.infer<typeof taskContext>>;
export type AssistantProvider = (context: Context) => Promise<unknown>;

export async function localTaskReview(task: Context): Promise<TaskReview['suggestion']> {
  if (task.status === 'done') return 'complete';
  if (!task.assigned) return 'assign';
  if (task.status === 'review') return 'review';
  if (!task.scheduled) return 'schedule';
  if (task.priority === 'urgent' || task.priority === 'high') return 'prioritize';
  return 'check';
}

export async function suggest(provider: AssistantProvider, context: Context) {
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Assistant timed out')), 3000);
    });
    return taskSuggestionSchema.parse(await Promise.race([provider(Object.freeze(context)), timeout]));
  } finally {
    clearTimeout(timer);
  }
}

// Claim once under the same workspace lock used for the daily allowance.
// Only opaque hashes live here, never the draft, source text or raw review token.
export async function claimCustomerDraft(auth: AuthService, ws: string, hash: string) {
  let claimed = false;
  await auth.updateWorkspaceSettings(ws, current => {
    const state = assistantState(current);
    if (!state.enabled || !state.customerSummaries || !state.drafts.includes(hash)) return current;
    claimed = true;
    return { ...current, assistant: { ...state, drafts: state.drafts.filter(d => d !== hash) } };
  });
  return claimed;
}
