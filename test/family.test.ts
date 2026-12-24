import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, Client, note, patient, person, PW, staff } from './helpers.ts';
const { all, one, run } = await import('../server/db.ts');

const kid = (over: object = {}) => person({ name: 'Joy Dolo', dob: '2021-03-04', relation: 'mother', ...over });
async function family() {
  const mum = await patient();
  const r = await mum.post('/family/children', kid());
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { mum, child: r.body as { id: string; code: string } };
}

test('a parent can do everything for a child, as themselves', async () => {
  const { mum, child } = await family(), d = await staff('doctor');
  assert.equal((await mum.post(`/patients/${child.id}/history`, { kind: 'allergy', text: 'Penicillin' })).status, 200);
  assert.equal((await mum.post(`/patients/${child.id}/vitals`, { temp: 39 })).status, 200);
  const v = (await mum.post('/visits', { patientId: child.id, mode: 'audio', reason: 'Fever' })).body;
  assert.equal(v.patient.name, 'Joy Dolo');
  assert.equal((await mum.post('/visits', { mode: 'chat', reason: 'Mine' })).status, 200, 'the parent can be in line too');
  await d.post(`/visits/${v.id}/start`);
  await mum.post(`/visits/${v.id}/messages`, { text: 'She is hot' });
  assert.equal((await d.get(`/visits/${v.id}/messages`)).body[0].name, 'Test Patient');
  assert.equal((await d.get(`/visits/${v.id}`)).body.carers[0].phone, mum.phone, 'the clinician can phone the parent');
  await d.post(`/visits/${v.id}/finish`, note);
  const seen = (await mum.get(`/visits/${v.id}/summary`)).body.notes[0].body;
  assert.ok(!('plan' in seen), 'parents see advice, not working notes');
  assert.ok(!('reason' in (await mum.get(`/patients/${child.id}/record`)).body.visits[0]));
  assert.equal(one(`SELECT actor_id FROM audit_log WHERE action = 'visit.create' AND patient_id = ?`, child.id).actor_id, mum.id);
  const mine = (await mum.get('/visits')).body, hers = (await mum.get(`/visits?for=${child.id}`)).body;
  assert.ok(mine.every((x: any) => x.patient.id === mum.id) && hers.every((x: any) => x.patient.id === child.id), 'lists are never mixed');
});

test('parents are told about their child\'s care, by name', async () => {
  const { mum, child } = await family(), d = await staff('doctor');
  const v = (await mum.post('/visits', { patientId: child.id, mode: 'audio', reason: 'Fever' })).body;
  await d.post(`/visits/${v.id}/start`);
  const n = (await mum.get('/notifications')).body[0];
  assert.match(n.title, /^Joy Dolo: /);
  assert.equal(n.link, `/visit/${v.id}?for=${child.id}`);
  const { open } = await import('../server/crypto.ts');
  assert.ok(all('SELECT body_enc FROM sms_outbox WHERE phone = ?', mum.phone).some((m) => open<string>(m.body_enc, 'sms')!.includes('For Joy Dolo')));
});

test('strangers and siblings stay out', async () => {
  const { mum, child } = await family(), other = await patient(), d = await staff('doctor');
  const v = (await mum.post('/visits', { patientId: child.id, mode: 'chat', reason: 'x' })).body;
  for (const u of [`/patients/${child.id}/record`, `/visits?for=${child.id}`, `/follow-ups?for=${child.id}`, `/me/access-log?for=${child.id}`, `/visits/${v.id}`, `/visits/${v.id}/messages`]) assert.equal((await other.get(u)).status, 404, u);
  assert.equal((await other.post('/visits', { patientId: child.id, mode: 'chat', reason: 'x' })).status, 404);
  assert.equal((await other.post(`/visits/${v.id}/cancel`)).status, 404);
  assert.equal((await other.post(`/family/${child.id}/share`)).status, 404);
  assert.equal((await d.get('/family')).status, 403);
  assert.equal((await new Client().post('/auth/login', { login: child.code, password: '!' })).status, 401, 'a child account made by a parent has no password');
  assert.equal((await mum.get(`/patients/${other.id}/record`)).status, 404);
});

test('access ends on the 18th birthday', async () => {
  const { mum, child } = await family();
  const day = (d: number) => { const x = new Date(Date.now() + d * 86_400_000); return `${x.getUTCFullYear() - 18}${x.toISOString().slice(4, 10)}`; };
  run('UPDATE patients SET dob = ? WHERE user_id = ?', day(2), child.id);
  assert.equal((await mum.get(`/patients/${child.id}/record`)).status, 200);
  run('UPDATE patients SET dob = ? WHERE user_id = ?', day(-1), child.id);
  assert.equal((await mum.get(`/patients/${child.id}/record`)).status, 404);
  const row = (await mum.get('/family')).body[0];
  assert.equal(row.grown, true);
  assert.ok(!('visit' in row));
});

test('a second carer joins with a family code that works once', async () => {
  const { mum, child } = await family(), dad = await patient({ name: 'Dad Dolo' }), thief = await patient();
  const { code, patientCode } = (await mum.post(`/family/${child.id}/share`)).body;
  assert.equal((await thief.post('/family/link', { code: patientCode, secret: 'WRONG123', relation: 'other' })).status, 400);
  assert.equal((await dad.post('/family/link', { code: patientCode, secret: code.toLowerCase(), relation: 'father' })).status, 200);
  assert.equal((await thief.post('/family/link', { code: patientCode, secret: code, relation: 'other' })).status, 400, 'used code refused');
  assert.equal((await dad.get(`/patients/${child.id}/record`)).status, 200);
  assert.ok((await mum.get('/notifications')).body.some((n: any) => n.body.includes('Dad Dolo can now manage')));
  assert.equal((await dad.req('DELETE', `/family/${child.id}`)).status, 200);
  assert.equal((await dad.get(`/patients/${child.id}/record`)).status, 404);
  assert.equal((await mum.req('DELETE', `/family/${child.id}`)).body.error, 'only_carer');
});

test('family codes stop after five wrong tries', async () => {
  const { mum, child } = await family(), dad = await patient();
  const { code, patientCode } = (await mum.post(`/family/${child.id}/share`)).body;
  for (let i = 0; i < 5; i++) await dad.post('/family/link', { code: patientCode, secret: 'WRONG123', relation: 'father' });
  assert.equal((await dad.post('/family/link', { code: patientCode, secret: code, relation: 'father' })).status, 400);
});

test('only children can be added, and only by someone older', async () => {
  const mum = await patient({ dob: '2009-01-01', guardian: 'Gran' }), adult = await patient();
  assert.equal((await mum.post('/family/children', kid({ dob: '1980-01-01' }))).status, 400);
  assert.equal((await mum.post('/family/children', kid({ dob: '2008-12-31' }))).status, 400);
  assert.equal((await mum.post('/family/children', kid({ dob: '2026-01-01' }))).status, 200, 'a young mother can look after her baby');
  const code = (await adult.get('/patients/me/record')).body.patient.code;
  assert.equal((await mum.post('/family/link', { code, secret: PW, relation: 'other' })).status, 400, 'an adult cannot be taken over, even with the password');
});

test('staff can link when registering, and the clinic can undo a link', async () => {
  const mum = await patient(), n = await staff('nurse'), a = await staff('admin');
  const code = (await mum.get('/patients/me/record')).body.patient.code;
  assert.equal((await n.post('/patients', person({ dob: '2022-01-01', guardian: 'Mum', guardianCode: 'NOPE22' }))).body.field, 'guardianCode');
  const c = (await n.post('/patients', person({ dob: '2022-01-01', guardian: 'Mum', guardianCode: code, relation: 'mother' }))).body;
  assert.equal((await mum.get(`/patients/${c.id}/record`)).status, 200);
  assert.equal((await n.get(`/admin/patients/${c.id}/family`)).status, 403);
  assert.equal((await a.get(`/admin/patients/${c.id}/family`)).body[0].id, mum.id);
  assert.equal((await a.req('DELETE', `/admin/patients/${c.id}/family/${mum.id}`)).status, 200);
  assert.equal((await mum.get(`/patients/${c.id}/record`)).status, 404);
  assert.equal((await a.post(`/admin/patients/${c.id}/family`, { guardianCode: code, relation: 'mother' })).status, 200);
  assert.equal((await mum.get(`/patients/${c.id}/record`)).status, 200);
});
test.after(() => app.close());
