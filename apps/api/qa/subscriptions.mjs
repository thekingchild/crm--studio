import assert from 'node:assert/strict';

export async function verifySubscriptions({ page, context, request, reader }) {
  const { customer } = await request(context, 'customers', { companyName: 'Atlas Monthly' });
  const { contract } = await request(context, 'contracts', {
    customerId: customer.id,
    title: 'Studio agreement',
    bodyHtml: '<p>One plan</p>',
    status: 'sent',
    startDate: '2028-01-01',
  });
  await request(context, 'public/contract/' + contract.publicToken + '/sign', {
    documentVersion: contract.pdfVersion,
    signerName: 'Synthetic Client',
    signerEmail: 'client@example.test',
    signatureData: 'Synthetic Client',
    agreedToTerms: true,
  });
  await page.goto('/invoices');
  await page.getByRole('button', { name: /^Recurring \(/ }).click();
  const panel = page.getByRole('region', { name: 'Subscription plans' });
  const button = name => panel.getByRole('button', { name, exact: true });
  const fits = async () =>
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= window.innerWidth + 1));
  await button('New plan').press('Enter');
  await panel.getByLabel('Plan name').fill('Studio Monthly');
  await panel.getByLabel('Price per term').fill('124.55');
  await panel.getByLabel('Trial days').fill('7');
  await button('Publish plan').click();
  await button('New subscription').click();
  await button('Customer').click();
  await page.getByRole('listbox').getByText('Atlas Monthly', { exact: true }).click();
  await panel.getByLabel('Start date').fill('2028-01-24');
  await panel.getByLabel('Contract (optional)').selectOption(contract.id);
  await button('Preview subscription').click();
  await panel.getByText(/First invoice 2028-01-31/).waitFor();
  await panel.getByText(/Next renewal 2028-02-29/).waitFor();
  await fits();
  await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await fits();
  await button('Activate subscription').click();
  assert.equal(
    (await request(context, 'billing/recurring')).schedules.some(row => row.title === 'Studio Monthly'),
    false,
  );
  await panel.getByRole('checkbox').check();
  await button('Activate subscription').press('Enter');
  await page.getByText('Subscription · starts 2028-01-24').waitFor();
  await button('New price version').click();
  await fits();
  await panel.getByLabel('Price per term').fill('150');
  await button('Publish new version').click();
  await panel.getByText(/v2 · ₦150/).waitFor();
  const latest = (await request(context, 'billing/plans')).prices.find(price => price.name === 'Studio Monthly' && price.version === 2);
  const schedules = (await request(context, 'billing/recurring')).schedules.filter(row => row.title === 'Studio Monthly');
  assert.equal(schedules.length, 1);
  assert.equal(schedules[0].items[0].unitPriceMinor, 12455);
  assert.equal((await reader.request.get('/api/v1/billing/plans')).status(), 403);
  assert.equal((await reader.request.post('/api/v1/billing/subscriptions/activate', { data: {} })).status(), 403);
  const schedule = page.locator('.responsive-record').filter({ hasText: 'Studio Monthly' });
  const manage = schedule.getByRole('button', { name: 'Manage subscription' });
  const dialog = page.getByRole('dialog', { name: 'Manage subscription' });
  const action = dialog.getByRole('combobox', { name: 'Change', exact: true });
  const preview = dialog.getByRole('button', { name: 'Preview change' });
  const confirm = dialog.getByRole('button', { name: 'Confirm change' });
  await manage.press('Enter');
  await action.selectOption('cancel');
  await preview.click();
  await dialog.getByText('Cancel · Effective 2028-01-31').waitFor();
  await dialog.getByText(/Credit ₦0.00 · Charge ₦0.00 · Tax ₦0.00/).waitFor();
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await confirm.press('Enter');
  await schedule.getByText('cancel on 2028-01-31').waitFor();
  await manage.click();
  await dialog.getByText('Cancel · 2028-01-31', { exact: true }).waitFor();
  await preview.click();
  await dialog.getByText('Repeat by invoice', { exact: true }).waitFor();
  await confirm.click();
  await dialog.waitFor({ state: 'hidden' });
  const changesPath = 'billing/subscriptions/' + schedules[0].id + '/changes';
  assert.equal((await request(context, changesPath)).changes.length, 2);
  assert.equal((await reader.request.get('/api/v1/' + changesPath)).status(), 403);
  assert.equal((await reader.request.post('/api/v1/' + changesPath + '/accept', { data: {} })).status(), 403);
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
  await manage.click();
  await action.selectOption('pause');
  await preview.click();
  await confirm.click();
  await schedule.getByText('paused', { exact: true }).waitFor();
  await manage.click();
  await preview.click();
  await confirm.click();
  await schedule.getByText('active', { exact: true }).waitFor();
  await manage.click();
  await action.selectOption('upgrade');
  await dialog.getByLabel('New plan price').selectOption(latest.id);
  await preview.click();
  const quote = dialog.getByRole('region', { name: 'Change preview' });
  await quote.getByText(/Next draft ₦150.00 on 2028-01-31/).waitFor();
  await quote.getByText(/No adjustment document/).waitFor();
  await confirm.click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal((await request(context, changesPath)).changes[0].target.id, latest.id);
  console.log('Subscription activation, versions, upgrade, cancellation, renewal, pause, resume, history, mobile layout and restricted access passed.');
}
