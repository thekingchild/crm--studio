import DOMPurify from 'dompurify';
import { useMemo, type CSSProperties } from 'react';

const ALLOWED_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|gif|webp);base64,/i;

let hooksInstalled = false;

function ensureDomPurifyHooks() {
  if (hooksInstalled || typeof window === 'undefined') return;
  hooksInstalled = true;
  DOMPurify.addHook('afterSanitizeAttributes', node => {
    if (node.tagName === 'A' && node.getAttribute('target') === '_blank') {
      node.setAttribute('rel', 'noopener noreferrer');
    }
    if (node.tagName === 'IMG') {
      const src = (node.getAttribute('src') ?? '').trim();
      if (src.toLowerCase().startsWith('data:') && !ALLOWED_DATA_IMAGE_RE.test(src)) {
        node.removeAttribute('src');
      }
    }
  });
}

export function sanitizeClientHtml(html: string): string {
  if (!html) return '';
  ensureDomPurifyHooks();
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'svg', 'math', 'base', 'meta', 'link'],
    FORBID_ATTR: ['srcdoc', 'formaction', 'xlink:href', 'srcset'],
    ALLOW_DATA_ATTR: false,
  });
}

export function SafeHtml({
  html,
  className,
  style,
}: {
  html: string;
  className?: string;
  style?: CSSProperties;
}) {
  const clean = useMemo(() => sanitizeClientHtml(html), [html]);
  return <div className={className} style={style} dangerouslySetInnerHTML={{ __html: clean }} />;
}
