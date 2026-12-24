import assert from 'node:assert/strict';
import { test } from 'node:test';
import { open, shot } from './helpers.ts';

test('a parent gets care for a child, and the call rings on the parent\'s phone', async () => {
  const mum = await open('0770000004'), nurse = await open('0770000003');
  await shot(mum, 'family-home', true);
  await mum.getByRole('button', { name: 'Open care for Joy Dolo' }).click();
  await mum.getByText('Caring for Joy Dolo').waitFor();
  await shot(mum, 'family-child-home');
  await mum.getByRole('link', { name: 'Record', exact: true }).click();
  await mum.getByRole('heading', { name: 'Health record of Joy Dolo' }).waitFor();
  await mum.getByRole('heading', { name: 'Details' }).waitFor();
  assert.equal(await mum.getByText('Penicillin').count(), 0, 'the mother\'s allergy is not on the child\'s record');
  await shot(mum, 'family-record');

  // Asked for with no signal, then the parent goes back to their own page before it is sent.
  await mum.getByRole('link', { name: 'Home' }).click();
  await mum.context().setOffline(true);
  await mum.getByRole('link', { name: 'See a nurse or doctor now' }).click();
  await mum.getByRole('button', { name: 'None of these' }).click();
  await mum.getByRole('button', { name: 'Fever' }).click();
  await mum.getByRole('radio', { name: /^Voice call/ }).check();
  await mum.getByRole('button', { name: 'Get in line for Joy Dolo' }).click();
  await mum.getByText('1 waiting').waitFor();
  await mum.getByRole('button', { name: 'Back to me' }).click();
  await mum.context().setOffline(false);
  await mum.getByText('1 waiting').waitFor({ state: 'detached', timeout: 25_000 });

  const row = nurse.locator('li', { hasText: 'Joy Dolo' });
  await row.waitFor({ timeout: 15_000 });
  assert.equal(await nurse.locator('li', { hasText: 'Martha Dolo' }).count(), 0, 'the request is for the child, not the parent');
  await row.getByRole('button', { name: 'Start' }).click();
  await nurse.getByText(/^Mother:/).waitFor();
  await shot(nurse, 'family-nurse', true);
  await nurse.getByRole('button', { name: 'Voice call' }).click();
  await mum.getByText('Voice call about Joy Dolo').waitFor({ timeout: 15_000 });
  await shot(mum, 'family-ringing');
  await mum.getByRole('button', { name: 'Voice only' }).click();
  for (const p of [mum, nurse]) await p.locator('.call-top small', { hasText: 'used' }).waitFor({ timeout: 20_000 });
  await mum.getByRole('button', { name: 'End', exact: true }).click();
  await mum.getByText('Caring for Joy Dolo').waitFor();
});

test('adding a child, and sharing care with a second parent', async () => {
  const mum = await open('0770000008', { width: 320, height: 640 }), dad = await open('0770000006');
  await mum.getByRole('link', { name: 'Add', exact: true }).click();
  await mum.getByLabel('Full name').fill('Blessing Gaye');
  await mum.getByLabel('Date of birth').fill('2024-05-06');
  await mum.getByRole('radio', { name: 'Female' }).check();
  await mum.getByLabel("You are the child's").selectOption('mother');
  await mum.getByRole('checkbox').check();
  await shot(mum, 'family-add', true);
  await mum.getByRole('button', { name: 'Add child' }).click();
  await mum.getByText('Caring for Blessing Gaye').waitFor();
  await mum.getByRole('button', { name: 'Back to me' }).click();
  await mum.getByRole('link', { name: 'Profile' }).click();
  await mum.getByRole('button', { name: 'Carers of Blessing Gaye' }).click();
  await mum.getByRole('button', { name: 'Add another carer' }).click();
  await mum.getByText('Family code', { exact: true }).waitFor();
  await shot(mum, 'family-share');
  const [patientCode, code] = await mum.locator('.dialog dd').allInnerTexts();
  await dad.getByRole('link', { name: 'Add', exact: true }).click();
  await dad.getByRole('link', { name: 'This child already has a record' }).click();
  await dad.getByLabel("Child's patient code").fill(patientCode);
  await dad.getByLabel('Family code or password').fill(code);
  await dad.getByLabel("You are the child's").selectOption('father');
  await dad.getByRole('button', { name: 'Add child' }).click();
  await dad.getByText('Caring for Blessing Gaye').waitFor();
});
