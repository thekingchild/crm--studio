import { z } from 'zod';

export const reviewMilestoneSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    dueDate: z.iso.date().nullable().optional(),
  })
  .strict();

export const projectReviewSchema = z
  .object({
    milestoneId: z.uuid(),
    reviewerId: z.uuid(),
    replacesId: z.uuid().optional(),
    message: z.string().trim().max(2000).default(''),
  })
  .strict();
export const reviewCommentSchema = z
  .object({
    body: z.string().trim().min(1).max(2000),
    visibleToClient: z.boolean().default(false),
  })
  .strict();
export const reviewDecisionSchema = z
  .object({
    version: z.number().int().positive(),
    decision: z.enum(['approve', 'request_changes']),
    comment: z.string().trim().max(2000).default(''),
  })
  .strict()
  .refine(input => input.decision !== 'request_changes' || !!input.comment, { message: 'Describe the changes you need.' });

export interface ReviewComment {
  id: string;
  author: 'staff' | 'reviewer';
  body: string;
  visibleToClient: boolean;
  createdAt: string;
}
export interface ProjectReviewDto {
  id: string;
  milestoneId: string;
  version: number;
  current: boolean;
  name: string;
  sizeBytes: number;
  sha256: string;
  message: string;
  status: 'pending' | 'approved' | 'changes_requested';
  createdAt: string;
  decidedAt: string | null;
  decisionComment: string;
  comments: ReviewComment[];
  reviewerId?: string | null;
  reviewerName?: string;
  downloadable: boolean;
}
export interface ProjectReviewsPayload {
  reviews: ProjectReviewDto[];
  reviewers?: Array<{ id: string; name: string; email: string }>;
}
