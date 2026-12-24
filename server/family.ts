import { all, getSettings, one } from './db.ts';
import { ageOn } from './http.ts';

/**
 * Parents and carers act for a child as themselves: messages, records and the activity log carry the parent's name.
 * Every check goes through these queries, so access stops the moment a link ends or the child turns 18.
 */
const CURRENT = `family_links f JOIN patients c ON c.user_id = f.child_id JOIN users g ON g.id = f.guardian_id
  WHERE f.ended_at IS NULL AND g.active = 1 AND c.dob > date('now', '-18 years')`;

export const isGuardian = (guardianId: string, childId: string) => !!one(`SELECT 1 FROM ${CURRENT} AND f.guardian_id = ? AND f.child_id = ?`, guardianId, childId);
export const guardiansOf = (childId: string) =>
  all<{ id: string; name: string; phone: string | null; relation: string }>(`SELECT g.id, g.name, g.phone, f.relation FROM ${CURRENT} AND f.child_id = ? ORDER BY f.created_at`, childId);
/** Something about a patient that may be private from their parents. Read it from the appointment, never guess it. */
export interface About { patient_id: string; private: number; /** The health worker helping with this visit. */ helper_id: string | null }

/** Community health workers bring care to people without a smartphone. The patient can end this at any time. */
export const worksWith = (workerId: string, patientId: string) => !!one(`SELECT 1 FROM worker_links l JOIN users w ON w.id = l.worker_id
  WHERE l.ended_at IS NULL AND w.active = 1 AND l.worker_id = ? AND l.patient_id = ?`, workerId, patientId);
export const workersOf = (patientId: string) => all<{ id: string; name: string; phone: string }>(`SELECT w.id, w.name, w.phone FROM worker_links l JOIN users w ON w.id = l.worker_id
  WHERE l.ended_at IS NULL AND w.active = 1 AND l.patient_id = ? ORDER BY l.created_at`, patientId);
export const helperOf = (a: About) => (a.helper_id && worksWith(a.helper_id, a.patient_id) ? a.helper_id : null);

/** Everyone on the patient's side who may know about this: the patient, the health worker helping with it and, unless it is private, their carers. */
export const circle = (a: About) => [a.patient_id, ...[helperOf(a)].filter((x) => x !== null), ...(a.private ? [] : guardiansOf(a.patient_id).map((g) => g.id))];

/** Old enough to keep a visit from their parents, and still a child in this system. */
export function mayKeepPrivate(patientId: string) {
  const from = getSettings().teenPrivacyFrom, dob = one('SELECT dob FROM patients WHERE user_id = ?', patientId)?.dob;
  if (!from || !dob) return false;
  const age = ageOn(dob);
  return age >= from && age < 18;
}
