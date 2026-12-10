const HEX_COLOR_RE = /^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{5})?$|^#[0-9a-fA-F]{4}$/;

export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Validates a CSS hex color token so untrusted values cannot inject arbitrary CSS declarations. */
export function safeCssHexColor(color?: string | null, fallback = '#4b5bd6'): string {
  const trimmed = (color ?? '').trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed : fallback;
}

export interface StudioMinimalShellProps {
  title: string;
  accentColor?: string;
  watermark?: string;
  bodyHtml: string;
}

/** Print-optimized HTML wrapper matching CRM Studio's calm typography and stone palette. */
export function renderStudioMinimalHtml({ title, accentColor = '#4b5bd6', watermark, bodyHtml }: StudioMinimalShellProps): string {
  const safeAccent = safeCssHexColor(accentColor);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(title)}</title>
    <style>
      @page { size: A4; margin: 14mm; }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
        color: #1d1c1a;
        background: #ffffff;
        font-size: 12.5px;
        line-height: 1.5;
        position: relative;
      }
      .accent { color: ${safeAccent}; }
      .watermark {
        position: fixed;
        top: 42%;
        left: 50%;
        transform: translate(-50%, -50%) rotate(-32deg);
        font-size: 72px;
        font-weight: 700;
        letter-spacing: 0.14em;
        color: rgba(29, 28, 26, 0.06);
        pointer-events: none;
        text-transform: uppercase;
      }
    </style>
  </head>
  <body>
    ${watermark ? `<div class="watermark">${escapeHtml(watermark)}</div>` : ''}
    ${bodyHtml}
  </body>
</html>`;
}
