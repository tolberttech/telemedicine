// npm run create-admin -- "Full Name" 0770000000
import { normalizePhone } from '../shared/constants.ts';
import { hashPassword, newId } from '../server/crypto.ts';
import { insert } from '../server/db.ts';
import { tempPassword } from '../server/routes/patients.ts';

const [name, raw] = process.argv.slice(2);
const phone = raw && normalizePhone(raw);
if (!name || !phone) { console.error('Usage: npm run create-admin -- "Full Name" 0770000000'); process.exit(1); }
const password = tempPassword();
insert('users', { id: newId(), role: 'admin', name, phone, password_hash: await hashPassword(password), must_change: 1, created_at: Date.now() });
console.log(`Admin created.\n  Phone:    ${phone}\n  Password: ${password}   (you will be asked to change it)`);
