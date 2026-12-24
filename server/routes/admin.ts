import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { hashPassword, newId, open } from '../crypto.ts';
import { all, getSettings, insert, one, run, saveSettings, tx } from '../db.ts';
import { ageOn, audit, conflict, HttpError, isoDate, notFound, optText, parse, text, today } from '../http.ts';
import { sendToRole } from '../realtime.ts';
import { endSessions } from '../sessions.ts';
import { phoneField } from './auth.ts';
import { tempPassword } from './patients.ts';

type P = { Params: { id: string } };
const DAY = 86_400_000;

const tally = (rows: string[]) => {
  const m = new Map<string, number>();
  for (const r of rows) m.set(r, (m.get(r) ?? 0) + 1);
  return [...m].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
};
const median = (xs: number[]) => { const s = xs.toSorted((a, b) => a - b), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };
const AGES: [number, string][] = [[5, 'Under 5'], [18, '5 to 17'], [35, '18 to 34'], [50, '35 to 49'], [200, '50 and over']];

/** Totals only. Nothing here can name a patient. */
export function buildReport(from: string, to: string) {
  const a = Date.parse(from), b = Date.parse(to) + DAY;
  const visits = all(`SELECT v.*, p.county, p.dob, p.sex, p.travel_time, u.name AS provider, n.body_enc, n.disposition FROM appointments v JOIN patients p ON p.user_id = v.patient_id
    LEFT JOIN users u ON u.id = v.provider_id LEFT JOIN notes n ON n.appointment_id = v.id AND n.author_id = v.provider_id AND n.signed_at IS NOT NULL
    WHERE coalesce(v.starts_at, v.created_at) >= ? AND coalesce(v.starts_at, v.created_at) < ?`, a, b);
  const done = visits.filter((v) => v.status === 'completed');
  const missed = visits.filter((v) => v.status === 'no_show').length;
  const waits = visits.filter((v) => v.kind === 'now' && v.started_at).map((v) => (v.started_at - v.created_at) / 60_000);
  const n = (sql: string) => one(sql, a, b).n as number;
  const mode = tally(done.map((v) => v.mode));
  const days = Array.from({ length: Math.round((b - a) / DAY) }, (_, i) => today(a + i * DAY));
  const perDay = tally(done.map((v) => today(v.ended_at)));
  return {
    from, to,
    totals: {
      visits: visits.length, completed: done.length, cancelled: visits.filter((v) => v.status === 'cancelled').length, missed,
      missedRate: done.length + missed ? missed / (done.length + missed) : null, medianWait: median(waits), patients: new Set(done.map((v) => v.patient_id)).size,
      helped: done.filter((v) => v.helper_id).length,
      farPatients: new Set(done.filter((v) => v.travel_time !== 'under_1h').map((v) => v.patient_id)).size,
      newPatients: n('SELECT count(*) AS n FROM patients WHERE consent_at >= ? AND consent_at < ?'),
      prescriptions: n('SELECT count(*) AS n FROM prescriptions WHERE created_at >= ? AND created_at < ?'),
      dispensed: n(`SELECT count(*) AS n FROM prescriptions WHERE status = 'dispensed' AND created_at >= ? AND created_at < ?`),
      followUps: n('SELECT count(*) AS n FROM follow_ups WHERE created_at >= ? AND created_at < ?'),
      followUpsDone: n(`SELECT count(*) AS n FROM follow_ups WHERE status = 'done' AND created_at >= ? AND created_at < ?`),
    },
    daily: days.map((d) => ({ label: d, count: perDay.find((x) => x.label === d)?.count ?? 0 })),
    mode, diagnosis: tally(done.map((v) => open(v.body_enc, 'note')?.diagnosis || 'Not recorded')),
    outcome: tally(done.map((v) => v.disposition ?? 'none')), county: tally(done.map((v) => v.county)), sex: tally(done.map((v) => v.sex)),
    age: AGES.map(([max, label], i) => ({ label, count: done.filter((v) => { const y = ageOn(v.dob, today(v.ended_at)); return y < max && y >= (AGES[i - 1]?.[0] ?? 0); }).length })),
    provider: tally(done.map((v) => v.provider)),
  };
}

const csvCell = (v: unknown) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s) && typeof v !== 'number') s = "'" + s; // stop spreadsheets running it as a formula
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export default async function (api: FastifyInstance) {
  const admin = { config: { roles: ['admin'] as any } };
  const range = (q: any) => {
    const r = parse(z.object({ from: isoDate, to: isoDate }), q);
    if (r.from > r.to || Date.parse(r.to) - Date.parse(r.from) > 366 * DAY) throw new HttpError(400, 'invalid', 'Choose a period of up to one year.');
    return r;
  };
  api.get('/admin/reports', admin, async (req) => { const r = range(req.query); return buildReport(r.from, r.to); });
  api.get('/admin/reports.csv', admin, async (req, reply) => {
    const r = range(req.query), rep = buildReport(r.from, r.to);
    const rows: unknown[][] = [['Section', 'Item', 'Value']];
    for (const [k, v] of Object.entries(rep.totals)) rows.push(['Totals', k, typeof v === 'number' ? Math.round(v * 100) / 100 : '']);
    for (const s of ['mode', 'diagnosis', 'outcome', 'county', 'sex', 'age', 'provider', 'daily'] as const) for (const x of rep[s]) rows.push([s, x.label, x.count]);
    audit(req, 'report.export', { detail: `${r.from} to ${r.to}` });
    return reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="clinic-report-${r.from}-to-${r.to}.csv"`)
      .send('\ufeff' + rows.map((x) => x.map(csvCell).join(',')).join('\r\n'));
  });

  // --- Staff
  /** Only clinicians have a licence, booking hours and a place in the list patients choose from. */
  const books = (role: string) => role === 'doctor' || role === 'nurse';
  const staffFields = z.object({ name: text(100, 2), title: optText(60), specialty: optText(100), licenceNo: optText(60), facility: optText(120), languages: optText(120), canPrescribe: z.boolean().default(false) });
  api.get('/admin/staff', admin, async () => all(`SELECT u.*, p.title, p.specialty, p.licence_no, p.facility, p.languages, p.can_prescribe FROM users u LEFT JOIN providers p ON p.user_id = u.id WHERE u.role != 'patient' ORDER BY u.active DESC, u.role, u.name`)
    .map((u) => ({ id: u.id, role: u.role, name: u.name, phone: u.phone, active: !!u.active, twoFactor: !!u.totp_on, title: u.title ?? '', specialty: u.specialty ?? '', licenceNo: u.licence_no ?? '', facility: u.facility ?? '', languages: u.languages ?? '', canPrescribe: !!u.can_prescribe })));
  const providerRow = (b: z.infer<typeof staffFields>) => [b.title, b.specialty, b.licenceNo, b.facility, b.languages || 'English', b.canPrescribe ? 1 : 0];
  api.post('/admin/staff', admin, async (req) => {
    const b = parse(staffFields.extend({ role: z.enum(['worker', 'doctor', 'nurse', 'admin']), phone: phoneField }), req.body);
    if (books(b.role) && b.canPrescribe && !b.licenceNo) throw new HttpError(400, 'invalid', 'Add the licence number of anyone who can prescribe.', { field: 'licenceNo' });
    const password = tempPassword(), hash = await hashPassword(password), id = newId();
    tx(() => {
      if (one('SELECT 1 FROM users WHERE phone = ?', b.phone)) throw conflict('phone_taken', 'That phone number already has an account.');
      insert('users', { id, role: b.role, name: b.name, phone: b.phone, password_hash: hash, must_change: 1, created_at: Date.now() });
      if (books(b.role)) run('INSERT INTO providers (user_id, title, specialty, licence_no, facility, languages, can_prescribe) VALUES (?,?,?,?,?,?,?)', id, ...providerRow(b));
    });
    audit(req, 'staff.create', { entity: id, detail: b.role });
    return { id, password };
  });
  api.put<P>('/admin/staff/:id', admin, async (req) => {
    const u = one(`SELECT role FROM users WHERE id = ? AND role != 'patient'`, req.params.id);
    if (!u) throw notFound('That person');
    const b = parse(staffFields, req.body);
    if (books(u.role) && b.canPrescribe && !b.licenceNo) throw new HttpError(400, 'invalid', 'Add the licence number of anyone who can prescribe.', { field: 'licenceNo' });
    run('UPDATE users SET name = ? WHERE id = ?', b.name, req.params.id);
    if (books(u.role)) run('UPDATE providers SET title = ?, specialty = ?, licence_no = ?, facility = ?, languages = ?, can_prescribe = ? WHERE user_id = ?', ...providerRow(b), req.params.id);
    audit(req, 'staff.update', { entity: req.params.id, detail: b.canPrescribe ? 'can prescribe' : 'cannot prescribe' });
    return { ok: true };
  });

  api.post<P>('/admin/users/:id/active', admin, async (req) => {
    const { active } = parse(z.object({ active: z.boolean() }), req.body);
    if (req.params.id === req.user.id) throw new HttpError(400, 'invalid', 'You cannot turn off your own account.');
    if (!run('UPDATE users SET active = ? WHERE id = ?', active ? 1 : 0, req.params.id).changes) throw notFound('That person');
    if (!active) {
      endSessions(req.params.id);
      // Patients who were waiting go back in line for someone else instead of being stranded.
      run(`UPDATE appointments SET provider_id = NULL, status = 'waiting', kind = 'now', starts_at = NULL, updated_at = ?,
        needs_doctor = (SELECT role = 'doctor' FROM users WHERE id = appointments.provider_id) WHERE provider_id = ? AND status IN ('waiting','in_progress')`, Date.now(), req.params.id);
      sendToRole(['doctor', 'nurse'], { t: 'queue' });
    }
    audit(req, active ? 'account.enable' : 'account.disable', { entity: req.params.id });
    return { ok: true, upcoming: one(`SELECT count(*) AS n FROM appointments WHERE provider_id = ? AND status = 'booked'`, req.params.id).n };
  });
  /** Check who is asking first (name, birth date, patient code) before giving out a temporary password. */
  api.post<P>('/admin/users/:id/reset', admin, async (req) => {
    if (req.params.id === req.user.id) throw new HttpError(400, 'invalid', 'Change your own password from your profile.');
    const { twoFactor } = parse(z.object({ twoFactor: z.boolean().default(false) }), req.body);
    const password = tempPassword();
    if (!run('UPDATE users SET password_hash = ?, must_change = 1, failed = 0, locked_until = 0 WHERE id = ?', await hashPassword(password), req.params.id).changes) throw notFound('That person');
    if (twoFactor) run('UPDATE users SET totp_on = 0, totp_enc = NULL, totp_step = 0 WHERE id = ?', req.params.id);
    endSessions(req.params.id);
    audit(req, 'account.reset', { entity: req.params.id, detail: twoFactor ? 'password and authenticator' : 'password' });
    return { password };
  });

  api.get<{ Querystring: { before?: string; action?: string } }>('/admin/audit', admin, async (req) =>
    all(`SELECT l.id, l.at, l.action, l.detail, l.ip, u.name AS actor, u.role AS actorRole, p.code AS patientCode FROM audit_log l LEFT JOIN users u ON u.id = l.actor_id LEFT JOIN patients p ON p.user_id = l.patient_id
      WHERE l.id < ? AND l.action LIKE ? ORDER BY l.id DESC LIMIT 50`, Number(req.query.before) || Number.MAX_SAFE_INTEGER, `${(req.query.action ?? '').replace(/[%_]/g, '')}%`));

  api.put('/admin/settings', admin, async (req) => {
    const b = parse(z.object({ clinicName: text(60, 2), helpPhone: optText(30), teenPrivacyFrom: z.number().int().refine((n) => n === 0 || (n >= 10 && n <= 17), 'Choose an age from 10 to 17').default(getSettings().teenPrivacyFrom), emergency: z.array(z.object({ label: text(40), number: z.string().trim().regex(/^[+\d][\d ]{1,18}$/, 'Emergency numbers can only have digits') })).max(5) }), req.body);
    saveSettings(b);
    audit(req, 'settings.update');
    return { ok: true, ...getSettings() };
  });
}
