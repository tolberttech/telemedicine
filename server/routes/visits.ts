import type { FastifyInstance } from 'fastify';
import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { SLOT_MINUTES } from '../../shared/constants.ts';
import { getOwnVisit, getVisit, personFor, onPatientSide, requireRecord } from '../access.ts';
import { config } from '../config.ts';
import { decryptBytes, encryptBytes, newId, NO_LOGIN, open, seal } from '../crypto.ts';
import { all, insert, one, run, tx } from '../db.ts';
import { guardiansOf, mayKeepPrivate } from '../family.ts';
import { ageOn, audit, conflict, forbidden, HttpError, isoDate, notFound, optText, parse, text, today } from '../http.ts';
import { notify, notifyPatient } from '../notify.ts';
import { endCall, isOnline, patientOnline, sendPatient, sendTo, sendToRole } from '../realtime.ts';
import { when } from '../reminders.ts';

type P = { Params: { id: string } };
const DAY = 86_400_000, MIN = 60_000;
const mode = z.enum(['video', 'audio', 'chat']);
const urgency = z.enum(['routine', 'soon', 'urgent']);

const VISIT = `SELECT a.*, u.name AS patient_name, p.dob, p.sex, p.county, p.community, pu.name AS provider_name, pr.title AS provider_title, pu.role AS provider_role, t.name AS triage_name, h.name AS helper_name, h.phone AS helper_phone
  FROM appointments a JOIN users u ON u.id = a.patient_id JOIN patients p ON p.user_id = a.patient_id
  LEFT JOIN users pu ON pu.id = a.provider_id LEFT JOIN providers pr ON pr.user_id = a.provider_id LEFT JOIN users t ON t.id = a.triaged_by LEFT JOIN users h ON h.id = a.helper_id`;

const view = (a: any, forPatient: boolean) => ({
  id: a.id, kind: a.kind, mode: a.mode, status: a.status, urgency: a.urgency, reason: open(a.reason_enc, 'reason'),
  startsAt: a.starts_at, createdAt: a.created_at, startedAt: a.started_at, endedAt: a.ended_at, needsDoctor: !!a.needs_doctor, private: !!a.private,
  provider: a.provider_id ? { id: a.provider_id, name: a.provider_name, title: a.provider_title, role: a.provider_role } : null,
  patient: { id: a.patient_id, name: a.patient_name, age: ageOn(a.dob), sex: a.sex, county: a.county, community: a.community },
  helper: a.helper_id ? { id: a.helper_id, name: a.helper_name, ...(forPatient ? {} : { phone: a.helper_phone }) } : null,
  ...(forPatient ? {} : { triage: open(a.triage_enc, 'triage'), triagedBy: a.triage_name }),
});
const nameOf = (id: string): string => one('SELECT name FROM users WHERE id = ?', id).name;
export const load = (id: string, forPatient = false) => view(one(`${VISIT} WHERE a.id = ?`, id), forPatient);

export function changed(id: string) {
  const a = one('SELECT patient_id, provider_id, triaged_by, private, helper_id FROM appointments WHERE id = ?', id);
  sendPatient(a, { t: 'visit', appt: id });
  for (const u of new Set([a.provider_id, a.triaged_by])) sendTo(u, { t: 'visit', appt: id });
  sendToRole(['doctor', 'nurse'], { t: 'queue' });
}
const set = (id: string, fields: Record<string, unknown>) =>
  run(`UPDATE appointments SET ${Object.keys(fields).map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...Object.values(fields), Date.now(), id);

/** Free half-hour times for one clinician on one day. */
export function freeSlots(providerId: string, date: string, now = Date.now()) {
  const day = Date.parse(date);
  const taken = new Set(all(`SELECT starts_at FROM appointments WHERE provider_id = ? AND kind = 'scheduled' AND status != 'cancelled' AND starts_at >= ? AND starts_at < ?`, providerId, day, day + DAY).map((r) => r.starts_at));
  const out = new Set<number>();
  for (const w of all('SELECT * FROM availability WHERE provider_id = ? AND weekday = ? ORDER BY start_min', providerId, new Date(day).getUTCDay())) {
    for (let m = w.start_min; m + SLOT_MINUTES <= w.end_min; m += SLOT_MINUTES) {
      const at = day + m * MIN;
      if (at > now + 10 * MIN && !taken.has(at)) out.add(at);
    }
  }
  return [...out].sort((a, b) => a - b);
}

export default async function (api: FastifyInstance) {
  const care = { config: { roles: ['patient', 'worker', 'doctor', 'nurse'] as any } };
  const clinician = { config: { roles: ['doctor', 'nurse'] as any } };

  api.get('/providers', { config: { roles: ['patient', 'worker', 'doctor', 'nurse', 'admin'] } }, async () =>
    all(`SELECT u.id, u.name, u.role, p.title, p.specialty, p.facility, p.languages FROM providers p JOIN users u ON u.id = p.user_id WHERE u.active = 1 ORDER BY u.role, u.name`)
      .map((p) => {
        let next: number | null = null;
        for (let i = 0; i < 14 && !next; i++) next = freeSlots(p.id, today(Date.now() + i * DAY))[0] ?? null;
        return { ...p, next };
      }));
  api.get<P & { Querystring: { from?: string } }>('/providers/:id/slots', care, async (req) => {
    const from = req.query.from ? parse(isoDate, req.query.from) : today();
    // Two weeks at once, so choosing a day costs no more data and works offline.
    return Array.from({ length: 14 }, (_, i) => today(Date.parse(from) + i * DAY)).map((date) => ({ date, slots: freeSlots(req.params.id, date) }));
  });

  api.get('/me/availability', clinician, async (req) => all('SELECT weekday, start_min AS start, end_min AS end FROM availability WHERE provider_id = ? ORDER BY weekday, start_min', req.user.id));
  api.put('/me/availability', clinician, async (req) => {
    const rows = parse(z.array(z.object({ weekday: z.number().int().min(0).max(6), start: z.number().int().min(0).max(1440), end: z.number().int().min(0).max(1440) })
      .refine((r) => r.end - r.start >= SLOT_MINUTES, 'The finish time must be after the start time')).max(28), req.body);
    tx(() => {
      run('DELETE FROM availability WHERE provider_id = ?', req.user.id);
      for (const r of rows) insert('availability', { provider_id: req.user.id, weekday: r.weekday, start_min: r.start, end_min: r.end });
    });
    return { ok: true };
  });

  // --- Visits
  api.get<{ Querystring: { scope?: string; for?: string } }>('/visits', care, async (req) => {
    const u = req.user;
    if (u.role === 'patient') return all(`${VISIT} WHERE a.patient_id = ? AND (a.private = 0 OR a.patient_id = ?) ORDER BY coalesce(a.starts_at, a.created_at) DESC LIMIT 50`, personFor(req, req.query.for), u.id).map((a) => view(a, true));
    if (req.query.scope === 'past') return all(`${VISIT} WHERE a.provider_id = ? AND a.status IN ('completed','no_show') ORDER BY a.updated_at DESC LIMIT 50`, u.id).map((a) => view(a, false));
    return all(`${VISIT} WHERE a.provider_id = ? AND (a.status IN ('waiting','in_progress') OR (a.status = 'booked' AND a.starts_at < ?)) ORDER BY coalesce(a.starts_at, a.created_at) LIMIT 100`, u.id, Date.now() + 14 * DAY).map((a) => view(a, false));
  });
  api.get('/queue', clinician, async (req) =>
    all(`${VISIT} WHERE a.provider_id IS NULL AND a.status = 'waiting' ${req.user.role === 'nurse' ? 'AND a.needs_doctor = 0' : ''}
      ORDER BY CASE a.urgency WHEN 'urgent' THEN 0 WHEN 'soon' THEN 1 ELSE 2 END, a.created_at LIMIT 100`).map((a) => view(a, false)));

  api.post('/visits', care, async (req) => {
    const b = parse(z.object({ patientId: z.string().optional(), providerId: z.string().optional(), startsAt: z.number().optional(), mode, reason: text(1000), danger: z.boolean().default(false), private: z.boolean().default(false) }), req.body);
    const patientId = b.patientId || (req.user.role === 'patient' ? req.user.id : '');
    requireRecord(req, patientId);
    if (b.private && ((req.user.role === 'patient' && req.user.id !== patientId) || !mayKeepPrivate(patientId))) throw forbidden('This visit cannot be made private.');
    if (req.user.role === 'worker' && !b.providerId) throw new HttpError(400, 'invalid', 'Choose who to book.');
    const id = newId(), now = Date.now(), helper = req.user.role === 'worker' ? req.user.id : null;
    const row = { helper_id: helper, id, patient_id: patientId, mode: b.mode, reason_enc: seal(b.reason, 'reason'), private: b.private ? 1 : 0, private_by: b.private ? (helper ? patientId : req.user.id) : null, created_at: now, updated_at: now };
    if (!b.providerId) {
      const dup = one(`SELECT id FROM appointments WHERE patient_id = ? AND kind = 'now' AND private = ? AND status IN ('waiting','in_progress')`, patientId, row.private); // "already in line" must not reveal a private visit
      if (dup) throw new HttpError(409, 'already_waiting', 'You are already in line. A nurse will be with you.', { visitId: dup.id });
      insert('appointments', { ...row, kind: 'now', status: 'waiting', urgency: b.danger ? 'urgent' : 'routine' });
    } else {
      if (!one('SELECT 1 FROM users u JOIN providers p ON p.user_id = u.id WHERE u.id = ? AND u.active = 1', b.providerId)) throw notFound('That clinician');
      const taken = conflict('slot_taken', 'Someone just took that time. Please choose another.');
      if (!b.startsAt || !freeSlots(b.providerId, today(b.startsAt)).includes(b.startsAt)) throw taken;
      try {
        insert('appointments', { ...row, kind: 'scheduled', status: 'booked', provider_id: b.providerId, starts_at: b.startsAt });
      } catch (e: any) {
        if (e.code === 'SQLITE_CONSTRAINT_UNIQUE') throw taken;
        throw e;
      }
      // Booking a visit answers any open follow-up with the same clinician.
      run(`UPDATE follow_ups SET status = 'done', closed_at = ? WHERE patient_id = ? AND provider_id = ? AND status = 'open'`, now, patientId, b.providerId);
      const names = one('SELECT u.name AS patient, p.name AS provider FROM users u, users p WHERE u.id = ? AND p.id = ?', patientId, b.providerId);
      if (b.providerId !== req.user.id) notify(b.providerId, { title: 'New booking', body: `${names.patient}, ${when(b.startsAt)}`, link: `/visit/${id}` });
      notifyPatient({ patient_id: patientId, private: row.private, helper_id: helper }, { title: 'Visit booked', body: `Your visit with ${names.provider} is booked for ${when(b.startsAt)}.`, link: `/visit/${id}`, sms: true });
    }
    audit(req, 'visit.create', { patient: patientId, entity: id });
    changed(id);
    return load(id, onPatientSide(req.user));
  });

  api.get<P>('/visits/:id', care, async (req) => {
    const a = getVisit(req, req.params.id);
    const v: any = load(a.id, onPatientSide(req.user));
    v.mayBePrivate = !!a.private || mayKeepPrivate(a.patient_id);
    if (onPatientSide(req.user)) v.otherOnline = !!a.provider_id && isOnline(a.provider_id);
    else {
      v.otherOnline = patientOnline(a);
      v.carers = a.private ? [] : guardiansOf(a.patient_id); // no parent's phone number to tap by habit
      v.canShare = !!a.private && a.private_by === req.user.id && a.status === 'in_progress';
      v.hasLogin = one('SELECT password_hash FROM users WHERE id = ?', a.patient_id).password_hash !== NO_LOGIN;
    }
    if (a.status === 'waiting' && !a.provider_id) v.ahead = one(`SELECT count(*) AS n FROM appointments WHERE provider_id IS NULL AND status = 'waiting' AND created_at < ? AND needs_doctor = ?`, a.created_at, a.needs_doctor).n;
    return v;
  });

  /**
   * Keep a visit from the parents, or share it again. The patient decides. The clinician may also do it when the
   * conversation turns private, and can undo only their own choice, during the visit.
   */
  api.post<P>('/visits/:id/private', care, async (req) => {
    const a = getVisit(req, req.params.id), on = parse(z.object({ private: z.boolean() }), req.body).private, self = req.user.id === a.patient_id;
    if (!self && a.provider_id !== req.user.id) throw forbidden();
    if (!!a.private === on) return { ok: true };
    if (on && !mayKeepPrivate(a.patient_id)) throw forbidden('This visit cannot be made private.');
    if (!on && !self && !(a.private_by === req.user.id && a.status === 'in_progress')) throw forbidden('Only the patient can share this visit with their parents.');
    const parents = guardiansOf(a.patient_id);
    tx(() => {
      set(a.id, { private: on ? 1 : 0, private_by: on ? req.user.id : null });
      if (!on) return;
      // Take back notices the parents already had about this visit.
      const links = [`/visit/${a.id}`, ...all('SELECT id FROM prescriptions WHERE appointment_id = ?', a.id).map((r) => `/rx/${r.id}`)];
      for (const g of parents) for (const l of links) run('DELETE FROM notifications WHERE user_id = ? AND link = ?', g.id, `${l}?for=${a.patient_id}`);
    });
    audit(req, on ? 'visit.private' : 'visit.shared', { patient: a.patient_id, entity: a.id });
    changed(a.id);
    for (const g of parents) sendTo(g.id, { t: 'family' });
    return { ok: true };
  });

  /** "I am ready": tells the clinician the patient is on the phone and waiting. */
  api.post<P>('/visits/:id/ready', { config: { roles: ['patient', 'worker'] } }, async (req) => {
    const a = getVisit(req, req.params.id);
    if (a.status !== 'booked') return load(a.id, true);
    if (a.starts_at - Date.now() > 30 * MIN) throw new HttpError(400, 'too_early', 'You can join 30 minutes before your visit.');
    set(a.id, { status: 'waiting' });
    notify(a.provider_id, { title: 'Patient is ready', body: `${nameOf(a.patient_id)} is waiting for you.`, link: `/visit/${a.id}`, dedupe: `ready:${a.id}` });
    changed(a.id);
    return load(a.id, true);
  });

  api.post<P>('/visits/:id/start', clinician, async (req) => {
    const a = getVisit(req, req.params.id);
    if (a.status === 'in_progress' && a.provider_id === req.user.id) return load(a.id);
    if (a.needs_doctor && !a.provider_id && req.user.role !== 'doctor') throw forbidden('This patient is waiting for a doctor.');
    // The WHERE clause decides: if two nurses tap together, one gets the patient and the other is told.
    const won = run(`UPDATE appointments SET provider_id = ?, status = 'in_progress', started_at = coalesce(started_at, ?), updated_at = ?
      WHERE id = ? AND status IN ('booked','waiting') AND (provider_id IS NULL OR provider_id = ?)`, req.user.id, Date.now(), Date.now(), a.id, req.user.id).changes;
    if (!won) throw conflict('taken', 'Another clinician is already helping this patient.');
    audit(req, 'visit.start', { patient: a.patient_id, entity: a.id });
    notifyPatient(a, { title: `${req.user.name} is ready for you`, body: `${req.user.name} is ready for your visit. Open the app now.`, link: `/visit/${a.id}`, sms: !patientOnline(a) });
    changed(a.id);
    return load(a.id);
  });

  api.post<P>('/visits/:id/handover', clinician, async (req) => {
    const a = getOwnVisit(req, req.params.id, ['booked', 'waiting', 'in_progress']);
    const b = parse(z.object({ urgency, note: text(1000), providerId: z.string().optional() }), req.body);
    if (b.providerId && !one(`SELECT 1 FROM users WHERE id = ? AND active = 1 AND role IN ('doctor','nurse') AND id != ?`, b.providerId, req.user.id)) throw notFound('That clinician');
    endCall(a.id);
    // Leaving the booked time behind frees the slot and keeps the unique index out of the way.
    set(a.id, { kind: 'now', starts_at: null, status: 'waiting', provider_id: b.providerId ?? null, needs_doctor: 1, urgency: b.urgency, triaged_by: req.user.id, triage_enc: seal(b.note, 'triage') });
    if (b.providerId) notify(b.providerId, { title: 'Patient handed to you', body: `${req.user.name} asked you to see a patient.`, link: `/visit/${a.id}`, sms: b.urgency === 'urgent' });
    notifyPatient(a, { title: 'A doctor will see you', body: 'Your nurse has passed you to a doctor. Please keep your phone near you.', link: `/visit/${a.id}` });
    audit(req, 'visit.handover', { patient: a.patient_id, entity: a.id });
    changed(a.id);
    return { ok: true };
  });

  api.post<P>('/visits/:id/cancel', care, async (req) => {
    const a = getVisit(req, req.params.id);
    if (!onPatientSide(req.user) && a.provider_id !== req.user.id) throw forbidden();
    if (!['booked', 'waiting'].includes(a.status)) throw conflict('wrong_status', 'This visit can no longer be cancelled.');
    set(a.id, { status: 'cancelled' });
    const text = (who: string) => ({ title: 'Visit cancelled', body: `${who} cancelled the visit${a.starts_at ? ` on ${when(a.starts_at)}` : ''}.` });
    if (!onPatientSide(req.user)) notifyPatient(a, { ...text(req.user.name), link: '/book', sms: true });
    else if (a.provider_id) notify(a.provider_id, { ...text(nameOf(a.patient_id)), link: '/' });
    audit(req, 'visit.cancel', { patient: a.patient_id, entity: a.id });
    changed(a.id);
    return { ok: true };
  });
  api.post<P>('/visits/:id/no-show', clinician, async (req) => {
    const a = getOwnVisit(req, req.params.id, ['booked', 'waiting', 'in_progress']);
    if (a.starts_at && a.starts_at > Date.now()) throw conflict('too_early', 'The visit time has not come yet.');
    endCall(a.id);
    set(a.id, { status: 'no_show', ended_at: Date.now() });
    notifyPatient(a, { title: 'We missed you', body: 'We could not reach you for your visit. Please book again when you are ready.', link: '/book', sms: true });
    audit(req, 'visit.no_show', { patient: a.patient_id, entity: a.id });
    changed(a.id);
    return { ok: true };
  });

  // --- Chat: text, photos and voice notes
  const msgView = (m: any) => ({ seq: m.seq, id: m.id, from: m.sender_id, name: nameOf(m.sender_id), kind: m.kind, text: open(m.body_enc, 'message'), file: m.attachment_id, at: m.created_at });
  api.get<P & { Querystring: { after?: string } }>('/visits/:id/messages', care, async (req) => {
    const a = getVisit(req, req.params.id);
    return all('SELECT * FROM messages WHERE appointment_id = ? AND seq > ? ORDER BY seq LIMIT 500', a.id, Number(req.query.after) || 0).map(msgView);
  });

  function post(req: any, a: any, m: { kind: string; text?: string; file?: string }) {
    const id = newId();
    insert('messages', { id, appointment_id: a.id, sender_id: req.user.id, kind: m.kind, body_enc: m.text ? seal(m.text, 'message') : null, attachment_id: m.file ?? null, created_at: Date.now() });
    const out = msgView(one('SELECT * FROM messages WHERE id = ?', id));
    sendPatient(a, { t: 'message', appt: a.id, message: out });
    sendTo(a.provider_id, { t: 'message', appt: a.id, message: out });
    const toPatient = !onPatientSide(req.user), other = toPatient ? a.patient_id : a.provider_id;
    if (other && !(toPatient ? patientOnline(a) : isOnline(other))) {
      const tell = (n: Parameters<typeof notify>[1]) => (toPatient ? notifyPatient(a, n) : notify(other, n));
      tell({ title: `Message from ${req.user.name}`, body: `${req.user.name} sent you a message. Open the app to read it.`, link: `/visit/${a.id}`, sms: toPatient, dedupe: `msg:${a.id}:${other}:${Math.floor(Date.now() / 3_600_000)}` });
    }
    return out;
  }
  function chatVisit(req: any, id: string) {
    const a = getVisit(req, id);
    if (!onPatientSide(req.user) && a.provider_id !== req.user.id) throw forbidden('Start the visit before you send a message.');
    if (!['booked', 'waiting', 'in_progress'].includes(a.status)) throw conflict('closed', 'This visit is finished. Book a new visit to keep talking.');
    return a;
  }
  api.post<P>('/visits/:id/messages', care, async (req) => {
    const a = chatVisit(req, req.params.id);
    return post(req, a, { kind: 'text', text: parse(z.object({ text: text(4000) }), req.body).text });
  });
  api.post<P>('/visits/:id/files', care, async (req) => {
    const a = chatVisit(req, req.params.id);
    const data = req.body;
    if (!Buffer.isBuffer(data) || !data.length) throw new HttpError(400, 'invalid', 'Send a photo or a voice note.');
    const mime = req.headers['content-type']!.split(';')[0];
    const id = newId();
    return tx(() => {
      insert('attachments', { id, appointment_id: a.id, mime, size: data.length, data_enc: encryptBytes(data, 'file'), created_at: Date.now() });
      return post(req, a, { kind: mime.startsWith('image/') ? 'image' : 'voice', file: id });
    });
  });
  api.get<P>('/files/:id', care, async (req, reply) => {
    const f = one('SELECT * FROM attachments WHERE id = ?', req.params.id);
    if (!f) throw notFound('That file');
    const a = getVisit(req, f.appointment_id);
    if (![a.patient_id, a.provider_id, a.triaged_by].includes(req.user.id)) requireRecord(req, a.patient_id);
    return reply.header('Content-Type', f.mime).header('Content-Disposition', 'inline').send(decryptBytes(f.data_enc, 'file'));
  });

  /** Short-lived relay passwords (coturn "use-auth-secret"), so the relay cannot be used by strangers. */
  api.get('/ice', { config: { roles: ['patient', 'worker', 'doctor', 'nurse', 'admin'] } }, async (req) => {
    const servers: object[] = config.stunUrls.length ? [{ urls: config.stunUrls }] : [];
    if (config.turnUrls.length && config.turnSecret) {
      const username = `${Math.floor(Date.now() / 1000) + 4 * 3600}:${req.user.id}`;
      servers.push({ urls: config.turnUrls, username, credential: createHmac('sha1', config.turnSecret).update(username).digest('base64') });
    }
    return { iceServers: servers };
  });
}
