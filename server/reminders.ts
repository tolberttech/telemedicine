import { TIME_ZONE } from '../shared/constants.ts';
import { dailyBackup } from './backup.ts';
import { all, run } from './db.ts';
import { today } from './http.ts';
import { notify, notifyPatient, sendDueSms } from './notify.ts';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const when = (at: number) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(at);

/** Safe to run as often as you like: each reminder has a unique key, so nobody is reminded twice. */
export function runReminders(now = Date.now()) {
  for (const a of all(`SELECT a.*, p.name AS provider, u.name AS patient FROM appointments a JOIN users p ON p.id = a.provider_id JOIN users u ON u.id = a.patient_id
      WHERE a.kind = 'scheduled' AND a.status = 'booked' AND a.starts_at > ? AND a.starts_at <= ?`, now, now + DAY)) {
    const soon = a.starts_at - now <= HOUR;
    // Someone who booked an hour ago for this afternoon does not need the "tomorrow" message.
    if (!soon && a.starts_at - a.created_at < DAY) continue;
    const key = `visit:${a.id}:${a.starts_at}:${soon ? '1h' : '24h'}`;
    notifyPatient(a, {
      title: soon ? 'Your visit is soon' : 'Visit reminder', link: `/visit/${a.id}`, dedupe: key, sms: true,
      body: `Your visit with ${a.provider} is ${when(a.starts_at)}. Charge your phone and find a place with good network.`,
    });
    if (soon) notify(a.provider_id, { title: 'Visit soon', body: `${a.patient}, ${when(a.starts_at)}`, link: `/visit/${a.id}`, dedupe: key + ':staff' });
  }

  const t = today(now), early = today(now + 2 * DAY);
  if (new Date(now).getUTCHours() >= 8) { // no text messages in the middle of the night
    for (const f of all(`SELECT f.*, a.private, a.helper_id, u.name AS provider FROM follow_ups f JOIN users u ON u.id = f.provider_id JOIN appointments a ON a.id = f.appointment_id WHERE f.status = 'open' AND f.due_date <= ? AND f.due_date >= ?`, early, today(now - 7 * DAY))) {
      const due = f.due_date <= t;
      notifyPatient(f, {
        title: due ? 'Your follow-up is due' : 'Follow-up coming up', link: '/book', dedupe: `follow:${f.id}:${due ? 'due' : 'early'}`, sms: true,
        body: due ? `${f.provider} asked to check on you again. Please book a follow-up visit.` : `${f.provider} wants to see you again in the next 2 days. Please book a visit.`,
      });
    }
    // Missed follow-ups go back to the clinician, who may want to phone.
    for (const f of all(`SELECT f.*, u.name AS patient FROM follow_ups f JOIN users u ON u.id = f.patient_id WHERE f.status = 'open' AND f.due_date < ?`, today(now - 2 * DAY))) {
      notify(f.provider_id, { title: 'Follow-up missed', body: `${f.patient} has not come back for a follow-up.`, link: '/follow-ups', dedupe: `follow:${f.id}:missed` });
    }
  }
}

export function cleanUp(now = Date.now()) {
  run('DELETE FROM sessions WHERE expires_at < ?', now);
  run('DELETE FROM otps WHERE expires_at < ?', now);
  run('DELETE FROM idempotency WHERE created_at < ?', now - 7 * DAY);
  run(`DELETE FROM sms_outbox WHERE status != 'pending' AND created_at < ?`, now - 30 * DAY);
  run('DELETE FROM notifications WHERE created_at < ?', now - 90 * DAY);
}

export function startWorker(log: (e: unknown) => void) {
  const guard = (fn: () => unknown) => async () => { try { await fn(); } catch (e) { log(e); } };
  const jobs = [
    setInterval(guard(() => runReminders()), MIN),
    setInterval(guard(sendDueSms), 10_000),
    setInterval(guard(() => cleanUp()), HOUR),
    setInterval(guard(() => dailyBackup()), HOUR),
  ];
  void guard(() => dailyBackup())();
  jobs.forEach((j) => j.unref());
  return () => jobs.forEach(clearInterval);
}
