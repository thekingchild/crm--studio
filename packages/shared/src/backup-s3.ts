import { z } from 'zod';

export const backupS3LocationSchema = z.strictObject({
  bucket: z
    .string()
    .trim()
    .min(3)
    .max(63)
    .regex(/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/)
    .refine(v => !v.includes('..') && !/^\d+(\.\d+){3}$/.test(v)),
  region: z
    .string()
    .trim()
    .min(1)
    .max(63)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  prefix: z
    .string()
    .trim()
    .max(200)
    .regex(/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/),
  endpoint: z.string().trim().max(300),
  forcePathStyle: z.boolean(),
});
export type BackupS3Location = z.infer<typeof backupS3LocationSchema>;
export const backupS3CredentialsSchema = z.strictObject({
  accessKeyId: z.string().min(1).max(256).regex(/^\S+$/),
  secretAccessKey: z.string().min(1).max(512).regex(/^\S+$/),
});
export const backupS3DraftSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('deployment'), version: z.uuid().nullable() }),
  z.strictObject({
    mode: z.literal('workspace'),
    version: z.uuid().nullable(),
    location: backupS3LocationSchema,
    reuseId: z
      .string()
      .regex(/^[a-f0-9]{24}$/)
      .optional(),
    credentials: backupS3CredentialsSchema.optional(),
  }),
]);
export type BackupS3Draft = z.infer<typeof backupS3DraftSchema>;
export const backupS3ActivationSchema = z.strictObject({ draft: backupS3DraftSchema, testId: z.uuid() });
export const backupRotationSchema = z.strictObject({
  action: z.enum(['rollback', 'retire']),
  version: z.uuid(),
  targetId: z.string().regex(/^[a-f0-9]{24}$/),
  confirmed: z.literal(true),
});
export type BackupRotation = z.infer<typeof backupRotationSchema>;
export interface BackupS3Status {
  version: string | null;
  mode: 'deployment' | 'workspace' | 'disconnected';
  deploymentAvailable: boolean;
  activeId: string | null;
  verifiedAt: string | null;
  targets: { id: string; location: BackupS3Location; verifiedAt: string; rotation?: 'cutover' | 'rolled_back' | 'retired' }[];
}
