// Getting ready for a trial: testing a phone, calling through the relay, reporting a problem with no network.
import assert from 'node:assert/strict';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { after, test } from 'node:test';

// With coturn installed, calls go through a real relay set up like docker-compose.yml. Without it, that test is skipped.
const ip = Object.values(networkInterfaces()).flat().find((i) => i && !i.internal && i.family === 'IPv4')?.address;
const has = !!ip && spawnSync('turnserver', ['--version']).error === undefined, port = 34000 + (process.pid % 900);
let turn: ChildProcess | undefined;
if (has) {
  process.env.TURN_URLS = `turn:${ip}:${port}?transport=udp`; process.env.TURN_SECRET = 'only-for-this-test';
  turn = spawn('turnserver', ['-n', '--use-auth-secret', '--static-auth-secret=only-for-this-test', '--realm=test', '--fingerprint', '--no-cli', '--no-multicast-peers', '--user-quota=12', '--min-port=49160', '--max-port=49400', `--listening-port=${port}`, `--listening-ip=${ip}`, `--relay-ip=${ip}`, '--no-tls', '--no-dtls', '--log-file=stdout', '--pidfile=/dev/null'], { stdio: 'ignore' });
}
after(() => { turn?.kill(); });
const { open, shot } = await import('./helpers.ts');
const small = { width: 320, height: 640 };

test('a phone is tested, and the clinic gets the result', { skip: !has && 'coturn is not installed' }, async () => {
  const w = await open('0770000010', small);
  await w.getByRole('navigation').getByRole('link', { name: 'Profile' }).click();
  await w.getByRole('link', { name: /Test this phone/ }).click();
  await w.getByRole('button', { name: 'Start test' }).click();
  await w.getByRole('button', { name: 'Send results to the clinic' }).waitFor({ timeout: 40_000 });
  const rows = await w.getByRole('listitem').allInnerTexts();
  await shot(w, 'phone-check', true);
  for (const name of ['Network', 'Ringing', 'Microphone', 'Calls']) assert.match(rows.find((r) => r.startsWith(name))!, /Good/, rows.join(' | '));
  await w.getByRole('button', { name: 'Send results to the clinic' }).click();
  await w.getByText('Results sent to the clinic').waitFor();

  await w.goto(new URL('/problem', w.url()).href);
  await w.getByLabel('What went wrong?').selectOption('call');
  await w.context().setOffline(true);
  await w.getByLabel('Tell us what happened').fill('The picture stopped after one minute.');
  await shot(w, 'problem', true);
  await w.getByRole('button', { name: 'Send', exact: true }).click();
  await w.getByText('We will send it when you have signal').waitFor();
  await w.context().setOffline(false);

  const a = await open('0770000001', small);
  await a.getByRole('link', { name: /Problems reported: [12] open/ }).click();
  await a.getByText('The picture stopped after one minute.').waitFor({ timeout: 20_000 }).catch(async () => { await a.reload(); await a.getByText('The picture stopped after one minute.').waitFor(); });
  await shot(a, 'problems-admin', true);
  await a.getByRole('button', { name: 'Solved' }).first().click();
  await a.getByRole('button', { name: 'Open again' }).waitFor();
});

test('a call works when the two phones can only meet through the relay', { skip: !has && 'coturn is not installed' }, async () => {
  const strict = () => { const P = window.RTCPeerConnection; (window as any).RTCPeerConnection = class extends P { constructor(c: RTCConfiguration) { super({ ...c, iceTransportPolicy: 'relay' }); (window as any).pc = this; } }; };
  const [p, d] = await Promise.all([open('0770000004'), open('0770000003')]);
  for (const x of [p, d]) { await x.addInitScript(strict); await x.reload(); await x.getByRole('navigation').waitFor(); }
  await p.getByRole('link', { name: 'See a nurse or doctor now' }).click();
  await p.getByRole('button', { name: 'None of these' }).click();
  await p.getByRole('button', { name: 'Headache' }).click();
  await p.getByRole('radio', { name: /^Video/ }).check();
  await p.getByRole('button', { name: 'Get in line' }).click();
  await d.locator('li', { hasText: 'Martha Dolo' }).getByRole('button', { name: 'Start' }).first().click();
  await d.getByRole('button', { name: 'Video', exact: true }).click();
  await p.getByRole('alertdialog').getByRole('button', { name: 'Video', exact: true }).click();
  for (const x of [p, d]) await x.locator('.call-top small', { hasText: 'used' }).waitFor({ timeout: 20_000 });
  for (const x of [p, d]) {
    const kinds = await x.evaluate(async () => { const s = [...(await (window as any).pc.getStats()).values()], pair = s.find((r: any) => r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded'); return [s.find((r: any) => r.id === pair.localCandidateId).candidateType, s.find((r: any) => r.type === 'inbound-rtp' && r.kind === 'audio')?.packetsReceived > 0]; });
    assert.deepEqual(kinds, ['relay', true], 'sound arrives through the relay');
  }
});
