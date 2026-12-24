import type { FastifyReply, FastifyRequest } from 'fastify';
import { randomBytes } from 'node:crypto';
import { config } from './config.ts';
import { sha256 } from './crypto.ts';
import { insert, one, run } from './db.ts';
import type { User } from './http.ts';
import { closeSockets } from './realtime.ts';

export const COOKIE = 'kc_session';
const HOUR = 3_600_000;

/** Patients stay signed in for 30 days because signing in costs data. Staff and shared phones get short sessions. */
export function startSession(reply: FastifyReply, user: { id: string; role: string }, shared: boolean) {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  // Health workers may be days away from any network, so theirs last a week.
  const life = shared ? 2 * HOUR : user.role === 'patient' ? 30 * 24 * HOUR : user.role === 'worker' ? 7 * 24 * HOUR : 12 * HOUR;
  const idle = shared ? 0.5 * HOUR : user.role === 'patient' || user.role === 'worker' ? life : 4 * HOUR;
  insert('sessions', { token_hash: sha256(token), user_id: user.id, created_at: now, seen_at: now, expires_at: now + life, idle_ms: idle });
  reply.setCookie(COOKIE, token, {
    path: '/', httpOnly: true, sameSite: 'strict', secure: config.secureCookies,
    ...(shared ? {} : { maxAge: life / 1000 }),
  });
}

export function readSession(req: FastifyRequest): User | null {
  const token = req.cookies[COOKIE];
  if (!token) return null;
  const hash = sha256(token), now = Date.now();
  const s = one(`SELECT s.*, u.id, u.role, u.name, u.phone, u.must_change, u.totp_on, u.active
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`, hash);
  if (!s || !s.active || s.expires_at < now || s.seen_at + s.idle_ms < now) return null;
  if (now - s.seen_at > 60_000) run('UPDATE sessions SET seen_at = ? WHERE token_hash = ?', now, hash);
  return { id: s.id, role: s.role, name: s.name, phone: s.phone, must_change: s.must_change, totp_on: s.totp_on, session: hash };
}

export function endSessions(userId: string, except = '') {
  run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', userId, except);
  closeSockets(userId, except);
}
export function endSession(user: User) {
  run('DELETE FROM sessions WHERE token_hash = ?', user.session);
  closeSockets(user.id, '', user.session);
}
