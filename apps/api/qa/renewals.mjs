import assert from 'node:assert/strict';
import { PaystackGatewayAdapter, PaymentGatewayRegistry } from '../dist/services/payment-gateways.js';

const email = 'renewal@example.test';
export function renewalGateways() {
  return new PaymentGatewayRegistry([
    new PaystackGatewayAdapter(async (url, init) => {
      if (String(url).endsWith('/initialize')) {
        const { reference } = JSON.parse(init.body);
        return Response.json({ status: true, data: { reference, authorization_url: 'https://example.test/checkout' } });
      }
      assert.ok(String(url).includes('/verify/'));
      const reference = String(url).split('/').pop();
      return Response.json({
        status: true,
        data: {
          id: 937,
          reference,
          amount: 14000,
          currency: 'NGN',
          status: 'success',
          customer: { email },
          authorization: { channel: 'card', reusable: true, authorization_code: 'AUTH_browser' },
        },
      });
    }),
  ]);
}

export async function verifyRenewals({ browser, baseURL, request, context, page, password }) {
  const { customer } = await request(context, 'customers', { companyName: 'Renewal Client', email });
  const { contact } = await request(context, 'customers/' + customer.id + '/contacts', { firstName: 'Payer', email, isPrimary: true });
  await request(context, 'contacts/' + contact.id + '/portal', { portalEnabled: true, password, permissions: { invoices: true, approvals: true } }, 'PUT');
  const { price } = await request(context, 'billing/plans', {
    name: 'Studio Care',
    amountMinor: 14000,
    currency: 'NGN',
    frequency: 'monthly',
    intervalCount: 1,
    trialDays: 0,
    renewal: 'automatic',
  });
  const input = { priceId: price.id, customerId: customer.id, startDate: '2024-03-01' };
  const { previewToken } = await request(context, 'billing/subscriptions/preview', input);
  const { scheduleId } = await request(context, 'billing/subscriptions/activate', { ...input, previewToken });
  const { generated } = await request(context, 'billing/recurring/run-due', { asOfDate: input.startDate });
  const invoice = generated.find(i => i.recurringScheduleId === scheduleId);
  await request(context, 'invoices/' + invoice.id + '/send', { channels: ['email'] });
  await page.goto('/invoices');
  await page.getByRole('button', { name: /^Recurring \(/ }).click();
  const row = page.locator('.responsive-record').filter({ hasText: 'Studio Care' });
  await row.getByText('suspended', { exact: true }).waitFor();
  await row.getByRole('button', { name: /History/ }).press('Enter');
  // Exercise the clipboard fallback without overwriting the operator's clipboard.
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }) && true);
  let linkMatches = false;
  page.once('dialog', async dialog => {
    linkMatches = dialog.defaultValue() === baseURL + '/p/invoice/' + invoice.publicToken;
    await dialog.dismiss();
  });
  await page.getByRole('button', { name: 'Copy payment link' }).press('Enter');
  assert.ok(linkMatches);
  await page.getByRole('button', { name: 'Close recurring invoice history' }).click();
  await request(
    context,
    'payments/gateways/paystack',
    { enabled: true, mode: 'test', publicKey: 'pk_test_recovery', secretKey: 'sk_test_renewals_synthetic_example', supportedCurrencies: ['NGN'] },
    'PUT',
  );
  const client = await browser.newContext({ baseURL });
  await request(client, 'portal/auth/login', { email, password });
  const path = 'public/invoice/portal-' + invoice.id + '/pay/';
  const { reference } = await request(client, path + 'initialize', { provider: 'paystack', payerEmail: email });
  await request(client, path + 'verify', { provider: 'paystack', reference });
  const portal = await client.newPage();
  await portal.goto('/portal');
  await portal.getByRole('button', { name: 'Invoices & Payments' }).click();
  const panel = portal.getByRole('region', { name: 'Automatic payments for Studio Care' });
  const enable = panel.getByRole('button', { name: 'Enable automatic payments' });
  await enable.waitFor();
  assert.ok(await enable.isDisabled());
  await panel.getByRole('checkbox').press('Space');
  await enable.press('Enter');
  const stop = panel.getByRole('button', { name: 'Stop automatic payments' });
  await stop.waitFor();
  await portal.setViewportSize({ width: 390, height: 844 });
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= window.innerWidth + 1));
  await stop.press('Enter');
  await portal.getByText('Studio Care automatic payments stopped.').waitFor();
  await client.close();
  await page.reload();
  if (!(await row.isVisible())) await page.getByRole('button', { name: /^Recurring \(/ }).click();
  await row.getByText('active', { exact: true }).waitFor();
  console.log('Renewal hold, manual link, consent, withdrawal and late settlement passed.');
}
