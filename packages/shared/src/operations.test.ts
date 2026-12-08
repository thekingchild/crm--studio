import { describe, expect, it } from 'vitest';
import {
  computeTicketSlaState,
  DEFAULT_NOTIFICATION_TEMPLATES,
  getSampleNotificationVariables,
  renderNotificationTemplate,
  slugifyText,
  toCsv,
} from './operations.js';

describe('Phase 6 shared operations helpers', () => {
  it('renders notification merge variables cleanly and preserves fallback for missing keys', () => {
    const vars = getSampleNotificationVariables('Acme Studio');
    const rendered = renderNotificationTemplate('Invoice {{document_number}} from {{workspace_name}} — {{amount_formatted}} {{unknown_key}}', vars);
    expect(rendered).toBe('Invoice INV-2026-000142 from Acme Studio — ₦850,000.00 ');
    expect(DEFAULT_NOTIFICATION_TEMPLATES.some(t => t.channel === 'whatsapp' && t.eventType === 'invoice.sent')).toBe(true);
    expect(DEFAULT_NOTIFICATION_TEMPLATES.some(t => t.channel === 'email' && t.eventType === 'payment.receipt')).toBe(true);
  });

  it('computes ticket SLA states accurately across met, on_track, at_risk, and breached thresholds', () => {
    const now = Date.parse('2026-12-08T12:00:00.000Z');
    const onTrack = computeTicketSlaState(
      {
        status: 'open',
        slaFirstResponseDueAt: '2026-12-08T15:00:00.000Z',
        slaResolutionDueAt: '2026-12-10T12:00:00.000Z',
        firstResponseAt: null,
        resolvedAt: null,
      },
      now,
    );
    expect(onTrack.firstResponseStatus).toBe('on_track');
    expect(onTrack.firstResponseRemainingMinutes).toBe(180);

    const breached = computeTicketSlaState(
      {
        status: 'in_progress',
        slaFirstResponseDueAt: '2026-12-08T10:00:00.000Z',
        slaResolutionDueAt: '2026-12-08T12:30:00.000Z',
        firstResponseAt: '2026-12-08T09:30:00.000Z',
        resolvedAt: null,
      },
      now,
    );
    expect(breached.firstResponseStatus).toBe('met');
    expect(breached.resolutionStatus).toBe('at_risk');
    expect(breached.resolutionRemainingMinutes).toBe(30);
  });

  it('generates RFC 4180 CSV with proper escaping and slugs', () => {
    const csv = toCsv(
      ['Customer', 'Notes', 'Amount'],
      [['Acme, Inc.', 'Said "hello"\nworld', 12500]],
    );
    expect(csv).toBe('Customer,Notes,Amount\r\n"Acme, Inc.","Said ""hello""\nworld",12500\r\n');
    expect(slugifyText('  How to Pay with Paystack & Flutterwave! ')).toBe('how-to-pay-with-paystack-flutterwave');
  });
});
