import assert from 'node:assert/strict';
import { test } from 'node:test';
import { open, shot } from './helpers.ts';

test('a health worker with no signal registers someone, closes the app, and later joins the call', async () => {
  const [w, nurse] = await Promise.all([open('0770000010', { width: 320, height: 640 }), open('0770000003')]);
  await w.getByText('Mary Flomo').waitFor();
  await shot(w, 'worker-home', true);
  await w.context().setOffline(true);
  await w.getByRole('link', { name: 'Help someone now' }).click();
  await w.getByRole('button', { name: 'None of these' }).click();
  await w.getByLabel('Full name').fill('Korpo Yarkpawolo');
  await w.getByLabel('Date of birth').fill('1958-03-01');
  await w.getByRole('radio', { name: 'Female' }).check();
  await w.getByLabel('County').selectOption('Lofa');
  await w.getByLabel('Town, village or community').fill('Yeala');
  await w.getByRole('radio', { name: 'More than 3 hours' }).check();
  await w.getByRole('button', { name: 'Fever' }).click();
  await w.getByLabel('Blood pressure, top').fill('150');
  await w.getByLabel(/^Temperature/).fill('39.4');
  await w.getByRole('radio', { name: /^Voice call/ }).check();
  await w.getByRole('checkbox', { name: /They agree/ }).check();
  await shot(w, 'worker-help', true);
  await w.getByRole('button', { name: 'Get in line' }).click();
  await w.getByText('Blood pressure needs both numbers.').waitFor(); // caught now, not hours later
  await w.getByLabel('Bottom number').fill('90');
  await w.getByRole('button', { name: 'Get in line' }).click();
  await w.getByText('Care for Korpo Yarkpawolo').waitFor();
  await shot(w, 'worker-waiting');
  await w.reload();
  await w.getByText('Care for Korpo Yarkpawolo').waitFor();
  await w.getByRole('link', { name: 'People' }).click();
  await w.getByRole('link', { name: /Mary Flomo/ }).click();
  await w.getByText('Look at the foot again').waitFor();
  await shot(w, 'worker-person', true);

  await w.context().setOffline(false);
  const row = nurse.locator('li', { hasText: 'Korpo Yarkpawolo' });
  await row.waitFor({ timeout: 25_000 });
  await row.getByRole('button', { name: 'Start' }).click();
  await nurse.getByText('Health worker is with them').waitFor();
  await nurse.getByText(/39.4/).waitFor();
  await nurse.getByText(/^1 Mar 1958/).waitFor(); // birth dates before 1972 used to show a day early
  await shot(nurse, 'worker-nurse', true);
  await nurse.getByRole('button', { name: 'Voice call' }).click();
  await w.getByText('Voice call about Korpo Yarkpawolo').waitFor({ timeout: 15_000 });
  await w.getByRole('button', { name: 'Voice only' }).click();
  for (const p of [w, nurse]) await p.locator('.call-top small', { hasText: 'used' }).waitFor({ timeout: 20_000 });
  await nurse.getByRole('button', { name: 'End', exact: true }).click();
  await w.getByLabel('Message', { exact: true }).fill('Her neck is not stiff');
  await w.getByRole('button', { name: 'Send', exact: true }).click();
  await shot(w, 'worker-visit', true);
  assert.equal(await nurse.locator('li', { hasText: 'Korpo Yarkpawolo' }).count(), 0, 'in line only once');
});
