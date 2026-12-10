/**
 * Simple, Tally-inspired, email-client-safe (table-based, inline-CSS) HTML email layout builder.
 * Renders cleanly across Gmail, Apple Mail, Outlook, and mobile clients on a crisp white canvas.
 */

export interface BrandedEmailSummaryRow {
  label: string;
  value: string;
  emphasize?: boolean;
}

export type EmailLayoutStyle = 'simple' | 'branded' | 'plain';

export interface BrandedEmailOptions {
  workspaceName: string;
  brandColor?: string;
  logoUrl?: string | null;
  companyAddress?: string;
  preheader?: string;
  badgeText?: string;
  badgeTone?: 'accent' | 'green' | 'amber' | 'red';
  headline: string;
  showHeadline?: boolean;
  bodyHtml: string;
  summaryRows?: BrandedEmailSummaryRow[];
  ctaLabel?: string;
  ctaUrl?: string;
  footerNote?: string;
  unsubscribeUrl?: string;
  unsubscribeNote?: string;
  layoutStyle?: EmailLayoutStyle;
}

function escapeAttr(val: string): string {
  return val.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeText(val: string): string {
  return val.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function safeHexColor(val: string | undefined, fallback = '#4b5bd6'): string {
  return /^#[0-9a-fA-F]{3,8}$/.test(val || '') ? val! : fallback;
}

function safeHttpUrl(val?: string | null): string | null {
  const trimmed = (val || '').trim();
  if (!trimmed) return null;
  return /^https?:\/\//i.test(trimmed) || trimmed.startsWith('/') ? trimmed : null;
}

function monogram(name: string): string {
  const parts = (name || 'CS').trim().split(/\s+/).filter(Boolean);
  return parts.length >= 2 ? `${parts[0]![0]}${parts[1]![0]}`.toUpperCase() : (parts[0] ?? 'CS').slice(0, 2).toUpperCase();
}

/**
 * Resolves a workspace logoUrl (including relative `/api/v1/public/branding/...` paths)
 * into an absolute URL safe for external email clients.
 */
export function resolveEmailLogoUrl(logoUrl: string | null | undefined, appUrl: string): string | null {
  const raw = (logoUrl || '').trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw) || /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(raw)) {
    return raw;
  }
  if (raw.startsWith('/')) {
    const base = (appUrl || '').trim().replace(/\/+$/, '');
    return base ? `${base}${raw}` : raw;
  }
  return null;
}

export function renderBrandedEmailHtml(opts: BrandedEmailOptions): string {
  const accent = safeHexColor(opts.brandColor, '#4b5bd6');
  const style: EmailLayoutStyle = opts.layoutStyle ?? 'simple';
  const safeWs = escapeText(opts.workspaceName || 'CRM Studio');
  const safePreheader = escapeText(opts.preheader || opts.headline);
  const safeHeadline = escapeText(opts.headline);

  const logoBlock = opts.logoUrl
    ? `<img src="${escapeAttr(opts.logoUrl)}" alt="${safeWs}" height="34" style="display:block;max-height:36px;max-width:160px;width:auto;border:0;outline:none;text-decoration:none;" />`
    : `<table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr>
        <td style="width:28px;height:28px;border-radius:7px;background:${accent};color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;font-size:12px;font-weight:700;text-align:center;vertical-align:middle;line-height:28px;">${escapeText(monogram(opts.workspaceName))}</td>
        <td style="padding-left:10px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;font-size:15px;font-weight:600;color:#111827;letter-spacing:-0.01em;">${safeWs}</td>
      </tr></table>`;

  const summaryHtml =
    opts.summaryRows && opts.summaryRows.length > 0
      ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:20px 0;border-top:1px solid #eceef2;border-bottom:1px solid #eceef2;">
          ${opts.summaryRows
            .map(
              (r, idx) => `<tr>
                <td style="padding:${idx === 0 ? '11px' : '9px'} 0 ${idx === opts.summaryRows!.length - 1 ? '11px' : '9px'};font-size:13.5px;color:#6b7280;border-top:${idx === 0 ? 'none' : '1px solid #f3f4f6'};">${escapeText(r.label)}</td>
                <td align="right" style="padding:${idx === 0 ? '11px' : '9px'} 0 ${idx === opts.summaryRows!.length - 1 ? '11px' : '9px'};font-size:${r.emphasize ? '14.5px' : '13.5px'};font-weight:${r.emphasize ? '700' : '600'};color:${r.emphasize ? '#111827' : '#374151'};border-top:${idx === 0 ? 'none' : '1px solid #f3f4f6'};">${escapeText(r.value)}</td>
              </tr>`,
            )
            .join('')}
        </table>`
      : '';

  const safeCtaUrl = safeHttpUrl(opts.ctaUrl);
  const ctaHtml =
    opts.ctaLabel && safeCtaUrl
      ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:22px 0 8px;">
          <tr>
            <td style="border-radius:6px;background:${accent};">
              <a href="${escapeAttr(safeCtaUrl)}" target="_blank" rel="noreferrer" style="display:inline-block;padding:10px 20px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;font-size:14px;font-weight:500;color:#ffffff;text-decoration:none;border-radius:6px;">${escapeText(opts.ctaLabel)}</a>
            </td>
          </tr>
        </table>
        <p style="margin:10px 0 0;font-size:12px;line-height:1.5;color:#71717a;word-break:break-all;">
          Link: <a href="${escapeAttr(safeCtaUrl)}" style="color:${accent};text-decoration:underline;">${escapeText(safeCtaUrl)}</a>
        </p>`
      : '';

  const headlineHtml = opts.showHeadline
    ? `<h1 style="margin:0 0 16px;font-size:18px;line-height:1.35;font-weight:700;color:#111827;letter-spacing:-0.01em;">${safeHeadline}</h1>`
    : '';

  const footerAddress = opts.companyAddress ? `<div style="margin-top:4px;white-space:pre-line;">${escapeText(opts.companyAddress)}</div>` : '';
  const footerNote = opts.footerNote ? `<div style="margin-top:4px;">${escapeText(opts.footerNote)}</div>` : '';
  const safeUnsubUrl = safeHttpUrl(opts.unsubscribeUrl);
  const unsubscribeBlock = safeUnsubUrl
    ? `<div style="margin-top:8px;">${
        opts.unsubscribeNote ? `${escapeText(opts.unsubscribeNote)} · ` : ''
      }<a href="${escapeAttr(safeUnsubUrl)}" style="color:#71717a;text-decoration:underline;">Unsubscribe</a></div>`
    : '';

  if (style === 'plain') {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${safeHeadline}</title>
</head>
<body style="margin:0;padding:0;background-color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;color:#1f2328;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${safePreheader}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#ffffff;">
    <tr>
      <td align="center" style="padding:28px 20px;">
        <table role="presentation" width="580" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:580px;">
          <tr>
            <td style="font-size:15px;line-height:1.65;color:#1f2328;text-align:left;">
              ${headlineHtml}
              ${opts.bodyHtml}
              ${summaryHtml}
              ${ctaHtml}
            </td>
          </tr>
          <tr>
            <td style="padding-top:24px;border-top:1px solid #eceef2;margin-top:24px;font-size:12px;line-height:1.6;color:#71717a;text-align:left;">
              <div style="padding-top:16px;">
                <span style="color:#52525b;font-weight:600;">${safeWs}</span>
                ${footerAddress}
                ${footerNote}
                ${unsubscribeBlock}
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
  }

  if (style === 'branded') {
    const badgeColors: Record<NonNullable<BrandedEmailOptions['badgeTone']>, { bg: string; fg: string }> = {
      accent: { bg: '#eef0ff', fg: accent },
      green: { bg: '#e8f5ee', fg: '#1e6b43' },
      amber: { bg: '#fdf4e3', fg: '#8f5e0e' },
      red: { bg: '#fdecea', fg: '#b23c30' },
    };
    const badgeStyle = badgeColors[opts.badgeTone ?? 'accent'];
    const badgeHtml = opts.badgeText
      ? `<div style="margin-bottom:12px;"><span style="display:inline-block;padding:4px 10px;border-radius:999px;background:${badgeStyle.bg};color:${badgeStyle.fg};font-size:11px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;">${escapeText(opts.badgeText)}</span></div>`
      : '';
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${safeHeadline}</title>
</head>
<body style="margin:0;padding:0;background-color:#fafafa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;color:#1f2328;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${safePreheader}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#fafafa;padding:28px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="580" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:580px;background-color:#ffffff;border:1px solid #eceef2;border-radius:10px;overflow:hidden;">
          <tr>
            <td style="padding:24px 32px 16px;border-bottom:1px solid #f3f4f6;">
              ${logoBlock}
            </td>
          </tr>
          <tr>
            <td style="padding:26px 32px 24px;">
              ${badgeHtml}
              <h1 style="margin:0 0 14px;font-size:19px;line-height:1.35;font-weight:700;color:#111827;letter-spacing:-0.015em;">${safeHeadline}</h1>
              <div style="font-size:15px;line-height:1.65;color:#1f2328;">
                ${opts.bodyHtml}
              </div>
              ${summaryHtml}
              ${ctaHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:18px 32px 22px;background-color:#fafafa;border-top:1px solid #eceef2;font-size:12px;line-height:1.6;color:#71717a;">
              <strong style="color:#52525b;">${safeWs}</strong>
              ${footerAddress}
              ${footerNote}
              ${unsubscribeBlock}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
  }

  // Default: Simple, Tally-inspired layout (pure white canvas, left-aligned logo, clean typography, hairline dividers)
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${safeHeadline}</title>
</head>
<body style="margin:0;padding:0;background-color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;color:#1f2328;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${safePreheader}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#ffffff;">
    <tr>
      <td align="center" style="padding:36px 20px 32px;">
        <table role="presentation" width="580" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:580px;background-color:#ffffff;">
          <tr>
            <td style="padding:0 0 28px 0;text-align:left;">
              ${logoBlock}
            </td>
          </tr>
          <tr>
            <td style="padding:0;font-size:15px;line-height:1.65;color:#1f2328;text-align:left;">
              ${headlineHtml}
              ${opts.bodyHtml}
              ${summaryHtml}
              ${ctaHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:32px 0 0 0;text-align:left;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-top:1px solid #eceef2;">
                <tr>
                  <td style="padding:18px 0 0 0;font-size:12px;line-height:1.6;color:#71717a;">
                    <span style="color:#52525b;font-weight:600;">${safeWs}</span>
                    ${footerAddress}
                    ${footerNote}
                    ${unsubscribeBlock}
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
