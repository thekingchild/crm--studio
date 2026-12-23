import sanitizeHtmlLib from 'sanitize-html';

const ALLOWED_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=\s]+$/i;

const SAFE_COLOR_RE = [
  /^#[0-9a-f]{3,8}$/i,
  /^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$/i,
  /^rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*(?:0|1|0?\.\d+)\s*\)$/i,
  /^[a-z]+$/i,
];
const SAFE_SIZE_RE = [/^\d+(?:\.\d+)?(?:px|em|rem|%|pt)$/, /^0$/];
const SAFE_SPACING_RE = [/^(?:\d+(?:\.\d+)?(?:px|em|rem|%)|0|auto)(?:\s+(?:\d+(?:\.\d+)?(?:px|em|rem|%)|0|auto)){0,3}$/];

const SANITIZE_OPTIONS: sanitizeHtmlLib.IOptions = {
  allowedTags: [
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'p',
    'br',
    'hr',
    'blockquote',
    'pre',
    'code',
    'ul',
    'ol',
    'li',
    'strong',
    'b',
    'em',
    'i',
    'u',
    's',
    'del',
    'ins',
    'sub',
    'sup',
    'small',
    'mark',
    'span',
    'div',
    'a',
    'img',
    'table',
    'thead',
    'tbody',
    'tfoot',
    'tr',
    'th',
    'td',
    'caption',
    'colgroup',
    'col',
    'figure',
    'figcaption',
  ],
  disallowedTagsMode: 'discard',
  allowedAttributes: {
    '*': ['class', 'title', 'dir', 'lang', 'style'],
    a: ['href', 'name', 'target', 'rel'],
    img: ['src', 'alt', 'width', 'height'],
    th: ['colspan', 'rowspan', 'scope', 'align'],
    td: ['colspan', 'rowspan', 'align'],
    col: ['span'],
    colgroup: ['span'],
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  allowedSchemesByTag: {
    img: ['http', 'https', 'data'],
  },
  allowedSchemesAppliedToAttributes: ['href', 'src'],
  allowProtocolRelative: false,
  allowedStyles: {
    img: { width: SAFE_SIZE_RE, 'max-width': SAFE_SIZE_RE, height: [...SAFE_SIZE_RE, /^auto$/] },
    '*': {
      color: SAFE_COLOR_RE,
      'background-color': SAFE_COLOR_RE,
      'text-align': [/^(?:left|right|center|justify)$/],
      'font-size': SAFE_SIZE_RE,
      'font-weight': [/^(?:normal|bold|bolder|lighter|[1-9]00)$/],
      'font-style': [/^(?:normal|italic)$/],
      'text-decoration': [/^(?:none|underline|line-through)$/],
      'line-height': [/^\d+(?:\.\d+)?(?:px|em|rem|%)?$/],
      margin: SAFE_SPACING_RE,
      'margin-top': SAFE_SIZE_RE,
      'margin-bottom': SAFE_SIZE_RE,
      'margin-left': SAFE_SIZE_RE,
      'margin-right': SAFE_SIZE_RE,
      padding: SAFE_SPACING_RE,
      'padding-top': SAFE_SIZE_RE,
      'padding-bottom': SAFE_SIZE_RE,
      'padding-left': SAFE_SIZE_RE,
      'padding-right': SAFE_SIZE_RE,
      'border-radius': SAFE_SIZE_RE,
      display: [/^(?:block|inline|inline-block|table|table-cell)$/],
    },
  },
  transformTags: {
    a: (tagName, attribs) => {
      const next = { ...attribs };
      if (next.target === '_blank') {
        next.rel = 'noopener noreferrer';
      }
      return { tagName, attribs: next };
    },
    img: (tagName, attribs) => {
      const next = { ...attribs };
      const src = (next.src ?? '').trim();
      if (src.toLowerCase().startsWith('data:') && !ALLOWED_DATA_IMAGE_RE.test(src)) {
        delete next.src;
      }
      return { tagName, attribs: next };
    },
  },
};

/**
 * Server-side HTML sanitizer using an HTML-parser allowlist (sanitize-html)
 * to prevent Stored XSS across Proposals, Contracts, KB articles, Ticket replies, and Emails.
 */
export function sanitizeHtml(input: string): string {
  if (!input) return '';
  return sanitizeHtmlLib(input, SANITIZE_OPTIONS);
}

/**
 * Escapes plain text before embedding it inside an HTML context.
 */
export function escapeHtmlText(input: string): string {
  return input.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function sanitizeProposalBlocks<T extends { type: string }>(blocks: T[]): T[] {
  return blocks.map(block => {
    if ((block.type === 'rich_text' || block.type === 'terms') && 'html' in block && typeof (block as { html?: unknown }).html === 'string') {
      return {
        ...block,
        html: sanitizeHtml((block as unknown as { html: string }).html),
      };
    }
    return block;
  });
}
