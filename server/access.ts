import type { FastifyRequest } from 'fastify';
import { one } from './db.ts';
import { type About, isGuardian, worksWith } from './family.ts';
import { forbidden, HttpError, notFound, type User } from './http.ts';

export const isClinician = (u: User) => u.role === 'doctor' || u.role === 'nurse';
/** Patients, their parents, and the health worker sitting with them. They see advice, never clinicians' working notes. */
export const onPatientSide = (u: User) => u.role === 'patient' || u.role === 'worker';

/**
 * Who may open a medical record: the patient, a parent or carer of a patient under 18, and clinicians with a reason to.
 * Having a visit with the patient, triaging them or registering them is a reason. Otherwise a clinician must
 * state one, which opens the record for 24 hours and is shown to the patient. Admins never see records.
 */
export function canSeeRecord(u: User, patientId: string): boolean {
  if (u.role === 'patient') return u.id === patientId || isGuardian(u.id, patientId);
  // Only opens the few routes that list 'worker'. Those show a worker what they wrote and the visits they helped with, never the full record.
  if (u.role === 'worker') return worksWith(u.id, patientId);
  if (!isClinician(u)) return false;
  return !!one(`SELECT 1 WHERE EXISTS (SELECT 1 FROM appointments WHERE patient_id = :p AND status != 'cancelled' AND (provider_id = :u OR triaged_by = :u))
    OR EXISTS (SELECT 1 FROM patients WHERE user_id = :p AND registered_by = :u)
    OR EXISTS (SELECT 1 FROM access_grants WHERE patient_id = :p AND user_id = :u AND expires_at > :now)`, { p: patientId, u: u.id, now: Date.now() });
}
/** True for a parent looking at something their child has kept private. Answer as if it does not exist. */
export const hiddenFrom = (u: User, a: About) => !!a.private && u.role === 'patient' && u.id !== a.patient_id;

export function requireRecord(req: FastifyRequest, patientId: string) {
  if (canSeeRecord(req.user, patientId)) return;
  if (!isClinician(req.user)) throw notFound('That record');
  if (!one('SELECT 1 FROM patients WHERE user_id = ?', patientId)) throw notFound('That record');
  throw new HttpError(403, 'reason_required', 'You have no visit with this patient. Give a reason to open the record.');
}

/** Lists show the signed-in person's own things, or a child's when `?for=` names one they care for. */
export function personFor(req: FastifyRequest, id?: string) {
  if (id) requireRecord(req, id);
  return id || req.user.id;
}

export function getVisit(req: FastifyRequest, id: string) {
  const a = one('SELECT * FROM appointments WHERE id = ?', id);
  const u = req.user;
  const mine = a && ((u.role === 'patient' && canSeeRecord(u, a.patient_id) && !hiddenFrom(u, a)) || (u.role === 'worker' && a.helper_id === u.id && canSeeRecord(u, a.patient_id)) || a.provider_id === u.id || a.triaged_by === u.id);
  const open = a && isClinician(u) && !a.provider_id && a.status === 'waiting';
  if (!a || !(mine || open)) throw notFound('That visit');
  return a;
}
/** For actions only the clinician holding the visit may take. */
export function getOwnVisit(req: FastifyRequest, id: string, statuses?: string[]) {
  const a = getVisit(req, id);
  if (a.provider_id !== req.user.id) throw forbidden('Another clinician is looking after this visit.');
  if (statuses && !statuses.includes(a.status)) throw new HttpError(409, 'wrong_status', 'This visit has moved on. Refresh the page and try again.');
  return a;
}
