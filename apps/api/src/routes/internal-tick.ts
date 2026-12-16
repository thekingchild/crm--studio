import { createHmac, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';

export function internalTickRoutes(
  task: 'report' | 'brokerage' | 'reminder',
  delivery: { tick(ws: string): Promise<number> },
  key: string,
  workspaceIds: () => Promise<string[]>,
) {
  const router = new Hono();
  router.post(task === 'brokerage' ? '/internal/brokerage/tick' : '/internal/' + task + 's/tick', async c => {
    const ts = c.req.header('x-crm-worker-ts') ?? '';
    const sig = c.req.header('x-crm-worker-sig') ?? '';
    if (
      !key ||
      !/^\d{13}$/.test(ts) ||
      Math.abs(Date.now() - Number(ts)) > 60000 ||
      !/^[a-f0-9]{64}$/.test(sig) ||
      !timingSafeEqual(
        createHmac('sha256', key)
          .update(task + '-tick:' + ts)
          .digest(),
        Buffer.from(sig, 'hex'),
      )
    )
      return c.json({ error: 'Invalid worker credentials' }, 401);
    let processed = 0;
    for (const id of await workspaceIds()) processed += await delivery.tick(id);
    return c.json({ processed });
  });
  return router;
}
