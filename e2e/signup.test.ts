import assert from 'node:assert/strict';
import { test } from 'node:test';
import { open, shot } from './helpers.ts';

test('booking, signing up, and a shared phone that keeps nothing', async () => {
  const p = await open('');
  await shot(p, 'sign-in');
  await p.getByRole('link', { name: 'I am new here' }).click();
  await p.getByLabel('Full name').fill('Test Person');
  await p.getByLabel('Date of birth').fill('1995-02-03');
  await p.getByRole('radio', { name: 'Female' }).check();
  await p.getByLabel('County').selectOption('Sinoe');
  await p.getByRole('radio', { name: 'More than 3 hours' }).check();
  await p.getByLabel('Phone number').fill('0886 555 123');
  await p.getByLabel('Choose a password').fill('three small words');
  await p.getByRole('checkbox', { name: /Other people/ }).check();
  await p.getByRole('checkbox', { name: /I agree/ }).check();
  await shot(p, 'register', true);
  await p.getByRole('button', { name: 'Create account' }).click();
  await p.getByRole('link', { name: 'Choose a doctor and time' }).click();
  await p.getByRole('button', { name: /Patience Sumo/ }).click();
  await p.locator('.day:enabled').nth(1).click();
  await p.locator('.times button').nth(3).click();
  await p.getByRole('button', { name: 'Pregnancy' }).click();
  await p.getByRole('radio', { name: /^Voice call/ }).check();
  await shot(p, 'book', true);
  await p.getByRole('button', { name: /^Book / }).click();
  await p.getByRole('heading', { name: /See you/ }).waitFor();
  const kept = await p.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((ok, no) => { const r = indexedDB.open('kolacare'); r.onsuccess = () => ok(r.result); r.onerror = no; });
    const n = await Promise.all([...db.objectStoreNames].map((s) => new Promise<number>((ok) => { const r = db.transaction(s).objectStore(s).count(); r.onsuccess = () => ok(r.result); })));
    return n.reduce((a, b) => a + b, 0) + (localStorage.getItem('me') ? 1 : 0);
  });
  assert.equal(kept, 0, 'nothing personal is stored on a shared phone');
});
