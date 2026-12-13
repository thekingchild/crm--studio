// Exercise the built application with a new in-memory API and synthetic identities per run.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { chromium } from 'playwright';
import { createApp } from '../dist/app.js';
import { loadEnv } from '../dist/config/env.js';

const dir = await mkdtemp(join(tmpdir(), 'crm-browser-'));
const api = createApp({
  assistantRequest: async (url, options) => {
    assert.equal(url, 'https://models.example.test/v1/chat/completions');
    if (options.headers.Authorization === 'Bearer rejected-test-key')
      return { status: 401, contentType: 'application/json', bytes: Buffer.from('rejected-test-key') };
    assert.equal(options.headers.Authorization, 'Bearer synthetic-test-only');
    const body = JSON.parse(options.body);
    assert.equal(body.model, 'test/custom-model');
    const content = options.body.includes('approvedMeetings') ? 'owner' : 'assign';
    return { status: 200, contentType: 'application/json', bytes: Buffer.from(JSON.stringify({ choices: [{ message: { content } }] })) };
  },
  rateLimitDefaultPerMin: 1200,
  env: loadEnv({ NODE_ENV: 'test', STORAGE_LOCAL_DIR: dir, GOTENBERG_URL: 'http://127.0.0.1:1' }),
});
api.get('/favicon.svg', serveStatic({ path: 'apps/web/dist/favicon.svg' }));
api.get('/assets/*', serveStatic({ root: 'apps/web/dist' }));
api.get('*', serveStatic({ path: 'apps/web/dist/index.html' }));
const server = serve({ fetch: api.fetch, hostname: '127.0.0.1', port: 0 });
await once(server, 'listening');
const baseURL = 'http://127.0.0.1:' + server.address().port;
let browser;
const password = 'Test-' + randomUUID() + 'A1!';
async function request(context, path, data, method = data ? 'POST' : 'GET') {
  const result = await context.request.fetch('/api/v1/' + path, { method, data });
  assert.ok(result.ok(), method + ' ' + path + ' failed with ' + result.status());
  return result.json();
}
try {
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined });
  const context = await browser.newContext({ baseURL, serviceWorkers: 'block', viewport: { width: 1366, height: 900 } });
  await request(context, 'auth/setup', {
    workspaceName: 'Synthetic QA',
    adminName: 'Example Owner',
    adminEmail: 'owner@example.test',
    password,
    defaultCurrency: 'NGN',
    timezone: 'UTC',
  });
  const owner = await context.newPage();
  owner.setDefaultTimeout(10000);
  await owner.route('**/*', route => (new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort()));
  const { project } = await request(context, 'projects', { name: 'Review', key: 'REV', isPrivate: false });
  const { task } = await request(context, 'tasks', { projectId: project.id, title: 'Review the estimate' });
  const url = '/tasks?task=' + task.id;
  const button = name => owner.getByRole('button', { name, exact: true });
  const openTask = async () => {
    const status = owner.waitForResponse(r => r.url() === baseURL + '/api/v1/assistant');
    await owner.goto(url);
    await owner.getByRole('dialog', { name: 'Task ' + task.key }).waitFor();
    assert.equal((await status).status(), 200);
  };
  await openTask();
  assert.equal(await button('Suggest next step').count(), 0);
  await owner.goto('/settings');
  await button('Enable task assistant').press('Enter');
  await button('Disable task assistant').waitFor();
  await openTask();
  await owner.route('**/assistant/review', route => route.fulfill({ status: 503, json: { error: 'Unavailable' } }), { times: 1 });
  await button('Suggest next step').press('Enter');
  await owner.getByText('Assistant unavailable. You can still work on the task.').waitFor();
  await button('Retry').press('Enter');
  await owner.getByText('No one is assigned. Confirm who will take this task.').waitFor();
  await owner.keyboard.press('Tab');
  const source = button('Check source · ' + task.key);
  assert.ok(await source.evaluate(node => document.activeElement === node));
  await source.press('Enter');
  await owner.locator('#task-fields:focus').waitFor();
  await button('Mark reviewed').press('Enter');
  await owner.getByText('Reviewed. No task changes made.').waitFor();
  assert.deepEqual((await request(context, 'workspace/bootstrap')).tasks, [task]);
  await owner.goto('/settings');
  await owner.getByText('1 of 100 workspace reviews used today.', { exact: false }).waitFor();
  const { customer } = await request(context, 'customers', { companyName: 'Planning studio' });
  const { project: linked } = await request(context, 'projects', { name: 'January launch', key: 'JAN', customerId: customer.id });
  const timeline = '/customers/' + customer.id + '?tab=timeline';
  const activity = (title, kind, status, outcome) =>
    request(context, 'sales/activities', {
      customerId: customer.id,
      leadId: null,
      title,
      kind,
      status,
      outcome,
      dueAt: '2027-01-21T12:00:00.000Z',
      timezone: 'UTC',
      ownerId: null,
      reminderMinutes: null,
    });
  const meeting = await activity('Kickoff', 'meeting', 'completed', 'Approved a February launch.');
  await activity('Budget', 'meeting', 'completed', 'Excluded meeting outcome.');
  await activity('Book review', 'follow-up', 'open', '');
  assert.equal((await request(context, 'assistant/customers/' + customer.id)).enabled, false);
  await button('Allow customer summaries').press('Enter');
  await button('Disable customer summaries').waitFor();
  await owner.goto(timeline);
  await button('Summarize history').press('Enter');
  await owner.getByRole('checkbox', { name: /Kickoff/ }).press('Space');
  await button('Generate draft').press('Enter');
  const section = owner.getByRole('region', { name: 'Customer summaries' });
  const note = section.getByRole('textbox', { name: 'Customer note' });
  assert.match(await note.inputValue(), /Approved a February launch/);
  assert.doesNotMatch(await section.innerText(), /Excluded meeting outcome/);
  assert.match(await note.inputValue(), /Book review/);
  assert.equal(
    await section.getByRole('link', { name: /Kickoff/ }).getAttribute('href'),
    '/customers/' + customer.id + '?tab=activities&activity=' + meeting.id,
  );
  assert.ok(await button('Confirm and save note').isDisabled());
  const consent = section.getByRole('checkbox', { name: /I reviewed/ });
  await consent.check();
  await note.fill('Reviewed February launch date.');
  assert.ok(await button('Confirm and save note').isDisabled());
  await consent.press('Space');
  await button('Confirm and save note').press('Enter');
  await owner.getByRole('link', { name: 'View saved note' }).click();
  await owner.getByText('Reviewed February launch date.', { exact: true }).waitFor();
  await owner.waitForFunction(() => document.activeElement?.textContent?.includes('Reviewed February launch date.'));
  await owner.goto('/settings');
  await button('Connect a model').click();
  const provider = owner.getByRole('region', { name: 'Assistant provider' });
  const endpoint = provider.getByLabel('API base URL');
  const apiKey = provider.getByLabel('API key', { exact: true });
  assert.equal(await endpoint.inputValue(), 'https://api.openai.com/v1');
  await endpoint.fill('https://models.example.test/v1');
  await provider.getByLabel('Model ID').fill('test/custom-model');
  await apiKey.fill('synthetic-test-only');
  await button('Test and connect').press('Enter');
  await provider.getByText('test/custom-model').waitFor();
  await owner.reload();
  await button('Change connection').click();
  assert.equal(await apiKey.inputValue(), '');
  assert.equal(await endpoint.inputValue(), 'https://models.example.test/v1');
  await openTask();
  await owner.getByText('OpenAI-compatible model').waitFor();
  await button('Suggest next step').click();
  await owner.getByText('No one is assigned. Confirm who will take this task.').waitFor();
  await owner.goto(timeline);
  await button('Summarize history').click();
  await button('Generate draft').click();
  assert.match(await note.inputValue(), /Check who owns the next open action/);
  console.log('Connected a simulated model, verified a blank key after reload and used it for task and customer suggestions.');
  await request(context, 'auth/profile', { prefs: { locale: 'fr-FR', theme: 'dark' } }, 'PATCH');
  await owner.setViewportSize({ width: 360, height: 800 });
  await openTask();
  await owner.locator('html[data-theme=dark]').waitFor();
  await button('Suggérer la prochaine étape').click();
  await button('Vérifier la source · ' + task.key).waitFor();
  const panel = owner.getByRole('region', { name: 'Assistant de tâches' });
  assert.ok(await panel.evaluate(node => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= window.innerWidth));
  if (process.env.ASSISTANT_SCREENSHOTS) await panel.screenshot({ path: join(process.env.ASSISTANT_SCREENSHOTS, 'review.png') });
  await button('Ignorer la suggestion').click();
  await button('Suggérer la prochaine étape').waitFor();
  assert.deepEqual((await request(context, 'workspace/bootstrap')).tasks, [task]);
  await owner.goto(timeline);
  await button('Résumer l’historique').click();
  await button('Créer le brouillon').click();
  const fr = owner.getByRole('region', { name: 'Synthèses client' });
  await fr.getByText('Aucun compte rendu approuvé pour ce brouillon.').waitFor();
  await button('Tâche de projet').click();
  await fr.getByRole('combobox').selectOption(linked.id);
  await fr.getByRole('textbox').fill('Valider le calendrier');
  assert.ok(await button('Confirmer et créer la tâche').isDisabled());
  await fr.getByRole('checkbox').check();
  assert.ok(await fr.evaluate(node => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= window.innerWidth));
  if (process.env.ASSISTANT_SCREENSHOTS) await fr.screenshot({ path: join(process.env.ASSISTANT_SCREENSHOTS, 'customer.png') });
  await button('Confirmer et créer la tâche').click();
  await fr.getByRole('link', { name: 'Voir la tâche créée' }).click();
  await owner.getByRole('dialog', { name: /Task JAN-/ }).waitFor();
  const tasks = (await request(context, 'workspace/bootstrap')).tasks;
  assert.equal(tasks.length, 2);
  assert.equal(tasks.find(t => t.projectId === linked.id).title, 'Valider le calendrier');
  assert.equal(tasks.find(t => t.projectId === linked.id).description, '');
  console.log('Customer summaries passed meeting approval, source links, edited note, review reset, narrow French layout and linked task creation.');
  await owner.goto('/settings');
  const config = owner.getByRole('region', { name: 'Fournisseur de l’assistant' });
  await button('Modifier la connexion').click();
  await config.getByLabel('Clé API', { exact: true }).waitFor();
  assert.ok(await config.evaluate(node => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= window.innerWidth));
  if (process.env.ASSISTANT_SCREENSHOTS) await config.screenshot({ path: join(process.env.ASSISTANT_SCREENSHOTS, 'provider.png') });
  const frenchKey = config.getByLabel('Clé API', { exact: true });
  await config.getByLabel('Identifiant du modèle').fill('test/replacement');
  await frenchKey.fill('rejected-test-key');
  await button('Tester et connecter').click();
  await config.getByText(/Échec de la connexion/).waitFor();
  assert.equal(await frenchKey.inputValue(), '');
  assert.doesNotMatch(await config.innerText(), /rejected-test-key/);
  await owner.reload();
  await config.getByText('test/custom-model').waitFor();
  console.log('Failed mobile replacement cleared the key, showed a French error and preserved the active model.');
  await button('Déconnecter et utiliser le simulateur local').click();
  await button('Connecter un modèle').waitFor();
  await button('Désactiver l’assistant de tâches').click();
  await button('Activer l’assistant de tâches').waitFor();
  await openTask();
  assert.equal(await panel.count(), 0);
  assert.equal((await request(context, 'assistant')).used, 8);
  assert.equal((await request(context, 'assistant/customers/' + customer.id)).enabled, false);
  console.log('Task assistant passed desktop keyboard, recovery, citation, usage, mobile French dark mode, manual review, dismissal and disable checks.');
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true });
}
