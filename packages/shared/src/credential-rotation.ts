import { z } from 'zod';

export const rotationKinds = ['email', 'sender', 'gateway', 'whatsapp', 'department', 'piping', 'webhook', 'api_key', 'googleAuth', 'turnstile'] as const;
export type RotationKind = (typeof rotationKinds)[number];
export const rotationFields = {
  apiKey: 'API key',
  smtpPass: 'SMTP password',
  sesAccessKeyId: 'SES access key ID',
  sesSecretAccessKey: 'SES secret access key',
  imapPassword: 'IMAP password',
  secretKey: 'Secret key',
  webhookSecret: 'Webhook secret',
  encryptionKey: 'Encryption key',
  accessToken: 'Access token',
  appSecret: 'App secret',
  webhookVerifyToken: 'Webhook verification token',
  clientSecret: 'Client secret',
  signingSecret: 'Signing secret',
};
export type RotationField = keyof typeof rotationFields;
const base = {
  target: z.string().regex(/^[a-zA-Z_]+:[a-f0-9-]{36}$/),
  version: z.string().regex(/^[a-f0-9]{64}$/),
  confirmed: z.literal(true),
};
const values = z.partialRecord(
  z.enum(Object.keys(rotationFields) as RotationField[]),
  z
    .string()
    .min(1)
    .max(4096)
    .regex(/^[^\r\n\0]+$/),
);
export const credentialRotationSchema = z.discriminatedUnion('action', [
  z.strictObject({ ...base, action: z.literal('test'), values }),
  z.strictObject({ ...base, action: z.literal('activate'), values, ticket: z.uuid() }),
  z.strictObject({ ...base, action: z.enum(['rollback', 'retire', 'cancel']) }),
]);
export type CredentialRotationInput = z.infer<typeof credentialRotationSchema>;
export type RotationTarget = {
  target: string;
  kind: RotationKind;
  label: string;
  version: string;
  fields: RotationField[];
  state: 'active' | 'tested' | 'cutover' | 'rolled_back' | 'retired' | 'changed' | 'expired';
  verification: string;
};
