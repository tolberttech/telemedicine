import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHmac, randomInt } from 'node:crypto';
import { z } from 'zod';
import { COUNTIES, normalizePhone, TRAVEL_TIMES } from '../../shared/constants.ts';
import { config } from '../config.ts';
import { checkTotp, hashPassword, humanCode, newId, newTotpSecret, open, seal, verifyPassword } from '../crypto.ts';
import { getSettings, insert, one, run, tx } from '../db.ts';
import { ageOn, audit, conflict, HttpError, isoDate, optText, parse, text, today, type User } from '../http.ts';
import { queueSms } from '../notify.ts';
import { COOKIE, endSession, endSessions, startSession } from '../sessions.ts';

const anyRole = ['patient', 'worker', 'doctor', 'nurse', 'admin'] as const;
const perIp = (max: number) => ({ rateLimit: { max, timeWindow: '1 minute', keyGenerator: (r: any) => r.ip } });

export const phoneField = z.string().transform((v, ctx) => {
  const p = normalizePhone(v);
  if (!p) ctx.addIssue({ code: 'custom', message: 'Enter a Liberian phone number, like 0770 000 000' });
  return p ?? '';
});

const COMMON = new Set(['password', '12345678', '123456789', '1234567890', '87654321', 'qwertyui', 'liberia1', 'monrovia', 'liberia123', 'password1', 'iloveyou', '11111111', '00000000']);
export function checkPassword(pw: string, role: string, phone?: string | null) {
  const min = role === 'patient' ? 8 : 12;
  if (pw.length < min) throw new HttpError(400, 'weak_password', `Use at least ${min} letters or numbers.`);
  const digits = pw.replace(/\D/g, '');
  if (COMMON.has(pw.toLowerCase()) || /^(.)\1+$/.test(pw) || (phone && digits.length >= 7 && digits === pw && phone.endsWith(digits.slice(-7)))) {
    throw new HttpError(400, 'weak_password', 'That password is too easy to guess. Try three small words together.');
  }
}

export const patientFields = z.object({
  name: text(100, 2), dob: isoDate, sex: z.enum(['female', 'male']), county: z.enum(COUNTIES),
  community: optText(120), travelTime: z.enum(Object.keys(TRAVEL_TIMES) as [keyof typeof TRAVEL_TIMES]),
  emergencyName: optText(100), emergencyPhone: optText(30), guardian: optText(100), bloodGroup: optText(5),
});

export function checkDob(dob: string, guardian: string) {
  if (dob > today() || dob < '1900-01-01') throw new HttpError(400, 'invalid', 'Check the date of birth.', { field: 'dob' });
  if (ageOn(dob) < 18 && !guardian) throw new HttpError(400, 'invalid', 'Add the name of a parent or guardian for a child under 18.', { field: 'guardian' });
}

export function createPatient(p: z.infer<typeof patientFields>, o: { phone: string | null; hash: string; mustChange: boolean; by: string | null }) {
  const id = newId(), now = Date.now();
  let code = humanCode(6);
  while (one('SELECT 1 FROM patients WHERE code = ?', code)) code = humanCode(6);
  tx(() => {
    if (o.phone && one('SELECT 1 FROM users WHERE phone = ?', o.phone)) throw conflict('phone_taken', 'That phone number already has an account. Try signing in.');
    insert('users', { id, role: 'patient', name: p.name, phone: o.phone, password_hash: o.hash, must_change: o.mustChange ? 1 : 0, created_at: now });
    insert('patients', {
      user_id: id, code, dob: p.dob, sex: p.sex, county: p.county, community: p.community, travel_time: p.travelTime, consent_at: now, registered_by: o.by,
      private_enc: seal({ emergencyName: p.emergencyName, emergencyPhone: p.emergencyPhone, guardian: p.guardian, bloodGroup: p.bloodGroup }, 'patient'),
    });
  });
  return { id, code };
}

/** Eight wrong passwords lock the account for 15 minutes, wherever they were typed. */
export function noteWrongLogin(req: FastifyRequest, u: { id: string; failed: number; locked_until: number }) {
  const failed = u.failed + 1;
  run('UPDATE users SET failed = ?, locked_until = ? WHERE id = ?', failed >= 8 ? 0 : failed, failed >= 8 ? Date.now() + 15 * 60_000 : u.locked_until, u.id);
  audit(req, 'login.fail', { entity: u.id, ...(req.user ? {} : { actor: u.id }) });
}

function whoami(u: Pick<User, 'id' | 'role' | 'name' | 'phone' | 'must_change' | 'totp_on'>) {
  const base = { id: u.id, role: u.role, name: u.name, phone: u.phone, mustChange: !!u.must_change, twoFactor: !!u.totp_on, mustSet2fa: config.requireStaff2fa && u.role !== 'patient' && !u.totp_on };
  if (u.role === 'patient') { const p = one('SELECT code, dob FROM patients WHERE user_id = ?', u.id)!; return { ...base, code: p.code, age: ageOn(p.dob) }; }
  if (u.role === 'admin') return base;
  const p = one('SELECT title, can_prescribe FROM providers WHERE user_id = ?', u.id);
  return { ...base, title: p?.title, canPrescribe: !!p?.can_prescribe };
}

const otpHash = (phone: string, code: string) => createHmac('sha256', config.key).update(`${phone}:${code}`).digest('hex');

export default async function (api: FastifyInstance) {
  api.get('/config', { config: { public: true } }, async () => ({ ...getSettings(), smsReset: !!config.smsUrl }));

  api.post('/auth/register', { config: { public: true, ...perIp(20) } }, async (req, reply) => {
    const b = parse(patientFields.extend({ phone: phoneField, password: z.string().max(200), consent: z.literal(true, 'Please agree before you continue'), shared: z.boolean().default(false) }), req.body);
    checkDob(b.dob, b.guardian);
    checkPassword(b.password, 'patient', b.phone);
    const { id } = createPatient(b, { phone: b.phone, hash: await hashPassword(b.password), mustChange: false, by: null });
    startSession(reply, { id, role: 'patient' }, b.shared);
    audit(req, 'account.register', { actor: id, patient: id });
    return whoami(one('SELECT * FROM users WHERE id = ?', id)!);
  });

  api.post('/auth/login', { config: { public: true, ...perIp(60) } }, async (req, reply) => {
    const b = parse(z.object({ login: text(40), password: z.string().min(1, 'Enter your password').max(200), code: optText(10), shared: z.boolean().default(false) }), req.body);
    const phone = normalizePhone(b.login);
    const u = phone ? one('SELECT * FROM users WHERE phone = ?', phone)
      : one('SELECT u.* FROM users u JOIN patients p ON p.user_id = u.id WHERE p.code = ?', b.login.toUpperCase().replace(/[^A-Z0-9]/g, ''));
    const wrong = () => new HttpError(401, 'wrong_login', 'The number or password is not right.');
    const fail = () => { if (u) noteWrongLogin(req, u); };
    const ok = await verifyPassword(b.password, u?.password_hash);
    if (u && u.locked_until > Date.now()) throw new HttpError(429, 'locked', 'Too many wrong tries. Wait 15 minutes, then try again.');
    if (!u || !ok || !u.active) { fail(); throw wrong(); }
    let step = u.totp_step;
    if (u.totp_on) {
      if (!b.code) throw new HttpError(401, 'code_needed', 'Enter the 6-digit code from your authenticator app.');
      const s = checkTotp(open<string>(u.totp_enc, 'totp')!, b.code.replace(/\s/g, ''), u.totp_step);
      if (!s) { fail(); throw new HttpError(401, 'code_wrong', 'That code is not right. Wait for a new one and try again.'); }
      step = s;
    }
    run('UPDATE users SET failed = 0, locked_until = 0, totp_step = ? WHERE id = ?', step, u.id);
    startSession(reply, u, b.shared);
    audit(req, 'login', { actor: u.id });
    return whoami(u);
  });

  api.get('/auth/me', { config: { roles: [...anyRole], beforeSetup: true } }, async (req) => whoami(req.user));

  api.post('/auth/logout', { config: { roles: [...anyRole], beforeSetup: true } }, async (req, reply) => {
    endSession(req.user);
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  api.post('/auth/password', { config: { roles: [...anyRole], beforeSetup: true, ...perIp(10) } }, async (req) => {
    const b = parse(z.object({ current: z.string().max(200), next: z.string().max(200) }), req.body);
    const u = one('SELECT * FROM users WHERE id = ?', req.user.id);
    if (!(await verifyPassword(b.current, u.password_hash))) throw new HttpError(400, 'wrong_password', 'Your current password is not right.');
    if (b.current === b.next) throw new HttpError(400, 'weak_password', 'Choose a password you have not used here.');
    checkPassword(b.next, u.role, u.phone);
    run('UPDATE users SET password_hash = ?, must_change = 0 WHERE id = ?', await hashPassword(b.next), u.id);
    endSessions(u.id, req.user.session);
    audit(req, 'password.change');
    return { ok: true };
  });

  // --- Forgotten password by SMS (patients only; staff go through an admin)
  api.post('/auth/reset/request', { config: { public: true, ...perIp(5) } }, async (req) => {
    const { phone } = parse(z.object({ phone: phoneField }), req.body);
    if (!config.smsUrl) throw new HttpError(503, 'no_sms', 'Text messages are not set up. Please contact the clinic.');
    const u = one(`SELECT id FROM users WHERE phone = ? AND role = 'patient' AND active = 1`, phone);
    const last = one('SELECT sent_at FROM otps WHERE phone = ?', phone);
    if (u && !(last && last.sent_at > Date.now() - 2 * 60_000)) {
      const code = String(randomInt(1_000_000)).padStart(6, '0');
      run(`INSERT INTO otps (phone, code_hash, expires_at, attempts, sent_at) VALUES (?,?,?,0,?)
        ON CONFLICT (phone) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0, sent_at = excluded.sent_at`,
        phone, otpHash(phone, code), Date.now() + 10 * 60_000, Date.now());
      queueSms(phone, `${getSettings().clinicName}: your code is ${code}. It works for 10 minutes. Never share it, even with clinic staff.`);
      audit(req, 'password.reset_request', { actor: u.id });
    }
    return { ok: true }; // the same answer whether or not the number has an account
  });
  api.post('/auth/reset/confirm', { config: { public: true, ...perIp(10) } }, async (req) => {
    const b = parse(z.object({ phone: phoneField, code: text(10), password: z.string().max(200) }), req.body);
    checkPassword(b.password, 'patient', b.phone);
    const bad = new HttpError(400, 'code_wrong', 'That code is wrong or too old. Ask for a new one.');
    const attempts = run('UPDATE otps SET attempts = attempts + 1 WHERE phone = ? AND expires_at > ? AND attempts < 5', b.phone, Date.now()).changes;
    if (!attempts || one('SELECT code_hash FROM otps WHERE phone = ?', b.phone).code_hash !== otpHash(b.phone, b.code)) throw bad;
    const u = one(`SELECT id FROM users WHERE phone = ? AND role = 'patient' AND active = 1`, b.phone);
    if (!u) throw bad;
    run('DELETE FROM otps WHERE phone = ?', b.phone);
    run('UPDATE users SET password_hash = ?, must_change = 0, failed = 0, locked_until = 0 WHERE id = ?', await hashPassword(b.password), u.id);
    endSessions(u.id);
    audit(req, 'password.reset', { actor: u.id });
    return { ok: true };
  });

  // --- Authenticator app
  const staff = ['worker', 'doctor', 'nurse', 'admin'] as const;
  api.post('/auth/2fa/setup', { config: { roles: [...staff], beforeSetup: true } }, async (req) => {
    if (req.user.totp_on) throw conflict('already_on', 'Your authenticator app is already set up.');
    const secret = newTotpSecret();
    run('UPDATE users SET totp_enc = ? WHERE id = ?', seal(secret, 'totp'), req.user.id);
    const issuer = encodeURIComponent(getSettings().clinicName);
    return { secret, uri: `otpauth://totp/${issuer}:${encodeURIComponent(req.user.name)}?secret=${secret}&issuer=${issuer}` };
  });
  api.post('/auth/2fa/enable', { config: { roles: [...staff], beforeSetup: true, ...perIp(10) } }, async (req) => {
    const { code } = parse(z.object({ code: text(10) }), req.body);
    const u = one('SELECT totp_enc, totp_on FROM users WHERE id = ?', req.user.id);
    const step = u.totp_enc && !u.totp_on ? checkTotp(open<string>(u.totp_enc, 'totp')!, code.replace(/\s/g, '')) : null;
    if (!step) throw new HttpError(400, 'code_wrong', 'That code is not right. Check that the time on your phone is correct.');
    run('UPDATE users SET totp_on = 1, totp_step = ? WHERE id = ?', step, req.user.id);
    endSessions(req.user.id, req.user.session);
    audit(req, '2fa.enable');
    return { ok: true };
  });
}
