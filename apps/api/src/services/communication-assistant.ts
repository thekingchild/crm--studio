import {
  containsCredentials,
  createLocalization,
  type AuthSessionPayload,
  type CommunicationDraft,
  type CommunicationKind,
  type CommunicationSelection,
  type ProposalTemplateDto,
} from '@crm-studio/shared';
import type { HelpdeskStore } from './helpdesk-store.js';
import type { EngagementStore } from './engagement-store.js';
import type { Conversations } from './conversations.js';
import { can, digest } from './sales-rules.js';

export type CommunicationServices = { inbox: Conversations; helpdesk: HelpdeskStore; engagement: EngagementStore };
export function allowedActions({ user }: AuthSessionPayload, actions: CommunicationKind[]) {
  return actions.filter(kind => kind !== 'proposal' || (can(user, 'proposals:read') && can(user, 'proposals:write') && can(user, 'proposals:send')));
}

// Use complete short passages from sanitized HTML. Skip unresolved merge fields and exclude pricing, signature and terms blocks.
function paragraphs(html: string) {
  return html
    .replace(/<\/(?:p|li|div|h[1-6])>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .split(/\n+/)
    .map(clean)
    .filter(value => value && value.length <= 900 && !unsafe(value));
}
const clean = (text: string) =>
  text
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
const unsafe = (text: string) => containsCredentials(text) || text.includes('{{') || text.includes('}}');
function scope(template: ProposalTemplateDto) {
  return template.blocks
    .flatMap(block => {
      if (block.type === 'rich_text') return paragraphs(block.html);
      if (block.type === 'milestones') return block.items.map(item => clean(item.deliverable || item.title)).filter(text => text && !unsafe(text));
      return [];
    })
    .slice(0, 3)
    .join('\n');
}
export async function context(services: CommunicationServices, session: AuthSessionPayload, thread: string, actions: CommunicationKind[]) {
  const target = await services.inbox.draftContext(session, thread);
  if (!target) return null;
  const ws = session.workspace.id;
  const [categories, articles, templates] = await Promise.all([
    actions.includes('knowledge') ? services.helpdesk.listKbCategories(ws, 'public') : [],
    actions.includes('knowledge') ? services.helpdesk.listKbArticles(ws, { visibility: 'public', status: 'published' }) : [],
    actions.includes('proposal') ? services.engagement.listProposalTemplates(ws) : [],
  ]);
  const visible = new Set(categories.filter(c => c.visibility === 'public').map(c => c.id));
  return {
    recipient: digest([target.customerId, target.contactId, target.address]),
    messages: target.messages
      .filter(m => m.body.trim() && !containsCredentials(m.body))
      .slice(-30)
      .reverse(),
    articles: articles.filter(
      a =>
        a.visibility === 'public' &&
        a.status === 'published' &&
        (!a.categoryId || visible.has(a.categoryId)) &&
        !unsafe(a.title) &&
        !containsCredentials(a.bodyHtml),
    ),
    templates: templates
      .filter(item => !unsafe(item.name))
      .map(item => ({ id: item.id, title: item.name, body: scope(item) }))
      .filter(item => item.body),
  };
}
type Context = NonNullable<Awaited<ReturnType<typeof context>>>;
const filler = new Set(
  'that this what when where with could should would please thank thanks have from your does about which comment pour dans avec vous nous quel quelle merci'.split(
    ' ',
  ),
);
function words(text: string) {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter(word => !filler.has(word)));
}
function bestPassage(question: string, html: string) {
  const terms = words(question);
  let passage = '',
    score = 0;
  for (const line of paragraphs(html)) {
    const matches = [...words(line)].filter(word => terms.has(word)).length;
    if (matches > score) {
      score = matches;
      passage = line;
    }
  }
  return passage;
}
function topic(text: string) {
  if (/\b(receipts?|reçus?)\b/i.test(text)) return 'receipt';
  if (/\b(invoices?|factures?)\b/i.test(text)) return 'invoice';
  if (/\b(meetings?|réunions?)\b/i.test(text)) return 'meeting';
  return 'general';
}

export function selectedContext(data: Context, input: CommunicationSelection, session: AuthSessionPayload, thread: string, revision: number) {
  const message = data.messages.find(m => m.id === input.messageId);
  if (!message) return null;
  const { t } = createLocalization(session.user.prefs);
  const sources: CommunicationDraft['sources'] = [{ title: t('Incoming message'), excerpt: clean(message.body).slice(0, 500) }];
  const warnings: CommunicationDraft['warnings'] = ['unsupported'];
  const category = topic(message.body);
  const responses = {
    receipt: 'Could you share the receipt reference and describe what happens when you try to download it?',
    invoice: 'Could you confirm the invoice number and the item you would like us to check?',
    meeting: 'Which dates would work best for a meeting?',
    general: 'Which part of the request would you like us to address first?',
  };
  let specific = t(responses[category]);
  let open = t('What outcome would you like and what have you tried so far?');
  let body = '';
  let sourceVersion = '';
  if (input.kind === 'proposal') {
    const item = data.templates.find(item => item.id === input.templateId);
    if (!item) return null;
    sources.push({ title: item.title, excerpt: item.body });
    body = t('Here is a proposed scope for discussion.') + '\n\n' + item.body;
    specific = t('Would this scope meet your needs?');
    open = t('Which deliverables would you like to prioritize?');
    warnings.push('terms');
  }
  if (input.kind === 'knowledge') {
    const article = data.articles.find(a => a.id === input.articleId);
    if (!article) return null;
    const passage = bestPassage(message.body, article.bodyHtml);
    sourceVersion = digest([article.bodyHtml, article.categoryId, article.updatedAt]);
    sources.push({ title: article.title, href: '/kb/' + encodeURIComponent(article.slug), excerpt: passage });
    if (passage) {
      body = t('Our guide “{title}” says\n\n“{passage}”', { title: article.title, passage });
      specific = t('Does this answer your question?');
      open = t('Which step would you like us to explain further?');
      warnings.push('relevance');
    } else {
      specific = open = t('Could you clarify the specific step or issue you need help with?');
      warnings.push('noMatch');
    }
  }
  const fingerprint = digest([session.workspace.id, session.user.id, thread, data.recipient, revision, input, message, sources, sourceVersion]);
  return {
    fingerprint,
    facts: { kind: input.kind, topic: category, matched: !!body },
    draft: (approach: 'specific' | 'open'): CommunicationDraft => ({
      fingerprint,
      sources,
      warnings,
      reviewRequired: true,
      text: [t(approach === 'specific' ? 'Thanks for your message.' : 'Thanks for the details.'), body, approach === 'specific' ? specific : open]
        .filter(Boolean)
        .join('\n\n'),
    }),
  };
}
