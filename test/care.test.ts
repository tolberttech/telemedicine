import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, Client, note, patient, staff, started } from './helpers.ts';
const { all, run } = await import('../server/db.ts');
const { runReminders } = await import('../server/reminders.ts');
const { allergyMatches } = await import('../server/safety.ts');
const { buildReport } = await import('../server/routes/admin.ts');
const { today } = await import('../server/http.ts');

const rx = (drug: string) => ({ items: [{ drug, strength: '500 mg', form: 'Tablet', dose: '1', frequency: 'Twice a day', days: 5, quantity: '10' }] });
const slotOf = async (p: Client, d: Client) => (await p.get(`/providers/${d.id}/slots`)).body[1].slots[4] as number;

test('only one of many people gets the same time', async () => {
  const d = await staff('doctor', { hours: true });
  const people = await Promise.all(Array.from({ length: 6 }, () => patient()));
  const startsAt = await slotOf(people[0], d);
  const rs = await Promise.all(people.map((p) => p.post('/visits', { providerId: d.id, startsAt, mode: 'audio', reason: 'x' })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409, 409, 409, 409, 409]);
  const winner = rs.findIndex((r) => r.status === 200);
  await people[winner].post(`/visits/${rs[winner].body.id}/cancel`);
  assert.equal((await people[(winner + 1) % 6].post('/visits', { providerId: d.id, startsAt, mode: 'audio', reason: 'x' })).status, 200, 'cancelling frees the time');
  assert.equal((await people[winner].post('/visits', { providerId: d.id, startsAt: startsAt + 1000, mode: 'audio', reason: 'x' })).status, 409, 'made-up times are refused');
});

test('a message sent twice by a weak network arrives once', async () => {
  const p = await patient(), d = await staff('doctor'), v = await started(p, d);
  const k = { 'idempotency-key': 'abc-1' };
  const a = await p.post(`/visits/${v}/messages`, { text: 'hello' }, k), b = await p.post(`/visits/${v}/messages`, { text: 'hello' }, k);
  assert.equal(b.raw.headers['idempotent-replay'], '1');
  assert.deepEqual(a.body, b.body);
  assert.equal((await d.get(`/visits/${v}/messages`)).body.length, 1);
  const bad = { 'idempotency-key': 'abc-2' };
  assert.equal((await p.post(`/visits/${v}/messages`, { text: '' }, bad)).status, 400);
  assert.equal((await p.post(`/visits/${v}/messages`, { text: 'fixed' }, bad)).status, 200, 'a refused request can be corrected');
});

test('nurse triages, doctor takes over, patient gets advice but not working notes', async () => {
  const p = await patient(), n = await staff('nurse'), n2 = await staff('nurse'), d = await staff('doctor');
  const v = (await p.post('/visits', { mode: 'audio', reason: 'Fever', danger: true })).body;
  assert.equal(v.urgency, 'urgent');
  assert.equal((await p.post('/visits', { mode: 'audio', reason: 'again' })).body.error, 'already_waiting');
  assert.equal((await n.post(`/visits/${v.id}/start`)).status, 200);
  assert.equal((await n2.post(`/visits/${v.id}/start`)).status, 404, 'second nurse cannot take it');
  assert.equal((await n.post(`/visits/${v.id}/handover`, { urgency: 'urgent', note: 'Very hot' })).status, 200);
  assert.ok(!(await n2.get('/queue')).body.some((x: any) => x.id === v.id));
  assert.equal((await n2.post(`/visits/${v.id}/start`)).status, 403);
  assert.equal((await d.get('/queue')).body.find((x: any) => x.id === v.id).triage, 'Very hot');
  await d.post(`/visits/${v.id}/start`);
  assert.equal((await d.post(`/visits/${v.id}/finish`, { ...note, diagnosis: '' })).body.field, 'diagnosis');
  assert.equal((await d.post(`/visits/${v.id}/finish`, note)).status, 200);
  const seen = (await p.get(`/visits/${v.id}/summary`)).body.notes[0].body;
  assert.deepEqual(seen, { diagnosis: 'Malaria', advice: 'Drink water', referTo: '' });
  assert.ok(!('triage' in (await p.get(`/visits/${v.id}`)).body));
  assert.equal((await n.get(`/visits/${v.id}/summary`)).body.notes[0].body.plan, 'Test and treat', 'the nurse who triaged can follow up');
  assert.equal((await d.post(`/visits/${v.id}/finish`, note)).status, 409);
});

test('allergy warnings catch related medicines', () => {
  assert.equal(allergyMatches(['Amoxicillin'], ['Penicillin - rash']).length, 1);
  assert.equal(allergyMatches(['Septrin'], ['sulfa drugs']).length, 1);
  assert.equal(allergyMatches(['Paracetamol'], ['Penicillin']).length, 0);
});

test('prescriptions: allergy check, who may prescribe, and used only once', async () => {
  const p = await patient(), d = await staff('doctor'), n = await staff('nurse');
  await p.post('/patients/me/history', { kind: 'allergy', text: 'Penicillin' });
  const nv = await started(p, n);
  assert.equal((await n.post(`/visits/${nv}/prescriptions`, rx('Paracetamol'))).status, 403);
  await n.post(`/visits/${nv}/handover`, { urgency: 'soon', note: 'x' });
  await d.post(`/visits/${nv}/start`);
  assert.equal((await d.post(`/visits/${nv}/prescriptions`, rx('Amoxicillin'))).body.error, 'allergy_warning');
  assert.equal((await d.post(`/visits/${nv}/prescriptions`, { ...rx('Amoxicillin'), overrideReason: 'Tolerated before' })).status, 200);
  const r = (await d.post(`/visits/${nv}/prescriptions`, rx('Paracetamol'))).body;
  const shop = new Client();
  assert.equal((await shop.post('/pharmacy/lookup', { code: 'WRONGCODE1' })).status, 404);
  const seen = (await shop.post('/pharmacy/lookup', { code: `${r.code.slice(0, 5)}-${r.code.slice(5).toLowerCase()}` })).body;
  assert.equal(seen.items[0].drug, 'Paracetamol');
  assert.ok(!('id' in seen));
  const both = await Promise.all([shop.post('/pharmacy/dispense', { code: r.code, pharmacy: 'Shop A' }), shop.post('/pharmacy/dispense', { code: r.code, pharmacy: 'Shop B' })]);
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
  assert.equal((await d.post(`/prescriptions/${r.id}/cancel`)).status, 409);
});

test('reminders go out once, by text, without health details', async () => {
  const p = await patient(), d = await staff('doctor', { hours: true });
  const startsAt = await slotOf(p, d);
  const v = (await p.post('/visits', { providerId: d.id, startsAt, mode: 'audio', reason: 'PRIVATE' })).body;
  run('UPDATE appointments SET created_at = ? WHERE id = ?', startsAt - 3 * 86_400_000, v.id);
  const count = () => all('SELECT * FROM notifications WHERE user_id = ? AND dedupe IS NOT NULL', p.id).length;
  runReminders(startsAt - 20 * 3_600_000); runReminders(startsAt - 19 * 3_600_000);
  assert.equal(count(), 1);
  runReminders(startsAt - 1_800_000); runReminders(startsAt - 1_700_000);
  assert.equal(count(), 2);
  const { open } = await import('../server/crypto.ts');
  for (const m of all('SELECT body_enc FROM sms_outbox WHERE phone = ?', p.phone)) assert.ok(!open<string>(m.body_enc, 'sms')!.includes('PRIVATE'));
});

test('follow-ups remind the patient, then the clinician, and close on booking', async () => {
  const p = await patient(), d = await staff('doctor', { hours: true }), v = await started(p, d);
  const day = (n: number) => today(Date.now() + n * 86_400_000), noon = (n: number) => Date.parse(day(n)) + 12 * 3_600_000;
  assert.equal((await d.post(`/visits/${v}/follow-up`, { dueDate: day(0), reason: 'x' })).status, 400);
  await d.post(`/visits/${v}/follow-up`, { dueDate: day(5), reason: 'Check wound' });
  const got = (who: Client) => all(`SELECT dedupe FROM notifications WHERE user_id = ? AND dedupe LIKE 'follow:%'`, who.id).length;
  runReminders(noon(1)); assert.equal(got(p), 0);
  runReminders(noon(3)); assert.equal(got(p), 1);
  runReminders(noon(5)); assert.equal(got(p), 2);
  runReminders(noon(8)); assert.equal(got(d), 1);
  await p.post('/visits', { providerId: d.id, startsAt: await slotOf(p, d), mode: 'audio', reason: 'follow up' });
  assert.equal((await d.get('/follow-ups')).body.length, 0);
});

test('vitals out of range or half entered are refused', async () => {
  const p = await patient();
  assert.equal((await p.post('/patients/me/vitals', { systolic: 1200, diastolic: 80 })).status, 400);
  assert.equal((await p.post('/patients/me/vitals', { systolic: 120 })).status, 400);
  assert.equal((await p.post('/patients/me/vitals', {})).status, 400);
  assert.equal((await p.post('/patients/me/vitals', { systolic: 120, diastolic: 80 })).status, 200);
});

test('reports add up and exports are safe to open in a spreadsheet', async () => {
  const a = await staff('admin'), d = await staff('doctor'), p = await patient();
  const name = '=cmd()'; run('UPDATE users SET name = ? WHERE id = ?', name, d.id);
  await d.post(`/visits/${await started(p, d)}/finish`, note);
  const rep = buildReport(today(), today());
  for (const k of ['mode', 'diagnosis', 'county', 'sex', 'age', 'provider', 'daily'] as const) assert.equal(rep[k].reduce((s, x) => s + x.count, 0), rep.totals.completed, k);
  const csv = await a.get(`/admin/reports.csv?from=${today()}&to=${today()}`);
  assert.ok(csv.raw.body.includes(`'=cmd()`));
  assert.ok(!csv.raw.body.includes('Test Patient'));
});

test.after(() => app.close());
