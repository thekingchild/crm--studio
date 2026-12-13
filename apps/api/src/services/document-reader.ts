import { execFile } from 'node:child_process';
import { documentMaxBytes } from '@crm-studio/shared';

export type DocumentReader = (bytes: Buffer, kind: 'pdf' | 'image', signal: AbortSignal) => Promise<{ text: string; ocr: boolean }[]>;
export function documentType(bytes: Buffer) {
  if (!bytes.length || bytes.length > documentMaxBytes) return null;
  if (bytes.subarray(0, 5).toString() === '%PDF-') return 'pdf';
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) || bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'image';
  return null;
}

// Only fixed commands and numeric page indexes are arguments. Document bytes use stdin.
// Restrict the decoder's address space, CPU, output and elapsed time independently.
function run(tool: string, args: string[], bytes: Buffer, signal: AbortSignal, maxBuffer = 128 * 1024): Promise<Buffer> {
  signal.throwIfAborted();
  const { PATH, LD_LIBRARY_PATH, TESSDATA_PREFIX } = process.env;
  return new Promise((resolve, reject) => {
    const child = execFile(
      '/bin/sh',
      ['-c', 'ulimit -v 524288 && ulimit -t 8 && exec "$@"', 'document-reader', tool, ...args],
      {
        env: { PATH, LD_LIBRARY_PATH, TESSDATA_PREFIX, OMP_THREAD_LIMIT: '1', LC_ALL: 'C' },
        cwd: '/tmp',
        encoding: 'buffer',
        maxBuffer,
        signal,
        timeout: 10000,
        killSignal: 'SIGKILL',
      },
      (error, stdout, stderr) => {
        if (error) reject(new Error(error.code === 127 || error.code === 'ENOENT' ? 'Decoder unavailable' : 'Unreadable document'));
        else if (stderr.toString().includes('Syntax Error')) reject(new Error('Invalid PDF'));
        else resolve(stdout);
      },
    );
    child.stdin!.on('error', () => {}).end(bytes);
  });
}
export const readDocument: DocumentReader = async (bytes, kind, signal) => {
  const ocr = async (image: Buffer) => ({
    text: (await run('tesseract', ['stdin', 'stdout', '-l', 'eng', '--psm', '6'], image, signal)).toString().trim(),
    ocr: true,
  });
  if (kind === 'image') return [await ocr(bytes)];
  const raw = await run('pdftotext', ['-layout', '-enc', 'UTF-8', '-l', '6', '-', '-'], bytes, signal);
  const pages = raw.toString().split('\f');
  if (!pages.at(-1)?.trim()) pages.pop();
  if (!pages.length || pages.length > 5) throw new Error('Page limit');
  const result = [];
  for (const [index, text] of pages.entries()) {
    if (text.trim().length >= 25) result.push({ text, ocr: false });
    else {
      const page = String(index + 1);
      const image = await run('pdftoppm', ['-png', '-scale-to', '1900', '-singlefile', '-f', page, '-l', page, '-'], bytes, signal, 16 * 1024 * 1024);
      result.push(await ocr(image));
    }
  }
  return result;
};
