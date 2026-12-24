import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { normalizePhone } from '../../shared/constants.ts';
import { canSeeRecord } from '../access.ts';
import { NO_LOGIN, newId, open, seal } from '../crypto.ts';
import { all, insert, one, run, tx } from '../db.ts';
import { mayKeepPrivate, worksWith } from '../family.ts';
import { ageOn, audit, conflict, forbidden, HttpError, isoDate, notFound, optText, parse, text } from '../http.ts';
import { notifyPatient } from '../notify.ts';
import { when } from '../reminders.ts';
import { checkDob, createPatient, patientFields } from './auth.ts';
import { addVitals, vitalsSchema, writtenAt } from './patients.ts';
import { changed, load } from './visits.ts';

/**
 * Community health workers: one phone that brings a whole village to a doctor.
 * They are neighbours of the people they help, so they see only what they wrote themselves, recorded allergies
 * (for safety), and the visits they helped with. Other visits, diagnoses and medicines are never sent to them.
 */
const link = (worker: string, patient: string) => insert('worker_links', { worker_id: worker, patient_id: patient, created_at: Date.now() });

export default async function (api: FastifyInstance) {
  const worker = { config: { roles: ['worker'] as any } };

  /** Everyone this worker looks after, complete enough that the phone needs nothing else when there is no network. */
  api.get('/outreach/people', worker, async (req) => all(`SELECT u.id, u.name, u.phone, p.code, p.dob, p.sex, p.county, p.community, p.private_enc FROM worker_links l JOIN patients p ON p.user_id = l.patient_id JOIN users u ON u.id = p.user_id
    WHERE l.worker_id = ? AND l.ended_at IS NULL AND u.active = 1 ORDER BY u.name LIMIT 500`, req.user.id).map((p) => {
    const visits = all(`SELECT a.id, a.status, a.mode, a.private, a.starts_at, a.created_at, u.name AS provider FROM appointments a LEFT JOIN users u ON u.id = a.provider_id
      WHERE a.patient_id = ? AND a.helper_id = ? ORDER BY a.created_at DESC LIMIT 10`, p.id, req.user.id);
    const due = one(`SELECT f.due_date, f.reason_enc, f.provider_id, u.name FROM follow_ups f JOIN appointments a ON a.id = f.appointment_id JOIN users u ON u.id = f.provider_id
      WHERE f.patient_id = ? AND a.helper_id = ? AND f.status = 'open' ORDER BY f.due_date LIMIT 1`, p.id, req.user.id);
    const more = open<any>(p.private_enc, 'patient') ?? {};
    return {
      id: p.id, name: p.name, phone: p.phone || more.emergencyPhone || null, code: p.code, age: ageOn(p.dob), sex: p.sex, county: p.county, community: p.community, guardian: more.guardian || '',
      allergies: all(`SELECT h.text_enc FROM history h WHERE h.patient_id = ? AND h.kind = 'allergy' AND h.removed_at IS NULL AND (h.private = 0 OR h.added_by = ?)`, p.id, req.user.id).map((h) => open<string>(h.text_enc, 'history')),
      vitals: all('SELECT values_enc, taken_at FROM vitals WHERE patient_id = ? AND taken_by = ? ORDER BY taken_at DESC LIMIT 3', p.id, req.user.id).map((v) => ({ at: v.taken_at, ...open(v.values_enc, 'vitals') })),
      visits: visits.map((v) => ({ id: v.id, status: v.status, mode: v.mode, private: !!v.private, at: v.starts_at ?? v.created_at, provider: v.provider })),
      followUp: due ? { dueDate: due.due_date, reason: open(due.reason_enc, 'follow'), provider: { id: due.provider_id, name: due.name } } : null,
    };
  }));

  /**
   * Registers someone if they are new, saves what was measured, and puts them in line: one request, all or nothing,
   * because it is usually written without network and sent hours later when nobody is there to fix a mistake.
   * For the same reason it adapts where it safely can instead of refusing.
   */
  api.post('/outreach/visits', worker, async (req) => {
    const b = parse(z.object({
      patientId: z.string().optional(), person: patientFields.extend({ phone: optText(30) }).optional(), consent: z.literal(true, 'The patient must agree first'),
      allergy: optText(300), vitals: vitalsSchema.optional(), mode: z.enum(['video', 'audio', 'chat']), reason: text(1000), danger: z.boolean().default(false), private: z.boolean().default(false), writtenAt: z.number().optional(),
    }), req.body);
    const me = req.user.id, now = Date.now(), wrote = writtenAt(b.writtenAt, now);
    const reason = now - wrote > 15 * 60_000 ? `${b.reason}\n(Written without network on ${when(wrote)}.)` : b.reason;
    const out = tx(() => {
      let id = b.patientId ?? '', phoneTaken = false;
      if (id) { if (!worksWith(me, id)) throw notFound('That person'); }
      else {
        if (!b.person) throw new HttpError(400, 'invalid', 'Say who needs care.');
        checkDob(b.person.dob, b.person.guardian);
        // The same person written down twice before the phone found a signal.
        const same = one(`SELECT u.id FROM worker_links l JOIN users u ON u.id = l.patient_id JOIN patients p ON p.user_id = u.id WHERE l.worker_id = ? AND l.ended_at IS NULL AND lower(u.name) = lower(?) AND p.dob = ? AND p.sex = ? AND p.community = ?`, me, b.person.name, b.person.dob, b.person.sex, b.person.community);
        if (same) id = same.id;
        else {
          // Families often share one phone. If the number already signs someone in, keep it as a contact number only.
          const phone = normalizePhone(b.person.phone);
          phoneTaken = !!phone && !!one('SELECT 1 FROM users WHERE phone = ?', phone);
          const contact = b.person.emergencyPhone || (phoneTaken || !phone ? b.person.phone : '');
          id = createPatient({ ...b.person, emergencyPhone: contact }, { phone: phoneTaken ? null : phone, hash: NO_LOGIN, mustChange: true, by: me }).id;
          link(me, id);
          audit(req, 'patient.register', { patient: id });
        }
      }
      if (b.private && !mayKeepPrivate(id)) throw forbidden('This visit cannot be made private.');
      const priv = b.private ? 1 : 0;
      // Already in line: add what is new instead of making a second place in line, and never lose it.
      const now_ = one(`SELECT id, reason_enc, private FROM appointments WHERE patient_id = ? AND helper_id = ? AND private = ? AND kind = 'now' AND status IN ('waiting','in_progress')`, id, me, priv);
      const visitId = now_?.id ?? newId();
      if (now_) {
        run(`UPDATE appointments SET reason_enc = ?, urgency = CASE WHEN ? THEN 'urgent' ELSE urgency END, updated_at = ? WHERE id = ?`, seal(`${open(now_.reason_enc, 'reason')}\nLater: ${reason}`, 'reason'), b.danger ? 1 : 0, now, visitId);
      } else {
        insert('appointments', { id: visitId, patient_id: id, helper_id: me, kind: 'now', status: 'waiting', urgency: b.danger ? 'urgent' : 'routine', mode: b.mode, reason_enc: seal(reason, 'reason'), private: priv, private_by: priv ? id : null, created_at: now, updated_at: now });
        audit(req, 'visit.create', { patient: id, entity: visitId, detail: 'with a health worker' });
      }
      if (b.allergy) {
        const h = newId();
        insert('history', { id: h, patient_id: id, kind: 'allergy', text_enc: seal(b.allergy, 'history'), added_by: me, created_at: now, visit_id: visitId }); // clinicians always see it; parents do not if the visit is private
        audit(req, 'history.add', { patient: id, entity: h });
      }
      if (b.vitals && Object.entries(b.vitals).some(([k, v]) => k !== 'takenAt' && v !== undefined)) addVitals(req, id, { ...b.vitals, takenAt: wrote }, visitId);
      return { visitId, patientId: id, phoneTaken };
    });
    changed(out.visitId);
    return { ...load(out.visitId, true), phoneTaken: out.phoneTaken };
  });

  /** Someone who already has a record. Knowing the code and the birth date shows the person is there and agrees. */
  api.post('/outreach/people', { config: { roles: ['worker'], rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const b = parse(z.object({ code: text(20), dob: isoDate, consent: z.literal(true, 'The patient must agree first') }), req.body);
    const p = one('SELECT u.id, u.name FROM patients p JOIN users u ON u.id = p.user_id WHERE p.code = ? AND p.dob = ? AND u.active = 1', b.code.toUpperCase().replace(/[^A-Z0-9]/g, ''), b.dob);
    audit(req, p ? 'worker.link' : 'worker.link_fail', { patient: p?.id });
    if (!p) throw new HttpError(400, 'wrong_code', 'That patient code and date of birth do not match.');
    if (worksWith(req.user.id, p.id)) throw conflict('already_linked', `You already look after ${p.name}.`);
    link(req.user.id, p.id);
    // A teenager may be asking for help quietly.
    notifyPatient({ patient_id: p.id, private: mayKeepPrivate(p.id) ? 1 : 0, helper_id: null }, { title: 'A health worker can help you', body: `${req.user.name} can now ask for care for you. They see only the visits they help with. You can stop this in your record.`, link: '/record', sms: true });
    return { id: p.id, name: p.name };
  });

  /** Ended by the worker, the patient, or a child's parent. The worker stops seeing everything at once. */
  api.delete<{ Params: { id: string; worker: string } }>('/patients/:id/workers/:worker', { config: { roles: ['patient', 'worker'] } }, async (req) => {
    const id = req.params.id, who = req.params.worker;
    if (req.user.role === 'worker' ? who !== req.user.id : !canSeeRecord(req.user, id)) throw notFound('That person');
    if (!run('UPDATE worker_links SET ended_at = ? WHERE worker_id = ? AND patient_id = ? AND ended_at IS NULL', Date.now(), who, id).changes) throw notFound('That person');
    audit(req, 'worker.unlink', { patient: id, entity: who });
    return { ok: true };
  });
}
