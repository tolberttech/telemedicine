import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const env = process.env;
const list = (v?: string) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

export const isProd = env.NODE_ENV === 'production';
const dataDir = env.DATA_DIR || './data';

function loadKey(): Buffer {
  if (env.DATA_KEY) {
    const key = Buffer.from(env.DATA_KEY, 'base64');
    if (key.length !== 32) throw new Error('DATA_KEY must be 32 bytes, base64. Make one with: openssl rand -base64 32');
    return key;
  }
  if (isProd) throw new Error('DATA_KEY is required in production. Make one with: openssl rand -base64 32');
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, 'dev.key');
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('base64'), { mode: 0o600 });
  return Buffer.from(readFileSync(file, 'utf8'), 'base64');
}

export const config = {
  port: Number(env.PORT || 8080),
  host: env.HOST || '127.0.0.1',
  dataDir,
  dbFile: env.DB_FILE || join(dataDir, 'clinic.db'),
  key: loadKey(),
  publicUrl: (env.PUBLIC_URL || '').replace(/\/$/, ''),
  secureCookies: isProd && !(env.PUBLIC_URL || '').startsWith('http://'),
  trustProxy: env.TRUST_PROXY === '1',
  requireStaff2fa: env.REQUIRE_STAFF_2FA === '1',
  turnUrls: list(env.TURN_URLS),
  turnSecret: env.TURN_SECRET || '',
  stunUrls: list(env.STUN_URLS),
  /** How many daily copies of the database to keep. 0 turns them off. On by default in production. */
  backupKeep: Number(env.BACKUP_KEEP ?? (isProd ? 14 : 0)) || 0,
  backupDir: env.BACKUP_DIR || join(dataDir, 'backups'),
  smsUrl: env.SMS_WEBHOOK_URL || '',
  smsToken: env.SMS_WEBHOOK_TOKEN || '',
};
