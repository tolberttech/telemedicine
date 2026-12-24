import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, Client, note, patient, PW, staff } from './helpers.ts';
const { all } = await import('../server/db.ts');
const { open } = await import('../server/crypto.ts');
const { runReminders } = await import('../server/reminders.ts');
const { circle } = await import('../server/family.ts');

const bornYearsAgo = (y: number) => `${new Date().getUTCFullYear() - y}-01-01`;
/** A teenager with their own phone, linked to a parent. */
async function family(age = 15) {
  const teen = await patient({ name: 'Tina Dolo', dob: bornYearsAgo(age), guardian: 'Mum' }), mum = await patient({ name: 'Mum Dolo' });
  const code = (await teen.get('/patients/me/record')).body.patient.code;
  assert.equal((await mum.post('/family/link', { code, secret: PW, relation: 'mother' })).status, 200);
  return { teen, mum };
}
const rx = { items: [{ drug: 'SECRETDRUG', strength: '1', form: 'Tablet', dose: '1', frequency: 'Once', days: 5, quantity: '5' }] };
/** Everything a parent's app can ask for, as one string. */
async function parentSees(mum: Client, teen: Client) {
  const urls = ['/family', '/notifications', `/visits?for=${teen.id}`, `/follow-ups?for=${teen.id}`, `/me/access-log?for=${teen.id}`, `/patients/${teen.id}/record`];
  const out = [];
  for (const u of urls) { const r = await mum.get(u); assert.equal(r.status, 200, u); out.push(JSON.stringify(r.body)); }
  return out.join('\n') + all('SELECT body_enc FROM sms_outbox WHERE phone = ?', mum.phone).map((m) => open(m.body_enc, 'sms')).join('\n');
}

test('a private visit leaves no trace for the parent, and is complete for the teenager', async () => {
  const { teen, mum } = await family(), d = await staff('doctor', { hours: true });
  await parentSees(mum, teen); // the parent's own look at the record is logged too
  const before = await parentSees(mum, teen);
  const v = (await teen.post('/visits', { mode: 'chat', reason: 'SECRETREASON', private: true })).body;
  assert.equal(v.private, true);
  await d.post(`/visits/${v.id}/start`);
  await d.get(`/patients/${teen.id}/record`);
  await d.post(`/visits/${v.id}/messages`, { text: 'SECRETMESSAGE' });
  const file = (await d.req('POST', `/visits/${v.id}/files`, Buffer.from([1]), { 'content-type': 'image/jpeg' })).body.file;
  await d.post(`/patients/${teen.id}/history`, { kind: 'condition', text: 'SECRETCONDITION' });
  await d.post(`/patients/${teen.id}/vitals`, { weight: 61.7 });
  const p = (await d.post(`/visits/${v.id}/prescriptions`, rx)).body;
  const due = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  await d.post(`/visits/${v.id}/follow-up`, { dueDate: due, reason: 'SECRETFOLLOWUP' });
  await d.post(`/visits/${v.id}/finish`, { ...note, advice: 'SECRETADVICE' });
  await new Client().post('/pharmacy/dispense', { code: p.code, pharmacy: 'Shop A' });
  runReminders(Date.parse(due) + 12 * 3_600_000);

  const after = await parentSees(mum, teen);
  if (after !== before) { let i = 0; while (after[i] === before[i]) i++; assert.fail(`the parent sees something new: BEFORE ${before.slice(i - 80, i + 120)} AFTER ${after.slice(i - 80, i + 200)}`.replaceAll("\n", " | ")); }
  for (const u of [`/visits/${v.id}`, `/visits/${v.id}/messages`, `/visits/${v.id}/summary`, `/files/${file}`, `/prescriptions/${p.id}`]) assert.equal((await mum.get(u)).status, 404, u);
  for (const [u, b] of [['messages', { text: 'hi' }], ['cancel', {}], ['private', { private: false }]] as const) assert.equal((await mum.post(`/visits/${v.id}/${u}`, b)).status, 404, u);

  const own = JSON.stringify([(await teen.get('/patients/me/record')).body, (await teen.get(`/visits/${v.id}/summary`)).body, (await teen.get('/notifications')).body]);
  for (const s of ['SECRETCONDITION', 'SECRETDRUG', 'SECRETFOLLOWUP', 'SECRETADVICE', '61.7', 'Your follow-up is due']) assert.ok(own.includes(s), s);
  for (const m of all('SELECT body_enc FROM sms_outbox WHERE phone = ? AND created_at >= (SELECT created_at FROM appointments WHERE id = ?)', teen.phone, v.id)) assert.match(open<string>(m.body_enc, 'sms')!, /You have a new message in the app/);
});

test('a teenager is told who can see their record, and to change a password a parent knows', async () => {
  const { teen } = await family();
  assert.ok((await teen.get('/notifications')).body.some((n: any) => /Mum Dolo can now help.*change it/.test(n.body)));
});

test('being in line privately does not show when the parent asks for care', async () => {
  const { teen, mum } = await family();
  await teen.post('/visits', { mode: 'chat', reason: 'x', private: true });
  const r = await mum.post('/visits', { patientId: teen.id, mode: 'chat', reason: 'Cough' });
  assert.equal(r.status, 200);
  assert.equal((await teen.post('/visits', { mode: 'chat', reason: 'again', private: true })).body.error, 'already_waiting');
});

test('a clinician can make an ordinary visit private, which covers what was already written', async () => {
  const { teen, mum } = await family(), d = await staff('doctor');
  const v = (await mum.post('/visits', { patientId: teen.id, mode: 'audio', reason: 'Stomach pain' })).body;
  await d.post(`/visits/${v.id}/start`);
  await d.post(`/patients/${teen.id}/history`, { kind: 'condition', text: 'SECRETCONDITION' });
  assert.ok((await mum.get('/notifications')).body.some((n: any) => n.link.includes(v.id)));
  assert.equal((await d.get(`/visits/${v.id}`)).body.carers.length, 1);
  assert.equal((await d.post(`/visits/${v.id}/private`, { private: true })).status, 200);
  assert.deepEqual((await d.get(`/visits/${v.id}`)).body.carers, []);
  const seen = await parentSees(mum, teen);
  assert.ok(!seen.includes(v.id) && !seen.includes('SECRETCONDITION'));
  // A slip can be undone by the same clinician during the visit; after that only the patient can share it.
  assert.equal((await d.post(`/visits/${v.id}/private`, { private: false })).status, 200);
  assert.ok((await parentSees(mum, teen)).includes('SECRETCONDITION'));
  await d.post(`/visits/${v.id}/private`, { private: true });
  await d.post(`/visits/${v.id}/finish`, note);
  assert.equal((await d.post(`/visits/${v.id}/private`, { private: false })).status, 403);
  assert.equal((await teen.post(`/visits/${v.id}/private`, { private: false })).status, 200);
  assert.ok((await parentSees(mum, teen)).includes(v.id));
});

test('a clinician cannot undo the teenager\'s own choice, and a parent cannot make visits private', async () => {
  const { teen, mum } = await family(), d = await staff('doctor');
  const v = (await teen.post('/visits', { mode: 'chat', reason: 'x', private: true })).body;
  await d.post(`/visits/${v.id}/start`);
  assert.equal((await d.post(`/visits/${v.id}/private`, { private: false })).status, 403);
  assert.equal((await mum.post('/visits', { patientId: teen.id, mode: 'chat', reason: 'x', private: true })).status, 403);
  const o = (await mum.post('/visits', { patientId: teen.id, mode: 'chat', reason: 'x' })).body;
  assert.equal((await mum.post(`/visits/${o.id}/private`, { private: true })).status, 403);
});

test('measurements sent late from a phone without network still count as private', async () => {
  const { teen, mum } = await family(), d = await staff('doctor');
  const v = (await teen.post('/visits', { mode: 'chat', reason: 'x', private: true })).body;
  await d.post(`/visits/${v.id}/start`); await d.post(`/visits/${v.id}/finish`, note);
  await d.post(`/patients/${teen.id}/vitals`, { weight: 61.7 });
  assert.ok(!(await parentSees(mum, teen)).includes('61.7'));
});

test('a private history entry and a reason for opening the record stay with the teenager', async () => {
  const { teen, mum } = await family(), d = await staff('doctor');
  const h = (await teen.post('/patients/me/history', { kind: 'medication', text: 'SECRETPILL', private: true })).body;
  await d.post(`/patients/${teen.id}/access`, { reason: 'SECRETCALL about results' });
  await d.get(`/patients/${teen.id}/record`);
  const seen = await parentSees(mum, teen);
  assert.ok(!seen.includes('SECRET') && !seen.includes('opened your health record') && !seen.includes('"role":"doctor"'));
  assert.equal((await mum.req('DELETE', `/history/${h.id}`)).status, 404);
  assert.ok(JSON.stringify((await teen.get('/me/access-log')).body).includes('SECRETCALL'));
});

test('the age limit is the clinic\'s choice, and old promises are kept when it changes', async () => {
  const { teen, mum } = await family(15), kid = await family(9), adult = await patient(), a = await staff('admin');
  const ask = (c: Client) => c.post('/visits', { mode: 'chat', reason: 'x', private: true });
  assert.equal((await ask(kid.teen)).status, 403);
  assert.equal((await ask(adult)).status, 403);
  const v = (await ask(teen)).body;
  const set = (teenPrivacyFrom: number) => a.req('PUT', '/admin/settings', { clinicName: 'Test', emergency: [], teenPrivacyFrom });
  assert.equal((await set(5)).status, 400);
  assert.equal((await set(0)).status, 200);
  assert.equal((await mum.get(`/visits/${v.id}`)).status, 404, 'still private');
  assert.equal((await ask((await family(15)).teen)).status, 403);
  await set(13);
});

test('calls and live updates for a private visit reach only the patient', async () => {
  const { teen, mum } = await family();
  assert.deepEqual(circle({ patient_id: teen.id, private: 0, helper_id: null }), [teen.id, mum.id]);
  assert.deepEqual(circle({ patient_id: teen.id, private: 1, helper_id: null }), [teen.id]);
});
test.after(() => app.close());
