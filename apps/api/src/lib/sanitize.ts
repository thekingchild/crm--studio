/**
 * Server-side HTML sanitizer preventing Stored XSS across Proposals, Contracts,
 * Knowledge Base articles, Ticket replies, and Email templates.
 */

const DANGEROUS_BLOCK_TAGS = /<(script|style|iframe|object|embed|applet|form|svg|math|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const DANGEROUS_VOID_TAGS = /<(script|style|iframe|object|embed|applet|form|input|button|select|textarea|meta|link|base|svg|math)\b[^>]*\/?>/gi;
const EVENT_HANDLER_ATTRS = /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const SRCSET_ATTR = /\s+srcset\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;

function stripControlAndWhitespace(str: string): string {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code > 32) out += str[i];
  }
  return out;
}

function sanitizeUriAttr(_match: string, attrName: string, quote: string, rawVal: string): string {
  const decoded = stripControlAndWhitespace(
    rawVal
      .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/&#(\d+);?/g, (_, dec: string) => String.fromCharCode(parseInt(dec, 10))),
  ).toLowerCase();

  if (
    decoded.startsWith('http://') ||
    decoded.startsWith('https://') ||
    decoded.startsWith('mailto:') ||
    decoded.startsWith('tel:') ||
    decoded.startsWith('#') ||
    decoded.startsWith('/') ||
    /^data:image\/(png|jpeg|jpg|gif|webp);base64,/i.test(decoded)
  ) {
    return ` ${attrName}=${quote}${rawVal}${quote}`;
  }
  return ` ${attrName}=${quote}#${quote}`;
}

export function sanitizeHtml(input: string): string {
  if (!input) return '';
  let out = input;
  // Iteratively strip dangerous blocks to defeat nested tag tricks (e.g. <scr<script>ipt>)
  for (let pass = 0; pass < 3; pass++) {
    const next = out.replace(DANGEROUS_BLOCK_TAGS, '').replace(DANGEROUS_VOID_TAGS, '').replace(EVENT_HANDLER_ATTRS, '').replace(SRCSET_ATTR, '');
    if (next === out) break;
    out = next;
  }

  // Neutralize unsafe href / src / action / xlink:href protocols (javascript:, vbscript:, data:text/html, etc.)
  out = out.replace(/\s+(href|src|action|xlink:href)\s*=\s*(")([^"]*)(")/gi, (m, a: string, q: string, v: string) => sanitizeUriAttr(m, a, q, v));
  out = out.replace(/\s+(href|src|action|xlink:href)\s*=\s*(')([^']*)(')/gi, (m, a: string, q: string, v: string) => sanitizeUriAttr(m, a, q, v));
  // Also strip unquoted javascript:/vbscript:/data: in href/src
  out = out.replace(/\s+(href|src)\s*=\s*(?!["'])(?:javascript|vbscript|data):[^\s>]*/gi, ' $1="#"');

  return out;
}

export function sanitizeProposalBlocks<T extends { type: string }>(blocks: T[]): T[] {
  return blocks.map(block => {
    if (block.type === 'rich_text' && 'html' in block && typeof (block as { html?: unknown }).html === 'string') {
      return {
        ...block,
        html: sanitizeHtml((block as unknown as { html: string }).html),
      };
    }
    return block;
  });
}
