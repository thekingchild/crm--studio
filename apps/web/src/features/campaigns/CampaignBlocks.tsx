import { ArrowDown, ArrowUp, Copy, Trash2 } from 'lucide-react';
import { CAMPAIGN_MERGE_VARIABLES } from '@crm-studio/shared';
import { RichTextEditor } from '../../components/RichTextEditor.js';
import { sanitizeClientHtml } from '../../components/SafeHtml.js';

const kinds = { text: 'Rich text', heading: 'Headline', image: 'Image', video: 'Linked video', button: 'Button', callout: 'Callout', divider: 'Divider' };
type Kind = keyof typeof kinds;
type Block = { id: string; kind: Kind; text: string; link: string; image: string };
function block(kind: Kind): Block {
  return { id: crypto.randomUUID(), kind, text: '', link: '', image: '' };
}
const rich = (b: Block) => b.kind === 'text' || b.kind === 'callout';
const media = (b: Block) => b.kind === 'video' || b.kind === 'image';
const linked = (b: Block) => b.kind === 'video' || b.kind === 'button';
function secure(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}
function complete(b: Block) {
  return (!media(b) || secure(b.image)) && (!linked(b) || secure(b.link)) && (rich(b) || b.kind === 'divider' || !!b.text.trim());
}
export function validBlocks(blocks: Block[]) {
  return blocks.every(complete);
}
function escape(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

// Keep the editor structure in the sanitized email itself, including after a draft is reopened.
export function writeBlocks(blocks: Block[]) {
  return blocks
    .map(b => {
      const link = secure(b.link) ? escape(b.link) : '';
      const alt = escape(b.text);
      const image = secure(b.image)
        ? `<img src="${escape(b.image)}" alt="${alt}" width="540" style="display:block;width:100%;max-width:540px;height:auto" />`
        : '';
      const body = {
        text: b.text,
        heading: `<h2 style="margin:0;font-size:24px;line-height:1.25">${alt}</h2>`,
        image,
        video: `<a href="${link}">${image}▶ ${alt}</a>`,
        button: `<a href="${link}" style="display:inline-block;padding:12px 22px;background-color:#20384c;color:#ffffff;border-radius:6px;text-decoration:none;font-weight:600">${alt}</a>`,
        callout: `<div style="padding:16px;background-color:#eff4f7;color:#20384c;border-radius:6px">${b.text}</div>`,
        divider: '<hr />',
      }[b.kind];
      return `<div class="campaign-${b.kind}" style="margin:0 0 18px">${body}</div>`;
    })
    .join('');
}

export function readBlocks(html: string): Block[] {
  const clean = sanitizeClientHtml(html);
  const root = document.createElement('template');
  root.innerHTML = clean;
  const elements = Array.from(root.content.children);
  if (!elements.length || elements.some(el => !el.className.startsWith('campaign-') || !Object.hasOwn(kinds, el.className.slice(9))))
    return [{ ...block('text'), text: clean }];
  return elements.map(el => {
    const item = block(el.className.slice(9) as Kind);
    const img = el.querySelector('img');
    item.text = media(item)
      ? (img?.alt ?? '')
      : item.kind === 'callout'
        ? (el.firstElementChild?.innerHTML ?? '')
        : rich(item)
          ? el.innerHTML
          : (el.textContent ?? '');
    item.link = el.querySelector('a')?.getAttribute('href') ?? '';
    item.image = img?.getAttribute('src') ?? '';
    return item;
  });
}

export function CampaignBlocks({ blocks, change }: { blocks: Block[]; change: (next: Block[]) => void }) {
  return (
    <div className="col" style={{ gap: 10 }}>
      {blocks.map((b, i) => {
        const update = (field: 'link' | 'text' | 'image', value: string) => change(blocks.map(item => (item === b ? { ...b, [field]: value } : item)));
        const move = (dir: number) => {
          const next = blocks.slice();
          next.splice(i, 1);
          next.splice(i + dir, 0, b);
          change(next);
        };
        return (
          <div key={b.id} className="panel col" style={{ gap: 8, padding: 10 }}>
            <div className="row">
              <strong>{kinds[b.kind]}</strong>
              <span className="sp" />
              <button type="button" className="ibtn" aria-label="Move up" disabled={!i} onClick={() => move(-1)}>
                <ArrowUp size={14} />
              </button>
              <button type="button" className="ibtn" aria-label="Move down" disabled={i === blocks.length - 1} onClick={() => move(1)}>
                <ArrowDown size={14} />
              </button>
              <button
                type="button"
                className="ibtn"
                aria-label="Duplicate block"
                onClick={() => change([...blocks.slice(0, i + 1), { ...b, id: crypto.randomUUID() }, ...blocks.slice(i + 1)])}
              >
                <Copy size={14} />
              </button>
              <button type="button" className="ibtn" aria-label="Remove block" onClick={() => change(blocks.filter(item => item !== b))}>
                <Trash2 size={14} />
              </button>
            </div>
            {rich(b) ? (
              <RichTextEditor value={b.text} onChange={value => update('text', value)} tokens={CAMPAIGN_MERGE_VARIABLES} />
            ) : b.kind === 'divider' ? (
              <hr />
            ) : (
              <input
                className="input"
                aria-label="Block text"
                value={b.text}
                placeholder={b.kind === 'image' ? 'Describe the image' : b.kind === 'heading' ? 'Headline' : 'Link label'}
                onChange={e => update('text', e.target.value)}
              />
            )}
            {media(b) && (
              <input
                className="input"
                aria-label="Image URL"
                placeholder={b.kind === 'image' ? 'https://… image URL' : 'https://… video thumbnail URL'}
                value={b.image}
                onChange={e => update('image', e.target.value)}
              />
            )}
            {linked(b) && (
              <input
                className="input"
                aria-label="Destination URL"
                placeholder="https://… destination URL"
                value={b.link}
                onChange={e => update('link', e.target.value)}
              />
            )}
            {!complete(b) && <small className="muted">Complete the text and use HTTPS for any links.</small>}
          </div>
        );
      })}
      <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
        {(Object.keys(kinds) as Kind[]).map(kind => (
          <button key={kind} type="button" className="btn btn-secondary btn-sm" onClick={() => change([...blocks, block(kind)])}>
            + {kinds[kind]}
          </button>
        ))}
      </div>
    </div>
  );
}
