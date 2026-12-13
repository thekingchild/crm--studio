import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { and, eq, createDb, roles, users, workspaces, sessions, type DbClient } from '@crm-studio/db';
import { loadEnv } from './config/env.js';
import { SecurityAudit, DrizzleAuditStore } from './services/security-audit.js';
import { emptySignInPolicy, signProof } from './services/sign-in.js';

// Only the installation operator can run this. Rehearsal executes the same transaction and rolls it back.
export async function recoverOwner(db: DbClient, key: string, workspaceId: string, ownerId: string, mode: 'rehearse' | 'recover') {
  const rollback = new Error('Rehearsal');
  let proof = '';
  try {
    await db.transaction(async tx => {
      const [ws] = await tx.select().from(workspaces).where(eq(workspaces.id, workspaceId)).for('update');
      const [owner] = await tx
        .select({ id: users.id })
        .from(users)
        .innerJoin(roles, eq(roles.id, users.roleId))
        .where(
          and(
            eq(users.id, ownerId),
            eq(users.workspaceId, workspaceId),
            eq(users.status, 'active'),
            eq(roles.workspaceId, workspaceId),
            eq(roles.key, 'owner'),
          ),
        )
        .for('update');
      if (!ws || !owner) throw new Error('An active owner of this workspace is required.');
      const revision =
        z
          .int()
          .nonnegative()
          .safeParse((ws.settingsJson?.staffSignIn as { revision?: unknown } | undefined)?.revision).data ?? 0;
      await tx
        .update(workspaces)
        .set({ settingsJson: { ...ws.settingsJson, staffSignIn: emptySignInPolicy(revision + 1) }, updatedAt: new Date() })
        .where(eq(workspaces.id, workspaceId));
      await tx.update(users).set({ totpEnabled: false, totpSecretEnc: null, updatedAt: new Date() }).where(eq(users.id, ownerId));
      await tx.delete(sessions).where(eq(sessions.userId, ownerId));
      const audit = new SecurityAudit(new DrizzleAuditStore(tx), key);
      await audit.append(
        { channel: 'setup', workspaceId, actorId: null, correlationId: randomUUID() },
        { action: 'privilege', resource: 'factor_recovery', resourceId: ownerId, after: { enabled: false, status: 'revoked' } },
      );
      if (mode === 'rehearse') {
        proof = signProof(key, 'rehearsal', [workspaceId, ownerId, revision]);
        throw rollback;
      }
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
  return proof;
}

async function main() {
  const [mode, ws, owner] = process.argv.slice(2);
  if ((mode !== 'rehearse' && mode !== 'recover') || !z.uuid().safeParse(ws).success || !z.uuid().safeParse(owner).success || !process.env.DATABASE_URL)
    throw new Error('Provide DATABASE_URL and rehearse|recover WORKSPACE_ID OWNER_ID.');
  const env = loadEnv();
  const { db, queryClient } = createDb(env.DATABASE_URL);
  try {
    const proof = await recoverOwner(db, env.AUDIT_SIGNING_KEY ?? env.ENCRYPTION_KEY, ws!, owner!, mode);
    console.log(proof || 'Staff sign-in restrictions disabled. Owner sessions revoked. Sign in and enroll a new authenticator.');
  } finally {
    await queryClient.end();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    console.error('Owner recovery failed. Check command arguments, database access and audit configuration.');
    process.exitCode = 1;
  });
