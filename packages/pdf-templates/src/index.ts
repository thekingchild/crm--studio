export interface GotenbergPdfOptions {
  gotenbergUrl: string;
  html: string;
  paperWidth?: string;
  paperHeight?: string;
  marginTop?: string;
  marginBottom?: string;
  marginLeft?: string;
  marginRight?: string;
}

/** Sends a self-contained HTML document to Gotenberg Chromium endpoint and returns the PDF bytes. */
export async function renderHtmlToPdf(options: GotenbergPdfOptions): Promise<Uint8Array> {
  const form = new FormData();
  const policy =
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'\">";
  const html = /<head\b[^>]*>/i.test(options.html)
    ? options.html.replace(/<head\b[^>]*>/i, tag => `${tag}${policy}`)
    : `<!doctype html><html><head>${policy}</head><body>${options.html}</body></html>`;
  const blob = new Blob([html], { type: 'text/html; charset=utf-8' });
  form.append('files', blob, 'index.html');
  form.append('printBackground', 'true');
  form.append('paperWidth', options.paperWidth ?? '8.27'); // A4 default
  form.append('paperHeight', options.paperHeight ?? '11.69');
  form.append('marginTop', options.marginTop ?? '0.4');
  form.append('marginBottom', options.marginBottom ?? '0.4');
  form.append('marginLeft', options.marginLeft ?? '0.4');
  form.append('marginRight', options.marginRight ?? '0.4');

  const endpoint = `${options.gotenbergUrl.replace(/\/$/, '')}/forms/chromium/convert/html`;
  const response = await fetch(endpoint, { method: 'POST', body: form, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`Gotenberg PDF rendering failed (${response.status}): ${body}`);
  }
  const buffer = await response.arrayBuffer();
  return new Uint8Array(buffer);
}

export async function checkGotenbergHealth(gotenbergUrl: string): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const start = performance.now();
  try {
    const res = await fetch(`${gotenbergUrl.replace(/\/$/, '')}/health`, {
      signal: AbortSignal.timeout(3000),
    });
    return {
      ok: res.ok,
      latencyMs: Math.round(performance.now() - start),
      ...(res.ok ? {} : { error: `HTTP ${res.status}` }),
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - start),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export * from './engagement-templates.js';
export * from './qr.js';
export * from './report-templates.js';
export * from './statement-template.js';
export * from './studio-minimal.js';
export * from './templates.js';
