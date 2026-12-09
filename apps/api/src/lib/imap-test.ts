import net from 'node:net';
import tls from 'node:tls';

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

function quoteImapString(val: string): string {
  const escaped = val.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, '');
  return `"${escaped}"`;
}

/**
 * Lightweight IMAP4rev1 connectivity & authentication test using Node built-in tls/net sockets.
 * Verifies TCP/TLS handshake, greeting, LOGIN, and SELECT <folder> without pulling in heavy deps.
 */
export async function testImapConnection(cfg: ImapTestConfig, timeoutMs = 10_000): Promise<ImapTestResult> {
  const start = Date.now();
  const host = cfg.host.trim();
  const port = cfg.port || (cfg.secure ? 993 : 143);
  const folder = (cfg.folder || 'INBOX').trim() || 'INBOX';

  if (!host) {
    return { ok: false, message: 'IMAP host is required.', latencyMs: 0 };
  }
  if (!cfg.user.trim()) {
    return { ok: false, message: 'IMAP username is required.', latencyMs: 0 };
  }
  if (!cfg.password) {
    return { ok: false, message: 'IMAP password is required (save password or enter one to test).', latencyMs: 0 };
  }

  return new Promise<ImapTestResult>(resolve => {
    let settled = false;
    let buffer = '';
    let step: 'greeting' | 'login' | 'select' | 'logout' = 'greeting';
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

    const socket: net.Socket = cfg.secure
      ? tls.connect({ host, port, servername: host, rejectUnauthorized: true })
      : net.connect({ host, port });

    const timer = setTimeout(() => {
      finish({
        ok: false,
        message: `Connection to ${host}:${port} timed out after ${Math.round(timeoutMs / 1000)}s.`,
        latencyMs: Date.now() - start,
      });
    }, timeoutMs);

    socket.on('error', err => {
      finish({
        ok: false,
        message: `IMAP connection error: ${err.message}`,
        latencyMs: Date.now() - start,
      });
    });

    socket.on('close', () => {
      if (!settled) {
        finish({
          ok: false,
          message: 'IMAP server closed the connection unexpectedly.',
          latencyMs: Date.now() - start,
        });
      }
    });

    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\r\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line) continue;
        if (step === 'greeting') {
          if (line.startsWith('* OK') || line.startsWith('* PREAUTH')) {
            step = 'login';
            socket.write(`A1 LOGIN ${quoteImapString(cfg.user.trim())} ${quoteImapString(cfg.password)}\r\n`);
          } else if (line.startsWith('* BYE') || line.startsWith('* NO')) {
            finish({ ok: false, message: `Server rejected connection: ${line}`, latencyMs: Date.now() - start });
            return;
          }
        } else if (step === 'login') {
          if (line.startsWith('A1 OK')) {
            step = 'select';
            socket.write(`A2 EXAMINE ${quoteImapString(folder)}\r\n`);
          } else if (line.startsWith('A1 NO') || line.startsWith('A1 BAD')) {
            finish({
              ok: false,
              message: `Authentication failed for ${cfg.user}: ${line.replace(/^A1\s+(NO|BAD)\s*/i, '')}`,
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
    });
  });
}
