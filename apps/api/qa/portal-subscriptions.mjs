import assert from 'node:assert/strict';

export async function verifyPortalSubscriptions({ browser, baseURL, request, context, page, password }) {
  const { customer } = await request(context, 'customers', { companyName: 'Portal subscription fixture' });
  const account = async (firstName, approvals) => {
    const email = firstName + '@example.test';
    const { contact } = await request(context, 'customers/' + customer.id + '/contacts', { firstName, email });
    await request(context, 'contacts/' + contact.id + '/portal', { portalEnabled: true, password, permissions: { invoices: true, approvals } }, 'PUT');
    const client = await browser.newContext({ baseURL, viewport: { width: 1366, height: 900 } });
    await request(client, 'portal/auth/login', { email, password });
    const portal = await client.newPage();
    portal.setDefaultTimeout(10000);
    await portal.goto('/portal');
    await portal.getByRole('button', { name: 'Invoices & Payments' }).click();
    return portal;
  };
  const terms = { name: 'Studio Basic', amountMinor: 24000, currency: 'NGN', frequency: 'monthly', intervalCount: 1, trialDays: 0, renewal: 'automatic' };
  const { price } = await request(context, 'billing/plans', terms);
  const other = { ...terms, name: 'Studio Pro', amountMinor: 35000 };
  const { price: pro } = await request(context, 'billing/plans', other);
  const input = { priceId: price.id, customerId: customer.id, startDate: '2032-04-01' };
  const { previewToken } = await request(context, 'billing/subscriptions/preview', input);
  const { scheduleId } = await request(context, 'billing/subscriptions/activate', { ...input, previewToken });
  await page.goto('/invoices');
  await page.getByRole('button', { name: /^Recurring \(/ }).click();
  await page.locator('.responsive-record').filter({ hasText: terms.name }).getByRole('button', { name: 'Manage subscription' }).click();
  const dialog = page.getByRole('dialog', { name: 'Manage subscription' });
  await dialog.getByText('Client portal options', { exact: true }).press('Enter');
  await dialog.getByRole('checkbox', { name: /Studio Pro v1/ }).press('Space');
  await dialog.getByRole('checkbox', { name: 'Allow cancellation at renewal' }).press('Space');
  await dialog.getByRole('button', { name: 'Save portal options' }).press('Enter');
  await dialog.waitFor({ state: 'hidden' });
  const reader = await account('subreader', false);
  await reader.getByText(/Changes require a signed-in billing contact/).waitFor();
  assert.equal(await reader.getByLabel('Change at renewal').count(), 0);
  await reader.context().close();

  const client = await account('subbuyer', true);
  const card = client.getByRole('region', { name: 'Subscription for Studio Basic' });
  const select = card.getByLabel('Change at renewal');
  const review = card.getByRole('region', { name: 'Review subscription change' });
  const fits = async () =>
    assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= window.innerWidth + 1));
  await select.selectOption(pro.id);
  await card.getByRole('button', { name: 'Preview change' }).press('Enter');
  await review.getByText(/Estimated next invoice · ₦350.00 NGN on 2032-04-01/).waitFor();
  await fits();
  const confirm = review.getByRole('button', { name: 'Confirm plan change' });
  assert.ok(await confirm.isDisabled());
  await review.getByRole('checkbox').press('Space');
  await request(context, 'billing/plans', { ...other, previousPriceId: pro.id, amountMinor: 45000 });
  await confirm.press('Enter');
  await card
    .getByRole('alert')
    .filter({ hasText: /Plan changed/ })
    .waitFor();
  await review.waitFor({ state: 'hidden' });
  await client.getByRole('button', { name: 'Toggle theme', exact: true }).click();
  await client.setViewportSize({ width: 390, height: 844 });
  await select.selectOption('cancel');
  await card.getByRole('button', { name: 'Preview change' }).press('Enter');
  await review.getByText('No further invoices scheduled').waitFor();
  await fits();
  const cancel = review.getByRole('button', { name: 'Confirm cancellation' });
  assert.ok(await cancel.isDisabled());
  await review.getByRole('checkbox').press('Space');
  await cancel.press('Enter');
  await card.getByText('Cancellation scheduled for 2032-04-01').waitFor();
  await fits();
  const { changes } = await request(context, 'billing/subscriptions/' + scheduleId + '/changes');
  assert.equal(changes.length, 1);
  assert.equal(changes[0].portalCustomerId, customer.id);
  await client.context().close();
  console.log('Staff offers, read-only billing, stale preview and mobile portal cancellation passed.');
}
