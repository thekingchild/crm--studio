import { createHmac, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { encryptSecret } from './lib/crypto.js';
import { MemoryAuthStore } from './services/auth-store.js';
import { FlutterwaveGatewayAdapter, PaymentGatewayRegistry, PaystackGatewayAdapter, type FetchLike } from './services/payment-gateways.js';
import { MemoryPaymentRepository } from './services/payment-repo.js';

function cookieOf(res: Response): string {
  return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

describe('CRM Studio Phase 4 APIs (Paystack, Flutterwave, Webhooks, Refunds & Offline Proof Verification)', () => {
  it('verifies end-to-end Phase 4.1–4.4 workflows including encrypted keys, Paystack/Flutterwave webhooks, idempotency, refunds, and offline proof approval', async () => {
    const tmpStorage = await fs.mkdtemp(path.join(os.tmpdir(), 'crm-studio-pay-test-'));
    const renderedDocs: string[] = [];
    let refundCapture = 99002233;
    let paystackFinalReference: string | undefined;
    let flutterwaveReference: string | undefined;
    let flutterwaveRefundStatus = 'completed';
    let refundResponseUnavailable = false;
    let externalRefundStatus = 'pending';
    const gatewayCalls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];

    const mockFetch: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
      gatewayCalls.push({ url, method, body });

      // Paystack initialize
      if (url === 'https://api.paystack.co/transaction/initialize' && method === 'POST') {
        return new Response(
          JSON.stringify({
            status: true,
            message: 'Authorization URL created',
            data: {
              authorization_url: `https://checkout.paystack.com/mock_${body?.reference}`,
              access_code: `acc_${body?.reference}`,
              reference: body?.reference,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      // Paystack verify
      if (url.startsWith('https://api.paystack.co/transaction/verify/') && method === 'GET') {
        const ref = decodeURIComponent(url.split('/').pop() ?? '');
        const final = ref === paystackFinalReference;
        return new Response(
          JSON.stringify({
            status: true,
            message: 'Verification successful',
            data: {
              id: final ? 99002233 : 88001122,
              status: 'success',
              reference: ref,
              amount: final ? 6_090_000 : 4_060_000,
              requested_amount: final ? 6_000_000 : 4_000_000,
              fees: final ? 90_000 : 60_000,
              currency: 'NGN',
              paid_at: '2026-12-08T10:00:00Z',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      // Paystack refund
      if (url === 'https://api.paystack.co/refund' && method === 'POST') {
        if (refundResponseUnavailable) return Response.json({ status: false }, { status: 503 });
        return new Response(
          JSON.stringify({
            status: true,
            message: 'Refund queued',
            data: {
              id: 55101,
              status: 'pending',
              amount: body?.amount ?? 0,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url === 'https://api.paystack.co/refund/55101' && method === 'GET') {
        return Response.json({
          status: true,
          data: { id: 55101, transaction: refundCapture, currency: 'NGN', amount: 2_000_000, status: 'processed', refunded_at: '2024-11-01T23:52:00+01:00' },
        });
      }
      if (url === 'https://api.paystack.co/refund/55102' && method === 'GET') {
        return Response.json({
          status: true,
          data: { id: 55102, transaction: refundCapture, currency: 'NGN', amount: 10_000, status: externalRefundStatus },
        });
      }
      if (url.startsWith('https://api.paystack.co/refund?') && method === 'GET') {
        return Response.json({ status: true, data: [], meta: { total: 0, pageCount: 0 } });
      }

      // Flutterwave initialize
      if (url === 'https://api.flutterwave.com/v3/payments' && method === 'POST') {
        return new Response(
          JSON.stringify({
            status: 'success',
            message: 'Hosted Link',
            data: {
              link: `https://checkout.flutterwave.com/v3/hosted/pay/mock_${body?.tx_ref}`,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      // Flutterwave verify by transaction ID
      if (url.startsWith('https://api.flutterwave.com/v3/transactions/') && url.endsWith('/verify') && method === 'GET') {
        const txId = url.split('/')[5] ?? '770011';
        return new Response(
          JSON.stringify({
            status: 'success',
            message: 'Transaction fetched successfully',
            data: {
              id: Number(txId) || 770011,
              tx_ref: flutterwaveReference,
              status: 'successful',
              amount: 250,
              charged_amount: 252.5,
              app_fee: 4.5,
              currency: 'USD',
              created_at: '2026-12-08T11:00:00Z',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      // Flutterwave refund
      if (url.startsWith('https://api.flutterwave.com/v3/transactions/') && url.endsWith('/refund') && method === 'POST') {
        return new Response(
          JSON.stringify({
            status: 'success',
            message: 'Transaction refunded',
            data: {
              id: 99123,
              status: 'completed',
              amount_refunded: body?.amount === 250 ? 252.5 : (body?.amount ?? 0),
              tx_id: 770099,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === 'https://api.flutterwave.com/v3/refunds/99123' && method === 'GET') {
        return Response.json({
          status: 'success',
          data: {
            id: 99123,
            transaction_id: 770099,
            status: flutterwaveRefundStatus,
            AmountRefunded: 252.5,
            currency: 'USD',
          },
        });
      }

      return new Response(JSON.stringify({ status: false, message: `Unhandled mock URL: ${url}` }), { status: 404 });
    };

    try {
      const env = loadEnv({
        NODE_ENV: 'test',
        ENCRYPTION_KEY: 'phase-4-aes256gcm-secret-key',
        STORAGE_LOCAL_DIR: tmpStorage,
        APP_URL: 'https://studio.kora.test',
      });

      const paymentRepo = new MemoryPaymentRepository();
      const paymentGateways = new PaymentGatewayRegistry([new PaystackGatewayAdapter(mockFetch), new FlutterwaveGatewayAdapter(mockFetch)]);

      const app = createApp({
        env,
        authStore: new MemoryAuthStore(),
        paymentRepo,
        paymentGateways,
        pdfRenderer: async ({ html }) => {
          renderedDocs.push(html);
          return new TextEncoder().encode(`%PDF-1.4\n%render-${renderedDocs.length}\n`);
        },
      });

      // 0. Setup workspace + customer
      const setup = await app.request('/api/v1/auth/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          workspaceName: 'Kora Digital Studio',
          defaultCurrency: 'NGN',
          timezone: 'Africa/Lagos',
          adminName: 'Tunde Admin',
          adminEmail: 'tunde@kora.test',
          password: 'StrongPassword1!',
        }),
      });
      expect(setup.status).toBe(201);
      const cookie = cookieOf(setup);
      const setupBody = (await setup.json()) as { workspace: { id: string } };

      const custRes = await app.request('/api/v1/customers', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          companyName: 'Paybridge Africa Ltd',
          code: 'PAYB',
          email: 'finance@paybridge.africa',
          currency: 'NGN',
        }),
      });
      expect(custRes.status).toBe(201);
      const { customer } = (await custRes.json()) as { customer: { id: string } };

      // -----------------------------------------------------------------------
      // 4.1 Gateway Settings (AES-256-GCM encryption + masking + per-invoice toggle)
      // -----------------------------------------------------------------------
      const pskSecret = 'sk_test_paystack_super_secret_123456';
      await paymentRepo.upsertGatewayRow(setupBody.workspace.id, 'paystack', {
        enabled: true,
        ownerConfirmed: false,
        mode: 'test',
        displayName: 'Paystack',
        publicKey: 'fixture-public-key',
        secretKeyEnc: encryptSecret('fixture-legacy-secret', env.ENCRYPTION_KEY),
        webhookSecretEnc: encryptSecret('fixture-legacy-webhook-secret', env.ENCRYPTION_KEY),
        encryptionKeyEnc: null,
        supportedCurrencies: ['NGN'],
        isDefault: false,
      });
      const legacySettings = await app.request('/api/v1/payments/gateways', { headers: { cookie } });
      expect(await legacySettings.json()).toMatchObject({
        gateways: expect.arrayContaining([expect.objectContaining({ provider: 'paystack', requiresOwnerConfirmation: true })]),
      });
      const retainedLegacy = await app.request('/api/v1/payments/gateways/paystack', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ enabled: true, mode: 'test' }),
      });
      expect(retainedLegacy.status).toBe(409);
      const savePsk = await app.request('/api/v1/payments/gateways/paystack', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          enabled: true,
          mode: 'test',
          displayName: 'Paystack',
          publicKey: 'pk_test_paystack_public_1234',
          secretKey: pskSecret,
          supportedCurrencies: ['NGN', 'GHS', 'ZAR', 'KES', 'USD'],
          isDefault: true,
        }),
      });
      expect(savePsk.status).toBe(200);
      const pskData = (await savePsk.json()) as { gateway: { enabled: boolean; hasSecretKey: boolean; secretKeyMasked: string; webhookUrl: string } };
      expect(pskData.gateway.enabled).toBe(true);
      expect(pskData.gateway.hasSecretKey).toBe(true);
      expect(pskData.gateway.secretKeyMasked).not.toContain(pskSecret);
      expect(pskData.gateway.secretKeyMasked).toContain('••••');
      expect(pskData.gateway.webhookUrl).toBe('https://studio.kora.test/api/v1/webhooks/paystack');

      // Verify raw stored secret in repository is AES-256-GCM encrypted
      const storedPsk = await paymentRepo.getGatewayRow(setupBody.workspace.id, 'paystack');
      expect(storedPsk?.secretKeyEnc).toMatch(/^aes256gcm:/);
      expect(storedPsk?.secretKeyEnc).not.toContain(pskSecret);
      expect(storedPsk).toMatchObject({ ownerConfirmed: true, webhookSecretEnc: null });

      // Update Paystack without re-sending secretKey — must preserve encrypted secret
      const updatePsk = await app.request('/api/v1/payments/gateways/paystack', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          enabled: true,
          mode: 'test',
          displayName: 'Paystack Cards & Bank',
          isDefault: true,
        }),
      });
      expect(updatePsk.status).toBe(200);
      const storedPskAfter = await paymentRepo.getGatewayRow(setupBody.workspace.id, 'paystack');
      expect(storedPskAfter?.secretKeyEnc).toBe(storedPsk?.secretKeyEnc);

      // Configure Flutterwave (with verif-hash webhook secret)
      const flwWebhookHash = 'flw_verif_hash_987654321';
      const saveFlw = await app.request('/api/v1/payments/gateways/flutterwave', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          enabled: true,
          mode: 'test',
          displayName: 'Flutterwave',
          publicKey: 'FLWPUBK_TEST-abcdef123456',
          secretKey: 'FLWSECK_TEST-secret999888',
          webhookSecret: flwWebhookHash,
          supportedCurrencies: ['NGN', 'USD', 'GBP', 'EUR', 'KES', 'GHS', 'UGX', 'ZAR', 'XOF'],
        }),
      });
      expect(saveFlw.status).toBe(200);

      // -----------------------------------------------------------------------
      // 4.4 Offline Payment Accounts by Currency (NGN + USD)
      // -----------------------------------------------------------------------
      const addNgnBank = await app.request('/api/v1/payments/offline-methods', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          name: 'GTBank NGN Corporate',
          methodType: 'bank_transfer',
          currency: 'NGN',
          bankName: 'Guaranty Trust Bank',
          accountName: 'Kora Digital Studio Ltd',
          accountNumber: '0123456789',
          instructions: 'Use invoice number as transfer narration.',
          isDefault: true,
        }),
      });
      expect(addNgnBank.status).toBe(201);
      const { method: ngnBank } = (await addNgnBank.json()) as { method: { id: string } };

      const addUsdBank = await app.request('/api/v1/payments/offline-methods', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          name: 'Mercury USD Wire',
          methodType: 'bank_transfer',
          currency: 'USD',
          bankName: 'Choice Financial Group',
          accountName: 'Kora Digital LLC',
          accountNumber: '9988776655',
          routingCode: '091311229',
          isDefault: true,
        }),
      });
      expect(addUsdBank.status).toBe(201);

      // -----------------------------------------------------------------------
      // 4.2 Paystack End-to-End: Per-invoice toggle, Checkout, HMAC-SHA512 Webhook, Idempotency, PAID PDF, Refund
      // -----------------------------------------------------------------------
      const inv1Res = await app.request('/api/v1/invoices', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          customerId: customer.id,
          currency: 'NGN',
          status: 'sent',
          allowedPaymentMethods: ['paystack', 'offline'], // Flutterwave disabled on this invoice
          items: [{ name: 'Design Retainer', quantity: 1, unit: 'month', unitPriceMinor: 10_000_000 }],
        }),
      });
      expect(inv1Res.status).toBe(201);
      const { invoice: inv1 } = (await inv1Res.json()) as {
        invoice: { id: string; invoiceNumber: string; publicToken: string; totalMinor: number; allowedPaymentMethods: string[] };
      };
      expect(inv1.allowedPaymentMethods).toEqual(['paystack', 'offline']);

      // Public invoice shows Paystack + NGN GTBank (NOT Flutterwave and NOT Mercury USD!)
      const pubInv1Res = await app.request(`/api/v1/public/invoice/${inv1.publicToken}`);
      expect(pubInv1Res.status).toBe(200);
      const pubInv1 = (await pubInv1Res.json()) as {
        paymentOptions: {
          gateways: Array<{ provider: string }>;
          offlineMethods: Array<{ name: string; currency: string }>;
        };
      };
      expect(pubInv1.paymentOptions.gateways.map(g => g.provider)).toEqual(['paystack']);
      expect(pubInv1.paymentOptions.offlineMethods.map(m => m.name)).toEqual(['GTBank NGN Corporate']);

      // Attempting Flutterwave on inv1 must be rejected because it's toggled off per-invoice
      const blockedFlw = await app.request(`/api/v1/public/invoice/${inv1.publicToken}/pay/initialize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'flutterwave' }),
      });
      expect(blockedFlw.status).toBe(400);

      // Verify Invoice PDF HTML includes the currency-matched GTBank offline account
      const inv1HtmlRes = await app.request(`/api/v1/public/invoice/${inv1.publicToken}/html`);
      expect(inv1HtmlRes.status).toBe(200);
      const inv1Html = await inv1HtmlRes.text();
      expect(inv1Html).toContain('GTBank NGN Corporate');
      expect(inv1Html).not.toContain('Mercury USD Wire');

      const publicPdf = () => app.request(`/api/v1/public/invoice/${inv1.publicToken}/pdf`);
      expect((await publicPdf()).status).toBe(200);
      expect(renderedDocs.at(-1)).toContain('0123456789');
      const edited = await app.request('/api/v1/payments/offline-methods/' + ngnBank.id, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ accountNumber: '0012345678', instructions: 'Quote your invoice reference.' }),
      });
      expect(await edited.json()).toMatchObject({ method: { id: ngnBank.id, isActive: true, isDefault: true, bankName: 'Guaranty Trust Bank' } });
      expect((await publicPdf()).status).toBe(200);
      expect(renderedDocs.at(-1)).toContain('0012345678');
      expect(renderedDocs.at(-1)).not.toContain('0123456789');
      expect(renderedDocs.at(-1)).toContain('Quote your invoice reference.');

      // Step A: Partial Paystack payment (4,000,000 minor = ₦40,000) verified via server-side /pay/verify
      const initPskPartial = await app.request(`/api/v1/public/invoice/${inv1.publicToken}/pay/initialize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'paystack', amountMinor: 4_000_000, payerEmail: 'finance@paybridge.africa' }),
      });
      expect(initPskPartial.status).toBe(201);
      const pskPartialData = (await initPskPartial.json()) as { reference: string; authorizationUrl: string; accessCode: string };
      expect(pskPartialData.authorizationUrl).toContain('checkout.paystack.com');
      expect(pskPartialData.accessCode).toContain('acc_');

      const verifyPartial = await app.request(`/api/v1/public/invoice/${inv1.publicToken}/pay/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'paystack', reference: pskPartialData.reference }),
      });
      expect(verifyPartial.status).toBe(200);
      const verifyPartialBody = (await verifyPartial.json()) as {
        payment: { id: string; status: string; receiptNumber: string };
        invoice: { status: string; amountPaidMinor: number; balanceDueMinor: number };
      };
      expect(verifyPartialBody.payment.status).toBe('succeeded');
      expect(verifyPartialBody.payment).not.toHaveProperty('feeMinor');
      expect(await paymentRepo.getPayment(setupBody.workspace.id, verifyPartialBody.payment.id)).toMatchObject({ feeMinor: 0 });
      expect(verifyPartialBody.payment).toMatchObject({ gatewayCapture: { chargedMinor: 4_060_000, customerFeeMinor: 60_000 } });
      expect(verifyPartialBody.payment.receiptNumber).toMatch(/^RCP-/);
      expect(verifyPartialBody.invoice.status).toBe('partially_paid');
      expect(verifyPartialBody.invoice.amountPaidMinor).toBe(4_000_000);
      expect(verifyPartialBody.invoice.balanceDueMinor).toBe(6_000_000);

      // Step B: Remaining Paystack payment (6,000,000 minor = ₦60,000) settled via HMAC-SHA512 webhook
      const initPskFinal = await app.request(`/api/v1/public/invoice/${inv1.publicToken}/pay/initialize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'paystack', amountMinor: 6_000_000 }),
      });
      expect(initPskFinal.status).toBe(201);
      const pskFinalData = (await initPskFinal.json()) as { reference: string; payment: { id: string } };
      paystackFinalReference = pskFinalData.reference;

      const pskWebhookBody = JSON.stringify({
        event: 'charge.success',
        data: {
          id: 99002233,
          reference: pskFinalData.reference,
          amount: 6_090_000,
          fees: 90_000,
          currency: 'NGN',
          status: 'success',
        },
      });

      // Invalid signature rejected with 401
      const badSigRes = await app.request('/api/v1/webhooks/paystack', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-paystack-signature': 'deadbeef' },
        body: pskWebhookBody,
      });
      expect(badSigRes.status).toBe(401);

      // Valid HMAC-SHA512 signature settles invoice to PAID + regenerates PAID PDF & Receipt
      const validPskSig = createHmac('sha512', pskSecret).update(pskWebhookBody, 'utf8').digest('hex');
      const goodPskWebhook = await app.request('/api/v1/webhooks/paystack', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-paystack-signature': validPskSig },
        body: pskWebhookBody,
      });
      expect(goodPskWebhook.status).toBe(200);
      const pskWhJson = (await goodPskWebhook.json()) as { handled: boolean; duplicate: boolean };
      expect(pskWhJson.handled).toBe(true);
      expect(pskWhJson.duplicate).toBe(false);
      expect(await paymentRepo.getPayment(setupBody.workspace.id, pskFinalData.payment.id)).toMatchObject({
        amountMinor: 6_000_000,
        feeMinor: 0,
        metadata: { gatewayCapture: { chargedMinor: 6_090_000, customerFeeMinor: 90_000 } },
      });

      // Replaying the exact same Paystack webhook must be idempotently deduplicated
      const replayPskWebhook = await app.request('/api/v1/webhooks/paystack', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-paystack-signature': validPskSig },
        body: pskWebhookBody,
      });
      expect(replayPskWebhook.status).toBe(200);
      const replayPskJson = (await replayPskWebhook.json()) as { duplicate: boolean };
      expect(replayPskJson.duplicate).toBe(true);

      // Confirm invoice 1 is PAID with 0 balance and rendered PAID PDF watermark
      const inv1DetailRes = await app.request(`/api/v1/invoices/${inv1.id}`, { headers: { cookie } });
      expect(inv1DetailRes.status).toBe(200);
      const inv1Detail = (await inv1DetailRes.json()) as {
        invoice: { status: string; amountPaidMinor: number; balanceDueMinor: number; paidAt: string | null };
        payments: Array<{ id: string; status: string; receiptNumber: string | null }>;
      };
      expect(inv1Detail.invoice.status).toBe('paid');
      expect(inv1Detail.invoice.amountPaidMinor).toBe(10_000_000);
      expect(inv1Detail.invoice.balanceDueMinor).toBe(0);
      expect(inv1Detail.invoice.paidAt).toBeTruthy();
      expect(inv1Detail.payments).toHaveLength(2);
      expect(renderedDocs.some(html => html.includes('<div class="watermark">PAID</div>') && html.includes(inv1.invoiceNumber))).toBe(true);
      expect(renderedDocs.some(html => html.includes('PAYMENT RECEIPT') && html.includes('RCP-'))).toBe(true);

      // Receipt PDF endpoint works on public & private URLs
      const receiptPdfRes = await app.request(`/api/v1/public/invoice/${inv1.publicToken}/payments/${pskFinalData.payment.id}/receipt/pdf`);
      expect(receiptPdfRes.status).toBe(200);
      expect(receiptPdfRes.headers.get('content-type')).toBe('application/pdf');

      // Pending provider refunds reserve the request without changing the paid invoice.
      const refundRequestId = randomUUID();
      const refundUrl = `/api/v1/payments/${pskFinalData.payment.id}/refund`;
      const refundHeaders = { 'content-type': 'application/json', cookie };
      const postRefund = (requestId: string) =>
        app.request(refundUrl, {
          method: 'POST',
          headers: refundHeaders,
          body: JSON.stringify({ amountMinor: 2_000_000, reason: 'Refund fixture', requestId }),
        });
      const refundPskRes = await postRefund(refundRequestId);
      expect(refundPskRes.status).toBe(202);
      expect(await refundPskRes.json()).toMatchObject({
        refund: { status: 'pending', providerRefundId: '55101' },
        payment: { refundedMinor: 0 },
        invoice: { balanceDueMinor: 0 },
      });
      const [repeat, separate] = await Promise.all([postRefund(refundRequestId), postRefund(randomUUID())]);
      expect(repeat.status).toBe(202);
      expect(separate.status).toBe(409);
      expect(gatewayCalls.filter(call => call.url === 'https://api.paystack.co/refund')).toHaveLength(1);

      const reconcile = () => app.request(refundUrl + '/reconcile', { method: 'POST', headers: refundHeaders, body: '{}' });
      refundCapture = 42244;
      expect((await reconcile()).status).toBe(409);
      refundCapture = 99002233;
      const refundReconciled = await reconcile();
      expect(refundReconciled.status).toBe(200);
      const refundPskBody = (await refundReconciled.json()) as {
        payment: { status: string; refundedMinor: number; refundedAt: string; metadata: { lastRefundDateBasis: string } };
        invoice: { status: string; balanceDueMinor: number };
      };
      expect(refundPskBody.payment.status).toBe('partially_refunded');
      expect(refundPskBody.payment.refundedMinor).toBe(2_000_000);
      expect(refundPskBody.payment.refundedAt).toBe('2024-11-01T22:52:00.000Z');
      expect(refundPskBody.payment.metadata.lastRefundDateBasis).toBe('processor_effective_date');
      expect(refundPskBody.invoice.status).toBe('partially_paid');
      expect(refundPskBody.invoice.balanceDueMinor).toBe(2_000_000);

      refundResponseUnavailable = true;
      const unresolvedRequestId = randomUUID();
      // Approval cannot call the processor. A timeout after the explicit
      // retry leaves a single unresolved intent for reconciliation.
      const approvalPath = '/api/v1/finance-approvals';
      const staffRoles = (await (await app.request('/api/v1/roles', { headers: refundHeaders })).json()) as { roles: { key: string; id: string }[] };
      const reviewerEmail = 'review@kora.test';
      const invited = (await (
        await app.request('/api/v1/members/invite', {
          method: 'POST',
          headers: refundHeaders,
          body: JSON.stringify({ email: reviewerEmail, name: 'Payment reviewer', roleId: staffRoles.roles.find(r => r.key === 'admin')!.id }),
        })
      ).json()) as { member: { id: string }; temporaryPassword: string };
      const reviewerLogin = await app.request('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: reviewerEmail, password: invited.temporaryPassword }),
      });
      const configureRefund = (version: number, bands: unknown[]) =>
        app.request(approvalPath + '/policies/refund', { method: 'PUT', headers: refundHeaders, body: JSON.stringify({ version, bands }) });
      expect((await configureRefund(0, [{ currency: 'NGN', fromMinor: 0, reviewHours: 24, steps: [{ kind: 'user', id: invited.member.id }] }])).status).toBe(
        200,
      );
      expect((await postRefund(unresolvedRequestId)).status).toBe(409);
      const inbox = (await (await app.request(approvalPath, { headers: refundHeaders })).json()) as { requests: { id: string; approval: { token: string } }[] };
      const review = inbox.requests[0]!;
      const accepted = await app.request(approvalPath + '/' + review.id + '/decision', {
        method: 'POST',
        headers: { ...refundHeaders, cookie: cookieOf(reviewerLogin) },
        body: JSON.stringify({ token: review.approval.token, decision: 'approve' }),
      });
      expect(accepted.status).toBe(200);
      expect(gatewayCalls.filter(call => call.url === 'https://api.paystack.co/refund')).toHaveLength(1);
      const unresolved = await postRefund(unresolvedRequestId);
      expect(unresolved.status).toBe(202);
      expect(await unresolved.json()).toMatchObject({ refund: { status: 'unknown' }, payment: { refundedMinor: 2_000_000 } });
      expect((await postRefund(unresolvedRequestId)).status).toBe(202);
      expect((await postRefund(randomUUID())).status).toBe(409);
      expect(gatewayCalls.filter(call => call.url === 'https://api.paystack.co/refund')).toHaveLength(2);
      expect((await configureRefund(1, [])).status).toBe(200);
      const savedPayment = await paymentRepo.getPayment(setupBody.workspace.id, pskFinalData.payment.id);
      const pending = savedPayment!.metadata.refundIntents as Record<string, { submittedAt: string }>;
      pending[unresolvedRequestId]!.submittedAt = new Date(Date.now() - 60_000).toISOString();
      const dismissed = await app.request(refundUrl + '/no-transfer', {
        method: 'POST',
        headers: refundHeaders,
        body: JSON.stringify({ requestId: unresolvedRequestId, processorCaseReference: 'Fixture case 42' }),
      });
      expect(dismissed.status).toBe(200);
      expect(await dismissed.json()).toMatchObject({
        refund: { status: 'failed' },
        payment: { refundedMinor: 2_000_000, unresolvedRefund: null },
        invoice: { balanceDueMinor: 2_000_000 },
      });
      expect(gatewayCalls.filter(call => call.url === 'https://api.paystack.co/refund')).toHaveLength(2);
      refundResponseUnavailable = false;
      const reconcileExternal = () =>
        app.request(refundUrl + '/reconcile', {
          method: 'POST',
          headers: refundHeaders,
          body: JSON.stringify({ providerRefundId: '55102' }),
        });
      expect((await reconcileExternal()).status).toBe(409);
      externalRefundStatus = 'processed';
      const external = await reconcileExternal();
      expect(external.status).toBe(200);
      expect(await external.json()).toMatchObject({
        refund: { status: 'processed', providerRefundId: '55102' },
        refundApplied: true,
        payment: { refundedMinor: 2_010_000 },
      });
      expect(await (await reconcileExternal()).json()).toMatchObject({
        refundApplied: false,
        payment: { refundedMinor: 2_010_000 },
      });
      const reconciledPayment = await paymentRepo.getPayment(setupBody.workspace.id, pskFinalData.payment.id);
      await paymentRepo.updatePayment(setupBody.workspace.id, pskFinalData.payment.id, {
        metadata: { ...reconciledPayment!.metadata, gatewayRefundId: '55109' },
      });
      const oldRefund = await app.request(refundUrl + '/reconcile', {
        method: 'POST',
        headers: refundHeaders,
        body: JSON.stringify({ providerRefundId: '55109' }),
      });
      expect(oldRefund.status).toBe(409);
      expect(await oldRefund.json()).toMatchObject({ code: 'REFUND_ALREADY_RECORDED' });
      expect(gatewayCalls.some(call => call.url === 'https://api.paystack.co/refund/55109')).toBe(false);

      // -----------------------------------------------------------------------
      // 4.3 Flutterwave End-to-End: Multi-currency USD Checkout + Verified Webhook + Refund
      // -----------------------------------------------------------------------
      const inv2Res = await app.request('/api/v1/invoices', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          customerId: customer.id,
          currency: 'USD',
          status: 'sent',
          items: [{ name: 'Cloud Architecture Audit', quantity: 1, unit: 'project', unitPriceMinor: 25_000 }], // $250.00
        }),
      });
      expect(inv2Res.status).toBe(201);
      const { invoice: inv2 } = (await inv2Res.json()) as { invoice: { id: string; publicToken: string; totalMinor: number } };

      const initFlwRes = await app.request(`/api/v1/public/invoice/${inv2.publicToken}/pay/initialize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'flutterwave', payerEmail: 'finance@paybridge.africa' }),
      });
      expect(initFlwRes.status).toBe(201);
      const flwInit = (await initFlwRes.json()) as { reference: string; authorizationUrl: string; payment: { id: string } };
      flutterwaveReference = flwInit.reference;
      expect(flwInit.authorizationUrl).toContain('checkout.flutterwave.com');
      // Verify Flutterwave received major units (250) instead of minor units (25000)
      const flwInitCall = gatewayCalls.find(c => c.url === 'https://api.flutterwave.com/v3/payments');
      expect(flwInitCall?.body?.amount).toBe(250);
      expect(flwInitCall?.body?.currency).toBe('USD');

      // Wrong verif-hash rejected with 401
      const flwPayload = JSON.stringify({
        event: 'charge.completed',
        data: {
          id: 770099,
          tx_ref: flwInit.reference,
          amount: 250,
          charged_amount: 252.5,
          app_fee: 4.5,
          currency: 'USD',
          status: 'successful',
        },
      });
      const badFlwWh = await app.request('/api/v1/webhooks/flutterwave', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'verif-hash': 'wrong-hash' },
        body: flwPayload,
      });
      expect(badFlwWh.status).toBe(401);

      // Valid verif-hash settles USD invoice cleanly
      const goodFlwWh = await app.request('/api/v1/webhooks/flutterwave', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'verif-hash': flwWebhookHash },
        body: flwPayload,
      });
      expect(goodFlwWh.status).toBe(200);
      const goodFlwJson = (await goodFlwWh.json()) as { handled: boolean; duplicate: boolean };
      expect(goodFlwJson.handled).toBe(true);
      expect(goodFlwJson.duplicate).toBe(false);

      const inv2DetailRes = await app.request(`/api/v1/invoices/${inv2.id}`, { headers: { cookie } });
      const inv2Detail = (await inv2DetailRes.json()) as { invoice: { status: string; amountPaidMinor: number; balanceDueMinor: number } };
      expect(inv2Detail.invoice.status).toBe('paid');
      expect(inv2Detail.invoice.amountPaidMinor).toBe(25_000);
      expect(inv2Detail.invoice.balanceDueMinor).toBe(0);
      expect(await paymentRepo.getPayment(setupBody.workspace.id, flwInit.payment.id)).toMatchObject({
        amountMinor: 25_000,
        feeMinor: 200,
        metadata: { gatewayCapture: { chargedMinor: 25_250, customerFeeMinor: 250 } },
      });

      // Full Flutterwave refund via API
      const refundFlwRes = await app.request(`/api/v1/payments/${flwInit.payment.id}/refund`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ reason: 'Project cancelled' }),
      });
      expect(refundFlwRes.status).toBe(202);
      expect(await refundFlwRes.json()).toMatchObject({
        payment: { status: 'succeeded', refundedMinor: 0 },
        invoice: { balanceDueMinor: 0 },
        refund: { status: 'pending', providerRefundId: '99123' },
      });
      const reconcileFlw = () =>
        app.request(`/api/v1/payments/${flwInit.payment.id}/refund/reconcile`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie },
          body: '{}',
        });
      const pendingFlw = await reconcileFlw();
      expect(await pendingFlw.json()).toMatchObject({ refund: { status: 'pending' }, invoice: { balanceDueMinor: 0 } });
      flutterwaveRefundStatus = 'completed-mpgs';
      const confirmedFlw = await reconcileFlw();
      expect(confirmedFlw.status).toBe(200);
      expect(await confirmedFlw.json()).toMatchObject({
        payment: { status: 'refunded' },
        invoice: { balanceDueMinor: 25_000 },
        refund: { status: 'processed' },
      });
      expect(await paymentRepo.getPayment(setupBody.workspace.id, flwInit.payment.id)).toMatchObject({
        refundedMinor: 25_000,
        metadata: { lastRefundCustomerFeeMinor: 250 },
      });

      // -----------------------------------------------------------------------
      // 4.4 Offline Payments: Client Proof Upload -> Staff Reject -> Resubmit -> 1-Click Approve + Manual Recording
      // -----------------------------------------------------------------------
      const inv3Res = await app.request('/api/v1/invoices', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          customerId: customer.id,
          currency: 'NGN',
          status: 'sent',
          items: [{ name: 'Enterprise Onboarding', quantity: 1, unit: 'package', unitPriceMinor: 5_000_000 }],
        }),
      });
      expect(inv3Res.status).toBe(201);
      const { invoice: inv3 } = (await inv3Res.json()) as { invoice: { id: string; publicToken: string } };

      const fakePngBase64 = Buffer.from('fake-png-transfer-receipt-bytes').toString('base64');

      // Client uploads transfer proof (wrong amount/reference -> staff rejects)
      const report1 = await app.request(`/api/v1/public/invoice/${inv3.publicToken}/pay/offline`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          offlineMethodId: ngnBank.id,
          method: 'bank_transfer',
          amountMinor: 3_000_000,
          reference: 'NIP-BAD-001',
          payerName: 'Chidi Finance',
          payerEmail: 'chidi@paybridge.africa',
          proofFileName: 'gtbank-receipt.png',
          proofFileMime: 'image/png',
          proofFileDataBase64: `data:image/png;base64,${fakePngBase64}`,
        }),
      });
      expect(report1.status).toBe(201);
      const { payment: pendingPay1 } = (await report1.json()) as { payment: { id: string; status: string; proofFileUrl: string } };
      expect(pendingPay1.status).toBe('pending_verification');
      expect(pendingPay1.proofFileUrl).toContain(`/api/v1/payments/${pendingPay1.id}/proof`);

      // Staff can download uploaded proof file
      const proofDownload = await app.request(`/api/v1/payments/${pendingPay1.id}/proof`, { headers: { cookie } });
      expect(proofDownload.status).toBe(200);
      expect(proofDownload.headers.get('content-type')).toBe('image/png');
      expect(await proofDownload.text()).toBe('fake-png-transfer-receipt-bytes');

      // Confirm invoice 3 balance is STILL 5,000,000 before approval
      const inv3Before = (await (await app.request(`/api/v1/invoices/${inv3.id}`, { headers: { cookie } })).json()) as {
        invoice: { balanceDueMinor: number; status: string };
      };
      expect(inv3Before.invoice.balanceDueMinor).toBe(5_000_000);

      // Staff rejects first submission
      const rejectRes = await app.request(`/api/v1/payments/${pendingPay1.id}/reject`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ reason: 'Unmatched bank credit' }),
      });
      expect(rejectRes.status).toBe(200);
      const { payment: rejectedPay } = (await rejectRes.json()) as { payment: { status: string; rejectionReason: string } };
      expect(rejectedPay.status).toBe('rejected');
      expect(rejectedPay.rejectionReason).toBe('Unmatched bank credit');

      // Client uploads valid transfer proof for 3,000,000 -> Staff approves in 1 click
      const report2 = await app.request(`/api/v1/public/invoice/${inv3.publicToken}/pay/offline`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          offlineMethodId: ngnBank.id,
          method: 'bank_transfer',
          amountMinor: 3_000_000,
          reference: 'NIP-VALID-002',
          payerName: 'Chidi Finance',
          proofFileName: 'gtbank-valid.png',
          proofFileMime: 'image/png',
          proofFileDataBase64: fakePngBase64,
        }),
      });
      expect(report2.status).toBe(201);
      const { payment: pendingPay2 } = (await report2.json()) as { payment: { id: string } };

      const approveRes = await app.request(`/api/v1/payments/${pendingPay2.id}/approve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ notes: 'Confirmed on GTBank statement' }),
      });
      expect(approveRes.status).toBe(200);
      const approveBody = (await approveRes.json()) as {
        payment: { status: string; receiptNumber: string };
        invoice: { status: string; amountPaidMinor: number; balanceDueMinor: number };
      };
      expect(approveBody.payment.status).toBe('succeeded');
      expect(approveBody.payment.receiptNumber).toMatch(/^RCP-/);
      expect(approveBody.invoice.status).toBe('partially_paid');
      expect(approveBody.invoice.amountPaidMinor).toBe(3_000_000);
      expect(approveBody.invoice.balanceDueMinor).toBe(2_000_000);
      const publicReceipt = `/api/v1/public/invoice/${inv3.publicToken}/payments/${pendingPay2.id}/receipt`;
      expect(await (await app.request(publicReceipt)).json()).toMatchObject({ payment: { notes: '' } });
      expect(await (await app.request(publicReceipt + '/html')).text()).not.toContain('Confirmed on GTBank statement');
      const privateReceipt = await app.request(`/api/v1/payments/${pendingPay2.id}/receipt/html`, { headers: { cookie } });
      expect(await privateReceipt.text()).toContain('Confirmed on GTBank statement');

      // Staff directly records remaining 2,000,000 via Manual Payment -> marks invoice 3 PAID
      const manualRes = await app.request('/api/v1/payments/manual', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          invoiceId: inv3.id,
          method: 'cash',
          amountMinor: 2_000_000,
          reference: 'CASH-POS-003',
          notes: 'Final cash settlement',
        }),
      });
      expect(manualRes.status).toBe(201);
      const manualBody = (await manualRes.json()) as {
        payment: { status: string; receiptNumber: string };
        invoice: { status: string; balanceDueMinor: number };
      };
      expect(manualBody.payment.status).toBe('succeeded');
      expect(manualBody.payment.receiptNumber).toMatch(/^RCP-/);
      expect(manualBody.invoice.status).toBe('paid');
      expect(manualBody.invoice.balanceDueMinor).toBe(0);

      // Verify staff notifications and activity log were populated
      const actRes = await app.request('/api/v1/payments/activity', { headers: { cookie } });
      expect(actRes.status).toBe(200);
      const actBody = (await actRes.json()) as {
        activities: Array<{ verb: string }>;
        notifications: Array<{ title: string }>;
      };
      expect(actBody.activities.some(a => a.verb.includes('payment succeeded'))).toBe(true);
      expect(actBody.notifications.some(n => n.title.includes('Offline payment pending verification'))).toBe(true);
    } finally {
      await fs.rm(tmpStorage, { recursive: true, force: true });
    }
  });
});
