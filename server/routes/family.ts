import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { RELATIONS } from '../../shared/constants.ts';
import { humanCode, NO_LOGIN, sha256, verifyPassword } from '../crypto.ts';
import { all, insert, one, run, tx } from '../db.ts';
import { guardiansOf, isGuardian } from '../family.ts';
import { ageOn, audit, conflict, HttpError, notFound, parse, text } from '../http.ts';
import { notify } from '../notify.ts';
import { sendTo } from '../realtime.ts';
import { checkDob, createPatient, noteWrongLogin, patientFields } from './auth.ts';

type P = { Params: { id: string } };
const MAX_CHILDREN = 15;
export const relation = z.enum(Object.keys(RELATIONS) as [keyof typeof RELATIONS]);
const cleanCode = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

export function checkPair(guardianId: string, child: { user_id?: string; dob: string }) {
  if (ageOn(child.dob) >= 18) throw new HttpError(400, 'invalid', 'Family accounts are for children under 18. Adults need their own account.', { field: 'dob' });
  const g = one('SELECT p.dob, u.role, u.active FROM users u JOIN patients p ON p.user_id = u.id WHERE u.id = ?', guardianId);
  if (!g?.active) throw notFound('That parent');
  // No minimum age: many young mothers are under 18 themselves. But nobody can look after someone older.
  if (child.user_id === guardianId || g.dob >= child.dob) throw new HttpError(400, 'invalid', 'A child must be younger than the person who looks after them.', { field: 'dob' });
  if (one('SELECT count(*) AS n FROM family_links WHERE guardian_id = ? AND ended_at IS NULL', guardianId).n >= MAX_CHILDREN) throw conflict('too_many', 'This account has too many children. Please contact the clinic.');
}
export function link(guardianId: string, childId: string, rel: string, by: string) {
  if (one('SELECT 1 FROM family_links WHERE guardian_id = ? AND child_id = ? AND ended_at IS NULL', guardianId, childId)) throw conflict('already_linked', 'This child is already in that family account.');
  const others = guardiansOf(childId), who = one('SELECT name FROM users WHERE id = ?', guardianId).name, child = one('SELECT name FROM users WHERE id = ?', childId).name;
  insert('family_links', { guardian_id: guardianId, child_id: childId, relation: rel, created_at: Date.now(), created_by: by });
  // The people already caring for this child must know that someone else can now see the record.
  for (const g of others) notify(g.id, { title: 'New carer added', body: `${who} can now manage ${child}'s care. If this is wrong, contact the clinic now.`, link: '/profile', sms: true });
  // Privacy means little if the parent knows the password they just linked with.
  notify(childId, { title: 'New carer added', body: `${who} can now help manage your care. If they know your password, change it in your profile.`, link: '/profile' });
}
export function unlink(guardianId: string, childId: string) {
  if (!run('UPDATE family_links SET ended_at = ? WHERE guardian_id = ? AND child_id = ? AND ended_at IS NULL', Date.now(), guardianId, childId).changes) throw notFound('That child');
  run('DELETE FROM family_codes WHERE child_id = ?', childId);
  sendTo(guardianId, { t: 'family' });
}

export default async function (api: FastifyInstance) {
  const patient = { config: { roles: ['patient'] as any } };
  const admin = { config: { roles: ['admin'] as any } };

  api.get('/family', patient, async (req) =>
    all(`SELECT f.child_id, f.relation, u.name, u.password_hash, p.code, p.dob, p.sex FROM family_links f JOIN users u ON u.id = f.child_id JOIN patients p ON p.user_id = f.child_id
      WHERE f.guardian_id = ? AND f.ended_at IS NULL ORDER BY p.dob`, req.user.id).map((c) => {
      const age = ageOn(c.dob);
      // From 18 the record is theirs alone. The parent sees only the name and how to help them sign in.
      if (!isGuardian(req.user.id, c.child_id)) return { id: c.child_id, name: c.name, code: c.code, age, grown: true };
      const v = one(`SELECT id, status, starts_at FROM appointments WHERE patient_id = ? AND private = 0 AND (status IN ('waiting','in_progress') OR (status = 'booked' AND starts_at > ?))
        ORDER BY CASE status WHEN 'in_progress' THEN 0 WHEN 'waiting' THEN 1 ELSE 2 END, starts_at LIMIT 1`, c.child_id, Date.now() - 3 * 3_600_000);
      return {
        id: c.child_id, name: c.name, code: c.code, age, sex: c.sex, relation: c.relation, grown: false,
        carers: guardiansOf(c.child_id).filter((g) => g.id !== req.user.id).map((g) => g.name), visit: v ? { id: v.id, status: v.status, startsAt: v.starts_at } : null,
      };
    }));

  api.post('/family/children', patient, async (req) => {
    const b = parse(patientFields.extend({ relation, consent: z.literal(true, 'Please agree before you continue') }), req.body);
    b.guardian = req.user.name;
    checkDob(b.dob, b.guardian);
    checkPair(req.user.id, { dob: b.dob });
    return tx(() => {
      const c = createPatient(b, { phone: null, hash: NO_LOGIN, mustChange: false, by: null });
      link(req.user.id, c.id, b.relation, req.user.id);
      audit(req, 'family.add_child', { patient: c.id });
      return c;
    });
  });

  /** A child who already has a record: prove it with their password, or a family code from someone already caring for them. */
  api.post('/family/link', { config: { ...patient.config, rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const b = parse(z.object({ code: text(20), secret: text(200), relation }), req.body);
    const wrong = new HttpError(400, 'wrong_code', 'The patient code or the family code is not right. Family codes work for 24 hours.');
    const c = one('SELECT u.*, p.user_id, p.dob FROM patients p JOIN users u ON u.id = p.user_id WHERE p.code = ? AND u.active = 1', cleanCode(b.code));
    const open = c && run('UPDATE family_codes SET attempts = attempts + 1 WHERE child_id = ? AND expires_at > ? AND attempts < 5', c.id, Date.now()).changes;
    const byCode = !!open && one('SELECT code_hash FROM family_codes WHERE child_id = ?', c.id).code_hash === sha256(cleanCode(b.secret));
    if (!byCode) {
      const ok = await verifyPassword(b.secret, c?.password_hash);
      if (c && c.locked_until > Date.now()) throw new HttpError(429, 'locked', 'Too many wrong tries. Wait 15 minutes, then try again.');
      if (!c || !ok) { if (c) noteWrongLogin(req, c); throw wrong; }
    }
    checkPair(req.user.id, c);
    tx(() => {
      link(req.user.id, c.id, b.relation, req.user.id);
      run('DELETE FROM family_codes WHERE child_id = ?', c.id); // works once
      audit(req, 'family.link', { patient: c.id });
    });
    return { id: c.id, name: c.name };
  });

  const own = (req: any) => { if (!isGuardian(req.user.id, req.params.id)) throw notFound('That child'); };
  api.post<P>('/family/:id/share', patient, async (req) => {
    own(req);
    const code = humanCode(8);
    run('INSERT INTO family_codes (child_id, code_hash, expires_at, attempts) VALUES (?,?,?,0) ON CONFLICT (child_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0',
      req.params.id, sha256(code), Date.now() + 86_400_000);
    audit(req, 'family.share', { patient: req.params.id });
    return { code, patientCode: one('SELECT code FROM patients WHERE user_id = ?', req.params.id).code };
  });
  api.delete<P>('/family/:id', patient, async (req) => {
    const id = req.params.id;
    // Leaving a child with nobody who can open their record or answer a call is not something to do by accident.
    if (isGuardian(req.user.id, id) && guardiansOf(id).length === 1 && one('SELECT password_hash FROM users WHERE id = ?', id).password_hash === NO_LOGIN) {
      throw conflict('only_carer', 'You are the only person looking after this child here. Add another carer first, or contact the clinic.');
    }
    unlink(req.user.id, id);
    audit(req, 'family.unlink', { patient: id });
    return { ok: true };
  });

  // --- The clinic settles mistakes and disputes. Names only: this shows no health information.
  api.get<P>('/admin/patients/:id/family', admin, async (req) => all(`SELECT u.id, u.name, u.phone, f.relation FROM family_links f JOIN users u ON u.id = f.guardian_id WHERE f.child_id = ? AND f.ended_at IS NULL`, req.params.id));
  api.post<P>('/admin/patients/:id/family', admin, async (req) => {
    const b = parse(z.object({ guardianCode: text(20), relation }), req.body);
    const c = one('SELECT user_id, dob FROM patients WHERE user_id = ?', req.params.id), g = one('SELECT user_id FROM patients WHERE code = ?', cleanCode(b.guardianCode));
    if (!c || !g) throw notFound('That patient code');
    checkPair(g.user_id, c);
    link(g.user_id, c.user_id, b.relation, req.user.id);
    notify(g.user_id, { title: 'Child added', body: 'The clinic added a child to your account.', link: '/profile' });
    audit(req, 'family.link', { patient: c.user_id, entity: g.user_id });
    return { ok: true };
  });
  api.delete<{ Params: { id: string; guardian: string } }>('/admin/patients/:id/family/:guardian', admin, async (req) => {
    unlink(req.params.guardian, req.params.id);
    audit(req, 'family.unlink', { patient: req.params.id, entity: req.params.guardian });
    return { ok: true };
  });
}
export const guardianByCode = (code: string) => one('SELECT user_id FROM patients WHERE code = ?', cleanCode(code))?.user_id as string | undefined;
