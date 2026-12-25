import { useEffect, useRef, useState } from 'preact/hooks';
import { PROBLEMS } from '../../../shared/constants.ts';
import { api, me, sendOrKeep } from '../api.ts';
import { live } from '../live.ts';
import { go, say, sharedPhone } from '../store.ts';
import { Area, Button, Card, FormError, Icon, Notice, Page, Select, useForm } from '../ui.tsx';

/** Enough to know which phones struggle. Nothing that identifies the person. */
function device() {
  const n = navigator as any, ua = navigator.userAgent, c = n.connection;
  return [ua.match(/Android [\d.]+|iPhone OS [\d_]+|Windows NT|Mac OS X/)?.[0], ua.match(/(?:Chrome|Firefox|Version)\/[\d]+/)?.[0], n.deviceMemory && `${n.deviceMemory} GB memory`, `${screen.width}x${screen.height}`, c?.effectiveType && `network ${c.effectiveType}`].filter(Boolean).join(', ');
}
const back = () => (me.get()?.role === 'admin' ? '/settings' : '/profile');

function Report() {
  const form = useForm(async (v) => {
    const r = await sendOrKeep('POST', '/problems', { ...v, device: device(), writtenAt: Date.now() }, 'Problem report');
    say(r.sent ? 'Thank you. The clinic can see your report.' : 'Saved. We will send it when you have signal.'); go(back(), true);
  });
  return <Page title="Report a problem" back={back()} narrow><Notice tone="warn"><b>Feeling very sick? Do not use this page.</b><span>Go to the nearest clinic or hospital. Nobody reads this page in an emergency.</span></Notice>
    <form class="stack" onSubmit={form.submit}><Card><Select label="What went wrong?" name="kind" required blank="Choose one" options={Object.fromEntries(Object.entries(PROBLEMS).filter(([k]) => k !== 'check'))} /><Area label="Tell us what happened" name="text" required rows={4} maxLength={1000} hint="What did you try to do? What did you see? Do not write names of patients or anything about health." /></Card><FormError form={form} /><Button type="submit" big wide busy={form.busy}>Send</Button></form></Page>;
}

type State = 'wait' | 'run' | 'good' | 'weak' | 'bad';
interface Step { name: string; state: State; note: string }
const wait = (ms: number) => new Promise<void>((ok) => { setTimeout(ok, ms); });

/** Is the server near enough, and is the line wide enough for sound? */
async function network(): Promise<[State, string]> {
  const times: number[] = [];
  for (let i = 0; i < 4; i++) { const t = performance.now(); try { await api('GET', '/health'); } catch { return ['bad', 'No network. The app still works, and sends later.']; } times.push(performance.now() - t); }
  const ms = Math.round(times.slice(1).sort((a, b) => a - b)[1]);
  return ms < 600 ? ['good', `Answers in ${ms} ms`] : ms < 1500 ? ['weak', `Slow: ${ms} ms. Voice may lag. Chat works.`] : ['bad', `Very slow: ${ms} ms. Use chat.`];
}
async function updates(): Promise<[State, string]> {
  for (let i = 0; i < 20 && !live.get(); i++) await wait(250);
  return live.get() ? ['good', 'Calls can ring here'] : ['bad', 'This network blocks live updates, so calls will not ring. Try another network.'];
}
async function microphone(): Promise<[State, string]> {
  let s: MediaStream;
  try { s = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (e: any) { return ['bad', e?.name === 'NotAllowedError' ? 'Not allowed. Tap the lock next to the web address, then Permissions.' : 'No microphone found.']; }
  const ctx = new AudioContext();
  try {
    await ctx.resume().catch(() => {});
    const a = ctx.createAnalyser(), d = new Uint8Array(a.fftSize); ctx.createMediaStreamSource(s).connect(a);
    let top = 0;
    for (let i = 0; i < 40 && top < 12; i++) { await wait(100); a.getByteTimeDomainData(d); for (const x of d) top = Math.max(top, Math.abs(x - 128)); }
    return top >= 4 ? ['good', 'We can hear you'] : ['weak', 'Allowed, but we heard nothing. Speak while the test runs, and check that nothing covers the microphone.'];
  } finally { s.getTracks().forEach((t) => t.stop()); void ctx.close(); }
}
/** Two ends of a call on this phone, allowed to meet only through the relay: exactly what happens on a strict mobile network. */
async function relay(): Promise<[State, string]> {
  let iceServers: RTCIceServer[];
  try { ({ iceServers } = await api('GET', '/ice')); } catch { return ['bad', 'No network.']; }
  if (!iceServers.some((s) => [s.urls].flat().some((u) => u.startsWith('turn')))) return ['bad', 'The clinic has not set up its call relay. Calls will fail on many mobile networks.'];
  const [a, b] = [0, 1].map(() => new RTCPeerConnection({ iceServers, iceTransportPolicy: 'relay' })), t = performance.now();
  try {
    a.onicecandidate = (e) => { if (e.candidate) void b.addIceCandidate(e.candidate).catch(() => {}); };
    b.onicecandidate = (e) => { if (e.candidate) void a.addIceCandidate(e.candidate).catch(() => {}); };
    const ch = a.createDataChannel('test');
    b.ondatachannel = (e) => { e.channel.onmessage = (m) => e.channel.send(m.data); };
    const echoed = new Promise<number>((ok) => { let sent = 0; ch.onopen = () => { sent = performance.now(); ch.send('hello'); }; ch.onmessage = () => ok(performance.now() - sent); });
    await a.setLocalDescription(await a.createOffer()); await b.setRemoteDescription(a.localDescription!);
    await b.setLocalDescription(await b.createAnswer()); await a.setRemoteDescription(b.localDescription!);
    const ms = await Promise.race([echoed, wait(15_000).then(() => -1)]);
    if (ms < 0) return ['bad', 'This network cannot reach the call relay. Try another network, or use chat.'];
    return ms > 1200 ? ['weak', `Connected, but slow (${Math.round(ms)} ms). Use voice, not video.`] : ['good', `Connected in ${((performance.now() - t) / 1000).toFixed(1)} seconds`];
  } finally { a.close(); b.close(); }
}
async function storage(): Promise<[State, string]> {
  if (sharedPhone.get()) return ['weak', 'You chose "Other people use this phone", so nothing is kept when the app closes.'];
  const ok = !!navigator.serviceWorker?.controller;
  const e = await navigator.storage?.estimate?.().catch(() => undefined), free = e?.quota ? (e.quota - (e.usage ?? 0)) / 1_048_576 : undefined;
  if (free !== undefined && free < 20) return ['weak', 'Almost full. Delete some photos or apps.'];
  return ok ? ['good', 'The app opens without network'] : ['weak', 'Not ready yet. Close the app, open it again, then repeat this test.'];
}
const TESTS: [string, () => Promise<[State, string]>][] = [['Network', network], ['Ringing', updates], ['Microphone', microphone], ['Calls', relay], ['Works without network', storage]];
const WORD: Record<State, string> = { wait: 'Not tested', run: 'Testing', good: 'Good', weak: 'Take care', bad: 'Problem' };

function Check() {
  const [steps, setSteps] = useState<Step[]>(TESTS.map(([name]) => ({ name, state: 'wait', note: '' }))), [busy, setBusy] = useState(false), gone = useRef(false);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);
  const done = steps.every((s) => !['wait', 'run'].includes(s.state));
  const start = async () => {
    setBusy(true); setSteps(TESTS.map(([name]) => ({ name, state: 'wait', note: '' })));
    for (const [i, [, run]] of TESTS.entries()) {
      const put = (state: State, note: string) => setSteps((p) => p.map((s, j) => (j === i ? { ...s, state, note } : s)));
      put('run', i === 2 ? 'Say "one, two, three" now' : '');
      try { put(...(await run())); } catch { put('bad', 'This phone cannot do this test.'); }
      if (gone.current) return;
    }
    setBusy(false);
  };
  const send = useForm(async () => { const r = await sendOrKeep('POST', '/problems', { kind: 'check', text: steps.map((s) => `${s.name}: ${WORD[s.state]}. ${s.note}`).join('\n').slice(0, 1000), device: device(), writtenAt: Date.now() }, 'Phone check'); say(r.sent ? 'Results sent to the clinic' : 'Saved. We will send it when you have signal.'); go(back(), true); });
  return <Page title="Test this phone" back={back()} narrow><p>Do this in the place where you will use the app. It takes about 20 seconds and very little data.</p>
    <Card><ul class="list" aria-live="polite">{steps.map((s) => <li class="item" key={s.name}><Icon name={s.state === 'good' ? 'check' : s.state === 'bad' ? 'x' : s.state === 'weak' ? 'alert' : 'clock'} /><div><b>{s.name}</b>{s.note && <p>{s.note}</p>}</div><span class={`tag ${{ good: 'good', weak: 'warn', bad: 'bad', run: 'info', wait: '' }[s.state]}`}>{WORD[s.state]}</span></li>)}</ul></Card>
    {done && !busy && <Button big wide busy={send.busy} onClick={() => void send.run()}>Send results to the clinic</Button>}<FormError form={send} />
    <Button big wide kind={done ? 'soft' : 'main'} busy={busy} onClick={() => void start()}>{done ? 'Test again' : 'Start test'}</Button></Page>;
}
export const Trouble = ({ p }: { p: string }) => (p === '/check' ? <Check /> : <Report />);
