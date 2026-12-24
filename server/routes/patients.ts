import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { HISTORY_KINDS, VITAL_LIMITS } from '../../shared/constants.ts';
import { hiddenFrom, personFor, requireRecord } from '../access.ts';
import { hashPassword, newId, open, seal } from '../crypto.ts';
import { all, insert, one, run } from '../db.ts';
import { guardiansOf, mayKeepPrivate, workersOf } from '../family.ts';
import { ageOn, audit, auditView, forbidden, HttpError, notFound, parse, text, type User } from '../http.ts';
import { notifyPatient } from '../notify.ts';
import { checkDob, createPatient, patientFields, phoneField } from './auth.ts';
import { rxView } from './care.ts';
import { checkPair, guardianByCode, link, relation } from './family.ts';

type P = { Params: { id: string } };
const kinds = z.enum(Object.keys(HISTORY_KINDS) as [keyof typeof HISTORY_KINDS]);
const OPEN_ENTRY = 'h.private = 0 AND coalesce(a.private, 0) = 0';
/** The visit a clinician's entry belongs to. Entries can arrive late from a phone without network, so look back two days, private visits first. */
const visitFor = (u: User, patientId: string): string | null => (u.role === 'patient' ? null : one(`SELECT id FROM appointments WHERE patient_id = ? AND (provider_id = ? OR triaged_by = ? OR helper_id = ?)
  AND (status IN ('waiting','in_progress') OR ended_at > ?) ORDER BY private DESC, created_at DESC LIMIT 1`, patientId, u.id, u.id, u.id, Date.now() - 2 * 86_400_000)?.id ?? null);
const num = ([min, max, label]: readonly [number, number, string]) => z.number(`${label}: enter a number`).min(min, `${label} looks too low`).max(max, `${label} looks too high`).optional();
const V = VITAL_LIMITS;
export const vitalsSchema = z.object({
  temp: num(V.temp), systolic: num(V.systolic), diastolic: num(V.diastolic), pulse: num(V.pulse), breathing: num(V.breathing),
  oxygen: num(V.oxygen), weight: num(V.weight), glucose: num(V.glucose), takenAt: z.number().optional(),
});
/** Checks and saves one set of measurements. */
export function addVitals(req: FastifyRequest, patientId: string, input: z.infer<typeof vitalsSchema>, visitId: string | null) {
  const { takenAt, ...values } = input;
  if (!Object.values(values).some((v) => v !== undefined)) throw new HttpError(400, 'invalid', 'Enter at least one measurement.');
  if ((values.systolic === undefined) !== (values.diastolic === undefined)) throw new HttpError(400, 'invalid', 'Blood pressure needs both numbers.');
  const id = newId();
  insert('vitals', { id, patient_id: patientId, values_enc: seal(values, 'vitals'), taken_by: req.user.id, taken_at: writtenAt(takenAt), visit_id: visitId });
  audit(req, 'vitals.add', { patient: patientId, entity: id });
  return id;
}
/** When something was written on the phone, which may be long before it could be sent. */
export const writtenAt = (at: number | undefined, now = Date.now()) => (at && at <= now && at > now - 30 * 86_400_000 ? at : now);

const words = ['palm', 'river', 'market', 'canoe', 'rice', 'pepper', 'mango', 'drum', 'coast', 'forest', 'lantern', 'basket', 'cotton', 'ginger', 'harbor', 'valley', 'garden', 'bridge', 'window', 'yellow', 'silver', 'morning', 'island', 'cassava', 'planet', 'copper', 'thunder', 'meadow', 'pocket', 'ribbon', 'saddle', 'timber'];
export const tempPassword = () => `${[0, 1, 2].map(() => words[randomInt(words.length)]).join('-')}-${randomInt(100, 1000)}`;

/** `parent`: leave out what the child keeps private. Applied in SQL so limits still count only visible rows. */
function historyView(patientId: string, parent: boolean) {
  return all(`SELECT h.*, max(h.private, coalesce(a.private, 0)) AS hidden, u.name AS by_name, u.role AS by_role FROM history h JOIN users u ON u.id = h.added_by LEFT JOIN appointments a ON a.id = h.visit_id
    WHERE h.patient_id = ? AND h.removed_at IS NULL AND ${parent ? OPEN_ENTRY : '1'} ORDER BY h.created_at DESC`, patientId)
    .map((h) => ({ id: h.id, kind: h.kind, text: open<string>(h.text_enc, 'history'), by: h.by_name, byRole: h.by_role, private: !!h.hidden, at: h.created_at }));
}

export default async function (api: FastifyInstance) {
  const clinician = { config: { roles: ['doctor', 'nurse'] as any } };
  const staff = { config: { roles: ['doctor', 'nurse', 'admin'] as any } };
  const helping = { config: { roles: ['patient', 'worker', 'doctor', 'nurse'] as any } };
  const care = { config: { roles: ['patient', 'doctor', 'nurse'] as any } };

  api.get<{ Querystring: { q?: string } }>('/patients', staff, async (req) => {
    const q = (req.query.q ?? '').trim().slice(0, 60);
    const cols = `SELECT u.id, u.name, u.phone, u.active, p.code, p.dob, p.sex, p.county, p.community FROM patients p JOIN users u ON u.id = p.user_id`;
    const view = (r: any) => ({ id: r.id, name: r.name, code: r.code, age: ageOn(r.dob), sex: r.sex, county: r.county, community: r.community, active: !!r.active, ...(req.user.role === 'admin' ? { phone: r.phone } : {}) });
    if (q.length < 2) {
      if (req.user.role === 'admin') return all(`${cols} ORDER BY u.created_at DESC LIMIT 30`).map(view);
      // Without a search, clinicians see only people they already look after.
      return all(`${cols} WHERE p.registered_by = :u OR u.id IN (SELECT patient_id FROM appointments WHERE status != 'cancelled' AND (provider_id = :u OR triaged_by = :u)) ORDER BY u.name LIMIT 50`, { u: req.user.id }).map(view);
    }
    audit(req, 'patient.search');
    const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
    const digits = q.replace(/\D/g, '').replace(/^0/, '');
    return all(`${cols} WHERE u.name LIKE :like ESCAPE '\\' OR p.code = :code OR (:digits != '' AND u.phone LIKE :phone) ORDER BY u.name LIMIT 30`,
      { like, code: q.toUpperCase(), digits: digits.length >= 6 ? digits : '', phone: `%${digits}%` }).map(view);
  });

  /** For people without a phone, or who need help signing up. */
  api.post('/patients', staff, async (req) => {
    const b = parse(patientFields.extend({ phone: z.string().trim().default(''), guardianCode: z.string().trim().max(20).default(''), relation: relation.default('other'), consent: z.literal(true, 'The patient must agree before you register them') }), req.body);
    checkDob(b.dob, b.guardian);
    const phone = b.phone ? parse(phoneField, b.phone) : null;
    const guardian = b.guardianCode ? guardianByCode(b.guardianCode) : undefined;
    if (b.guardianCode && !guardian) throw new HttpError(400, 'invalid', "No patient has that parent's code.", { field: 'guardianCode' });
    if (guardian) checkPair(guardian, { dob: b.dob });
    const password = tempPassword();
    const { id, code } = createPatient(b, { phone, hash: await hashPassword(password), mustChange: true, by: req.user.id });
    if (guardian) link(guardian, id, b.relation, req.user.id);
    audit(req, 'patient.register', { patient: id });
    return { id, code, password };
  });

  api.get<P>('/patients/:id/record', care, async (req) => {
    const id = req.params.id === 'me' ? req.user.id : req.params.id;
    requireRecord(req, id);
    auditView(req, id);
    const p = one('SELECT u.name, u.phone, p.* FROM patients p JOIN users u ON u.id = p.user_id WHERE p.user_id = ?', id);
    if (!p) throw notFound('That record');
    const own = req.user.role === 'patient', parent = own && req.user.id !== id, open_ = parent ? 'AND a.private = 0' : '';
    const visits = all(`SELECT a.*, u.name AS provider, n.body_enc, n.disposition, n.signed_at FROM appointments a LEFT JOIN users u ON u.id = a.provider_id
      LEFT JOIN notes n ON n.appointment_id = a.id AND n.signed_at IS NOT NULL WHERE a.patient_id = ? AND a.status = 'completed' ${open_} ORDER BY a.ended_at DESC LIMIT 50`, id)
      .map((a) => {
        const n = open(a.body_enc, 'note');
        return { id: a.id, private: !!a.private, at: a.ended_at, provider: a.provider, mode: a.mode, disposition: a.disposition, diagnosis: n?.diagnosis, advice: n?.advice, ...(own ? {} : { reason: open(a.reason_enc, 'reason') }) };
      });
    return {
      patient: { id, name: p.name, phone: p.phone, code: p.code, dob: p.dob, age: ageOn(p.dob), sex: p.sex, county: p.county, community: p.community, travelTime: p.travel_time, ...open(p.private_enc, 'patient') },
      carers: guardiansOf(id),
      // A parent hears of a teenager's health worker only from visits that are not private.
      workers: workersOf(id).filter((w) => !parent || !mayKeepPrivate(id) || !!one('SELECT 1 FROM appointments WHERE patient_id = ? AND helper_id = ? AND private = 0', id, w.id)),
      history: historyView(id, parent),
      vitals: all(`SELECT v.*, u.name AS by_name FROM vitals v JOIN users u ON u.id = v.taken_by LEFT JOIN appointments a ON a.id = v.visit_id WHERE v.patient_id = ? AND ${parent ? 'coalesce(a.private, 0) = 0' : '1'} ORDER BY v.taken_at DESC LIMIT 20`, id)
        .map((v) => ({ id: v.id, at: v.taken_at, by: v.by_name, ...open(v.values_enc, 'vitals') })),
      visits,
      prescriptions: all(`SELECT r.*, a.private FROM prescriptions r JOIN appointments a ON a.id = r.appointment_id WHERE r.patient_id = ? ${open_} ORDER BY r.created_at DESC LIMIT 50`, id).map((r) => ({ ...rxView(r), private: !!r.private })),
      followUps: all(`SELECT f.*, u.name AS provider FROM follow_ups f JOIN users u ON u.id = f.provider_id JOIN appointments a ON a.id = f.appointment_id WHERE f.patient_id = ? ${open_} ORDER BY f.due_date DESC LIMIT 20`, id)
        .map((f) => ({ id: f.id, dueDate: f.due_date, reason: open(f.reason_enc, 'follow'), status: f.status, provider: f.provider })),
    };
  });

  api.patch<P>('/patients/:id/profile', care, async (req) => {
    const id = req.params.id === 'me' ? req.user.id : req.params.id;
    requireRecord(req, id);
    const b = parse(patientFields.pick({ county: true, community: true, travelTime: true, emergencyName: true, emergencyPhone: true, guardian: true, bloodGroup: true }), req.body);
    run('UPDATE patients SET county = ?, community = ?, travel_time = ?, private_enc = ? WHERE user_id = ?', b.county, b.community, b.travelTime,
      seal({ emergencyName: b.emergencyName, emergencyPhone: b.emergencyPhone, guardian: b.guardian, bloodGroup: b.bloodGroup }, 'patient'), id);
    audit(req, 'patient.update', { patient: id });
    return { ok: true };
  });

  api.post<P>('/patients/:id/history', helping, async (req) => {
    const id = req.params.id === 'me' ? req.user.id : req.params.id;
    requireRecord(req, id);
    const b = parse(z.object({ kind: kinds, text: text(300), private: z.boolean().default(false) }), req.body);
    if (b.private && ((req.user.role === 'patient' && req.user.id !== id) || !mayKeepPrivate(id))) throw forbidden('This cannot be made private.');
    const hid = newId();
    insert('history', { id: hid, patient_id: id, kind: b.kind, text_enc: seal(b.text, 'history'), added_by: req.user.id, created_at: Date.now(), visit_id: visitFor(req.user, id), private: b.private ? 1 : 0 });
    audit(req, 'history.add', { patient: id, entity: hid });
    return { id: hid };
  });
  /** Hidden, never erased: a removed allergy may matter later. Patients and carers can only remove what the family added. */
  api.delete<P>('/history/:id', care, async (req) => {
    const h = one('SELECT h.*, max(h.private, coalesce(a.private, 0)) AS hidden FROM history h LEFT JOIN appointments a ON a.id = h.visit_id WHERE h.id = ? AND h.removed_at IS NULL', req.params.id);
    if (!h?.id || hiddenFrom(req.user, { patient_id: h.patient_id, private: h.hidden, helper_id: null })) throw notFound('That entry');
    requireRecord(req, h.patient_id);
    if (req.user.role === 'patient' && one('SELECT role FROM users WHERE id = ?', h.added_by).role !== 'patient') throw new HttpError(403, 'forbidden', 'Your clinician added this. Ask them to change it.');
    run('UPDATE history SET removed_at = ?, removed_by = ? WHERE id = ?', Date.now(), req.user.id, h.id);
    audit(req, 'history.remove', { patient: h.patient_id, entity: h.id });
    return { ok: true };
  });

  api.post<P>('/patients/:id/vitals', helping, async (req) => {
    const id = req.params.id === 'me' ? req.user.id : req.params.id;
    requireRecord(req, id);
    return { id: addVitals(req, id, parse(vitalsSchema, req.body), visitFor(req.user, id)) };
  });

  // --- Access without an existing visit: allowed, but explained, time-limited and visible to the patient
  api.post<P>('/patients/:id/access', clinician, async (req) => {
    const { reason } = parse(z.object({ reason: text(300, 5) }), req.body);
    if (!one('SELECT 1 FROM patients WHERE user_id = ?', req.params.id)) throw notFound('That patient');
    const now = Date.now();
    insert('access_grants', { user_id: req.user.id, patient_id: req.params.id, reason_enc: seal(reason, 'grant'), created_at: now, expires_at: now + 86_400_000 });
    audit(req, 'record.reason_given', { patient: req.params.id });
    // A teenager may have phoned about something private, so their parents are not told. The teenager is.
    notifyPatient({ patient_id: req.params.id, private: mayKeepPrivate(req.params.id) ? 1 : 0, helper_id: null }, { title: 'Your record was opened', body: `${req.user.name} opened your health record. See the reason in your record.`, link: '/record' });
    return { ok: true };
  });
  api.get<{ Querystring: { for?: string } }>('/me/access-log', { config: { roles: ['patient'] } }, async (req) => {
    const id = personFor(req, req.query.for);
    const views = all(`SELECT l.at, l.actor_id, u.name, u.role FROM audit_log l JOIN users u ON u.id = l.actor_id WHERE l.patient_id = ? AND l.action = 'record.view' ORDER BY l.at DESC LIMIT 1000`, id);
    const grants = all('SELECT g.*, u.name, u.role FROM access_grants g JOIN users u ON u.id = g.user_id WHERE g.patient_id = ? ORDER BY g.created_at DESC LIMIT 20', id)
      .map((g) => ({ at: g.created_at, name: g.name, role: g.role, reason: open(g.reason_enc, 'grant') }));
    // "Dr Kollie opened this record today" can give away a private visit. For a teenager, parents see only clinicians they already know of.
    if (id !== req.user.id && (mayKeepPrivate(id) || one('SELECT 1 FROM appointments WHERE patient_id = ? AND private = 1', id))) {
      return views.filter((v) => v.role === 'patient' || !!one(`SELECT 1 WHERE
        (EXISTS (SELECT 1 FROM appointments WHERE patient_id = :p AND private = 0 AND (provider_id = :u OR triaged_by = :u OR helper_id = :u)) OR EXISTS (SELECT 1 FROM patients WHERE user_id = :p AND registered_by = :u))
        AND NOT EXISTS (SELECT 1 FROM appointments WHERE patient_id = :p AND private = 1 AND (provider_id = :u OR triaged_by = :u OR helper_id = :u) AND created_at <= :at)`, { p: id, u: v.actor_id, at: v.at }))
        .slice(0, 50).map(({ actor_id: _a, ...v }) => v); // hidden rows are dropped before the limit, so they cannot push others off the list
    }
    return [...views.slice(0, 50).map(({ actor_id: _a, ...v }) => v), ...grants].sort((a, b) => b.at - a.at);
  });
}
