import assert from 'node:assert/strict';
import { test } from 'node:test';
import { open, shot } from './helpers.ts';

test('no network: the app opens, shows saved records, and sends what was written later, once', async () => {
  const p = await open('0770000006');
  await p.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await p.getByRole('link', { name: 'Record', exact: true }).click();
  await p.getByRole('heading', { name: 'Details' }).waitFor();
  await p.getByRole('link', { name: 'Visits', exact: true }).click();
  await p.locator('li', { hasText: 'Waiting' }).getByRole('link').click();
  await p.getByLabel('Message', { exact: true }).waitFor();
  const at = p.url();
  await p.context().setOffline(true);
  await p.goto(at);
  await p.getByLabel('Message', { exact: true }).fill('My fever is higher now');
  await p.getByRole('button', { name: 'Send', exact: true }).click();
  await p.getByText('Waiting for network').waitFor();
  await shot(p, 'patient-offline');
  await p.getByRole('link', { name: 'Record', exact: true }).click();
  await p.getByRole('heading', { name: 'Details' }).waitFor();
  await p.goto(at); // closing and opening the app must not lose the message
  await p.getByText('Waiting for network').waitFor();
  await p.context().setOffline(false);
  await p.getByText('Waiting for network').waitFor({ state: 'detached', timeout: 25_000 });
  await p.getByText('My fever is higher now').waitFor();
  assert.equal(await p.getByText('My fever is higher now').count(), 1);
});
