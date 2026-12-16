import { Hono } from 'hono';
import sharp from 'sharp';
import type { StorageService } from './storage-service.js';
import { fileTypeFromBuffer } from 'file-type';
import sanitize from 'sanitize-html';
import type { BillingBrandingDto, PublicBranding } from '@crm-studio/shared';
import { escapeHtmlText } from '../lib/sanitize.js';

// Shared previews are public even when a document itself needs a private token.
export function cleanIntroduction(html: string) {
  return sanitize(html, { allowedTags: ['p', 'br', 'strong', 'em', 'b', 'i', 's', 'ul', 'ol', 'li', 'h2', 'h3', 'blockquote'], allowedAttributes: {} });
}
export async function brandImageType(bytes: Uint8Array, favicon: boolean) {
  if (bytes.byteLength > (favicon ? 256 * 1024 : 2 * 1024 * 1024)) return null;
  const detected = await fileTypeFromBuffer(bytes).catch(() => undefined);
  if (!detected || !['image/png', 'image/jpeg', 'image/webp'].includes(detected.mime)) return null;
  const head = Buffer.from(bytes.subarray(0, 512));
  if (head.toString('utf8').toLowerCase().includes('<script')) return null;
  if (favicon) {
    if (detected.mime !== 'image/png' || head.length < 33 || head.toString('ascii', 12, 16) !== 'IHDR') return null;
    const size = head.readUInt32BE(16);
    if (size < 16 || size > 1024 || size !== head.readUInt32BE(20)) return null;
  }
  return detected;
}
export function uploadedBrandImage(value: unknown, workspaceId: string) {
  if (typeof value !== 'string') return null;
  const prefix = '/api/v1/public/logos/' + workspaceId + '/';
  return value.startsWith(prefix) && /^(?:logo|favicon)-[a-z0-9-]+\.(?:png|jpg|webp)$/.test(value.slice(prefix.length)) ? value : null;
}

export function publicBranding(workspaceId: string, branding: Partial<BillingBrandingDto>, fallback: string): PublicBranding {
  const shareHtml = typeof branding.shareHtml === 'string' ? cleanIntroduction(branding.shareHtml) : '';
  const text = shareHtml
    .replace(/<\/?(?:strong|em|i|s|b)>/g, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    browserTitle: typeof branding.browserTitle === 'string' && branding.browserTitle.trim() ? branding.browserTitle.trim() : fallback,
    faviconUrl: uploadedBrandImage(branding.faviconUrl, workspaceId),
    logoUrl: uploadedBrandImage(branding.logoUrl, workspaceId),
    shareHtml: text ? shareHtml : '',
    description: Array.from(text).length > 200 ? Array.from(text).slice(0, 199).join('') + '…' : text || 'Open this shared link to view the details.',
  };
}

export function previewHead(brand: PublicBranding, appUrl: string) {
  const title = escapeHtmlText(brand.browserTitle);
  const description = escapeHtmlText(brand.description);
  const image = escapeHtmlText(new URL(brand.logoUrl || brand.faviconUrl || '/icon-512.png', appUrl).href);
  const icon = escapeHtmlText(brand.faviconUrl || '/favicon.svg');
  return `<title>${title}</title>
<link rel="icon" href="${icon}">
<meta name="robots" content="noindex,nofollow">
<meta name="description" content="${description}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${title}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:image" content="${image}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${description}">
<meta name="twitter:image" content="${image}">`;
}

export function installBranding(read: () => Promise<PublicBranding>, storage: StorageService) {
  const router = new Hono();
  const cache = new Map<number, { logo: string; image: Promise<Buffer | null> }>();
  router.get('/manifest.webmanifest', async c => {
    const brand = await read();
    const icons = [192, 512].map(size => ({
      src: brand.logoUrl ? '/api/v1/public/site-branding/icon/' + size + '?v=' + encodeURIComponent(brand.logoUrl.split('/').pop()!) : '/icon-' + size + '.png',
      sizes: size + 'x' + size,
      type: 'image/png',
    }));
    return c.body(
      JSON.stringify({
        id: '/',
        name: brand.browserTitle,
        short_name: brand.browserTitle,
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#fbfaf8',
        theme_color: '#1d1c1a',
        icons,
      }),
      200,
      { 'Content-Type': 'application/manifest+json' },
    );
  });
  router.get('/icon/:size', async c => {
    const size = Number(c.req.param('size'));
    if (![180, 192, 512].includes(size)) return c.notFound();
    const logo = (await read()).logoUrl;
    const fallback = () => c.redirect('/icon-' + size + '.png');
    if (!logo) return fallback();
    // Only load the validated workspace upload, never a URL supplied by a browser.
    const render = async () => {
      const bytes = await storage.getObject(logo.slice('/api/v1/public/'.length));
      if (!bytes || !(await brandImageType(bytes, false))) return null;
      return sharp(bytes, { limitInputPixels: 16000000 }).rotate().resize(size, size, { fit: 'contain', background: '#ffffff' }).png().toBuffer();
    };
    if (cache.get(size)?.logo !== logo) cache.set(size, { logo, image: render().catch(() => null) });
    const image = await cache.get(size)!.image;
    if (!image) {
      cache.delete(size);
      return fallback();
    }
    return new Response(new Uint8Array(image), { headers: { 'Content-Type': 'image/png' } });
  });
  return router;
}
