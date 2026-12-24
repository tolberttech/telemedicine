import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DIAGNOSES, DISPOSITIONS, RX_VALID_DAYS } from '../../shared/constants.ts';
import { getOwnVisit, getVisit, hiddenFrom, onPatientSide, personFor, requireRecord } from '../access.ts';
import { humanCode, newId, open, seal } from '../crypto.ts';
import { all, insert, one, run, tx } from '../db.ts';
import type { About } from '../family.ts';
import { ageOn, audit, conflict, forbidden, HttpError, isoDate, notFound, optText, parse, text, today } from '../http.ts';
import { notifyPatient } from '../notify.ts';
import { endCall, sendPatient } from '../realtime.ts';
import { allergyMatches } from '../safety.ts';

type P = { Params: { id: string } };
const DAY = 86_400_000;

const noteBody = z.object({ complaint: optText(4000), findings: optText(4000), diagnosis: z.union([z.enum(DIAGNOSES), z.literal('')]).default(''), diagnosisDetail: optText(500), plan: optText(4000), advice: optText(2000), referTo: optText(200) });
const disposition = z.enum(Object.keys(DISPOSITIONS) as [keyof typeof DISPOSITIONS]);
const rxItem = z.object({ drug: text(120, 2), strength: text(60), form: text(40), dose: text(80), frequency: text(80), days: z.number().int().min(1, 'Days must be 1 or more').max(180, 'Days cannot be more than 180'), quantity: text(40), instructions: optText(300) });

const visitOf = (r: { appointment_id: string }) => one('SELECT patient_id, private, helper_id FROM appointments WHERE id = ?', r.appointment_id) as About;

export function rxView(r: any) {
  const by = one('SELECT u.name, p.title, p.licence_no, p.facility FROM users u LEFT JOIN providers p ON p.user_id = u.id WHERE u.id = ?', r.prescriber_id);
  return {
    id: r.id, code: r.code, visitId: r.appointment_id, items: open<any[]>(r.items_enc, 'rx'), createdAt: r.created_at, expiresAt: r.expires_at, dispensedAt: r.dispensed_at, dispensedBy: r.dispensed_by,
    status: r.status === 'active' && r.expires_at < Date.now() ? 'expired' : r.status, prescriber: { name: by.name, title: by.title, licence: by.licence_no, facility: by.facility },
  };
}

export default async function (api: FastifyInstance) {
  const care = { config: { roles: ['patient', 'worker', 'doctor', 'nurse'] as any } };
  const clinician = { config: { roles: ['doctor', 'nurse'] as any } };

  // --- Notes. The patient sees the diagnosis, advice and referral; the working notes stay with clinicians.
  api.get<P>('/visits/:id/summary', care, async (req) => {
    const a = getVisit(req, req.params.id);
    const isPatient = onPatientSide(req.user);
    if (!isPatient) requireRecord(req, a.patient_id);
    const notes = all(`SELECT n.*, u.name FROM notes n JOIN users u ON u.id = n.author_id WHERE n.appointment_id = ? AND (n.signed_at IS NOT NULL OR n.author_id = ?)`, a.id, req.user.id).map((n) => {
      const body = open(n.body_enc, 'note');
      return {
        id: n.id, author: n.name, mine: n.author_id === req.user.id, signedAt: n.signed_at, disposition: n.disposition,
        body: isPatient ? { diagnosis: body.diagnosis, advice: body.advice, referTo: body.referTo } : body,
        addenda: isPatient ? [] : all('SELECT x.*, u.name FROM addenda x JOIN users u ON u.id = x.author_id WHERE x.note_id = ? ORDER BY x.created_at', n.id).map((x) => ({ text: open(x.text_enc, 'addendum'), by: x.name, at: x.created_at })),
      };
    });
    return {
      notes,
      prescriptions: all('SELECT * FROM prescriptions WHERE appointment_id = ? ORDER BY created_at', a.id).map(rxView),
      followUps: all('SELECT * FROM follow_ups WHERE appointment_id = ?', a.id).map((f) => ({ id: f.id, dueDate: f.due_date, reason: open(f.reason_enc, 'follow'), status: f.status })),
    };
  });

  function saveNote(visitId: string, author: string, body: object, extra: { disposition?: string; signed?: boolean }) {
    const now = Date.now();
    run(`INSERT INTO notes (id, appointment_id, author_id, body_enc, disposition, signed_at, updated_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT (appointment_id, author_id) DO UPDATE SET body_enc = excluded.body_enc, disposition = excluded.disposition, signed_at = excluded.signed_at, updated_at = excluded.updated_at`,
      newId(), visitId, author, seal(body, 'note'), extra.disposition ?? null, extra.signed ? now : null, now);
  }
  api.put<P>('/visits/:id/note', clinician, async (req) => {
    const a = getOwnVisit(req, req.params.id, ['in_progress']);
    saveNote(a.id, req.user.id, parse(noteBody, req.body), {});
    return { ok: true };
  });
  api.post<P>('/visits/:id/finish', clinician, async (req) => {
    const a = getOwnVisit(req, req.params.id, ['in_progress']);
    const { disposition: d, ...body } = parse(noteBody.extend({ disposition }), req.body);
    if (!body.diagnosis) throw new HttpError(400, 'invalid', 'Choose a diagnosis before you finish.', { field: 'diagnosis' });
    if (!body.advice) throw new HttpError(400, 'invalid', 'Write advice for the patient before you finish.', { field: 'advice' });
    if (d === 'refer' && !body.referTo) throw new HttpError(400, 'invalid', 'Say where you are referring the patient.', { field: 'referTo' });
    const now = Date.now();
    tx(() => {
      saveNote(a.id, req.user.id, body, { disposition: d, signed: true });
      run(`UPDATE appointments SET status = 'completed', ended_at = ?, updated_at = ? WHERE id = ?`, now, now, a.id);
    });
    endCall(a.id, 'finished');
    audit(req, 'note.sign', { patient: a.patient_id, entity: a.id });
    notifyPatient(a, { title: 'Visit finished', body: `${req.user.name} has written your advice. Open the app to read it.`, link: `/visit/${a.id}`, sms: true });
    sendPatient(a, { t: 'visit', appt: a.id });
    return { ok: true };
  });
  api.post<P>('/visits/:id/addendum', clinician, async (req) => {
    const a = getOwnVisit(req, req.params.id, ['completed']);
    const b = parse(z.object({ text: text(4000) }), req.body);
    const n = one('SELECT id FROM notes WHERE appointment_id = ? AND author_id = ? AND signed_at IS NOT NULL', a.id, req.user.id);
    if (!n) throw notFound('That note');
    insert('addenda', { id: newId(), note_id: n.id, author_id: req.user.id, text_enc: seal(b.text, 'addendum'), created_at: Date.now() });
    audit(req, 'note.addendum', { patient: a.patient_id, entity: a.id });
    return { ok: true };
  });

  // --- Prescriptions
  api.post<P>('/visits/:id/prescriptions', clinician, async (req) => {
    const a = getOwnVisit(req, req.params.id, ['in_progress', 'completed']);
    if (!one('SELECT can_prescribe FROM providers WHERE user_id = ?', req.user.id)?.can_prescribe) throw forbidden('Your account cannot prescribe. Hand the patient over to a doctor.');
    if (a.status === 'completed' && a.ended_at < Date.now() - 2 * DAY) throw conflict('closed', 'This visit is too old. Start a new visit to prescribe.');
    const b = parse(z.object({ items: z.array(rxItem).min(1, 'Add at least one medicine').max(12), overrideReason: optText(300) }), req.body);
    const allergies = all(`SELECT text_enc FROM history WHERE patient_id = ? AND kind = 'allergy' AND removed_at IS NULL`, a.patient_id).map((h) => open<string>(h.text_enc, 'history')!);
    const warnings = allergyMatches(b.items.map((i) => i.drug), allergies);
    if (warnings.length && b.overrideReason.length < 5) throw new HttpError(409, 'allergy_warning', 'This patient has a recorded allergy that may match.', { warnings });
    const id = newId(), now = Date.now(), code = humanCode(10);
    insert('prescriptions', { id, code, appointment_id: a.id, patient_id: a.patient_id, prescriber_id: req.user.id, items_enc: seal(b.items, 'rx'), override_enc: warnings.length ? seal(b.overrideReason, 'override') : null, created_at: now, expires_at: now + RX_VALID_DAYS * DAY });
    audit(req, warnings.length ? 'rx.create_allergy_override' : 'rx.create', { patient: a.patient_id, entity: id });
    notifyPatient(a, { title: 'New prescription', body: `${req.user.name} sent you a prescription. Open the app and show the code at the pharmacy.`, link: `/rx/${id}`, sms: true });
    sendPatient(a, { t: 'visit', appt: a.id });
    return rxView(one('SELECT * FROM prescriptions WHERE id = ?', id));
  });
  api.get<P>('/prescriptions/:id', care, async (req) => {
    const r = one('SELECT * FROM prescriptions WHERE id = ?', req.params.id);
    if (!r) throw notFound('That prescription');
    requireRecord(req, r.patient_id);
    if (req.user.role === 'worker') getVisit(req, r.appointment_id); // only from visits they helped with
    if (hiddenFrom(req.user, visitOf(r))) throw notFound('That prescription');
    const p = one('SELECT u.name, p.dob, p.code FROM users u JOIN patients p ON p.user_id = u.id WHERE u.id = ?', r.patient_id);
    return { ...rxView(r), patient: { id: r.patient_id, name: p.name, age: ageOn(p.dob), code: p.code } };
  });
  api.post<P>('/prescriptions/:id/cancel', clinician, async (req) => {
    const r = one('SELECT * FROM prescriptions WHERE id = ?', req.params.id);
    if (!r || r.prescriber_id !== req.user.id) throw notFound('That prescription');
    if (!run(`UPDATE prescriptions SET status = 'cancelled' WHERE id = ? AND status = 'active'`, r.id).changes) throw conflict('wrong_status', 'This prescription was already used or cancelled.');
    audit(req, 'rx.cancel', { patient: r.patient_id, entity: r.id });
    notifyPatient(visitOf(r), { title: 'Prescription cancelled', body: `${req.user.name} cancelled a prescription. Do not use the old code.`, link: `/rx/${r.id}`, sms: true });
    return { ok: true };
  });

  // --- Pharmacy counter. No account needed: like a paper prescription, whoever holds the code can use it, once.
  const counter = { config: { public: true, rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: (r: any) => r.ip } } };
  const byCode = (raw: string) => {
    const r = one('SELECT * FROM prescriptions WHERE code = ?', raw.toUpperCase().replace(/[^A-Z0-9]/g, ''));
    if (!r) throw notFound('That prescription code');
    return r;
  };
  const counterView = (r: any) => {
    const p = one('SELECT u.name, p.dob FROM users u JOIN patients p ON p.user_id = u.id WHERE u.id = ?', r.patient_id);
    const { id: _i, visitId: _v, ...v } = rxView(r);
    return { ...v, patient: { name: p.name, age: ageOn(p.dob) } };
  };
  api.post('/pharmacy/lookup', counter, async (req) => {
    const r = byCode(parse(z.object({ code: text(30) }), req.body).code);
    audit(req, 'rx.lookup', { patient: r.patient_id, entity: r.id });
    return counterView(r);
  });
  api.post('/pharmacy/dispense', counter, async (req) => {
    const b = parse(z.object({ code: text(30), pharmacy: text(120, 3) }), req.body);
    const r = byCode(b.code), now = Date.now();
    if (!run(`UPDATE prescriptions SET status = 'dispensed', dispensed_at = ?, dispensed_by = ? WHERE id = ? AND status = 'active' AND expires_at > ?`, now, b.pharmacy, r.id, now).changes) {
      throw conflict('not_active', 'This prescription was already used, cancelled or has expired.');
    }
    audit(req, 'rx.dispense', { patient: r.patient_id, entity: r.id, detail: b.pharmacy });
    notifyPatient(visitOf(r), { title: 'Medicine given', body: `Your prescription was filled at ${b.pharmacy}.`, link: `/rx/${r.id}` });
    return counterView(byCode(b.code));
  });

  // --- Follow-ups
  api.post<P>('/visits/:id/follow-up', clinician, async (req) => {
    const a = getOwnVisit(req, req.params.id, ['in_progress', 'completed']);
    const b = parse(z.object({ dueDate: isoDate, reason: text(500) }), req.body);
    if (b.dueDate <= today() || b.dueDate > today(Date.now() + 366 * DAY)) throw new HttpError(400, 'invalid', 'Choose a date in the next 12 months.', { field: 'dueDate' });
    const id = newId();
    insert('follow_ups', { id, patient_id: a.patient_id, provider_id: req.user.id, appointment_id: a.id, due_date: b.dueDate, reason_enc: seal(b.reason, 'follow'), created_at: Date.now() });
    audit(req, 'followup.create', { patient: a.patient_id, entity: id });
    sendPatient(a, { t: 'visit', appt: a.id });
    return { id };
  });
  api.get<{ Querystring: { for?: string } }>('/follow-ups', { config: { roles: ['patient', 'doctor', 'nurse'] } }, async (req) => {
    const isPatient = req.user.role === 'patient', mine = isPatient ? 'patient_id' : 'provider_id';
    return all(`SELECT f.*, u.name AS patient, p.name AS provider, a.private FROM follow_ups f JOIN appointments a ON a.id = f.appointment_id JOIN users u ON u.id = f.patient_id JOIN users p ON p.id = f.provider_id WHERE f.${mine} = ? AND f.status = 'open' ORDER BY f.due_date LIMIT 100`, isPatient ? personFor(req, req.query.for) : req.user.id)
      .filter((f) => !hiddenFrom(req.user, f)).map((f) => ({ id: f.id, private: !!f.private, dueDate: f.due_date, reason: open(f.reason_enc, 'follow'), patient: { id: f.patient_id, name: f.patient }, provider: { id: f.provider_id, name: f.provider } }));
  });
  api.post<P>('/follow-ups/:id/close', clinician, async (req) => {
    const b = parse(z.object({ status: z.enum(['done', 'cancelled']) }), req.body);
    const f = one('SELECT * FROM follow_ups WHERE id = ? AND provider_id = ?', req.params.id, req.user.id);
    if (!f) throw notFound('That follow-up');
    run(`UPDATE follow_ups SET status = ?, closed_at = ? WHERE id = ? AND status = 'open'`, b.status, Date.now(), f.id);
    audit(req, 'followup.close', { patient: f.patient_id, entity: f.id });
    return { ok: true };
  });

  // --- Notifications
  const anyone = { config: { roles: ['patient', 'worker', 'doctor', 'nurse', 'admin'] as any } };
  api.get('/notifications', anyone, async (req) => all('SELECT id, title, body, link, created_at AS at, read_at AS readAt FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 40', req.user.id));
  api.post('/notifications/read', anyone, async (req) => {
    run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', Date.now(), req.user.id);
    return { ok: true };
  });
}
