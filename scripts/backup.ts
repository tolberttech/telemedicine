// Safe to run while the server is live. Clinical fields stay encrypted in the copy; names and phone numbers do not, so protect the file.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../server/config.ts';
import { db } from '../server/db.ts';

const dir = process.argv[2] || join(config.dataDir, 'backups');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const file = join(dir, `clinic-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
await db.backup(file);
console.log(file);
