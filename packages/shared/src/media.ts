import { z } from 'zod';

export const mediaVisibility = z.enum(['private', 'team', 'public']);
export const mediaSharing = z
  .object({
    visibility: mediaVisibility.default('private'),
    teamId: z.uuid().nullable().optional(),
  })
  .refine(v => (v.visibility === 'team') === !!v.teamId, 'Select a team only for team sharing.');
export const mediaQuery = z.object({
  view: z.enum(['all', 'personal', 'team', 'public']).default('all'),
  kind: z.enum(['all', 'image', 'document']).default('all'),
  search: z.string().trim().max(160).default(''),
  sort: z.enum(['date', 'size', 'name', 'type']).default('date'),
  order: z.enum(['asc', 'desc']).default('desc'),
  offset: z.coerce.number().int().min(0).max(2147483647).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(36),
});
export type MediaQuery = z.infer<typeof mediaQuery>;
export type MediaSharing = z.infer<typeof mediaSharing>;
export interface MediaItem {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  visibility: MediaSharing['visibility'];
  teamId: string | null;
  mine: boolean;
  publicUrl: string | null;
  downloadUrl: string;
  revision: number;
}
export interface MediaPage {
  items: MediaItem[];
  total: number;
  teams: { id: string; name: string }[];
  usage: { usedBytes: number; limitBytes: number | null; fileCount: number; myBytes: number; myCount: number; maxUploadBytes: number };
}
export const mediaExtensions = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'pdf', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'txt', 'csv'];
