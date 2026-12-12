import net from 'node:net';
import tls from 'node:tls';
import { assertSafeHost } from './ssrf.js';

export interface ImapTestConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  folder?: string;
}

export interface ImapTestResult {
  ok: boolean;
  message: string;
  mailboxMessages?: number;
  unseenMessages?: number;
  latencyMs: number;
}

const MAX_IMAP_BUFFER_BYTES = 64 * 1024;

function quoteImapString(val: string): string {
  const escaped = val
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/[\r\n]/g, '');
  return `"${escaped}"`;
}

/**
 * Lightweight IMAP4rev1 connectivity & authentication test using Node built-in tls/net sockets.
 * Enforces DNS-resolving SSRF protection (`assertSafeHost`) and bounded socket buffers before dialing.
 */
export async function testImapConnection(cfg: ImapTestConfig, timeoutMs = 10_000): Promise<ImapTestResult> {
  const start = Date.now();
  const host = cfg.host.trim();
  const port = Number(cfg.port) || (cfg.secure ? 993 : 143);
  const folder = (cfg.folder || 'INBOX').trim() || 'INBOX';

  if (!host) {
    return { ok: false, message: 'IMAP host is required.', latencyMs: 0 };
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, message: 'IMAP port must be between 1 and 65535.', latencyMs: 0 };
  }
  if (!cfg.user.trim()) {
    return { ok: false, message: 'IMAP username is required.', latencyMs: 0 };
  }
  if (!cfg.password) {
    return { ok: false, message: 'IMAP password is required (save password or enter one to test).', latencyMs: 0 };
  }

  let address: string;
  try {
    address = await assertSafeHost(host);
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'IMAP host is blocked by SSRF policy.',
      latencyMs: Date.now() - start,
    };
  }

  return new Promise<ImapTestResult>(resolve => {
    let settled = false;
    let buffer = '';
    let step: 'greeting' | 'starttls' | 'login' | 'select' | 'logout' = 'greeting';
    let mailboxMessages: number | undefined;

    const finish = (res: ImapTestResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve(res);
    };

    const tlsOptions = {
      servername: net.isIP(host) ? undefined : host,
      rejectUnauthorized: true,
      checkServerIdentity: (_name: string, cert: tls.PeerCertificate) => tls.checkServerIdentity(host, cert),
    };
    let socket: net.Socket = cfg.secure ? tls.connect({ host: address, port, ...tlsOptions }) : net.connect({ host: address, port });

    const login = () => {
      step = 'login';
      socket.write(`A1 LOGIN ${quoteImapString(cfg.user.trim())} ${quoteImapString(cfg.password)}\r\n`);
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        message: `Connection to ${host}:${port} timed out after ${Math.round(timeoutMs / 1000)}s.`,
        latencyMs: Date.now() - start,
      });
    }, timeoutMs);

    const monitor = (connection: net.Socket) => {
      connection.on('error', err => {
        finish({
          ok: false,
          message: `IMAP connection error: ${err.message}`,
          latencyMs: Date.now() - start,
        });
      });

      connection.on('close', () => {
        if (!settled) {
          finish({
            ok: false,
            message: 'IMAP server closed the connection unexpectedly.',
            latencyMs: Date.now() - start,
          });
        }
      });
    };

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      if (buffer.length > MAX_IMAP_BUFFER_BYTES) {
        finish({
          ok: false,
          message: 'IMAP server response exceeded safety buffer limit.',
          latencyMs: Date.now() - start,
        });
        return;
      }
      const lines = buffer.split('\r\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line) continue;
        if (step === 'greeting') {
          if (line.startsWith('* OK') || line.startsWith('* PREAUTH')) {
            if (cfg.secure) {
              login();
            } else {
              step = 'starttls';
              socket.write('A0 STARTTLS\r\n');
            }
          } else if (line.startsWith('* BYE') || line.startsWith('* NO')) {
            finish({ ok: false, message: `Server rejected connection: ${line}`, latencyMs: Date.now() - start });
            return;
          }
        } else if (step === 'starttls') {
          if (/^A0 OK(?: |$)/i.test(line)) {
            socket.off('data', onData);
            buffer = '';
            const secured = tls.connect({ socket, ...tlsOptions });
            socket = secured;
            monitor(secured);
            secured.once('secureConnect', () => {
              secured.on('data', onData);
              login();
            });
            return;
          }
          if (/^A0 (?:NO|BAD)(?: |$)/i.test(line)) {
            finish({ ok: false, message: 'The IMAP server did not accept STARTTLS.', latencyMs: Date.now() - start });
            return;
          }
        } else if (step === 'login') {
          if (line.startsWith('A1 OK')) {
            step = 'select';
            socket.write(`A2 EXAMINE ${quoteImapString(folder)}\r\n`);
          } else if (line.startsWith('A1 NO') || line.startsWith('A1 BAD')) {
            finish({
              ok: false,
              message: `Authentication failed for ${cfg.user}.`,
              latencyMs: Date.now() - start,
            });
            return;
          }
        } else if (step === 'select') {
          const existsMatch = line.match(/^\*\s+(\d+)\s+EXISTS/i);
          if (existsMatch) {
            mailboxMessages = parseInt(existsMatch[1]!, 10);
          }
          if (line.startsWith('A2 OK')) {
            step = 'logout';
            socket.write('A3 LOGOUT\r\n');
            finish({
              ok: true,
              message: `Connected to ${host}:${port} (${folder}${mailboxMessages !== undefined ? `, ${mailboxMessages} messages` : ''}).`,
              mailboxMessages,
              latencyMs: Date.now() - start,
            });
            return;
          } else if (line.startsWith('A2 NO') || line.startsWith('A2 BAD')) {
            finish({
              ok: false,
              message: `Authenticated, but folder "${folder}" could not be opened: ${line.replace(/^A2\s+(NO|BAD)\s*/i, '')}`,
              latencyMs: Date.now() - start,
            });
            return;
          }
        }
      }
    };
    monitor(socket);
    socket.on('data', onData);
  });
}
