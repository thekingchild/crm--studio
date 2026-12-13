import { expect, it, vi, afterEach } from 'vitest';
import { DeviceConflict, openTaskCopy, lifetime, purgeTaskCopies } from './taskCopy.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('keeps one encrypted, expiring title per workspace, user and session and rejects stale changes', async () => {
  const entries: Record<string, string> = { other: 'keep' };
  vi.stubGlobal(
    'localStorage',
    Object.assign(entries, {
      getItem: (name: string) => entries[name] ?? null,
      setItem: (name: string, value: string) => {
        entries[name] = value;
      },
      removeItem: (name: string) => {
        delete entries[name];
      },
    }),
  );
  vi.stubGlobal('navigator', { locks: { request: (_name: string, fn: () => void) => fn() } });
  const secret = btoa('a'.repeat(32));
  const open = () => openTaskCopy('workspace:member', secret);
  const store = await open();
  const saved = await store.save(null, 'Synthetic title', null);
  expect(JSON.stringify(entries)).not.toMatch(/workspace|member|Synthetic/);
  expect(JSON.stringify(entries)).not.toContain(secret);
  expect(await (await open()).read()).toEqual(saved);
  for (const other of [
    await openTaskCopy('workspace:other', secret),
    await openTaskCopy('different:member', secret),
    await openTaskCopy('workspace:member', btoa('b'.repeat(32))),
  ])
    expect(await other.read()).toBeNull();
  await expect(store.save(null, 'Racing write', null)).rejects.toThrow(DeviceConflict);
  await expect(store.save(saved, 'a'.repeat(201), null)).rejects.toThrow();
  const updated = await store.save(saved, 'New title', crypto.randomUUID());
  await expect(store.discard(saved)).rejects.toThrow(DeviceConflict);
  expect(await store.read()).toEqual(updated);
  await store.discard(updated);
  expect(await store.read()).toBeNull();
  const final = await store.save(null, 'Expires', null);
  vi.spyOn(Date, 'now').mockReturnValue(final.expiresAt - lifetime + 1);
  expect(await store.read()).toEqual(final);
  vi.spyOn(Date, 'now').mockReturnValue(final.expiresAt);
  expect(await store.read()).toBeNull();
  await store.save(null, 'Sign out', null);
  purgeTaskCopies(true);
  expect(await store.read()).toBeNull();
  expect(entries.other).toBe('keep');
});
