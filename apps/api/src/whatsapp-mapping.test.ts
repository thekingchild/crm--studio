import { describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryCrmStore } from './services/crm-store.js';
import { MemoryPmStore } from './services/pm-store.js';
import { EmailTransportRegistry } from './services/email-providers.js';
import { NotificationService } from './services/notification-service.js';
import { MemoryNotificationStore } from './services/notification-store.js';
import { MetaWhatsAppProvider } from './services/whatsapp-provider.js';

const appUrl = 'https://crm.example.test';
const sample = {
  id: '112233',
  name: 'crm_studio_invoice_issued',
  language: 'en',
  status: 'APPROVED',
  category: 'UTILITY',
  components: [
    { type: 'HEADER', format: 'TEXT', text: 'Invoice {{number}}' },
    { type: 'BODY', text: 'Hi {{contact}}, your invoice is due on {{deadline}}.' },
    { type: 'FOOTER', text: 'Billing team' },
    {
      type: 'BUTTONS',
      buttons: [
        { type: 'QUICK_REPLY', text: 'Get help' },
        { type: 'URL', text: 'View invoice', url: `${appUrl}/p/invoice/{{1}}` },
      ],
    },
  ],
};
const mapping = {
  templateId: sample.id,
  name: sample.name,
  language: sample.language,
  fields: { 'header:number': 'document_number', 'body:contact': 'contact_name', 'body:deadline': 'due_date' } as const,
};

describe('WhatsApp event template mapping', () => {
  it('loads the exact account template, renders a sample, saves the mapping, and sends the same fields through normal dispatch', async () => {
    let metaStatus = 'APPROVED';
    const sent: Record<string, unknown>[] = [];
    const submitted = new Map<string, Record<string, unknown>>();
    const meta = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      expect(url.origin).toBe('https://graph.facebook.com');
      if (url.pathname.endsWith('/messages')) {
        sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return Response.json({ messages: [{ id: 'wamid.mapping' }] });
      }
      expect(url.pathname).toBe('/v21.0/998877/message_templates');
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        const id = String(700000 + submitted.size);
        submitted.set(String(body.name), { ...body, id, status: 'PENDING' });
        return Response.json({ id, status: 'PENDING', category: body.category });
      }
      const known = submitted.get(url.searchParams.get('name') ?? '');
      if (known) return Response.json({ data: [known] });
      return Response.json({ data: [{ ...sample, status: metaStatus }] });
    });
    const store = new MemoryNotificationStore();
    const env = loadEnv({ NODE_ENV: 'test', APP_URL: appUrl, ENCRYPTION_KEY: 'whatsapp-mapping-fixture-key-secret' });
    const crmStore = new MemoryCrmStore(new MemoryPmStore(), env.ENCRYPTION_KEY);
    const notification = new NotificationService(store, env, new EmailTransportRegistry(), new MetaWhatsAppProvider(meta), { crmStore });
    const app = createApp({ env, crmStore, notificationStore: store, notificationService: notification });
    const setup = await app.request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceName: 'Test Studio',
        defaultCurrency: 'NGN',
        timezone: 'Africa/Lagos',
        adminName: 'Test Owner',
        adminEmail: 'owner@mapping.test',
        password: 'TestPassword123!',
      }),
    });
    expect(setup.status).toBe(201);
    const { workspace } = (await setup.json()) as { workspace: { id: string } };
    const headers = { 'content-type': 'application/json', cookie: setup.headers.get('set-cookie')!.split(';')[0]! };
    const createCustomer = await app.request('/api/v1/customers', {
      method: 'POST',
      headers,
      body: JSON.stringify({ companyName: 'Template test customer' }),
    });
    const { customer } = (await createCustomer.json()) as { customer: { id: string } };
    for (const number of ['+15550101235', '+15550101236', '+15550101237', '+15550101238']) {
      const contact = await app.request(`/api/v1/customers/${customer.id}/contacts`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          firstName: 'Example',
          lastName: 'Client',
          email: `${number.slice(1)}@example.test`,
          whatsappPhone: number,
          whatsappConsentRecorded: true,
        }),
      });
      expect(contact.status).toBe(201);
    }
    const savedConfig = await app.request('/api/v1/notifications/whatsapp-config', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ enabled: true, phoneNumberId: '123456', wabaId: '998877', accessToken: 'test-token' }),
    });
    expect(savedConfig.status).toBe(200);
    expect((await app.request('/api/v1/notifications/whatsapp-templates')).status).toBe(401);
    const catalog = await app.request('/api/v1/notifications/whatsapp-templates', { headers });
    expect(await catalog.json()).toMatchObject({ templates: [{ name: sample.name, status: 'APPROVED' }], next: null });

    const createDefaults = (wabaId: string) =>
      app.request('/api/v1/notifications/whatsapp-templates/document-defaults', {
        method: 'POST',
        headers,
        body: JSON.stringify({ wabaId, confirm: true }),
      });
    expect((await createDefaults('111111')).status).toBe(400);
    expect(await (await createDefaults('998877')).json()).toMatchObject({
      results: ['crm_proposal_sent', 'crm_contract_sent', 'crm_estimate_sent'].map(name => ({ name, status: 'PENDING', existing: false })),
    });
    expect(submitted.get('crm_proposal_sent')).toMatchObject({
      language: 'en_US',
      category: 'UTILITY',
      components: [{ type: 'BODY' }, { type: 'BUTTONS', buttons: [{ url: `${appUrl}/p/proposal/{{1}}` }] }],
    });
    expect(await (await createDefaults('998877')).json()).toMatchObject({
      results: expect.arrayContaining([{ name: 'crm_proposal_sent', status: 'PENDING', existing: true }]),
    });
    expect(submitted.size).toBe(3);

    const eventType = 'invoice.sent';
    const preview = await app.request('/api/v1/notifications/whatsapp-templates/preview', {
      method: 'POST',
      headers,
      body: JSON.stringify({ eventType, mapping }),
    });
    expect(await preview.json()).toMatchObject({
      preview: {
        header: 'Invoice TEST-0001',
        body: 'Hi CRM Studio test recipient, your invoice is due on 2026-12-22.',
        buttons: [{ label: 'Get help' }, { label: 'View invoice', url: `${appUrl}/p/invoice/crm-studio-preview` }],
      },
    });

    const saveTemplate = (draft: unknown, isActive = true) =>
      app.request('/api/v1/notifications/templates', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ eventType, channel: 'whatsapp', name: 'Invoice Issued (WhatsApp)', isActive, whatsappMapping: draft }),
      });
    expect((await saveTemplate({ ...mapping, fields: { 'body:contact': 'contact_name' } })).status).toBe(400);
    expect((await saveTemplate({ ...mapping, fields: { ...mapping.fields, 'body:deadline': 'reply_body' } })).status).toBe(400);
    expect((await saveTemplate({ ...mapping, templateId: '654321' })).status).toBe(400);
    expect((await saveTemplate({ ...mapping, buttons: { '0': { source: 'public_url', urlPrefix: `${appUrl}/p/invoice/` } } })).status).toBe(400);
    const explicit = { ...mapping, buttons: { '1': { source: 'public_url', urlPrefix: `${appUrl}/p/invoice/` } } };
    expect((await saveTemplate(explicit)).status).toBe(200);
    const stored = await store.getTemplate(workspace.id, eventType, 'whatsapp');
    expect(stored?.whatsappMapping).toEqual(explicit);
    expect((await store.getTemplate(workspace.id, 'ticket.created', 'whatsapp'))?.isActive).toBe(false);

    const test = await app.request('/api/v1/notifications/whatsapp-templates/test', {
      method: 'POST',
      headers,
      body: JSON.stringify({ eventType, mapping, recipient: '+15550101234' }),
    });
    expect(test.status).toBe(201);
    expect(sent[0]).toMatchObject({
      template: {
        name: sample.name,
        language: { code: 'en' },
        components: [
          { type: 'header', parameters: [{ parameter_name: 'number', text: 'TEST-0001' }] },
          {
            type: 'body',
            parameters: [
              { parameter_name: 'contact', text: 'CRM Studio test recipient' },
              { parameter_name: 'deadline', text: '2026-12-22' },
            ],
          },
          { type: 'button', sub_type: 'url', index: '1', parameters: [{ text: 'crm-studio-preview' }] },
        ],
      },
    });

    const dispatch = (recipientPhone: string, publicUrl: string, dueDate?: string) =>
      notification.dispatch({
        workspaceId: workspace.id,
        customerId: customer.id,
        eventType,
        channels: ['whatsapp'],
        recipientPhone,
        publicUrl,
        variables: { contact_name: 'Example Client', document_number: 'INV-2026-001', due_date: dueDate, public_url: publicUrl },
      });
    const [withoutConsent] = await dispatch('+15550101240', `${appUrl}/p/invoice/customer-token`, '2026-12-31');
    expect(withoutConsent).toMatchObject({ status: 'skipped', errorMessage: expect.stringContaining('consent') });
    const [send] = await dispatch('+15550101235', `${appUrl}/p/invoice/customer-token`, '2026-12-31');
    expect(send).toMatchObject({ status: 'sent', providerMessageId: 'wamid.mapping', bodyPreview: 'Hi Example Client, your invoice is due on 2026-12-31.' });
    expect(sent[1]).toMatchObject({
      template: {
        components: [
          { type: 'header', parameters: [{ text: 'INV-2026-001' }] },
          { type: 'body', parameters: [{ text: 'Example Client' }, { text: '2026-12-31' }] },
          { type: 'button', index: '1', parameters: [{ text: 'customer-token' }] },
        ],
      },
    });
    const [missing] = await dispatch('+15550101236', `${appUrl}/p/invoice/customer-token`);
    expect(missing?.errorMessage).toContain('missing the value for due date');
    const [wrongLink] = await dispatch('+15550101237', 'https://legacy.example.test/p/invoice/customer-token', '2026-12-31');
    expect(wrongLink?.errorMessage).toContain('approved URL prefix');
    metaStatus = 'PAUSED';
    const [paused] = await dispatch('+15550101238', `${appUrl}/p/invoice/customer-token`, '2026-12-31');
    expect(paused).toMatchObject({ status: 'failed', errorMessage: expect.stringContaining('paused') });
    metaStatus = 'PENDING';
    expect((await saveTemplate(mapping)).status).toBe(400);
    expect((await saveTemplate(mapping, false)).status).toBe(200);
    expect((await store.getTemplate(workspace.id, eventType, 'whatsapp'))?.isActive).toBe(false);
    expect(
      (
        await app.request('/api/v1/notifications/whatsapp-templates/preview', {
          method: 'POST',
          headers,
          body: JSON.stringify({ eventType, mapping }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request('/api/v1/notifications/whatsapp-templates/test', {
          method: 'POST',
          headers,
          body: JSON.stringify({ eventType, mapping, recipient: '+15550101239' }),
        })
      ).status,
    ).toBe(400);
    expect(sent).toHaveLength(2);
  });
});
