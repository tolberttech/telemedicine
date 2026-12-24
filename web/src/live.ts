import { api, me, online, refresh } from './api.ts';
import { path, say, store } from './store.ts';

// One live connection for messages, call signals and updates. Screens also work without it, just less quickly.
type Handler = (m: any) => void;
const handlers = new Set<Handler>();
export const onLive = (f: Handler) => { handlers.add(f); return () => { handlers.delete(f); }; };
export const live = store(false);

let ws: WebSocket | null = null, tries = 0, retry = 0, lastHeard = 0, wasLive = false;
export function sendLive(m: object) { if (ws?.readyState === 1) { ws.send(JSON.stringify(m)); return true; } return false; }

function connect() {
  clearTimeout(retry);
  const u = me.get();
  if (!u || u.mustChange || u.mustSet2fa || (ws && ws.readyState < 2)) return;
  const sock = (ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`));
  sock.onopen = () => {
    tries = 0; lastHeard = Date.now();
    live.set(true); online.set(true);
    if (wasLive) refresh(); // catch up on anything missed while away
    wasLive = true;
  };
  sock.onmessage = (e) => {
    lastHeard = Date.now();
    const m = JSON.parse(e.data);
    if (m.t === 'notification') { if (path.get() !== m.link.split('?')[0]) say(m.title); // the screen they are on already shows it
      refresh('/notifications', '/follow-ups', '/family', '/outreach'); }
    if (m.t === 'visit') refresh('/visits', '/patients', '/family', '/outreach');
    if (m.t === 'family') refresh();
    if (m.t === 'queue') refresh('/queue');
    handlers.forEach((f) => f(m));
  };
  sock.onclose = (e) => {
    if (ws !== sock) return;
    ws = null; live.set(false);
    if (e.code === 4001) { void api('GET', '/auth/me').catch(() => {}); return; }
    retry = window.setTimeout(connect, Math.min(30_000, 1000 * 2 ** tries++) * (0.7 + Math.random() * 0.6));
  };
}
export function startLive() { connect(); }
export function stopLive() { clearTimeout(retry); wasLive = false; const s = ws; ws = null; s?.close(); live.set(false); }

// Phones often keep a dead connection looking open. If nothing answers for 40 seconds, start again.
setInterval(() => {
  if (!ws || ws.readyState !== 1) return;
  if (Date.now() - lastHeard > 40_000) { const s = ws; ws = null; live.set(false); s.close(); connect(); } else sendLive({ t: 'ping' });
}, 15_000);
addEventListener('online', () => { tries = 0; connect(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { tries = 0; connect(); } });
