import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, type Client, note, patient, person, PW, staff } from './helpers.ts';
const { all, one } = await import('../server/db.ts');
const { open } = await import('../server/crypto.ts');
const { runReminders } = await import('../server/reminders.ts');
const { circle } = await import('../server/family.ts');

const who = (over: object = {}) => { const { consent: _c, ...p } = person({ name: 'Old Pa Flomo', dob: '1950-01-01', sex: 'male', community: 'Yeala', phone: '', ...over }) as any; return p; };
const ask = (w: Client, over: object = {}, key?: string) => w.post('/outreach/visits', { person: who(), consent: true, mode: 'audio', reason: 'Fever', ...over }, key ? { 'idempotency-key': key } : undefined);
const years = (y: number) => `${new Date().getUTCFullYear() - y}-01-01`;
const rx = { items: [{ drug: 'Coartem', strength: '20/120', form: 'Tablet', dose: '4', frequency: 'Twice', days: 3, quantity: '24' }] };

test('one request registers, measures and gets in line; the visit works through the worker', async () => {
  const w = await staff('worker'), d = await staff('doctor');
  const r = await ask(w, { vitals: { temp: 39.2 }, allergy: 'Penicillin', danger: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const v = r.body, pid = v.patient.id;
  const q = (await d.get('/queue')).body.find((x: any) => x.id === v.id);
  assert.equal(q.urgency, 'urgent');
  assert.equal(q.helper.phone, w.phone);
  await d.post(`/visits/${v.id}/start`);
  const rec = (await d.get(`/patients/${pid}/record`)).body;
  assert.equal(rec.vitals[0].temp, 39.2);
  assert.equal(rec.history[0].text, 'Penicillin');
  assert.deepEqual(circle(one('SELECT * FROM appointments WHERE id = ?', v.id)!), [pid, w.id], 'calls ring on the worker\'s phone');
  assert.equal((await w.post(`/visits/${v.id}/messages`, { text: 'He is sweating' })).status, 200);
  assert.equal((await w.post(`/patients/${pid}/vitals`, { temp: 38.5 })).status, 200, 'the doctor can ask for another reading');
  const p = (await d.post(`/visits/${v.id}/prescriptions`, rx)).body;
  await d.post(`/visits/${v.id}/finish`, note);
  const s = (await w.get(`/visits/${v.id}/summary`)).body;
  assert.equal(s.notes[0].body.advice, note.advice);
  assert.ok(!('plan' in s.notes[0].body) && !('findings' in s.notes[0].body), 'no working notes');
  assert.equal((await w.get(`/prescriptions/${p.id}`)).body.code, p.code, 'can collect the medicine');
  assert.ok(all('SELECT body_enc FROM sms_outbox WHERE phone = ?', w.phone).some((m) => open<string>(m.body_enc, 'sms')!.includes('For Old Pa Flomo')));
});

test('a worker sees only visits they helped with, never the rest of the record', async () => {
  const p = await patient({ dob: '1980-02-02' }), w = await staff('worker'), other = await staff('worker'), d = await staff('doctor');
  const secret = (await p.post('/visits', { mode: 'chat', reason: 'SECRETREASON' })).body.id;
  await d.post(`/visits/${secret}/start`);
  await d.post(`/patients/${p.id}/history`, { kind: 'condition', text: 'SECRETCONDITION' });
  const srx = (await d.post(`/visits/${secret}/prescriptions`, { items: [{ ...rx.items[0], drug: 'SECRETDRUG' }] })).body;
  await d.post(`/visits/${secret}/follow-up`, { dueDate: new Date(Date.now() + 86_400_000 * 2).toISOString().slice(0, 10), reason: 'SECRETFOLLOW' });
  const code = (await p.get('/patients/me/record')).body.patient.code;
  assert.equal((await w.post('/outreach/people', { code, dob: '1980-02-03', consent: true })).status, 400, 'wrong birth date');
  assert.equal((await w.post('/outreach/people', { code, dob: '1980-02-02', consent: true })).status, 200);
  assert.ok((await p.get('/notifications')).body.some((n: any) => n.title === 'A health worker can help you'));
  const list = JSON.stringify((await w.get('/outreach/people')).body);
  assert.ok(list.includes('Test Patient') && !list.includes('SECRET') && !list.includes(secret));
  for (const u of [`/visits/${secret}`, `/visits/${secret}/messages`, `/visits/${secret}/summary`, `/prescriptions/${srx.id}`]) assert.equal((await w.get(u)).status, 404, u);
  for (const u of [`/patients/${p.id}/record`, '/patients?q=test', '/queue', '/follow-ups', '/admin/staff', '/family']) assert.equal((await w.get(u)).status, 403, u);
  assert.equal((await w.post(`/visits/${secret}/start`)).status, 403);

  const v = (await ask(w, { person: undefined, patientId: p.id })).body;
  assert.equal((await other.get(`/visits/${v.id}`)).status, 404, 'other workers see nothing');
  assert.equal((await ask(other, { person: undefined, patientId: p.id })).status, 404);
  assert.equal((await other.post(`/patients/${p.id}/vitals`, { temp: 37 })).status, 404);
  assert.deepEqual((await p.get('/patients/me/record')).body.workers.map((x: any) => x.id), [w.id]);
  assert.equal((await (await patient()).req('DELETE', `/patients/${p.id}/workers/${w.id}`)).status, 404, 'a stranger cannot end it');
  assert.equal((await p.req('DELETE', `/patients/${p.id}/workers/${w.id}`)).status, 200);
  assert.equal((await w.get(`/visits/${v.id}`)).status, 404, 'access ends at once, even to visits they helped with');
  assert.deepEqual(circle(one('SELECT * FROM appointments WHERE id = ?', v.id)!), [p.id]);
  assert.equal((await w.get('/outreach/people')).body.length, 0);
});

test('requests sent late are never lost or doubled', async () => {
  const w = await staff('worker'), d = await staff('doctor'), wrote = Date.now() - 3 * 3_600_000;
  const a = (await ask(w, { vitals: { temp: 39 }, writtenAt: wrote }, 'k1')).body;
  assert.match(a.reason, /Written without network/);
  assert.equal((await ask(w, { vitals: { temp: 39 }, writtenAt: wrote }, 'k1')).body.id, a.id, 'resend');
  const b = (await ask(w, { reason: 'Now he is vomiting', danger: true, vitals: { temp: 40 } }, 'k2')).body;
  assert.equal(b.id, a.id, 'the same person written down twice joins the same visit');
  assert.ok(b.reason.includes('Fever') && b.reason.includes('Now he is vomiting'));
  assert.equal(b.urgency, 'urgent');
  assert.equal((await w.get('/outreach/people')).body.length, 1);
  await d.post(`/visits/${a.id}/start`);
  const vit = (await d.get(`/patients/${a.patient.id}/record`)).body.vitals;
  assert.equal(vit.length, 2);
  assert.ok(vit.some((v: any) => v.at === wrote), 'keeps the time it was measured');
  // Two places in line for different people with the same name.
  assert.notEqual((await ask(w, { person: who({ dob: '1961-05-05' }) })).body.patient.id, a.patient.id);
});

test('nothing is half saved when a request is refused', async () => {
  const w = await staff('worker'), n = () => one('SELECT count(*) AS n FROM users').n, before = n();
  assert.equal((await ask(w, { vitals: { systolic: 120 } })).status, 400);
  assert.equal((await ask(w, { private: true })).status, 403);
  assert.equal((await ask(w, { consent: false })).status, 400);
  assert.equal((await ask(w, { person: who({ dob: years(3) }) })).body.field, 'guardian');
  assert.equal(n(), before);
});

test('a phone shared by the family does not block care or take over an account', async () => {
  const w = await staff('worker'), p = await patient();
  const r = (await ask(w, { person: who({ phone: p.phone }) })).body;
  assert.equal(r.phoneTaken, true);
  assert.equal((await w.get('/outreach/people')).body[0].phone, p.phone, 'kept as a contact number');
  assert.equal(one('SELECT id FROM users WHERE phone = ?', p.phone).id, p.id);
});

test('a teenager helped in private: the parent sees nothing, the worker is warned', async () => {
  const teen = await patient({ name: 'Tina', dob: years(15), guardian: 'Mum' }), mum = await patient(), w = await staff('worker'), d = await staff('doctor');
  const code = (await teen.get('/patients/me/record')).body.patient.code;
  await mum.post('/family/link', { code, secret: PW, relation: 'mother' });
  const sees = async () => JSON.stringify(await Promise.all(['/family', '/notifications', `/visits?for=${teen.id}`, `/me/access-log?for=${teen.id}`, `/patients/${teen.id}/record`].map(async (u) => (await mum.get(u)).body)));
  await sees(); const before = await sees();
  await w.post('/outreach/people', { code, dob: years(15), consent: true });
  const v = (await ask(w, { person: undefined, patientId: teen.id, private: true, allergy: 'Sulfa', vitals: { weight: 51 } })).body;
  await d.post(`/visits/${v.id}/start`); await d.post(`/visits/${v.id}/finish`, note);
  assert.equal(await sees(), before);
  assert.equal((await w.get(`/visits/${v.id}`)).body.private, true);
  assert.equal((await w.post(`/visits/${v.id}/private`, { private: false })).status, 403, 'only the teenager can share it');
  assert.ok((await teen.get('/patients/me/record')).body.workers.length);
});

test('follow-ups come back to the worker, and booking needs no smartphone', async () => {
  const w = await staff('worker'), d = await staff('doctor', { hours: true });
  const v = (await ask(w)).body, pid = v.patient.id, due = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  await d.post(`/visits/${v.id}/start`);
  await d.post(`/visits/${v.id}/follow-up`, { dueDate: due, reason: 'Check fever' });
  await d.post(`/visits/${v.id}/finish`, note);
  assert.equal((await w.get('/outreach/people')).body[0].followUp.dueDate, due);
  runReminders(Date.parse(due) + 12 * 3_600_000);
  const n = (await w.get('/notifications')).body.find((x: any) => /follow-up is due/.test(x.title));
  assert.equal(n.link, `/person/${pid}`);
  const slot = (await w.get(`/providers/${d.id}/slots`)).body.flatMap((x: any) => x.slots)[0];
  const b = (await w.post('/visits', { patientId: pid, providerId: d.id, startsAt: slot, mode: 'audio', reason: 'Follow-up' })).body;
  assert.equal((await w.get(`/visits/${b.id}`)).status, 200);
  assert.equal((await w.get('/outreach/people')).body[0].followUp, null);
  assert.equal((await w.post(`/visits/${b.id}/cancel`)).status, 200);
  assert.ok(!(await w.get('/providers')).body.some((x: any) => x.id === w.id), 'patients cannot book a health worker');
});

test('a worker who is turned off loses everything', async () => {
  const w = await staff('worker'), a = await staff('admin');
  const v = (await ask(w)).body;
  await a.post(`/admin/users/${w.id}/active`, { active: false });
  assert.equal((await w.get('/outreach/people')).status, 401);
  assert.deepEqual(circle(one('SELECT * FROM appointments WHERE id = ?', v.id)!), [v.patient.id]);
  assert.equal((await a.post('/admin/staff', { role: 'worker', name: 'New Worker', phone: '0779990001' })).status, 200);
});
test.after(() => app.close());
