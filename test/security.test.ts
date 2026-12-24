import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, Client, note, patient, person, PW, staff, started } from './helpers.ts';
const { all, one, run } = await import('../server/db.ts');
const { totpAt } = await import('../server/crypto.ts');
const { normalizePhone } = await import('../shared/constants.ts');

test('phone numbers are read the way people write them', () => {
  for (const p of ['0770123456', '0770 123 456', '770123456', '+231770123456', '231-770-123-456', '00231770123456']) assert.equal(normalizePhone(p), '+231770123456');
  for (const p of ['12345', '', '+14155550100', 'abc']) assert.equal(normalizePhone(p), null);
});

test('nothing private is served without signing in', async () => {
  const c = new Client();
  for (const u of ['/auth/me', '/visits', '/queue', '/patients', '/patients/me/record', '/admin/staff', '/admin/reports', '/notifications', '/ice']) assert.equal((await c.get(u)).status, 401, u);
});

test('each role is kept out of the others\' tools', async () => {
  const p = await patient(), d = await staff('doctor'), a = await staff('admin');
  for (const u of ['/queue', '/patients', '/admin/staff', '/admin/audit']) assert.equal((await p.get(u)).status, 403, u);
  assert.equal((await d.post('/patients/me/history', { kind: 'allergy', text: 'x' })).status, 404);
  for (const u of ['/admin/staff', '/admin/audit', '/admin/reports']) assert.equal((await d.get(u)).status, 403, u);
  for (const u of ['/queue', '/visits', `/patients/${p.id}/record`]) assert.equal((await a.get(u)).status, 403, `admin ${u}`);
});

test('one patient cannot reach another patient\'s record, visit, chat or files', async () => {
  const p = await patient(), other = await patient(), d = await staff('doctor');
  const v = await started(p, d);
  const f = await p.req('POST', `/visits/${v}/files`, Buffer.from([1, 2, 3]), { 'content-type': 'image/jpeg' });
  assert.equal(f.status, 200);
  for (const u of [`/patients/${p.id}/record`, `/visits/${v}`, `/visits/${v}/messages`, `/visits/${v}/summary`, `/files/${f.body.file}`]) assert.equal((await other.get(u)).status, 404, u);
  assert.equal((await other.post(`/visits/${v}/messages`, { text: 'hi' })).status, 404);
  const got = await d.get(`/files/${f.body.file}`);
  assert.deepEqual([...got.raw.rawPayload], [1, 2, 3]);
});

test('a clinician with no visit must give a reason, and the patient can see it', async () => {
  const p = await patient(), d = await staff('doctor');
  assert.equal((await d.get(`/patients/${p.id}/record`)).body.error, 'reason_required');
  assert.equal((await d.post(`/patients/${p.id}/history`, { kind: 'allergy', text: 'x' })).status, 403);
  await d.post(`/patients/${p.id}/access`, { reason: 'Patient phoned the clinic' });
  assert.equal((await d.get(`/patients/${p.id}/record`)).status, 200);
  const log = (await p.get('/me/access-log')).body;
  assert.ok(log.some((l: any) => l.reason === 'Patient phoned the clinic'));
  assert.ok(log.some((l: any) => l.reason === undefined && l.role === 'doctor'));
});

test('clinical text is unreadable in the database file', async () => {
  const p = await patient(), d = await staff('doctor');
  const v = await started(p, d, 'SECRETREASON');
  await p.post(`/visits/${v}/messages`, { text: 'SECRETMESSAGE' });
  await p.post('/patients/me/history', { kind: 'condition', text: 'SECRETCONDITION' });
  await d.post(`/visits/${v}/finish`, { ...note, plan: 'SECRETPLAN' });
  for (const t of all(`SELECT name FROM sqlite_master WHERE type = 'table'`)) {
    for (const row of all(`SELECT * FROM "${t.name}"`)) for (const val of Object.values(row)) assert.ok(!Buffer.from(String(Buffer.isBuffer(val) ? val.toString('latin1') : val)).includes('SECRET'), t.name);
  }
});

test('the audit log and signed notes cannot be changed', async () => {
  const p = await patient(), d = await staff('doctor');
  const v = await started(p, d);
  await d.post(`/visits/${v}/finish`, note);
  assert.throws(() => run('DELETE FROM audit_log'), /append-only/);
  assert.throws(() => run('UPDATE audit_log SET action = ?', 'x'), /append-only/);
  assert.throws(() => run('UPDATE notes SET disposition = ? WHERE appointment_id = ?', 'refer', v), /signed/);
});

test('repeated wrong passwords lock the account, even for the right password', async () => {
  const p = await patient(), c = new Client();
  for (let i = 0; i < 8; i++) assert.equal((await c.post('/auth/login', { login: p.phone, password: 'wrong-guess' })).status, 401);
  assert.equal((await c.post('/auth/login', { login: p.phone, password: PW })).body.error, 'locked');
});

test('weak passwords and children without a guardian are refused', async () => {
  const c = new Client();
  for (const password of ['12345678', 'short', '11111111', '80777777']) assert.equal((await c.post('/auth/register', person({ phone: '0880777777', password }))).body.error, 'weak_password', password);
  const kid = await c.post('/auth/register', person({ phone: '0880777778', password: PW, dob: '2020-01-01' }));
  assert.equal(kid.body.field, 'guardian');
});

test('made-up cookies do not dodge the request limit', async () => {
  const c = new Client(); let last = 0;
  for (let i = 0; i < 405 && last !== 429; i++) last = (await c.req('GET', '/health', undefined, { cookie: `kc_session=fake${i}` })).status;
  assert.equal(last, 429);
});

test('requests from other websites are refused', async () => {
  const p = await patient();
  assert.equal((await p.post('/visits', { mode: 'chat', reason: 'x' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await p.post('/visits', { mode: 'chat', reason: 'x' }, { origin: 'http://localhost', host: 'localhost' })).status, 200);
});

test('authenticator codes are needed once turned on, and work only once', async () => {
  const d = await staff('doctor');
  const { secret } = (await d.post('/auth/2fa/setup')).body;
  const step = Math.floor(Date.now() / 30_000);
  assert.equal((await d.post('/auth/2fa/enable', { code: totpAt(secret, step) })).status, 200);
  const c = new Client();
  assert.equal((await c.post('/auth/login', { login: d.phone, password: PW })).body.error, 'code_needed');
  assert.equal((await c.post('/auth/login', { login: d.phone, password: PW, code: totpAt(secret, step) })).body.error, 'code_wrong', 'used code refused');
  assert.equal((await c.post('/auth/login', { login: d.phone, password: PW, code: totpAt(secret, step + 1) })).status, 200);
});

test('a staff-registered patient must choose a password before seeing anything', async () => {
  const n = await staff('nurse');
  const r = (await n.post('/patients', person({ phone: '' }))).body;
  const c = new Client();
  assert.equal((await c.post('/auth/login', { login: r.code.toLowerCase(), password: r.password })).body.mustChange, true);
  assert.equal((await c.get('/visits')).body.error, 'must_change_password');
  assert.equal((await c.post('/auth/password', { current: r.password, next: 'my new secret words' })).status, 200);
  assert.equal((await c.get('/visits')).status, 200);
});

test('turning an account off signs it out and returns waiting patients to the line', async () => {
  const a = await staff('admin'), d = await staff('doctor'), p = await patient();
  const v = await started(p, d);
  assert.equal((await a.post(`/admin/users/${d.id}/active`, { active: false })).status, 200);
  assert.equal((await d.get('/visits')).status, 401);
  assert.equal(one('SELECT status FROM appointments WHERE id = ?', v).status, 'waiting');
});

test('password reset by SMS: codes expire after five wrong tries', async () => {
  const p = await patient(), c = new Client();
  assert.deepEqual((await c.post('/auth/reset/request', { phone: '0889999999' })).body, { ok: true });
  await c.post('/auth/reset/request', { phone: p.phone });
  const { open } = await import('../server/crypto.ts');
  const code = open<string>(all('SELECT body_enc FROM sms_outbox WHERE phone = ? ORDER BY created_at DESC', p.phone)[0].body_enc, 'sms')!.match(/\d{6}/)![0];
  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await c.post('/auth/reset/confirm', { phone: p.phone, code: wrong, password: 'brand new words' })).status, 400);
  assert.equal((await c.post('/auth/reset/confirm', { phone: p.phone, code, password: 'brand new words' })).status, 400);
});

test.after(() => app.close());
