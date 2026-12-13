import assert from 'node:assert/strict';

// Uses the two isolated staff and client contexts created by portal-access.mjs.
export async function verifyProjectReviews({ context, request, client, contact, customer, local }) {
  const { project } = await request(context, 'projects', { customerId: customer.id, name: 'Review project', key: 'ART' });
  await request(
    context,
    'contacts/' + contact.id + '/portal',
    { portalEnabled: true, permissions: { projects: true, documents: true, approvals: true } },
    'PUT',
  );
  const staff = await context.newPage();
  staff.setDefaultTimeout(12000);
  await staff.route('**/*', local);
  const panel = page => page.getByRole('region', { name: 'Milestone reviews' });
  const admin = panel(staff);
  const reviewer = panel(client);
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  await staff.goto('/projects/' + project.id + '/overview');
  await admin.getByLabel('Milestone name').fill('Review designs');
  await button(admin, 'Create milestone').click();
  const milestone = admin.getByLabel('Milestone to review');
  const publish = async n => {
    await milestone.selectOption({ label: 'Review designs' });
    await admin.getByRole('combobox', { name: 'Reviewer', exact: true }).selectOption(contact.id);
    await admin.getByLabel('Private review file').setInputFiles({ name: 'design.txt', mimeType: 'text/plain', buffer: Buffer.from('Review ' + n) });
    await admin.getByLabel('Message to reviewer').fill('Proof ' + n);
    await button(admin, n === 1 ? 'Request review' : 'Replace and request review').click();
    await admin.getByText('Proof ' + n, { exact: true }).waitFor();
  };
  await publish(1);
  await admin.getByLabel('Comment on v1').fill('Private working note');
  await button(admin, 'Post comment').click();
  await admin.getByText('Private working note', { exact: true }).waitFor();
  await client.setViewportSize({ width: 1280, height: 840 });
  await client.reload();
  await client.getByText('1 milestone needs your review').click();
  await client.getByRole('button', { name: /Review project/ }).press('Enter');
  await reviewer.getByText('Proof 1', { exact: true }).waitFor();
  assert.equal(await reviewer.getByText('Private working note').count(), 0);
  const old = await reviewer.getByRole('link', { name: 'Download v1' }).getAttribute('href');
  assert.equal(await (await client.request.get(old)).text(), 'Review 1');
  await reviewer.getByLabel('Comment on v1').fill('Is this print ready?');
  await button(reviewer, 'Post comment').click();
  await reviewer.getByText('Is this print ready?', { exact: true }).waitFor();
  await button(reviewer, 'Request changes').press('Enter');
  await reviewer.getByLabel('Changes needed').fill('Adjust the margin');
  await button(reviewer, 'Send change request').click();
  await reviewer.getByText('Changes requested', { exact: true }).waitFor();
  await button(admin, 'Refresh reviews').click();
  await admin.getByText('Adjust the margin', { exact: true }).waitFor();
  await publish(2);
  assert.equal((await client.request.get(old)).status(), 409);
  await client.setViewportSize({ width: 390, height: 844 });
  await button(client, 'Toggle theme').click();
  await button(reviewer, 'Refresh reviews').click();
  await reviewer.getByText('Proof 2', { exact: true }).waitFor();
  await button(reviewer, 'Approve milestone').press('Enter');
  assert.ok(await reviewer.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await button(reviewer, 'Confirm approval').click();
  await reviewer.getByText('Approved', { exact: true }).waitFor();
  await reviewer.getByText('Previous versions (1)').click();
  await reviewer.getByText('Adjust the margin', { exact: true }).waitFor();
  assert.equal(await reviewer.getByRole('link', { name: 'Download v1' }).count(), 0);
  await button(admin, 'Refresh reviews').click();
  await admin.getByText('Approved', { exact: true }).waitFor();
  await staff.close();
  console.log('Milestone review checks passed for requests, notes, changes, replacement, history and approval.');
}
