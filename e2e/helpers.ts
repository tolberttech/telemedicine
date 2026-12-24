// Real browsers, real server, real calls (with a pretend camera and microphone). Run `npm run build` first.
import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before } from 'node:test';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';

export const PORT = 8100 + (process.pid % 800), URL_ = `http://localhost:${PORT}`, PW = 'palm-river-canoe', SHOTS = process.env.SHOTS;
const dir = mkdtempSync(join(tmpdir(), 'kolacare-')), env = { ...process.env, DATA_DIR: dir, PORT: String(PORT), NODE_ENV: 'development' };
let server: ChildProcess, browser: Browser;
const contexts: BrowserContext[] = [], problems: string[] = [];

before(async () => {
  execFileSync('node', ['scripts/seed.ts'], { env });
  server = spawn('node', ['server/index.ts'], { env, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { if (await fetch(`${URL_}/api/health`).then((r) => r.ok, () => false)) break; await new Promise((r) => setTimeout(r, 200)); }
  browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await browser?.close(); server?.kill(); rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(problems, [], 'no screen reported an error');
});

export async function open(phone: string, size = { width: 360, height: 720 }): Promise<Page> {
  const ctx = await browser.newContext({ viewport: size, permissions: ['camera', 'microphone'], hasTouch: size.width < 600, deviceScaleFactor: SHOTS ? 2 : 1 });
  contexts.push(ctx);
  const p = await ctx.newPage();
  p.setDefaultTimeout(6_000);
  p.on('dialog', (d) => d.accept());
  p.on('pageerror', (e) => problems.push(`${phone}: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_INTERNET|WebSocket/.test(m.text())) problems.push(`${phone}: ${m.text()}`); });
  await p.goto(URL_);
  if (phone) {
    await p.getByLabel('Phone number or patient code').fill(phone);
    await p.getByLabel('Password', { exact: true }).fill(PW);
    await p.getByRole('button', { name: 'Sign in' }).click();
    await p.getByRole('navigation').waitFor();
  }
  return p;
}
export async function shot(p: Page, name: string, fullPage = false) {
  const wide = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(wide <= 0, `${name}: page is ${wide}px too wide`);
  if (SHOTS) { await p.waitForTimeout(250); await p.screenshot({ path: join(SHOTS, `${name}.png`), fullPage }); }
}
export const DESK = { width: 1280, height: 850 };
