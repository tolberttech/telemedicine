import { config } from './config.ts';
import { newId, open, seal } from './crypto.ts';
import { all, getSettings, insert, one, run } from './db.ts';
import { type About, guardiansOf, helperOf } from './family.ts';
import { sendTo } from './realtime.ts';

interface Note { title: string; body: string; link: string; dedupe?: string; sms?: boolean }

/** `sms` texts the body too. Phones are often shared, so bodies must never mention symptoms, medicines or diagnoses. */
export function notify(userId: string, n: Note) { deliver(userId, n); }

/**
 * For everything about a patient's care. For a child, the people caring for them are told too, with the child's name.
 * If the visit is private only the patient is told, and a text says nothing about why: the phone may be a parent's.
 */
export function notifyPatient(a: About, n: Note) {
  const userId = a.patient_id, quiet = 'You have a new message in the app.', helper = helperOf(a);
  if (helper) {
    const name = one('SELECT name FROM users WHERE id = ?', userId).name;
    deliver(helper, { ...n, title: `${name}: ${n.title}`, body: `For ${name}: ${n.body}`, link: n.link === '/book' ? `/person/${userId}` : n.link, dedupe: n.dedupe && `${n.dedupe}:${helper}` }, a.private ? quiet : undefined);
  }
  if (a.private) return deliver(userId, n, quiet);
  for (const g of guardiansOf(userId)) {
    const child = one('SELECT name FROM users WHERE id = ?', userId).name;
    deliver(g.id, { ...n, title: `${child}: ${n.title}`, body: `For ${child}: ${n.body}`, link: `${n.link}?for=${userId}`, dedupe: n.dedupe && `${n.dedupe}:${g.id}` });
  }
  deliver(userId, n);
}
function deliver(userId: string, n: Note, smsBody = n.body) {
  const res = run(`INSERT INTO notifications (id, user_id, title, body, link, dedupe, created_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT (dedupe) DO NOTHING`,
    newId(), userId, n.title, n.body, n.link, n.dedupe ?? null, Date.now());
  if (!res.changes) return;
  sendTo(userId, { t: 'notification', title: n.title, body: n.body, link: n.link });
  if (n.sms) {
    const phone = one('SELECT phone FROM users WHERE id = ? AND active = 1', userId)?.phone;
    if (phone) queueSms(phone, `${getSettings().clinicName}: ${smsBody}${config.publicUrl ? ' ' + config.publicUrl : ''}`);
  }
}

export function queueSms(phone: string, body: string) {
  if (!config.smsUrl) return;
  const now = Date.now();
  insert('sms_outbox', { id: newId(), phone, body_enc: seal(body, 'sms'), next_at: now, created_at: now });
}

let sending = false;
export async function sendDueSms() {
  if (sending || !config.smsUrl) return;
  sending = true;
  try {
    for (const m of all(`SELECT * FROM sms_outbox WHERE status = 'pending' AND next_at <= ? ORDER BY created_at LIMIT 50`, Date.now())) {
      let ok = false;
      try {
        const r = await fetch(config.smsUrl, {
          method: 'POST', signal: AbortSignal.timeout(15_000),
          headers: { 'content-type': 'application/json', authorization: `Bearer ${config.smsToken}` },
          body: JSON.stringify({ to: m.phone, body: open(m.body_enc, 'sms') }),
        });
        ok = r.ok;
      } catch { /* retried below */ }
      const attempts = m.attempts + 1;
      run('UPDATE sms_outbox SET status = ?, attempts = ?, next_at = ? WHERE id = ?',
        ok ? 'sent' : attempts >= 6 ? 'failed' : 'pending', attempts, Date.now() + 60_000 * 2 ** attempts, m.id);
    }
  } finally { sending = false; }
}
