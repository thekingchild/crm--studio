import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { and, asc, desc, eq, gt, lte, securityAuditCheckpoints, securityAuditEvents, sql, type DbClient } from '@crm-studio/db';
import { auditEventSchema, type AuditChange, type AuditCheckpoint, type AuditPage, type AuditQuery, type SecurityAuditEvent } from '@crm-studio/shared';
import { sha256Hex } from '../lib/crypto.js';

type Row = typeof securityAuditEvents.$inferSelect;
export type AuditActor = Pick<SecurityAuditEvent, 'workspaceId' | 'actorId' | 'channel' | 'correlationId'>;
type Chain = {
  checkpoint: AuditCheckpoint | null;
  tip: Row | undefined;
  rows: () => AsyncIterable<Row>;
  save: (event: Row, checkpoint: AuditCheckpoint, pruneThrough?: number) => Promise<void>;
};
export interface AuditStore {
  locked<T>(workspaceId: string, work: (chain: Chain) => Promise<T>): Promise<T>;
}

export class MemoryAuditStore implements AuditStore {
  readonly chains = new Map<string, { events: Row[]; checkpoint: AuditCheckpoint }>();
  private pending = Promise.resolve();

  locked<T>(workspaceId: string, work: (chain: Chain) => Promise<T>) {
    const task = this.pending.then(() => {
      const current = this.chains.get(workspaceId);
      const events = current?.events ?? [];
      return work({
        checkpoint: current ? { ...current.checkpoint } : null,
        tip: events.at(-1),
        rows: async function* () {
          yield* events;
        },
        save: async (event, checkpoint, through = 0) => {
          const retained = through ? events.filter(e => e.sequence > through) : events;
          retained.push(event);
          this.chains.set(workspaceId, { events: retained, checkpoint: { ...checkpoint } });
        },
      });
    });
    this.pending = task.then(
      () => {},
      () => {},
    );
    return task;
  }
}

export class DrizzleAuditStore implements AuditStore {
  constructor(private db: DbClient) {}
  locked<T>(workspaceId: string, work: (chain: Chain) => Promise<T>) {
    const table = securityAuditEvents;
    const scoped = eq(table.workspaceId, workspaceId);
    return this.db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'security-audit:' + workspaceId}, 0))`);
      const [checkpoint] = await tx.select().from(securityAuditCheckpoints).where(eq(securityAuditCheckpoints.workspaceId, workspaceId));
      const [tip] = await tx.select().from(table).where(scoped).orderBy(desc(table.sequence)).limit(1);
      return work({
        checkpoint: checkpoint ?? null,
        tip,
        rows: async function* () {
          let last: number | undefined;
          for (;;) {
            const batch: Row[] = await tx
              .select()
              .from(table)
              .where(and(scoped, last === undefined ? undefined : gt(table.sequence, last)))
              .orderBy(asc(table.sequence))
              .limit(500);
            yield* batch;
            if (batch.length < 500) break;
            last = batch.at(-1)!.sequence;
          }
        },
        save: async (event, signed, through) => {
          if (through) await tx.delete(table).where(and(scoped, lte(table.sequence, through)));
          await tx.insert(table).values(event);
          await tx
            .insert(securityAuditCheckpoints)
            .values(signed)
            .onConflictDoUpdate({
              target: securityAuditCheckpoints.workspaceId,
              set: { payload: signed.payload, signature: signed.signature },
            });
        },
      });
    });
  }
}

const origin = '0'.repeat(64);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const headSchema = z.strictObject({
  sequence: z.int().positive(),
  digest,
  through: z.int().nonnegative(),
  anchor: digest,
});
type Head = z.infer<typeof headSchema>;
export class AuditIntegrityError extends Error {}
export class AuditConflict extends Error {}
const invalid = () => new AuditIntegrityError('Audit verification failed. Preserve the records and check the signed checkpoint.');

function matches(event: SecurityAuditEvent, q: AuditQuery) {
  return (
    (!q.actorId || event.actorId === q.actorId) &&
    (!q.channel || event.channel === q.channel) &&
    (!q.action || event.action === q.action) &&
    (!q.resource || event.resource === q.resource) &&
    (!q.resourceId || event.resourceId === q.resourceId) &&
    (!q.correlationId || event.correlationId === q.correlationId) &&
    (!q.from || Date.parse(event.timestamp) >= Date.parse(q.from)) &&
    (!q.to || Date.parse(event.timestamp) <= Date.parse(q.to)) &&
    (!q.beforeSequence || event.sequence < q.beforeSequence)
  );
}

export class SecurityAudit {
  private readonly key: Buffer;
  constructor(
    private store: AuditStore,
    secret: string,
    private now: () => Date = () => new Date(),
  ) {
    this.key = createHmac('sha256', secret).update('crm-studio/security-audit/v1').digest();
  }

  private sign(workspaceId: string, payload: string): AuditCheckpoint {
    return {
      workspaceId,
      payload,
      signature: createHmac('sha256', this.key)
        .update(workspaceId + ':' + payload)
        .digest('hex'),
    };
  }

  private open(workspaceId: string, checkpoint: AuditCheckpoint): Head {
    const expected = this.sign(workspaceId, checkpoint.payload);
    if (
      checkpoint.workspaceId !== workspaceId ||
      !digest.safeParse(checkpoint.signature).success ||
      !timingSafeEqual(Buffer.from(checkpoint.signature), Buffer.from(expected.signature))
    )
      throw invalid();
    return headSchema.parse(JSON.parse(checkpoint.payload));
  }

  private head(workspaceId: string, chain: Chain): Head {
    if (!chain.checkpoint && !chain.tip) return { sequence: 0, digest: origin, through: 0, anchor: origin };
    if (!chain.checkpoint || !chain.tip) throw invalid();
    const head = this.open(workspaceId, chain.checkpoint);
    if (head.sequence !== chain.tip.sequence || head.digest !== chain.tip.digest) throw invalid();
    return head;
  }

  private async write(chain: Chain, head: Head, actor: AuditActor, change: AuditChange, pruneThrough?: number) {
    const sequence = head.sequence + 1;
    const { workspaceId } = actor;
    const event = auditEventSchema.parse({ ...change, ...actor, sequence, timestamp: this.now().toISOString() });
    const payload = JSON.stringify(event);
    const hash = sha256Hex(head.digest + payload);
    const checkpoint = this.sign(workspaceId, JSON.stringify({ ...head, sequence, digest: hash }));
    await chain.save({ workspaceId, sequence, payload, digest: hash }, checkpoint, pruneThrough);
    return checkpoint;
  }

  append(actor: AuditActor, change: AuditChange) {
    return this.store.locked(actor.workspaceId, chain => this.write(chain, this.head(actor.workspaceId, chain), actor, change));
  }

  // Validate the entire retained chain in bounded batches, even when returning one filtered page.
  private async verify(workspaceId: string, chain: Chain, visit: (event: SecurityAuditEvent, row: Row) => void, pin?: AuditCheckpoint) {
    const head = this.head(workspaceId, chain);
    const pinned = pin ? this.open(workspaceId, pin) : null;
    let sequence = head.through;
    let hash = head.anchor;
    if (pinned && pinned.sequence < head.through) throw new AuditConflict('This checkpoint predates the retained boundary. Select a newer checkpoint.');
    if (pinned && (pinned.sequence > head.sequence || (pinned.sequence === sequence && pinned.digest !== hash))) throw invalid();
    for await (const row of chain.rows()) {
      hash = sha256Hex(hash + row.payload);
      if (row.workspaceId !== workspaceId || row.sequence !== ++sequence || row.digest !== hash || (pinned?.sequence === sequence && pinned.digest !== hash))
        throw invalid();
      const event = auditEventSchema.parse(JSON.parse(row.payload));
      if (event.sequence !== sequence || event.workspaceId !== workspaceId) throw invalid();
      visit(event, row);
    }
    if (sequence !== head.sequence || hash !== head.digest) throw invalid();
    return head;
  }

  read(workspaceId: string, query: AuditQuery = {}, limit = 50, pin?: AuditCheckpoint): Promise<AuditPage> {
    return this.store.locked(workspaceId, async chain => {
      const events: SecurityAuditEvent[] = [];
      let count = 0;
      const head = await this.verify(
        workspaceId,
        chain,
        event => {
          if (matches(event, query)) events[count++ % limit] = event;
        },
        pin,
      );
      events.sort((a, b) => b.sequence - a.sequence);
      return { events, next: count > limit ? events.at(-1)!.sequence : null, checkpoint: chain.checkpoint, sequence: head.sequence, through: head.through };
    });
  }

  async retain(actor: AuditActor, cutoff: string, expected?: AuditCheckpoint) {
    if (!Number.isFinite(Date.parse(cutoff)) || Date.parse(cutoff) > this.now().getTime() - 86400000)
      throw new AuditConflict('Keep at least 24 hours of history.');
    return this.store.locked(actor.workspaceId, async chain => {
      let boundary: Row | undefined;
      let eligible = true;
      const head = await this.verify(actor.workspaceId, chain, (event, row) => {
        if (Date.parse(event.timestamp) >= Date.parse(cutoff)) eligible = false;
        if (eligible) boundary = row;
      });
      if (
        expected &&
        (expected.workspaceId !== actor.workspaceId || expected.signature !== chain.checkpoint?.signature || expected.payload !== chain.checkpoint.payload)
      )
        throw new AuditConflict('History changed. Preview retention again.');
      const through = boundary?.sequence ?? head.through;
      const count = through - head.through;
      if (!expected || !boundary) return { count, through, checkpoint: chain.checkpoint };
      const checkpoint = await this.write(
        chain,
        { ...head, through, anchor: boundary.digest },
        actor,
        {
          action: 'retention',
          resource: 'audit',
          before: { through: head.through },
          after: { through, count, cutoff },
        },
        through,
      );
      return { count, through, checkpoint };
    });
  }
}
