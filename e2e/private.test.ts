import assert from 'node:assert/strict';
import { test } from 'node:test';
import { open, shot } from './helpers.ts';

test('a teenager keeps a visit private: it never rings or shows on the parent\'s phone', async () => {
  const [teen, mum, nurse] = await Promise.all([open('0770000009', { width: 320, height: 640 }), open('0770000004'), open('0770000003')]);
  await teen.getByRole('link', { name: 'See a nurse or doctor now' }).click();
  await teen.getByRole('button', { name: 'None of these' }).click();
  await teen.getByRole('button', { name: 'Fever' }).click();
  await teen.getByRole('radio', { name: /^Voice call/ }).check();
  await teen.getByRole('checkbox', { name: /Keep this private/ }).check();
  await shot(teen, 'private-ask', true);
  await teen.getByRole('button', { name: 'Get in line' }).click();
  const row = nurse.locator('li', { hasText: 'Tina Dolo' });
  await row.getByText('Private', { exact: true }).waitFor({ timeout: 15_000 });
  await row.getByRole('button', { name: 'Start' }).click();
  await nurse.getByText('Private visit. Do not tell the parents.').first().waitFor();
  await shot(nurse, 'private-nurse', true);
  await mum.getByRole('button', { name: 'Open care for Tina Dolo' }).click();
  await nurse.getByRole('button', { name: 'Voice call' }).click();
  await teen.getByRole('button', { name: 'Voice only' }).waitFor({ timeout: 15_000 });
  await mum.getByRole('link', { name: 'Visits' }).click();
  await mum.getByText('No visits yet.').waitFor();
  await mum.getByText(/keep some visits private/).waitFor();
  assert.equal(await mum.getByRole('button', { name: 'Voice only' }).count(), 0, 'the parent\'s phone does not ring');
  await shot(mum, 'private-parent');
  await teen.getByRole('button', { name: 'Not now' }).click();
  await teen.getByRole('link', { name: 'Visits' }).click();
  await teen.getByRole('main').getByText('Private', { exact: true }).waitFor();

  // The teenager decides to share after all, and the parent's screen updates.
  await teen.getByRole('main').getByRole('link').filter({ hasText: 'Private' }).first().click();
  await teen.getByText('Only you and your health workers can see this visit.').waitFor();
  await shot(teen, 'private-visit');
  await teen.getByRole('button', { name: 'Share it with my parents' }).click();
  await mum.getByText('No visits yet.').waitFor({ state: 'detached', timeout: 10_000 });

  // And the nurse makes it private again from the visit screen.
  await nurse.getByRole('button', { name: 'Make private' }).click();
  await mum.getByText('No visits yet.').waitFor({ timeout: 10_000 });
});
