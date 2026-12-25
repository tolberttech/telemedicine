import assert from 'node:assert/strict';
import { closeSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { patient, staff } from './helpers.ts';
const { all } = await import('../server/db.ts');
const { checkBackup, dailyBackup, listBackups, makeBackup } = await import('../server/backup.ts');

const dir = mkdtempSync(join(tmpdir(), 'kolacare-backup-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const HOUR = 3_600_000;

test('anyone signed in can report a problem; only admins read them', async () => {
  const w = await staff('worker'), a = await staff('admin'), p = await patient();
  const sent = Date.now() - 5 * HOUR, body = { kind: 'call', text: 'WORDSOFREPORT the call dropped', device: 'Android 9', writtenAt: sent };
  const one = await w.post('/problems', body, { 'idempotency-key': 'same-report-key-1' }), two = await w.post('/problems', body, { 'idempotency-key': 'same-report-key-1' });
  assert.equal(one.status, 200, JSON.stringify(one.body));
  assert.equal(two.body.id, one.body.id, 'sending twice on a bad line makes one report');
  assert.equal((await p.post('/problems', { kind: 'nonsense', text: 'x' })).status, 400);
  assert.equal((await p.post('/problems', { kind: 'other', text: '' })).status, 400);
  for (const c of [w, p, await staff('nurse'), await staff('doctor')]) {
    assert.equal((await c.get('/admin/problems')).status, 403);
    assert.equal((await c.post(`/admin/problems/${one.body.id}/done`, { done: true })).status, 403);
  }
  const row = (await a.get('/admin/problems')).body.find((x: any) => x.id === one.body.id);
  assert.equal(row.text, body.text);
  assert.equal(row.writtenAt, sent, 'keeps the time it was written, not the time it arrived');
  assert.equal(row.phone, w.phone);
  assert.ok(!Buffer.from(all('SELECT text_enc FROM problems')[0].text_enc).includes('WORDSOFREPORT'), 'stored encrypted');
  await a.post(`/admin/problems/${one.body.id}/done`, { done: true });
  assert.ok((await a.get('/admin/problems')).body.find((x: any) => x.id === one.body.id).doneAt);
  assert.equal((await a.post('/admin/problems/nothing/done', { done: true })).status, 404);
});

test('makes one good copy a day, keeps the newest, and leaves other files alone', async () => {
  await patient();
  writeFileSync(join(dir, 'my-notes.db'), 'mine');
  const day = Date.UTC(2026, 0, 1);
  for (let i = 0; i < 5; i++) {
    const f = await dailyBackup(day + i * 24 * HOUR, 3, dir);
    assert.ok(f);
    utimesSync(f, new Date(day + i * 24 * HOUR), new Date(day + i * 24 * HOUR));
    assert.equal(await dailyBackup(day + i * 24 * HOUR + HOUR, 3, dir), null, 'not twice in one day');
  }
  const kept = listBackups(dir);
  assert.deepEqual(kept.map((f) => f.match(/2026-01-0\d/)![0]), ['2026-01-03', '2026-01-04', '2026-01-05']);
  assert.equal(readFileSync(join(dir, 'my-notes.db'), 'utf8'), 'mine');
  assert.equal(checkBackup(kept[0]), null);
  assert.equal(statSync(kept[0]).mode & 0o077, 0, 'only the server can read the file');
  assert.equal(readdirSync(dir).length, 4, 'no half-written files left');
  assert.equal(await dailyBackup(day + 99 * 24 * HOUR, 0, dir), null, 'can be turned off');
});

test('notices a damaged copy, and a copy the key cannot read', async () => {
  const f = await makeBackup(dir, Date.UTC(2026, 5, 1));
  const h = openSync(f, 'r+'); writeSync(h, Buffer.alloc(statSync(f).size - 4096, 9), 0, undefined, 4096); closeSync(h);
  assert.ok(checkBackup(f));
  const g = await makeBackup(dir, Date.UTC(2026, 5, 2));
  const Database = (await import('better-sqlite3')).default, copy = new Database(g);
  copy.prepare('UPDATE patients SET private_enc = zeroblob(60)').run(); copy.close();
  assert.ok(checkBackup(g));
  assert.ok(checkBackup(join(dir, 'missing.db')));
});
