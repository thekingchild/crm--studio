import yauzl from 'yauzl';

export interface ExtractedZipEntry {
  filename: string;
  data: Buffer;
}

export interface ZipExtractionLimits {
  maxEntries?: number;
  strict?: boolean;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}

const DEFAULT_ZIP_MAX_ENTRIES = 2_000;
const DEFAULT_ZIP_MAX_ENTRY_BYTES = 25 * 1024 * 1024; // 25 MB per file
const DEFAULT_ZIP_MAX_TOTAL_BYTES = 150 * 1024 * 1024; // 150 MB total uncompressed

/**
 * Standard streaming ZIP reader backed by `yauzl` (supports ZIP64,
 * stored/deflate compression, path-traversal protection, and strict zip-bomb size caps).
 */
export async function extractZipEntries(zipBuffer: Buffer, limits: ZipExtractionLimits = {}): Promise<ExtractedZipEntry[]> {
  if (!zipBuffer || zipBuffer.byteLength < 22) return [];
  const maxEntries = limits.maxEntries ?? DEFAULT_ZIP_MAX_ENTRIES;
  const maxEntryBytes = limits.maxEntryBytes ?? DEFAULT_ZIP_MAX_ENTRY_BYTES;
  const maxTotalBytes = limits.maxTotalBytes ?? DEFAULT_ZIP_MAX_TOTAL_BYTES;

  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(zipBuffer, { lazyEntries: true, autoClose: true, validateEntrySizes: true }, (openErr, zipfile) => {
      if (openErr || !zipfile) {
        return reject(new Error(`Invalid ZIP archive: ${openErr?.message ?? 'unable to open'}`));
      }

      const entries: ExtractedZipEntry[] = [];
      let totalBytes = 0;
      let aborted = false;

      const fail = (err: Error) => {
        if (aborted) return;
        aborted = true;
        try {
          zipfile.close();
        } catch {
          /* ignore */
        }
        reject(err);
      };

      if (limits.strict && zipfile.entryCount > maxEntries) return fail(new Error('Too many ZIP entries'));
      zipfile.on('error', err => fail(err instanceof Error ? err : new Error(String(err))));
      zipfile.on('end', () => {
        if (!aborted) resolve(entries);
      });

      zipfile.on('entry', (entry: yauzl.Entry) => {
        if (aborted) return;
        if (limits.strict && (entry.generalPurposeBitFlag & 1 || entry.fileName.endsWith('/') || ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000))
          return fail(new Error('Unsupported ZIP entry'));
        const filename = String(entry.fileName).replace(/\\/g, '/');

        // Skip directory entries
        if (filename.endsWith('/')) {
          zipfile.readEntry();
          return;
        }

        // Block path traversal segments
        if (filename.startsWith('/') || filename.split('/').some((seg: string) => seg === '..')) {
          return fail(new Error(`ZIP_UNSAFE_PATH: Unsafe entry path "${filename}" rejected.`));
        }

        if (entries.length >= maxEntries) {
          return fail(new Error(`ZIP_LIMIT_EXCEEDED: Archive exceeds maximum entry count (${maxEntries}).`));
        }

        if (entry.uncompressedSize > maxEntryBytes) {
          return fail(new Error(`ZIP_LIMIT_EXCEEDED: Entry "${filename}" exceeds maximum uncompressed size (${maxEntryBytes} bytes).`));
        }

        if (totalBytes + entry.uncompressedSize > maxTotalBytes) {
          return fail(new Error(`ZIP_LIMIT_EXCEEDED: Archive exceeds maximum total uncompressed size (${maxTotalBytes} bytes).`));
        }

        zipfile.openReadStream(entry, (streamErr, readStream) => {
          if (streamErr || !readStream) {
            return fail(streamErr instanceof Error ? streamErr : new Error('Failed to read ZIP entry stream'));
          }

          const chunks: Buffer[] = [];
          let entryReadBytes = 0;

          readStream.on('data', (chunk: Buffer) => {
            if (aborted) return;
            entryReadBytes += chunk.byteLength;
            totalBytes += chunk.byteLength;
            if (entryReadBytes > maxEntryBytes || totalBytes > maxTotalBytes) {
              readStream.destroy();
              return fail(new Error(`ZIP_LIMIT_EXCEEDED: Uncompressed stream exceeded safety limit for "${filename}".`));
            }
            chunks.push(chunk);
          });

          readStream.on('error', err => fail(err instanceof Error ? err : new Error(String(err))));
          readStream.on('end', () => {
            if (aborted) return;
            entries.push({ filename, data: Buffer.concat(chunks) });
            zipfile.readEntry();
          });
        });
      });

      zipfile.readEntry();
    });
  });
}
