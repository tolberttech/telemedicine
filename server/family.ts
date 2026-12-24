import { all, one } from './db.ts';

/**
 * Parents and carers act for a child as themselves: messages, records and the activity log carry the parent's name.
 * Every check goes through these queries, so access stops the moment a link ends or the child turns 18.
 */
const CURRENT = `family_links f JOIN patients c ON c.user_id = f.child_id JOIN users g ON g.id = f.guardian_id
  WHERE f.ended_at IS NULL AND g.active = 1 AND c.dob > date('now', '-18 years')`;

export const isGuardian = (guardianId: string, childId: string) => !!one(`SELECT 1 FROM ${CURRENT} AND f.guardian_id = ? AND f.child_id = ?`, guardianId, childId);
export const guardiansOf = (childId: string) =>
  all<{ id: string; name: string; phone: string | null; relation: string }>(`SELECT g.id, g.name, g.phone, f.relation FROM ${CURRENT} AND f.child_id = ? ORDER BY f.created_at`, childId);
/** Everyone who should hear about something addressed to this person: them, and any carers. */
export const circle = (userId: string) => [userId, ...guardiansOf(userId).map((g) => g.id)];
