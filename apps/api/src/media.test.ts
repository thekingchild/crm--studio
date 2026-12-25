import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createDb, runMigrations, type DbClient } from '@crm-studio/db';
import type { MediaItem, MediaPage } from '@crm-studio/shared';
import { expect, it } from 'vitest';
import sharp from 'sharp';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

async function exercise(db?: DbClient) {
  const origin = 'https://media.example.test';
  const dir = await mkdtemp(join(tmpdir(), 'media-test-'));
  const env = loadEnv({ NODE_ENV: 'test', APP_URL: origin, STORAGE_LOCAL_DIR: dir, SESSION_SECRET: randomUUID(), ENCRYPTION_KEY: randomUUID() });
  const app = createApp({ env, db, rateLimitDefaultPerMin: 1000 });
  let owner = '';
  const request = async (path: string, body?: unknown, token = owner, status = 200, method = body ? 'POST' : 'GET') => {
    const form = body instanceof FormData;
    const r = await app.request('/api/v1/' + path, {
      method,
      headers: {
        ...(token.startsWith('crm_live_') ? { authorization: 'Bearer ' + token } : { cookie: token }),
        ...(!form && body ? { 'content-type': 'application/json' } : {}),
      },
      body: form ? body : JSON.stringify(body),
    });
    if (status) expect(r.status, path + ' ' + (r.ok ? '' : await r.clone().text())).toBe(status);
    return r;
  };
  const cookie = (r: Response) => r.headers.get('set-cookie')!.split(';')[0]!;
  const login = { email: 'owner@media.test', password: 'StrongPass1!' };
  try {
    const setup = await request(
      'auth/setup',
      { workspaceName: 'Studio', adminName: 'Owner', adminEmail: login.email, password: login.password, defaultCurrency: 'USD', timezone: 'UTC' },
      '',
      201,
    );
    owner = cookie(setup);
    const ownerId = (await setup.json()).user.id;
    const { roles } = await (await request('roles')).json();
    const other = { email: 'member@media.test', password: login.password };
    const { member } = await (
      await request('members', { name: 'Staff', ...other, roleId: roles.find((r: { key: string }) => r.key === 'member').id }, owner, 201)
    ).json();
    const staff = cookie(await request('auth/login', other, ''));
    const list = async (token = owner, query = ''): Promise<MediaPage> => (await request('media' + query, undefined, token)).json();
    const limit = (limitBytes: number | null, token = owner, status = 200) => request('media/limit', { limitBytes }, token, status, 'PUT');
    const upload = (name: string, content: string | Blob, token = owner, fields: Record<string, string> = {}, status = 201) => {
      const data = new FormData();
      data.set('file', typeof content === 'string' ? new Blob([content]) : content, name);
      for (const [key, value] of Object.entries(fields)) data.set(key, value);
      return request('media', data, token, status);
    };
    await request('media', undefined, '', 401);
    await limit(10, staff, 403);
    await limit(5);
    const competing = await Promise.all(['one', 'two'].map(n => upload(n + '.txt', 'hello', staff, {}, 0)));
    expect(competing.map(r => r.status).sort()).toEqual([201, 409]);
    const file: MediaItem = await competing.find(r => r.ok)!.json();
    expect(file).toMatchObject({ visibility: 'private', sizeBytes: 5, publicUrl: null });
    expect(JSON.stringify(file)).not.toContain('storageKey');
    expect((await list()).items).toHaveLength(0);
    expect((await list(staff)).usage).toMatchObject({ usedBytes: 5, myBytes: 5, fileCount: 1, limitBytes: 5 });
    const content = file.downloadUrl.slice(8);
    await request(content, undefined, owner, 404);
    expect(await (await request(content, undefined, staff)).text()).toBe('hello');
    const edit = (revision: number, visibility: string, teamId?: string, token = staff, status = 200) =>
      request('media/' + file.id, { revision, visibility, teamId }, token, status, 'PATCH');
    await edit(1, 'public', undefined, owner, 409);
    await edit(1, 'team', randomUUID(), staff, 403);
    const { team } = await (await request('teams', { name: 'Design' }, owner, 201)).json();
    const members = (memberIds: string[]) => request('record-access/teams/' + team.id, { memberIds }, owner, 200, 'PUT');
    await members([ownerId, member.id]);
    await edit(1, 'team', team.id);
    expect((await list(owner, '?view=team')).total).toBe(1);
    await request(content);
    await members([member.id]);
    await request(content, undefined, owner, 404);
    const pub: MediaItem = await (await edit(2, 'public')).json();
    const open = (f: MediaItem) => app.request(f.publicUrl!);
    expect(pub.publicUrl).toMatch(/^https:\/\/media.example.test\/api\/v1\/public\/media\//);
    const publicFile = await open(pub);
    expect(await publicFile.text()).toBe('hello');
    expect(publicFile.headers.get('content-disposition')).toContain('attachment');
    expect(publicFile.headers.get('cache-control')).toContain('no-store');
    await edit(3, 'private');
    await edit(3, 'public', undefined, staff, 409);
    const next = await (await edit(4, 'public')).json();
    expect((await open(pub)).status).toBe(404);
    expect((await open(next)).status).toBe(200);
    await request('media/' + file.id + '?revision=5', undefined, owner, 409, 'DELETE');
    await request('media/' + file.id + '?revision=5', undefined, staff, 200, 'DELETE');
    expect((await open(next)).status).toBe(404);
    expect((await list()).usage.usedBytes).toBe(0);
    await limit(0);
    await upload('blocked.txt', 'x', staff, {}, 409);
    await limit(null);
    for (const name of ['unsafe.svg', 'bad.png', 'bad.pdf', 'bad.docx', 'bad.txt']) await upload(name, '<svg onload="alert(1)">', staff, {}, 400);
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'red' } })
      .png()
      .toBuffer();
    const image = await (await upload('Example.png', new Blob([new Uint8Array(png)]), owner, { visibility: 'public' })).json();
    expect((await open(image)).headers.get('content-type')).toBe('image/png');
    expect((await request('media/' + image.id + '/content?preview=1')).headers.get('content-type')).toBe('image/webp');
    await upload('A.csv', 'one,two');
    expect((await list(owner, '?sort=size&order=asc&limit=1')).items[0]?.name).toBe('A.csv');
    expect((await list(staff, '?view=public&search=EXAM&kind=image')).total).toBe(1);
    const { plainTextKey: key } = await (await request('auth/connections/keys', { name: 'Agent', scopes: ['media:read', 'media:write'] }, owner, 201)).json();
    await limit(1, key, 403);
    await upload('publish.txt', 'test', key, { visibility: 'public' }, 403);
    const client = new Client({ name: 'media', version: '1.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(origin + '/mcp'), {
        fetch: (input, init) => Promise.resolve(app.fetch(new Request(input, init))),
        requestInit: { headers: { Authorization: 'Bearer ' + key } },
      }),
    );
    try {
      const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: args });
        const text = (result.content as { text: string }[])[0]!.text;
        expect(result.isError, text).not.toBe(true);
        return JSON.parse(text);
      };
      const media = await call('upload_media', { name: 'notes.txt', dataBase64: 'aGVsbG8=' });
      expect((await call('list_media', { search: 'notes' })).items[0].id).toBe(media.id);
      expect((await call('get_media', { id: media.id })).dataBase64).toBe('aGVsbG8=');
      expect((await client.callTool({ name: 'share_media', arguments: { id: media.id, revision: 1, visibility: 'public' } })).isError).toBe(true);
      await call('delete_media', { id: media.id, revision: 1 });
      const large = await (await upload('multi.txt', 'a'.repeat(48 * 1024) + 'hello')).json();
      const first = await call('get_media', { id: large.id });
      expect(first.nextOffset).toBe(48 * 1024);
      expect(await call('get_media', { id: large.id, offset: first.nextOffset })).toMatchObject({ dataBase64: 'aGVsbG8=', nextOffset: null });
      await call('delete_media', { id: large.id, revision: 1 });
    } finally {
      await client.close();
    }
    if (db) {
      await limit(2048);
      const { run } = await (await request('backups/run', { includeFiles: true }, owner, 201)).json();
      expect(run.filesCount).toBeGreaterThanOrEqual(2);
      await request('backups/restore?runId=' + run.id, {});
      owner = cookie(await request('auth/login', login, ''));
      expect((await list()).usage).toMatchObject({ fileCount: 2, limitBytes: 2048 });
      expect((await open(image)).status).toBe(404);
      expect(Buffer.from(await (await request('media/' + image.id + '/content')).arrayBuffer())).toEqual(png);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
it('enforces media privacy, quotas, sharing and MCP scopes', () => exercise(), 30000);
const url = process.env.MEDIA_TEST_DATABASE_URL;
it.skipIf(!url)(
  'checks PostgreSQL media concurrency, access and portable recovery',
  async () => {
    await runMigrations(url!);
    const { db, queryClient } = createDb(url!);
    try {
      await exercise(db);
    } finally {
      await queryClient.end();
    }
  },
  60000,
);
