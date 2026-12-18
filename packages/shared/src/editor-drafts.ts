import { z } from 'zod';
import { DISCOUNT_TIMINGS, DISCOUNT_TYPES, LINE_ITEM_TYPES, PDF_TEMPLATES } from './billing.js';
import { INVOICE_PAYMENT_METHOD_KEYS } from './payments.js';
import {
  proposalCoverBlockSchema,
  proposalRichTextBlockSchema,
  proposalImageGalleryBlockSchema,
  proposalTermsBlockSchema,
  proposalSignatureBlockSchema,
  proposalMilestonesBlockSchema,
  proposalMilestoneItemSchema,
  proposalPricingItemSchema,
  proposalPricingTableBlockSchema,
} from './engagement.js';

// Recovery accepts incomplete input. Business validation still runs on explicit submission.
// Preserve numeric input strings verbatim until the invoice editor converts them to minor units.
const input = z.string().max(80);
const ids = z.array(z.uuid()).max(1000);
const documentFields = {
  version: z.literal(1),
  sourceUpdatedAt: z.string().max(40).nullable().optional(),
  customerId: z.union([z.uuid(), z.literal('')]),
  currency: z.string().regex(/^[A-Z]{3}$/),
  issueDate: input,
};
const item = z.strictObject({
  key: input,
  itemType: z.enum(LINE_ITEM_TYPES),
  catalogItemId: z.uuid().nullish(),
  name: z.string().max(1000),
  description: z.string().max(20000),
  quantity: input,
  unit: input,
  unitPriceMajor: input,
  discountPct: input,
  taxRateIds: ids,
  isOptional: z.boolean(),
  isSelected: z.boolean(),
});
const block = z.discriminatedUnion('type', [
  proposalCoverBlockSchema,
  proposalRichTextBlockSchema,
  proposalImageGalleryBlockSchema,
  proposalTermsBlockSchema,
  proposalSignatureBlockSchema,
  proposalPricingTableBlockSchema.extend({ items: z.array(proposalPricingItemSchema.extend({ name: z.string().max(200) })) }),
  proposalMilestonesBlockSchema.extend({ items: z.array(proposalMilestoneItemSchema.extend({ title: z.string().max(200) })) }),
]);
// No provider configuration, request tokens or signature data belongs in a copy.
// Also catch common pasted credentials before transmitting or persisting editor text.
const credentials =
  /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\b(?:crm_live_|sk_live_|sk_test_)[\w-]{10,}|\bBearer\s+[\w.-]{12,}|\b(?:password|api[_ -]?key|client[_ -]?secret|access[_ -]?token|smtp[_ -]?pass(?:word)?)\s*[:=]\s*\S+/i;
export function containsCredentials(value: string) {
  return credentials.test(value);
}
export const editorDataSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('task'), version: z.literal(1), title: z.string().trim().min(1).max(200) }),
    z.strictObject({
      kind: z.literal('invoice'),
      ...documentFields,
      projectId: z.union([z.uuid(), z.literal('')]),
      dueDate: input,
      templateKey: z.enum(PDF_TEMPLATES),
      allowedPaymentMethods: z.array(z.enum(INVOICE_PAYMENT_METHOD_KEYS)).max(8),
      items: z.array(item).max(500),
      notes: z.string().max(50000),
      discountType: z.enum(DISCOUNT_TYPES),
      discountInput: input,
      postingAccountId: z.uuid().nullable().optional(),
      discountTiming: z.enum(DISCOUNT_TIMINGS),
      adjustmentMajor: input,
      selectedTimeIds: ids,
      selectedExpenseIds: ids,
    }),
    z.strictObject({
      kind: z.literal('proposal'),
      ...documentFields,
      title: z.string().max(1000),
      expiryDate: input,
      templateId: z.uuid().nullable(),
      blocks: z.array(block).max(200),
    }),
    z.strictObject({
      kind: z.literal('email'),
      version: z.literal(1),
      recipient: z.string().max(320),
      body: z.string().max(20000),
      later: z.boolean(),
      when: input,
    }),
  ])
  .refine(value => !containsCredentials(JSON.stringify(value)), 'Remove credentials from the editor.');
export type EditorData = z.infer<typeof editorDataSchema>;
export interface EditorDraft {
  revision: string;
  updatedAt: string;
  expiresAt: string;
  data: EditorData;
}
export const writeEditorDraft = z.strictObject({ revision: z.uuid().nullable(), data: editorDataSchema });
export const discardEditorDraft = z.strictObject({ revision: z.uuid() });

export type TaskTitle = Extract<EditorData, { kind: 'task' }>;
export interface TaskRecovery {
  deviceKey: string;
  draft: (EditorDraft & { data: TaskTitle }) | null;
}
