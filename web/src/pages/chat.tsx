import { useEffect, useRef, useState } from 'preact/hooks';
import { api, load, me, outbox, refresh, save, sendOrKeep } from '../api.ts';
import { time } from '../format.ts';
import { live, onLive } from '../live.ts';
import { say } from '../store.ts';
import { attempt, Button, Icon } from '../ui.tsx';

interface Msg { seq: number; id: string; from: string; name?: string; kind: 'text' | 'image' | 'voice'; text: string | null; file: string | null; at: number }

/** Phone photos are 3 to 8 MB. This makes them about 100 kB, still clear enough to judge a rash or a wound. */
async function shrink(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height); // redrawing also drops the photo's hidden location data
    return await new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('no image'))), 'image/jpeg', 0.7));
  } finally { URL.revokeObjectURL(url); }
}
const MAX_SECONDS = 120;
function useRecorder(onDone: (b: Blob) => void) {
  const rec = useRef<MediaRecorder | null>(null), keep = useRef(true), [secs, setSecs] = useState(-1);
  useEffect(() => { if (secs < 0) return; const t = setTimeout(() => (secs >= MAX_SECONDS ? stop(true) : setSecs(secs + 1)), 1000); return () => clearTimeout(t); }, [secs]);
  useEffect(() => () => stop(false), []);
  async function start() {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, noiseSuppression: true, echoCancellation: true } });
      const mime = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported(m));
      const r = new MediaRecorder(s, { mimeType: mime, audioBitsPerSecond: 16_000 }), parts: Blob[] = [];
      r.ondataavailable = (e) => parts.push(e.data);
      r.onstop = () => { s.getTracks().forEach((t) => t.stop()); setSecs(-1); if (keep.current && parts.length) onDone(new Blob(parts, { type: r.mimeType.split(';')[0] })); };
      rec.current = r; keep.current = true; r.start(); setSecs(0);
    } catch { say('Please allow the microphone to record a voice note.', true); }
  }
  function stop(send: boolean) { keep.current = send; if (rec.current?.state === 'recording') rec.current.stop(); }
  return { secs, start, stop };
}

export function Chat({ visit, other }: { visit: any; other: string }) {
  const uid = me.get()!.id, url = `/visits/${visit.id}/messages`, key = `${uid}:${url}`;
  const [msgs, setMsgs] = useState<Msg[]>([]), [text, setText] = useState(''), [shown, setShown] = useState<Set<string>>(new Set());
  const list = useRef<Msg[]>([]), end = useRef<HTMLDivElement>(null), photo = useRef<HTMLInputElement>(null);
  const isLive = live.use(), waiting = outbox.use().filter((w) => w.url === url || w.url === `/visits/${visit.id}/files`);
  const add = (more: Msg[]) => {
    const have = new Set(list.current.map((m) => m.id)), extra = more.filter((m) => !have.has(m.id));
    if (!extra.length) return;
    list.current = [...list.current, ...extra].sort((a, b) => a.seq - b.seq);
    setMsgs(list.current);
    void save('cache', key, list.current);
  };
  // Ask only for messages after the last one we have. On 2G, re-downloading a conversation is expensive.
  const catchUp = () => api<Msg[]>('GET', `${url}?after=${list.current.at(-1)?.seq ?? 0}`).then(add, () => {});
  useEffect(() => {
    void load<Msg[]>('cache', key).then((c) => { if (c) add(c); void catchUp(); });
    void load<string>('drafts', key).then((d) => d && setText(d));
    return onLive((m) => { if (m.t === 'message' && m.appt === visit.id) { if (m.message.seq > (list.current.at(-1)?.seq ?? 0) + 1) void catchUp(); add([m.message]); } if (m.t === 'hello') void catchUp(); });
  }, [visit.id]);
  useEffect(() => { if (isLive) return; const t = setInterval(() => !document.hidden && catchUp(), 12_000); return () => clearInterval(t); }, [isLive]);
  useEffect(() => { void catchUp(); }, [waiting.length]);
  useEffect(() => { end.current?.parentElement?.scrollTo(0, 1e9); }, [msgs.length, waiting.length]);

  const send = () => attempt(async () => {
    const t = text.trim();
    if (!t) return;
    setText(''); void save('drafts', key, '');
    try { const r = await sendOrKeep<Msg>('POST', url, { text: t }, t); if (r.sent) add([r.data]); }
    catch (e) { setText(t); refresh('/visits'); throw e; }
  });
  const sendFile = (b: Blob, label: string) => attempt(async () => { const r = await sendOrKeep<Msg>('POST', `/visits/${visit.id}/files`, b, label); if (r.sent) add([r.data]); });
  const rec = useRecorder((b) => void sendFile(b, 'Voice note'));
  const closed = !['booked', 'waiting', 'in_progress'].includes(visit.status), canWrite = !closed && (me.get()?.role === 'patient' || visit.provider?.id === uid);

  if (closed && !msgs.length) return null;
  return <section class={`chat ${closed ? 'closed' : ''}`} aria-label="Messages">
    <div class="msgs" role="log">
      {!msgs.length && !waiting.length && <p class="sys">Write to {other}, or tap the microphone and talk.</p>}
      {msgs.map((m) => <div key={m.id} class={`msg ${m.from === uid ? 'me' : ''}`}>
        {m.kind === 'text' ? m.text : m.kind === 'voice' ? <audio controls preload="none" src={`/api/files/${m.file}`} aria-label="Voice note" />
          : shown.has(m.id) ? <img src={`/api/files/${m.file}`} alt="Photo sent in this visit" /> : <Button kind="soft" icon="camera" onClick={() => setShown(new Set([...shown, m.id]))}>Show photo</Button>}
        <small>{m.from !== uid && m.name && m.name !== other && `${m.name}, `}{time(m.at)}</small></div>)}
      {waiting.map((w) => <div key={w.id} class="msg me wait">{w.label}<small>{w.error ? `Not sent: ${w.error}` : 'Waiting for network'}</small></div>)}
      <div ref={end} />
    </div>
    {canWrite && <div class="compose">
      {rec.secs >= 0 ? <><button class="iconbtn" onClick={() => rec.stop(false)} aria-label="Delete recording"><Icon name="x" /></button><div class="recording" role="status"><span class="dot" />Recording {Math.floor(rec.secs / 60)}:{String(rec.secs % 60).padStart(2, '0')}</div><button class="iconbtn go" onClick={() => rec.stop(true)} aria-label="Send voice note"><Icon name="send" /></button></>
        : <><button class="iconbtn" onClick={() => photo.current?.click()} aria-label="Send a photo"><Icon name="camera" /></button>
          <input ref={photo} type="file" accept="image/*" hidden onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f) shrink(f).then((b) => sendFile(b, 'Photo'), () => say('That photo could not be opened. Try another.', true)); }} />
          <textarea rows={1} aria-label="Message" placeholder="Message" value={text} maxLength={4000} onInput={(e) => { setText(e.currentTarget.value); void save('drafts', key, e.currentTarget.value); }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && matchMedia('(hover: hover)').matches) { e.preventDefault(); void send(); } }} />
          {text.trim() ? <button class="iconbtn go" onClick={send} aria-label="Send"><Icon name="send" /></button> : <button class="iconbtn" onClick={rec.start} aria-label="Record a voice note"><Icon name="mic" /></button>}</>}
    </div>}
  </section>;
}
