import { z } from 'zod';
import { customReportSchema } from './custom-reports.js';
import type { CollectionsReportDto } from './operations.js';

export const reportQuestionSchema = z.strictObject({ question: z.string().trim().min(1).max(240) });
export const runQuestionSchema = z.strictObject({
  query: customReportSchema,
  confirmed: z.literal(true),
  token: z.string().regex(/^\d{13}\.[0-9a-f]{64}$/),
});
export const overdueReviewSchema = z.strictObject({});
export type CollectionsOptions = { reportQuestions: boolean; overdueReview: boolean; revision: number };
export type ReportPlan = Pick<z.infer<typeof runQuestionSchema>, 'query' | 'token'> &
  Pick<CollectionsReportDto, 'current' | 'previous' | 'comparableDays' | 'requestedDays'>;
export interface OverdueReview {
  asOf: string;
  eligible: number;
  items: {
    id: string;
    invoiceNumber: string;
    currency: string;
    balanceDueMinor: number;
    dueDate: string;
    daysLate: number;
    lastReminder: string | null;
    lastPayment: string | null;
    confidence: 'high' | 'medium';
  }[];
}
