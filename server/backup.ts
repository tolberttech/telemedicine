import Database from 'better-sqlite3';
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.ts';
import { open } from './crypto.ts';
import { db } from './db.ts';

// Clinical fields stay encrypted in the copy. Names and phone numbers do not, so protect the files.
const OURS = /^clinic-[\dTZ-]+\.db$/;

export async function makeBackup(dir = config.backupDir, now = Date.now()) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `clinic-${new Date(now).toISOString().replace(/[:.]/g, '-')}.db`), part = `${file}.part`;
  await db.backup(part);
  chmodSync(part, 0o600);
  const copy = new Database(part); copy.pragma('journal_mode = DELETE'); copy.close(); // one file, with no helper files beside it
  renameSync(part, file); // a half-written copy never looks like a good one
  return file;
}
export const listBackups = (dir = config.backupDir) => (existsSync(dir) ? readdirSync(dir).filter((f) => OURS.test(f)).sort().map((f) => join(dir, f)) : []);

/** One copy a day, checked before older ones are removed. */
export async function dailyBackup(now = Date.now(), keep = config.backupKeep, dir = config.backupDir) {
  if (!keep) return null;
  const last = listBackups(dir).at(-1);
  if (last && now - statSync(last).mtimeMs < 23 * 3_600_000) return null;
  const file = await makeBackup(dir, now);
  const problem = checkBackup(file);
  if (problem) throw new Error(`Backup ${file} cannot be used: ${problem}`);
  for (const old of listBackups(dir).slice(0, -keep)) rmSync(old);
  return file;
}

/** Opens a copy the way a rescue would: is it whole, and can today's key read it? Returns what is wrong, or null. */
export function checkBackup(file: string): string | null {
  let copy: Database.Database | undefined;
  try {
    copy = new Database(file, { readonly: true, fileMustExist: true });
    const state = copy.pragma('integrity_check', { simple: true });
    if (state !== 'ok') return String(state);
    const row = copy.prepare('SELECT private_enc FROM patients WHERE private_enc IS NOT NULL ORDER BY rowid DESC LIMIT 1').get() as any;
    if (row) open(row.private_enc, 'patient');
    return null;
  } catch (e) { return (e as Error).message; } finally { copy?.close(); }
}
