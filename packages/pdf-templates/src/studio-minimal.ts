export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export interface StudioMinimalShellProps {
  title: string;
  accentColor?: string;
  watermark?: string;
  bodyHtml: string;
}

/** Print-optimized HTML wrapper matching CRM Studio's calm typography and stone palette. */
export function renderStudioMinimalHtml({ title, accentColor = '#4b5bd6', watermark, bodyHtml }: StudioMinimalShellProps): string {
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
      .accent { color: ${escapeHtml(accentColor)}; }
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
