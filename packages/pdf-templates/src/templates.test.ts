import { describe, expect, it } from 'vitest';
import { PDF_TEMPLATES } from '@crm-studio/shared';
import {
  renderBillingDocumentHtml,
  renderContractCertificateHtml,
  renderContractHtml,
  renderPaymentReceiptHtml,
  renderProposalHtml,
  renderQrCodeSvg,
} from './index.js';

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
      expect(html).toContain('class="print-toolbar"');
      expect(html).toContain('class="status-pill"');
      expect(html).toContain('GTBank · Account: 0123456789');
      expect(html).not.toContain('tok_42');
      expect(html).toContain('<svg');
    }
  });

  it('renders payment receipts with PAID watermark, hero verification card, and print toolbar', () => {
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

    expect(receiptHtml).not.toContain('tok_42');
    expect(receiptHtml).toContain('<svg');
    expect(receiptHtml).toContain('PAYMENT RECEIPT');
    expect(receiptHtml).toContain('RCP-000001');
    expect(receiptHtml).toContain('<div class="watermark">PAID</div>');
    expect(receiptHtml).toContain('class="receipt-hero"');
    expect(receiptHtml).toContain('class="print-toolbar"');
    expect(receiptHtml).toContain('PSK_REF_001');
    expect(receiptHtml).toContain('₦');
  });

  it('renders block-based proposals and legal contract signature audit certificates safely', () => {
    const proposalHtml = renderProposalHtml({
      proposalNumber: 'PROP-2026-0001',
      title: 'Digital Platform Redesign',
      status: 'accepted',
      issueDate: '2026-12-08',
      expiryDate: '2026-12-22',
      currency: 'NGN',
      publicUrl: 'https://studio.example.com/p/proposal/tok_p1',
      workspace: { name: 'CRM Studio Agency', brandColor: '#4b5bd6' },
      customer: { companyName: 'Acme Africa Ltd', email: 'ops@acme.africa' },
      blocks: [
        {
          id: 'b1',
          type: 'cover',
          title: 'Digital Platform Redesign',
          subtitle: 'Prepared for Acme Africa Ltd',
          preparedFor: 'Acme Africa Ltd',
          preparedBy: 'CRM Studio Agency',
          badgeText: 'PROPOSAL',
          coverImageUrl: '',
          accentColor: '#4b5bd6',
        },
        {
          id: 'b2',
          type: 'rich_text',
          heading: 'Scope',
          html: '<p>Modern architecture</p><script>alert(1)</script>',
        },
        {
          id: 'b3',
          type: 'pricing_table',
          heading: 'Pricing',
          description: 'Select options',
          allowQuantityEdit: true,
          items: [
            {
              id: 'i1',
              name: 'Core Build',
              description: 'Full stack build',
              quantity: 1,
              minQuantity: 1,
              maxQuantity: 10,
              unit: 'project',
              unitPriceMinor: 100_000_000,
              discountBps: 0,
              taxRateIds: [],
              isOptional: false,
              isSelected: true,
              allowQuantityChange: false,
            },
          ],
        },
        {
          id: 'b4',
          type: 'milestones',
          heading: 'Timeline',
          items: [{ id: 'm1', title: 'Discovery', description: 'Workshops', durationLabel: 'Week 1', deliverable: 'Spec' }],
        },
        {
          id: 'b5',
          type: 'signature',
          heading: 'Approval',
          prompt: 'Sign below',
          requireTypedName: true,
          allowDrawnSignature: true,
          showDate: true,
        },
      ],
      subtotalMinor: 100_000_000,
      discountMinor: 0,
      taxTotalMinor: 7_500_000,
      adjustmentMinor: 0,
      totalMinor: 107_500_000,
      taxBreakdown: [{ name: 'VAT 7.5%', rateBps: 750, amountMinor: 7_500_000, isCompound: false, isWithholding: false }],
      signature: {
        name: 'Adaeze Okafor',
        email: 'adaeze@acme.africa',
        title: 'CTO',
        signedAt: '2026-12-08T10:00:00Z',
        signatureType: 'typed',
        signatureData: 'Adaeze Okafor',
        ipAddress: '102.89.1.4',
        documentHash: 'abc123def456',
      },
    });

    expect(proposalHtml).toContain('PROP-2026-0001');
    expect(proposalHtml).toContain('ELECTRONICALLY ACCEPTED');
    expect(proposalHtml).not.toContain('<script>');
    expect(proposalHtml).toContain('₦');

    const contractInput = {
      contractNumber: 'CTR-2026-0001',
      title: 'Master Services Agreement',
      contractType: 'Master Services Agreement',
      status: 'signed',
      startDate: '2027-01-01',
      endDate: '2027-12-31',
      autoRenew: true,
      valueMinor: 600_000_000,
      currency: 'NGN',
      publicUrl: 'https://studio.example.com/p/contract/tok_c1',
      workspace: { name: 'CRM Studio Agency', brandColor: '#4b5bd6' },
      customer: { companyName: 'Acme Africa Ltd', email: 'ops@acme.africa' },
      bodyHtml: '<h2>1. Services</h2><p>Provider agrees to deliver software.</p>',
      terms: 'Governed by applicable law.',
      documentHash: 'doc_sha256_hash_value',
      certificateHash: 'cert_sha256_hash_value',
      signature: {
        name: 'Adaeze Okafor',
        email: 'adaeze@acme.africa',
        title: 'CTO',
        signedAt: '2026-12-08T11:00:00Z',
        signatureType: 'drawn' as const,
        signatureData: 'data:image/png;base64,iVBORw0KGgo=',
        ipAddress: '102.89.1.4',
        userAgent: 'Mozilla/5.0',
      },
    };

    const contractHtml = renderContractHtml(contractInput);
    const certHtml = renderContractCertificateHtml(contractInput);

    expect(contractHtml).toContain('CTR-2026-0001');
    expect(contractHtml).toContain('doc_sha256_hash_value');
    expect(certHtml).toContain('Certificate of Electronic Execution');
    expect(certHtml).toContain('cert_sha256_hash_value');
    expect(certHtml).toContain('102.89.1.4');
  });

  it('produces visually distinct layouts for all 4 PDF templates, crisp logos, and CSP-safe print toolbar', () => {
    const sampleLogo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const rendered = Object.fromEntries(
      PDF_TEMPLATES.map(templateKey => [
        templateKey,
        renderBillingDocumentHtml({
          templateKey,
          paperSize: 'A4',
          documentKind: 'INVOICE',
          documentNumber: 'INV-000100',
          status: 'sent',
          issueDate: '2026-12-08',
          secondaryDateLabel: 'Due Date',
          secondaryDateValue: '2026-12-22',
          currency: 'USD',
          publicUrl: 'https://studio.example.com/p/invoice/tok_100',
          workspace: { name: 'Studio Alpha', brandColor: '#2563eb', logoUrl: sampleLogo },
          customer: { companyName: 'Beta Corp' },
          items: [
            {
              name: 'Consulting',
              quantity: 2,
              unit: 'hrs',
              unitPriceMinor: 25_000,
              lineSubtotalMinor: 50_000,
              lineTaxMinor: 0,
              lineTotalMinor: 50_000,
              taxes: [],
            },
          ],
          subtotalMinor: 50_000,
          discountMinor: 0,
          taxTotalMinor: 0,
          adjustmentMinor: 0,
          totalMinor: 50_000,
          amountPaidMinor: 0,
          creditsAppliedMinor: 0,
          balanceDueMinor: 50_000,
          taxBreakdown: [],
        }),
      ]),
    );

    // Distinct structural markers across all 4 designs
    expect(rendered.bold_brand).toContain('class="bold-hero"');
    expect(rendered.bold_brand).toContain('class="logo-frame logo-frame-light"');
    expect(rendered.executive_classic).toContain('class="classic-top-rule"');
    expect(rendered.executive_classic).toContain('Georgia');
    expect(rendered.compact).toContain('class="compact-head"');
    expect(rendered.compact).toContain('class="compact-col"');
    expect(rendered.studio_minimal).not.toContain('class="bold-hero"');
    expect(rendered.studio_minimal).not.toContain('class="classic-top-rule"');
    expect(rendered.studio_minimal).not.toContain('class="compact-head"');

    // Every template renders crisp logo and CSP-safe print toolbar without inline onclick
    for (const templateKey of PDF_TEMPLATES) {
      const html = rendered[templateKey]!;
      expect(html).toContain(sampleLogo);
      expect(html).toContain('data-print-trigger="1"');
      expect(html).toContain('src="/api/v1/public/print-toolbar.js"');
      expect(html).not.toContain('onclick=');
    }

    // Proposal & Contract also render logo and CSP-safe print toolbar
    const propWithLogo = renderProposalHtml({
      proposalNumber: 'PROP-LOGO-1',
      title: 'Branded Proposal',
      status: 'sent',
      issueDate: '2026-12-08',
      expiryDate: '2026-12-22',
      currency: 'USD',
      publicUrl: 'https://studio.example.com/p/proposal/tok_logo',
      workspace: { name: 'Studio Alpha', brandColor: '#2563eb', logoUrl: sampleLogo },
      customer: { companyName: 'Beta Corp' },
      blocks: [],
      subtotalMinor: 0,
      discountMinor: 0,
      taxTotalMinor: 0,
      adjustmentMinor: 0,
      totalMinor: 0,
      taxBreakdown: [],
    });
    expect(propWithLogo).toContain(sampleLogo);
    expect(propWithLogo).toContain('data-print-trigger="1"');
    expect(propWithLogo).toContain('/api/v1/public/print-toolbar.js');
    expect(propWithLogo).not.toContain('onclick=');
  });
});
