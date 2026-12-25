import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from './config.ts';

if (config.dbFile !== ':memory:') mkdirSync(dirname(config.dbFile), { recursive: true });
export const db = new Database(config.dbFile);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

// Add new entries at the end; never edit one that has shipped. Columns ending in _enc are encrypted. Times are epoch ms.
const migrations: string[] = [`
CREATE TABLE users (
  id TEXT PRIMARY KEY, role TEXT NOT NULL CHECK (role IN ('patient','doctor','nurse','admin')),
  name TEXT NOT NULL, phone TEXT UNIQUE, password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1, must_change INTEGER NOT NULL DEFAULT 0,
  totp_enc BLOB, totp_on INTEGER NOT NULL DEFAULT 0, totp_step INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, idle_ms INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE otps (phone TEXT PRIMARY KEY, code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, sent_at INTEGER NOT NULL);

CREATE TABLE patients (
  user_id TEXT PRIMARY KEY REFERENCES users(id), code TEXT NOT NULL UNIQUE,
  dob TEXT NOT NULL, sex TEXT NOT NULL CHECK (sex IN ('female','male')),
  county TEXT NOT NULL, community TEXT NOT NULL DEFAULT '', travel_time TEXT NOT NULL,
  private_enc BLOB, consent_at INTEGER NOT NULL, registered_by TEXT REFERENCES users(id)
);
CREATE TABLE providers (
  user_id TEXT PRIMARY KEY REFERENCES users(id), title TEXT NOT NULL DEFAULT '', specialty TEXT NOT NULL DEFAULT '',
  licence_no TEXT NOT NULL DEFAULT '', facility TEXT NOT NULL DEFAULT '', languages TEXT NOT NULL DEFAULT 'English',
  can_prescribe INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE availability (
  provider_id TEXT NOT NULL REFERENCES providers(user_id), weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_min INTEGER NOT NULL, end_min INTEGER NOT NULL, CHECK (end_min > start_min)
);
CREATE INDEX availability_provider ON availability(provider_id);

CREATE TABLE appointments (
  id TEXT PRIMARY KEY, patient_id TEXT NOT NULL REFERENCES patients(user_id), provider_id TEXT REFERENCES providers(user_id),
  kind TEXT NOT NULL CHECK (kind IN ('now','scheduled')), mode TEXT NOT NULL CHECK (mode IN ('video','audio','chat')),
  status TEXT NOT NULL, urgency TEXT NOT NULL DEFAULT 'routine', reason_enc BLOB NOT NULL,
  starts_at INTEGER, needs_doctor INTEGER NOT NULL DEFAULT 0, triaged_by TEXT REFERENCES users(id), triage_enc BLOB,
  created_at INTEGER NOT NULL, started_at INTEGER, ended_at INTEGER, updated_at INTEGER NOT NULL
);
CREATE INDEX appt_patient ON appointments(patient_id, created_at);
CREATE INDEX appt_provider ON appointments(provider_id, starts_at);
CREATE INDEX appt_status ON appointments(status, starts_at);
-- Two people can tap the same time at the same moment. The database decides who gets it.
CREATE UNIQUE INDEX appt_slot ON appointments(provider_id, starts_at)
  WHERE kind = 'scheduled' AND provider_id IS NOT NULL AND status NOT IN ('cancelled');

CREATE TABLE messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, appointment_id TEXT NOT NULL REFERENCES appointments(id),
  sender_id TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL CHECK (kind IN ('text','image','voice')),
  body_enc BLOB, attachment_id TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX messages_appt ON messages(appointment_id, seq);
CREATE TABLE attachments (
  id TEXT PRIMARY KEY, appointment_id TEXT NOT NULL REFERENCES appointments(id), mime TEXT NOT NULL,
  size INTEGER NOT NULL, data_enc BLOB NOT NULL, created_at INTEGER NOT NULL
);

CREATE TABLE history (
  id TEXT PRIMARY KEY, patient_id TEXT NOT NULL REFERENCES patients(user_id), kind TEXT NOT NULL,
  text_enc BLOB NOT NULL, added_by TEXT NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL,
  removed_at INTEGER, removed_by TEXT REFERENCES users(id)
);
CREATE INDEX history_patient ON history(patient_id);
CREATE TABLE vitals (
  id TEXT PRIMARY KEY, patient_id TEXT NOT NULL REFERENCES patients(user_id), values_enc BLOB NOT NULL,
  taken_by TEXT NOT NULL REFERENCES users(id), taken_at INTEGER NOT NULL
);
CREATE INDEX vitals_patient ON vitals(patient_id, taken_at);
CREATE TABLE notes (
  id TEXT PRIMARY KEY, appointment_id TEXT NOT NULL REFERENCES appointments(id), author_id TEXT NOT NULL REFERENCES users(id),
  body_enc BLOB NOT NULL, disposition TEXT, signed_at INTEGER, updated_at INTEGER NOT NULL, UNIQUE (appointment_id, author_id)
);
CREATE TABLE addenda (
  id TEXT PRIMARY KEY, note_id TEXT NOT NULL REFERENCES notes(id), author_id TEXT NOT NULL REFERENCES users(id),
  text_enc BLOB NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE prescriptions (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, appointment_id TEXT NOT NULL REFERENCES appointments(id),
  patient_id TEXT NOT NULL REFERENCES patients(user_id), prescriber_id TEXT NOT NULL REFERENCES users(id),
  items_enc BLOB NOT NULL, override_enc BLOB, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','dispensed','cancelled')),
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, dispensed_at INTEGER, dispensed_by TEXT
);
CREATE INDEX rx_patient ON prescriptions(patient_id, created_at);
CREATE TABLE follow_ups (
  id TEXT PRIMARY KEY, patient_id TEXT NOT NULL REFERENCES patients(user_id), provider_id TEXT NOT NULL REFERENCES users(id),
  appointment_id TEXT NOT NULL REFERENCES appointments(id), due_date TEXT NOT NULL, reason_enc BLOB NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','cancelled')), created_at INTEGER NOT NULL, closed_at INTEGER
);
CREATE INDEX follow_due ON follow_ups(status, due_date);

CREATE TABLE notifications (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL, body TEXT NOT NULL, link TEXT NOT NULL,
  dedupe TEXT UNIQUE, created_at INTEGER NOT NULL, read_at INTEGER
);
CREATE INDEX notifications_user ON notifications(user_id, created_at);
CREATE TABLE sms_outbox (
  id TEXT PRIMARY KEY, phone TEXT NOT NULL, body_enc BLOB NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX sms_due ON sms_outbox(status, next_at);
CREATE TABLE access_grants (
  user_id TEXT NOT NULL REFERENCES users(id), patient_id TEXT NOT NULL REFERENCES patients(user_id),
  reason_enc BLOB NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX grants_lookup ON access_grants(user_id, patient_id, expires_at);
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor_id TEXT, action TEXT NOT NULL,
  patient_id TEXT, entity_id TEXT, detail TEXT, ip TEXT
);
CREATE INDEX audit_patient ON audit_log(patient_id, at);
CREATE INDEX audit_actor ON audit_log(actor_id, at);
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER notes_signed BEFORE UPDATE ON notes WHEN OLD.signed_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'signed notes cannot change'); END;
CREATE TABLE idempotency (
  user_id TEXT NOT NULL, key TEXT NOT NULL, route TEXT NOT NULL, status INTEGER NOT NULL DEFAULT 0, body_enc BLOB, created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`, `
CREATE TABLE family_links (
  guardian_id TEXT NOT NULL REFERENCES patients(user_id), child_id TEXT NOT NULL REFERENCES patients(user_id), relation TEXT NOT NULL,
  created_at INTEGER NOT NULL, created_by TEXT NOT NULL REFERENCES users(id), ended_at INTEGER, CHECK (guardian_id != child_id)
);
CREATE UNIQUE INDEX family_current ON family_links(guardian_id, child_id) WHERE ended_at IS NULL;
CREATE INDEX family_child ON family_links(child_id);
CREATE TABLE family_codes (child_id TEXT PRIMARY KEY REFERENCES patients(user_id), code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
`, `
ALTER TABLE appointments ADD COLUMN private INTEGER NOT NULL DEFAULT 0;
ALTER TABLE appointments ADD COLUMN private_by TEXT REFERENCES users(id);
-- Entries written during a visit share its privacy, so making the visit private (or not) covers them too.
ALTER TABLE history ADD COLUMN visit_id TEXT REFERENCES appointments(id);
ALTER TABLE history ADD COLUMN private INTEGER NOT NULL DEFAULT 0;
ALTER TABLE vitals ADD COLUMN visit_id TEXT REFERENCES appointments(id);
`, `
-- SQLite cannot change a CHECK, so the table is copied to allow the new 'worker' role. Foreign keys are off while this runs, and checked after.
CREATE TABLE users_new (
  id TEXT PRIMARY KEY, role TEXT NOT NULL CHECK (role IN ('patient','worker','doctor','nurse','admin')),
  name TEXT NOT NULL, phone TEXT UNIQUE, password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1, must_change INTEGER NOT NULL DEFAULT 0,
  totp_enc BLOB, totp_on INTEGER NOT NULL DEFAULT 0, totp_step INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
INSERT INTO users_new (id, role, name, phone, password_hash, active, must_change, totp_enc, totp_on, totp_step, failed, locked_until, created_at)
  SELECT id, role, name, phone, password_hash, active, must_change, totp_enc, totp_on, totp_step, failed, locked_until, created_at FROM users;
DROP TABLE users;
ALTER TABLE users_new RENAME TO users;
CREATE TABLE worker_links (
  worker_id TEXT NOT NULL REFERENCES users(id), patient_id TEXT NOT NULL REFERENCES patients(user_id), created_at INTEGER NOT NULL, ended_at INTEGER
);
CREATE UNIQUE INDEX worker_current ON worker_links(worker_id, patient_id) WHERE ended_at IS NULL;
CREATE INDEX worker_patient ON worker_links(patient_id);
ALTER TABLE appointments ADD COLUMN helper_id TEXT REFERENCES users(id);
CREATE INDEX appt_helper ON appointments(helper_id, patient_id);
`, `
CREATE TABLE problems (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL, text_enc BLOB NOT NULL, device TEXT NOT NULL DEFAULT '',
  written_at INTEGER NOT NULL, created_at INTEGER NOT NULL, done_at INTEGER, done_by TEXT REFERENCES users(id)
);
CREATE INDEX problems_open ON problems(done_at, created_at);
`];

const version = db.pragma('user_version', { simple: true }) as number;
db.pragma('foreign_keys = OFF'); // cannot be switched inside a transaction
for (let i = version; i < migrations.length; i++) {
  db.transaction(() => {
    db.exec(migrations[i]);
    if ((db.pragma('foreign_key_check') as unknown[]).length) throw new Error(`Database update ${i + 1} would break links between records. Nothing was changed.`);
    db.pragma(`user_version = ${i + 1}`);
  })();
}
db.pragma('foreign_keys = ON');

const cache = new Map<string, Database.Statement>();
function prep(sql: string) {
  let s = cache.get(sql);
  if (!s) cache.set(sql, (s = db.prepare(sql)));
  return s;
}
export const one = <T = any>(sql: string, ...args: unknown[]) => prep(sql).get(...args) as T | undefined;
export const all = <T = any>(sql: string, ...args: unknown[]) => prep(sql).all(...args) as T[];
export const run = (sql: string, ...args: unknown[]) => prep(sql).run(...args);
export function insert(table: string, row: Record<string, unknown>) {
  const keys = Object.keys(row);
  return run(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...Object.values(row));
}
export const tx = <T>(fn: () => T): T => db.transaction(fn).immediate();

const DEFAULTS = {
  clinicName: 'KolaCare',
  helpPhone: '',
  /** From this age a child may keep visits private from parents. 0 turns it off for new visits; ones already private stay so. */
  teenPrivacyFrom: 13,
  // 911 is the police line and may go unanswered; 4455 is the public health line. Admins should confirm local ambulance numbers.
  emergency: [{ label: 'Police', number: '911' }, { label: 'Public health line', number: '4455' }] as { label: string; number: string }[],
};
export type Settings = typeof DEFAULTS;
export function getSettings(): Settings {
  const row = one('SELECT value FROM settings WHERE key = ?', 'clinic');
  return { ...DEFAULTS, ...(row ? JSON.parse(row.value) : {}) };
}
export const saveSettings = (s: Settings) =>
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', 'clinic', JSON.stringify(s));
