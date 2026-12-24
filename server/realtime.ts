import type { WebSocket } from 'ws';
import { newId } from './crypto.ts';
import { one } from './db.ts';
import { circle } from './family.ts';
import type { User } from './http.ts';

// Live events and call signalling. State is in memory, so run ONE server process.
interface Conn { id: string; user: User; ws: WebSocket; alive: boolean }
interface Call { caller: string; callerUser: string; callee?: string; calleeUser: string; video: boolean; startedAt: number; lost?: NodeJS.Timeout }

const conns = new Map<string, Conn>();
const byUser = new Map<string, Set<Conn>>();
const calls = new Map<string, Call>();
const RING_MS = 60_000, REJOIN_MS = 45_000;

const send = (c: Conn | undefined, msg: object) => { if (c && c.ws.readyState === 1) c.ws.send(JSON.stringify(msg)); };
/** To one person's devices. */
export function sendOnly(userId: string, msg: object, exceptConn = '') {
  for (const c of byUser.get(userId) ?? []) if (c.id !== exceptConn) send(c, msg);
}
/** To a person and, for a child, the people who care for them. */
export function sendTo(userId: string | null | undefined, msg: object, exceptConn = '') {
  if (userId) for (const u of circle(userId)) sendOnly(u, msg, exceptConn);
}
export const isOnline = (userId: string) => circle(userId).some((u) => byUser.get(u)?.size);
export function sendToRole(roles: string[], msg: object) {
  for (const c of conns.values()) if (roles.includes(c.user.role)) send(c, msg);
}
export function closeSockets(userId: string, exceptSession = '', onlySession = '') {
  for (const c of [...(byUser.get(userId) ?? [])]) {
    if (c.user.session === exceptSession || (onlySession && c.user.session !== onlySession)) continue;
    c.ws.close(4001, 'signed out');
  }
}

export function endCall(appt: string, reason = 'ended') {
  const call = calls.get(appt);
  if (!call) return;
  clearTimeout(call.lost);
  calls.delete(appt);
  for (const u of [call.callerUser, call.calleeUser]) sendTo(u, { t: 'call:ended', appt, reason });
}

const visit = (appt: unknown) => (typeof appt === 'string'
  ? one(`SELECT a.id, a.status, a.patient_id, a.provider_id FROM appointments a WHERE a.id = ?`, appt) : undefined);

const nameOf = (id: string) => one('SELECT name FROM users WHERE id = ?', id)?.name;
const ringing = (appt: string, call: Call) => ({ t: 'call:ring', appt, from: nameOf(call.callerUser), video: call.video, patient: { id: call.calleeUser, name: nameOf(call.calleeUser) } });

function onMessage(c: Conn, msg: any) {
  const me = c.user.id;
  if (msg.t === 'ping') return send(c, { t: 'pong' });
  const a = visit(msg.appt);
  if (!a || !a.provider_id) return;
  const other = a.provider_id === me ? a.patient_id : a.provider_id;
  if (a.provider_id !== me && !circle(a.patient_id).includes(me)) return;
  const call = calls.get(a.id);

  if (msg.t === 'call:start') {
    if (me !== a.provider_id || a.status !== 'in_progress') return;
    if (call) endCall(a.id, 'restarted');
    const fresh: Call = { caller: c.id, callerUser: me, calleeUser: other, video: !!msg.video, startedAt: Date.now() };
    calls.set(a.id, fresh);
    sendTo(other, ringing(a.id, fresh));
    send(c, { t: 'call:ringing', appt: a.id, reachable: isOnline(other) });
    fresh.lost = setTimeout(() => { if (!fresh.callee) endCall(a.id, 'no_answer'); }, RING_MS);
  } else if (msg.t === 'call:join') {
    if (!call) return send(c, { t: 'call:ended', appt: a.id, reason: 'over' });
    const isCaller = me === call.callerUser;
    if (isCaller) call.caller = c.id;
    else {
      sendTo(call.calleeUser, { t: 'call:taken', appt: a.id }, c.id);
      call.callee = c.id;
    }
    clearTimeout(call.lost);
    // `resume`: only the signalling link dropped. The media kept flowing, so leave it alone.
    if (msg.resume || !call.callee) return;
    send(conns.get(call.caller), { t: 'call:peer', appt: a.id, offer: true, video: call.video });
    send(conns.get(call.callee), { t: 'call:peer', appt: a.id, offer: false, video: call.video });
  } else if (msg.t === 'signal') {
    if (!call || (c.id !== call.caller && c.id !== call.callee)) return;
    send(conns.get(c.id === call.caller ? call.callee ?? '' : call.caller), { t: 'signal', appt: a.id, data: msg.data });
  } else if (msg.t === 'call:decline' || msg.t === 'call:end') {
    if (call) endCall(a.id, msg.t === 'call:decline' ? 'declined' : 'ended');
  }
}

function onOpen(c: Conn) {
  // Someone who opens the app while a call is ringing should still hear it.
  for (const [appt, call] of calls) {
    if (!call.callee && circle(call.calleeUser).includes(c.user.id)) send(c, ringing(appt, call));
  }
}

export function connect(ws: WebSocket, user: User) {
  const c: Conn = { id: newId(), user, ws, alive: true };
  conns.set(c.id, c);
  if (!byUser.has(user.id)) byUser.set(user.id, new Set());
  byUser.get(user.id)!.add(c);
  let budget = 200;
  const refill = setInterval(() => { budget = 200; }, 10_000);
  ws.on('pong', () => { c.alive = true; });
  ws.on('message', (raw: Buffer) => {
    c.alive = true;
    if (--budget < 0) return ws.close(4008, 'too many messages');
    try { onMessage(c, JSON.parse(raw.toString())); } catch { /* malformed message: ignore */ }
  });
  ws.on('error', () => {});
  ws.on('close', () => {
    clearInterval(refill);
    conns.delete(c.id);
    const set = byUser.get(user.id);
    set?.delete(c);
    if (!set?.size) byUser.delete(user.id);
    for (const [appt, call] of calls) {
      if (call.caller !== c.id && call.callee !== c.id) continue;
      clearTimeout(call.lost);
      call.lost = setTimeout(() => endCall(appt, 'lost'), REJOIN_MS); // time to come back after a dropped signal
    }
  });
  send(c, { t: 'hello' });
  onOpen(c);
}

export function startHeartbeat() {
  return setInterval(() => {
    for (const c of conns.values()) {
      // A session can expire or be revoked while its socket is still open.
      const s = one('SELECT expires_at FROM sessions WHERE token_hash = ?', c.user.session);
      if (!c.alive || !s || s.expires_at < Date.now()) { c.ws.terminate(); continue; }
      c.alive = false;
      c.ws.ping();
    }
  }, 25_000).unref();
}
