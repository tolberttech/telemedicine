// npm run ready [-- --sms 0770000000]   Is this server ready for real patients? Changes nothing. Exit code 1 if something must be fixed.
import { existsSync, statfsSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { normalizePhone } from '../shared/constants.ts';
import { checkBackup, listBackups } from '../server/backup.ts';
import { config, isProd } from '../server/config.ts';
import { all, getSettings, one } from '../server/db.ts';

let bad = 0, warn = 0;
const ok = (s: string) => console.log(`  ok    ${s}`);
const fix = (s: string) => { bad++; console.log(`  FIX   ${s}`); };
const look = (s: string) => { warn++; console.log(`  LOOK  ${s}`); };
const test = (good: unknown, yes: string, no: string, how = fix) => (good ? ok(yes) : how(no));
const n = (sql: string, ...a: unknown[]) => one(sql, ...a).n as number;
const port = (host: string, p: number) => new Promise<boolean>((done) => { const s = connect({ host, port: p, timeout: 6000 }, () => { s.destroy(); done(true); }); for (const e of ['error', 'timeout']) s.on(e, () => { s.destroy(); done(false); }); });

console.log('\nServer');
test(isProd, 'Runs in production mode', 'Set NODE_ENV=production');
test(process.env.DATA_KEY, 'DATA_KEY is set. Do you also have a copy of it offline?', 'Set DATA_KEY, and keep a copy offline');
if (!config.publicUrl.startsWith('https://')) fix('Set PUBLIC_URL to an https:// address. Phones refuse the microphone without it');
else {
  try { const r = await fetch(`${config.publicUrl}/api/health`, { signal: AbortSignal.timeout(10_000) }); test(r.ok, `${config.publicUrl} answers`, `${config.publicUrl} answers with an error (${r.status})`); }
  catch (e) { fix(`${config.publicUrl} cannot be reached: ${(e as any).cause?.code ?? (e as Error).message}`); }
}
test(config.trustProxy, 'Real visitor addresses are logged', 'TRUST_PROXY is not 1. Behind Caddy or nginx, everyone would share one sign-in limit', look);
const disk = statfsSync(config.dataDir), free = (disk.bavail * disk.bsize) / 1e9;
test(free > 2, `${free.toFixed(1)} GB of disk is free`, `Only ${free.toFixed(1)} GB of disk is free`);

console.log('\nCalls and text messages');
const turn = config.turnUrls.map((u) => u.match(/^turns?:([^:?]+)(?::(\d+))?/)).find(Boolean);
if (!turn || !config.turnSecret) fix('Set TURN_URLS and TURN_SECRET. Without a relay, calls fail on many mobile networks');
else test(await port(turn[1], Number(turn[2] ?? 3478)), `The call relay ${turn[1]} answers. Prove it with "Test this phone" on a real mobile network`, `The call relay ${turn[1]} does not answer`);
if (!config.smsUrl) look('No text messages. Reminders appear only inside the app, and patients cannot reset their own password');
else {
  const i = process.argv.indexOf('--sms'), to = i > 0 ? normalizePhone(process.argv[i + 1] ?? '') : null;
  if (!to) look('Text messages are set but not tested. Run again with: --sms 0770000000');
  else {
    const r = await fetch(config.smsUrl, { method: 'POST', signal: AbortSignal.timeout(15_000), headers: { 'content-type': 'application/json', authorization: `Bearer ${config.smsToken}` }, body: JSON.stringify({ to, body: `${getSettings().clinicName}: this is a test message.` }) }).catch(() => null);
    test(r?.ok, `Test message accepted for ${to}. Check that it arrives`, `The text message service said no (${r?.status ?? 'no answer'})`);
  }
}

console.log('\nPeople');
test(!one(`SELECT 1 FROM providers WHERE licence_no LIKE 'DEMO-%'`), 'No demo accounts', 'This database has the invented demo people in it. Start with an empty data folder');
const staff = (role: string) => n('SELECT count(*) AS n FROM users WHERE role = ? AND active = 1 AND must_change = 0', role);
test(staff('admin') >= 2, 'Two or more admins', 'Only one admin (or none) has signed in. If they lose their phone, nobody can help', look);
test(n(`SELECT count(*) AS n FROM users u JOIN providers p ON p.user_id = u.id WHERE u.active = 1 AND u.role = 'doctor' AND p.can_prescribe = 1 AND p.licence_no != ''`), 'A doctor can prescribe', 'No doctor can prescribe yet');
test(staff('nurse') + staff('doctor') >= 2, 'Two or more nurses or doctors have signed in', 'Fewer than two nurses or doctors have signed in');
test(staff('worker'), `${staff('worker')} community health worker(s) have signed in`, 'No community health worker has signed in yet', look);
test(n('SELECT count(*) AS n FROM availability a JOIN users u ON u.id = a.provider_id WHERE u.active = 1'), 'Booking hours are set', 'Nobody has set booking hours', look);
const no2fa = all(`SELECT name FROM users WHERE role != 'patient' AND active = 1 AND totp_on = 0`).map((u) => u.name);
test(config.requireStaff2fa, no2fa.length ? `Authenticator codes are required. Still to set up: ${no2fa.join(', ')}` : 'All staff use authenticator codes', 'Set REQUIRE_STAFF_2FA=1');

console.log('\nSafety');
const s = getSettings();
test(s.helpPhone, `Help number shown to patients: ${s.helpPhone}`, 'Add a help phone number in Settings');
test(one(`SELECT 1 FROM settings WHERE key = 'clinic'`), `Emergency numbers saved by an admin: ${s.emergency.map((e) => `${e.label} ${e.number}`).join(', ')}. Has someone called each one?`, 'Nobody has checked and saved the emergency numbers in Settings');
const last = listBackups().at(-1), problem = last && checkBackup(last);
if (!last) fix('No backup yet. The server makes one when it starts, or run: npm run backup');
else if (problem) fix(`The newest backup cannot be used: ${problem}`);
else { const h = Math.round((Date.now() - statSync(last).mtimeMs) / 3_600_000); test(h < 26, `The newest backup is ${h} hours old, whole, and readable with this key. Is it also copied to another place?`, `The newest backup is ${h} hours old`); }
test(existsSync('dist/index.html'), 'The app is built', 'Run: npm run build');

console.log(bad ? `\nNOT READY: ${bad} to fix, ${warn} to look at.\n` : `\nREADY, with ${warn} to look at. Now run "Test this phone" on every phone, on its own network.\n`);
process.exit(bad ? 1 : 0);
