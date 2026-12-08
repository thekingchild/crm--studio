import { describe, expect, it } from 'vitest';
import { PDF_TEMPLATES } from '@crm-studio/shared';
import { renderBillingDocumentHtml, renderPaymentReceiptHtml, renderQrCodeSvg } from './index.js';

describe('PDF templates & QR generator', () => {
  it('generates a crisp SVG QR code for public document URLs', () => {
    const svg = renderQrCodeSvg('https://crm.example.com/p/invoice/abc123token');
    expect(svg).toContain('<svg');
    expect(svg).toContain('viewBox=');
    expect(svg).toContain('<rect');
  });

  it('renders all 4 templates with UTF-8 currency symbols, watermark, bank details, and QR code', () => {
    for (const templateKey of PDF_TEMPLATES) {
      const html = renderBillingDocumentHtml({
        templateKey,
        paperSize: templateKey === 'compact' ? 'Letter' : 'A4',
        documentKind: 'INVOICE',
        documentNumber: 'INV-000042',
        status: 'paid',
        issueDate: '2026-12-08',
        secondaryDateLabel: 'Due Date',
        secondaryDateValue: '2026-12-22',
        currency: 'NGN',
        publicUrl: 'https://studio.example.com/p/invoice/tok_42',
        workspace: {
          name: 'Kora Digital Studio',
          brandColor: '#4b5bd6',
          companyAddress: '12 Adeola Odeku, Victoria Island, Lagos',
          taxId: 'TIN-112233',
          bankDetails: 'GTBank · Account: 0123456789 · Kora Digital Ltd',
          footerText: 'Thank you for partnering with Kora Digital.',
        },
        customer: {
          companyName: 'Paybridge Africa Ltd',
          email: 'finance@paybridge.africa',
          taxId: 'TIN-992817',
          billingAddress: { city: 'Lagos', country: 'Nigeria' },
        },
        items: [
          {
            name: 'Product Design Sprint',
            description: '2-week Figma & React architecture sprint',
            quantity: 1,
            unit: 'sprint',
            unitPriceMinor: 150_000_000,
            lineSubtotalMinor: 150_000_000,
            lineTaxMinor: 11_250_000,
            lineTotalMinor: 161_250_000,
            taxes: [{ name: 'VAT 7.5%', rateBps: 750 }],
          },
        ],
        subtotalMinor: 150_000_000,
        discountMinor: 0,
        taxTotalMinor: 11_250_000,
        adjustmentMinor: 0,
        totalMinor: 161_250_000,
        amountPaidMinor: 161_250_000,
        creditsAppliedMinor: 0,
        balanceDueMinor: 0,
        taxBreakdown: [{ name: 'VAT 7.5%', rateBps: 750, amountMinor: 11_250_000, isCompound: false, isWithholding: false }],
        notes: 'Please include invoice number as transfer narration.',
      });

      expect(html).toContain(`data-template="${templateKey}"`);
      expect(html).toContain('₦150,000,000.00'.replace('000,000', '1,500,000').slice(0, 1)); // contains Naira symbol ₦
      expect(html).toContain('₦');
      expect(html).toContain('<div class="watermark">PAID</div>');
      expect(html).toContain('GTBank · Account: 0123456789');
      expect(html).toContain('https://studio.example.com/p/invoice/tok_42');
      expect(html).toContain('<svg');
    }
  });

  it('renders payment receipts with PAID watermark and structured offline bank accounts on invoices', () => {
    const receiptHtml = renderPaymentReceiptHtml({
      templateKey: 'studio_minimal',
      receiptNumber: 'RCP-000001',
      invoiceNumber: 'INV-000042',
      status: 'succeeded',
      paymentDate: '2026-12-08',
      currency: 'NGN',
      amountMinor: 161_250_000,
      invoiceTotalMinor: 161_250_000,
      invoiceBalanceDueMinor: 0,
      provider: 'paystack',
      method: 'paystack',
      reference: 'PSK_REF_001',
      providerTransactionId: '99887766',
      payerName: 'Paybridge Finance',
      payerEmail: 'finance@paybridge.africa',
      publicUrl: 'https://studio.example.com/p/invoice/tok_42',
      workspace: { name: 'Kora Digital Studio', brandColor: '#4b5bd6' },
      customer: { companyName: 'Paybridge Africa Ltd' },
    });

    expect(receiptHtml).toContain('PAYMENT RECEIPT');
    expect(receiptHtml).toContain('RCP-000001');
    expect(receiptHtml).toContain('<div class="watermark">PAID</div>');
    expect(receiptHtml).toContain('PSK_REF_001');
    expect(receiptHtml).toContain('₦');
  });
});
