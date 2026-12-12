import type { WhatsappCatalogTemplate, WhatsappTemplateMapping, WhatsappTemplatePreview } from '@crm-studio/shared';

type RawComponent = { type?: string; format?: string; text?: string; buttons?: Array<{ type?: string; text?: string; url?: string }> };
export interface WhatsAppTemplateComponent {
  type: 'header' | 'body' | 'button';
  sub_type?: 'url';
  index?: string;
  parameters: Array<{ type: 'text'; text: string; parameter_name?: string }>;
}

export type WhatsAppMergeValues = Record<string, string | number | null | undefined>;
const tokenPattern = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
const dynamicUrlPattern = /\{\{1\}\}$/;

export class WhatsAppTemplateError extends Error {}

export function decodeWhatsAppTemplate(row: unknown): WhatsappCatalogTemplate | null {
  if (!row || typeof row !== 'object') return null;
  const source = row as Record<string, unknown>;
  const { id, name, language, status, category } = source;
  if (typeof id !== 'string' || typeof name !== 'string' || typeof language !== 'string' || typeof status !== 'string' || typeof category !== 'string')
    return null;
  const components = Array.isArray(source.components) ? (source.components as RawComponent[]) : [];
  const header = components.find(component => component.type === 'HEADER');
  const body = components.find(component => component.type === 'BODY');
  const footer = components.find(component => component.type === 'FOOTER');
  const buttons = (components.find(component => component.type === 'BUTTONS')?.buttons ?? []).map((button, index) => ({
    index,
    type: button.type ?? '',
    label: button.text ?? '',
    url: button.url,
  }));
  const parameters: WhatsappCatalogTemplate['parameters'] = [];
  for (const [section, text] of [
    ['header', header?.text ?? ''],
    ['body', body?.text ?? ''],
  ] as const) {
    const tokens = [...new Set(Array.from(text.matchAll(tokenPattern), match => match[1]!))];
    if (tokens.every(token => /^\d+$/.test(token))) tokens.sort((a, b) => Number(a) - Number(b));
    parameters.push(...tokens.map(token => ({ key: `${section}:${token}`, token, section })));
  }
  let unsupported: string | null = null;
  if (!body?.text || components.some(component => !['HEADER', 'BODY', 'FOOTER', 'BUTTONS'].includes(component.type ?? ''))) {
    unsupported = 'This template contains components that CRM Studio cannot send.';
  } else if (header && header.format !== 'TEXT') {
    unsupported = 'This template requires a media header.';
  } else if (
    buttons.some(button => !['QUICK_REPLY', 'PHONE_NUMBER', 'URL'].includes(button.type) || (button.url?.includes('{{') && !dynamicUrlPattern.test(button.url)))
  ) {
    unsupported = 'This template contains a button that CRM Studio cannot send.';
  }
  return {
    id,
    name,
    language,
    status,
    category,
    header: header?.text ?? '',
    body: body?.text ?? '',
    footer: footer?.text ?? '',
    parameters,
    buttons,
    unsupported,
  };
}

export function hasDynamicWhatsAppUrl(url: string | undefined): boolean {
  return Boolean(url && dynamicUrlPattern.test(url));
}

export function validateWhatsAppMapping(template: WhatsappCatalogTemplate, mapping: WhatsappTemplateMapping, requireApproved = true): void {
  if (requireApproved && template.status !== 'APPROVED') throw new WhatsAppTemplateError(`Meta template ${template.name} is ${template.status.toLowerCase()}.`);
  if (template.unsupported) throw new WhatsAppTemplateError(template.unsupported);
  if (template.parameters.some(parameter => !Object.hasOwn(mapping.fields, parameter.key))) {
    throw new WhatsAppTemplateError('Choose a CRM field for every WhatsApp template variable.');
  }
  if (Object.keys(mapping.fields).some(key => !template.parameters.some(parameter => parameter.key === key))) {
    throw new WhatsAppTemplateError('The selected Meta template has changed. Reload it and review the field mappings.');
  }
  const dynamicButtons = template.buttons.filter(button => hasDynamicWhatsAppUrl(button.url));
  if (
    mapping.buttons &&
    (dynamicButtons.some(button => !Object.hasOwn(mapping.buttons!, String(button.index))) ||
      Object.keys(mapping.buttons).some(index => !dynamicButtons.some(button => String(button.index) === index)))
  ) {
    throw new WhatsAppTemplateError('The dynamic button layout changed. Reload the Meta template and map each dynamic button.');
  }
  for (const button of template.buttons) {
    if (!button.url || !hasDynamicWhatsAppUrl(button.url)) continue;
    const base = button.url.replace(dynamicUrlPattern, '');
    if (mapping.buttons && mapping.buttons[String(button.index)]?.urlPrefix !== base) {
      throw new WhatsAppTemplateError('The approved button URL changed. Reload the Meta template and select its link source.');
    }
    const target = URL.canParse(base) ? new URL(base) : null;
    if (!target || target.protocol !== 'https:' || target.username || target.password || target.hash) {
      throw new WhatsAppTemplateError('Dynamic WhatsApp buttons need an approved HTTPS URL prefix.');
    }
  }
}

export function buildWhatsAppTemplate(
  template: WhatsappCatalogTemplate,
  mapping: WhatsappTemplateMapping,
  variables: WhatsAppMergeValues,
  previewSample = false,
  requireApproved = true,
): { components: WhatsAppTemplateComponent[]; preview: WhatsappTemplatePreview } {
  validateWhatsAppMapping(template, mapping, requireApproved);
  const components: WhatsAppTemplateComponent[] = [];
  const tokens = new Map<string, string>();
  for (const section of ['header', 'body'] as const) {
    const parameters = template.parameters
      .filter(parameter => parameter.section === section)
      .map(parameter => {
        const field = mapping.fields[parameter.key]!;
        const value = String(variables[field] ?? '')
          .replace(/\s+/g, ' ')
          .trim();
        if (!value) throw new WhatsAppTemplateError(`The notification is missing the value for ${field.replaceAll('_', ' ')}.`);
        if (value.length > 1024) throw new WhatsAppTemplateError(`The value for ${field.replaceAll('_', ' ')} is too long for WhatsApp.`);
        tokens.set(parameter.key, value);
        return {
          type: 'text' as const,
          text: value,
          ...(/^\d+$/.test(parameter.token) ? {} : { parameter_name: parameter.token }),
        };
      });
    if (parameters.length) components.push({ type: section, parameters });
  }
  const buttons = template.buttons.map(button => {
    if (!button.url || !hasDynamicWhatsAppUrl(button.url)) return { label: button.label, url: button.url };
    const base = button.url.replace(dynamicUrlPattern, '');
    const approved = new URL(base);
    const source = mapping.buttons?.[String(button.index)]?.source ?? 'public_url';
    const publicUrl = String(variables[source] ?? '');
    const destination = URL.canParse(publicUrl) ? new URL(publicUrl) : null;
    const sampleLink = destination ? new URL(destination.pathname + destination.search, approved.origin).href : '';
    const link = previewSample ? (sampleLink.startsWith(base) && sampleLink !== base ? sampleLink : `${base}crm-studio-preview`) : (destination?.href ?? '');
    if (
      !link.startsWith(base) ||
      (!previewSample && (destination?.origin !== approved.origin || destination.username || destination.password || destination.hash)) ||
      link === base
    ) {
      throw new WhatsAppTemplateError('The CRM document link does not match this button’s approved URL prefix.');
    }
    components.push({ type: 'button', sub_type: 'url', index: String(button.index), parameters: [{ type: 'text', text: link.slice(base.length) }] });
    return { label: button.label, url: link };
  });
  return {
    components,
    preview: {
      header: template.header.replace(tokenPattern, (_string, token: string) => tokens.get(`header:${token}`) ?? ''),
      body: template.body.replace(tokenPattern, (_string, token: string) => tokens.get(`body:${token}`) ?? ''),
      footer: template.footer,
      buttons,
    },
  };
}
