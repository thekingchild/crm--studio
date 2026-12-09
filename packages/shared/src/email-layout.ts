/**
 * Responsive, email-client-safe (table-based, inline-CSS) HTML email layout builder.
 * Renders cleanly across Gmail, Apple Mail, Outlook, and mobile clients.
 */

export interface BrandedEmailSummaryRow {
  label: string;
  value: string;
  emphasize?: boolean;
}

export interface BrandedEmailOptions {
  workspaceName: string;
  brandColor?: string;
  logoUrl?: string | null;
  companyAddress?: string;
  preheader?: string;
  badgeText?: string;
  badgeTone?: 'accent' | 'green' | 'amber' | 'red';
  headline: string;
  bodyHtml: string;
  summaryRows?: BrandedEmailSummaryRow[];
  ctaLabel?: string;
  ctaUrl?: string;
  footerNote?: string;
}

function escapeAttr(val: string): string {
  return val.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeText(val: string): string {
  return val.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function monogram(name: string): string {
  const parts = (name || 'CS').trim().split(/\s+/).filter(Boolean);
  return parts.length >= 2 ? `${parts[0]![0]}${parts[1]![0]}`.toUpperCase() : (parts[0] ?? 'CS').slice(0, 2).toUpperCase();
}

export function renderBrandedEmailHtml(opts: BrandedEmailOptions): string {
  const accent = /^#[0-9a-fA-F]{3,8}$/.test(opts.brandColor || '') ? opts.brandColor! : '#4b5bd6';
  const badgeColors: Record<NonNullable<BrandedEmailOptions['badgeTone']>, { bg: string; fg: string }> = {
    accent: { bg: '#eef0ff', fg: accent },
    green: { bg: '#e8f5ee', fg: '#1e6b43' },
    amber: { bg: '#fdf4e3', fg: '#8f5e0e' },
    red: { bg: '#fdecea', fg: '#b23c30' },
  };
  const badgeStyle = badgeColors[opts.badgeTone ?? 'accent'];
  const safeWs = escapeText(opts.workspaceName || 'CRM Studio');
  const safePreheader = escapeText(opts.preheader || opts.headline);
  const safeHeadline = escapeText(opts.headline);

  const logoBlock = opts.logoUrl
    ? `<img src="${escapeAttr(opts.logoUrl)}" alt="${safeWs}" height="34" style="display:block;max-height:34px;max-width:160px;width:auto;border:0;" />`
    : `<table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr>
        <td style="width:32px;height:32px;border-radius:8px;background:${accent};color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;font-size:13px;font-weight:700;text-align:center;vertical-align:middle;">${escapeText(monogram(opts.workspaceName))}</td>
        <td style="padding-left:10px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;font-size:16px;font-weight:700;color:#1d1c1a;letter-spacing:-0.01em;">${safeWs}</td>
      </tr></table>`;

  const badgeHtml = opts.badgeText
    ? `<div style="margin-bottom:12px;"><span style="display:inline-block;padding:4px 10px;border-radius:999px;background:${badgeStyle.bg};color:${badgeStyle.fg};font-size:11px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;">${escapeText(opts.badgeText)}</span></div>`
    : '';

  const summaryHtml =
    opts.summaryRows && opts.summaryRows.length > 0
      ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:20px 0;background:#f7f6f3;border:1px solid #e9e7e2;border-radius:10px;">
          ${opts.summaryRows
            .map(
              (r, idx) => `<tr>
                <td style="padding:${idx === 0 ? '12px' : '8px'} 16px ${idx === opts.summaryRows!.length - 1 ? '12px' : '8px'};font-size:13px;color:#6b6760;border-top:${idx === 0 ? 'none' : '1px solid #eceae4'};">${escapeText(r.label)}</td>
                <td align="right" style="padding:${idx === 0 ? '12px' : '8px'} 16px ${idx === opts.summaryRows!.length - 1 ? '12px' : '8px'};font-size:${r.emphasize ? '15px' : '13px'};font-weight:${r.emphasize ? '700' : '600'};color:${r.emphasize ? '#1d1c1a' : '#2c2a27'};border-top:${idx === 0 ? 'none' : '1px solid #eceae4'};">${escapeText(r.value)}</td>
              </tr>`,
            )
            .join('')}
        </table>`
      : '';

  const ctaHtml =
    opts.ctaLabel && opts.ctaUrl
      ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:24px 0 8px;">
          <tr>
            <td style="border-radius:8px;background:${accent};">
              <a href="${escapeAttr(opts.ctaUrl)}" target="_blank" rel="noreferrer" style="display:inline-block;padding:12px 24px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">${escapeText(opts.ctaLabel)}</a>
            </td>
          </tr>
        </table>
        <p style="margin:10px 0 0;font-size:11.5px;line-height:1.5;color:#8c8880;word-break:break-all;">
          If the button doesn&apos;t work, copy and paste this link into your browser:<br />
          <a href="${escapeAttr(opts.ctaUrl)}" style="color:${accent};text-decoration:underline;">${escapeText(opts.ctaUrl)}</a>
        </p>`
      : '';

  const footerAddress = opts.companyAddress ? `<div style="margin-top:4px;white-space:pre-line;">${escapeText(opts.companyAddress)}</div>` : '';
  const footerNote = opts.footerNote ? `<div style="margin-top:6px;">${escapeText(opts.footerNote)}</div>` : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${safeHeadline}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f3f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;color:#1d1c1a;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${safePreheader}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f4f3f0;padding:28px 14px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:600px;background-color:#ffffff;border:1px solid #e9e7e2;border-radius:14px;overflow:hidden;box-shadow:0 4px 16px rgba(24,22,19,0.05);">
          <tr>
            <td style="height:5px;background:${accent};font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:24px 32px 18px;border-bottom:1px solid #f0eeea;">
              ${logoBlock}
            </td>
          </tr>
          <tr>
            <td style="padding:28px 32px 26px;">
              ${badgeHtml}
              <h1 style="margin:0 0 14px;font-size:21px;line-height:1.3;font-weight:700;color:#1d1c1a;letter-spacing:-0.02em;">${safeHeadline}</h1>
              <div style="font-size:14.5px;line-height:1.65;color:#3f3d38;">
                ${opts.bodyHtml}
              </div>
              ${summaryHtml}
              ${ctaHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:18px 32px 22px;background-color:#fbfaf8;border-top:1px solid #f0eeea;font-size:12px;line-height:1.55;color:#8c8880;">
              <strong style="color:#57544e;">${safeWs}</strong>
              ${footerAddress}
              ${footerNote}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
