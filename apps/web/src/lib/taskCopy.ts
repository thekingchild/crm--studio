import { writeEditorDraft, type TaskTitle } from '@crm-studio/shared';

const prefix = 'crm:task-title:v1:';
export const lifetime = 24 * 60 * 60 * 1000;
export interface DeviceTitle {
  title: string;
  revision: string | null;
  expiresAt: number;
  raw: string;
}
export class DeviceConflict extends Error {}
const utf8 = new TextEncoder();
const bytes = (text: string) => Uint8Array.from(atob(text), c => c.charCodeAt(0));
const encode = (buffer: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buffer)));

export function purgeTaskCopies(all = false) {
  try {
    for (const name of Object.keys(localStorage)) {
      if (!name.startsWith(prefix)) continue;
      const expiry = Number(localStorage.getItem(name)?.split('.')[0]);
      if (all || !Number.isFinite(expiry) || expiry <= Date.now() || expiry > Date.now() + lifetime) localStorage.removeItem(name);
    }
  } catch {
    /* Storage may be disabled. The online editor still works. */
  }
}

function validate(title: string, revision: string | null) {
  const data: TaskTitle = { kind: 'task', version: 1, title };
  return writeEditorDraft.parse({ revision, data });
}

// Only ciphertext, a random IV and an authenticated expiry survive a reload.
// A new session gets a different key even when the same person signs back in.
export async function openTaskCopy(owner: string, secret: string) {
  const key = await crypto.subtle.importKey('raw', bytes(secret), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const name = prefix + encode(await crypto.subtle.digest('SHA-256', utf8.encode(owner + ':' + secret)));
  const params = (iv: Uint8Array<ArrayBuffer>, expiry: number) => ({ name: 'AES-GCM', iv, additionalData: utf8.encode(name + ':' + expiry) });
  const current = () => localStorage.getItem(name);
  async function read(): Promise<DeviceTitle | null> {
    const raw = current();
    if (raw === null) return null;
    const [time, iv, cipher] = raw.split('.');
    const expiresAt = Number(time);
    if (expiresAt <= Date.now()) {
      localStorage.removeItem(name);
      return null;
    }
    if (!iv || !cipher || !Number.isFinite(expiresAt) || expiresAt > Date.now() + lifetime || raw.length > 4096) throw Error('Invalid copy');
    const plain = await crypto.subtle.decrypt(params(bytes(iv), expiresAt), key, bytes(cipher));
    const value = writeEditorDraft.parse(JSON.parse(new TextDecoder().decode(plain)));
    if (value.data.kind !== 'task') throw Error('Invalid title');
    return { raw, title: value.data.title, revision: value.revision, expiresAt };
  }
  // Serialize read/compare/write across tabs. Never overwrite or discard a competing edit.
  async function replace(expected: DeviceTitle | null, next: string | null) {
    await navigator.locks.request(name, () => {
      if (current() !== (expected?.raw ?? null) || (expected && expected.expiresAt <= Date.now())) throw new DeviceConflict();
      if (next) localStorage.setItem(name, next);
      else localStorage.removeItem(name);
    });
  }
  return {
    read,
    discard: (copy: DeviceTitle) => replace(copy, null),
    async save(expected: DeviceTitle | null, title: string, revision: string | null): Promise<DeviceTitle> {
      const input = validate(title, revision);
      const expiresAt = Date.now() + lifetime;
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const encrypted = await crypto.subtle.encrypt(params(iv, expiresAt), key, utf8.encode(JSON.stringify(input)));
      const raw = [expiresAt, encode(iv.buffer), encode(encrypted)].join('.');
      await replace(expected, raw);
      return { title: title.trim(), revision, expiresAt, raw };
    },
  };
}
