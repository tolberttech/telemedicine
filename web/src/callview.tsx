import { useEffect, useRef, useState } from 'preact/hooks';
import { answer, call, flipCamera, hangUp, setSmall, toggleCamera, toggleMute } from './call.ts';
import { mb } from './format.ts';
import { go } from './store.ts';
import { Avatar, Icon, type IconName } from './ui.tsx';

function Media({ stream, muted, ...p }: { stream: MediaStream | null; muted?: boolean; class?: string; hidden?: boolean }) {
  const el = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (el.current && el.current.srcObject !== stream) { el.current.srcObject = stream; void el.current.play().catch(() => {}); } }, [stream]);
  return <video ref={el} autoplay playsInline muted={muted} {...p} />;
}
const Btn = ({ icon, label, on, cls = '', ...p }: { icon: IconName; label: string; on?: boolean; cls?: string; onClick: () => void }) => <button type="button" class={`cbtn ${cls}`} aria-pressed={on} {...p}><span><Icon name={icon} /></span>{label}</button>;
const PHASE = { incoming: 'is calling you', preparing: 'Getting your microphone ready…', ringing: 'Ringing…', connecting: 'Connecting…', live: '', reconnecting: 'Weak network. Reconnecting…' };

export function CallView() {
  const c = call.use(), [, tick] = useState(0);
  useEffect(() => { document.body.classList.toggle('in-call', !!c); if (!c) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [!!c]);
  if (!c) return null;
  const secs = c.since ? Math.floor((Date.now() - c.since) / 1000) : 0, showThem = !!c.remote && c.theirCamera && !!c.remote.getVideoTracks().length;
  if (c.phase === 'incoming') return <div class="call" role="alertdialog" aria-label={`${c.name} is calling`}><div class="call-mid"><Avatar name={c.name} /><h2 style={{ fontSize: '1.6rem' }}>{c.name}</h2><p>{c.video ? 'Video call' : 'Voice call'}{c.about && ` about ${c.about}`}</p></div>
    <div class="call-btns"><Btn icon="x" label="Not now" cls="end" onClick={() => hangUp(true)} /><Btn icon="audio" label="Voice only" cls="yes" onClick={() => { go(`/visit/${c.appt}`); void answer(false); }} />{c.video && <Btn icon="video" label="Video" cls="yes" onClick={() => { go(`/visit/${c.appt}`); void answer(true); }} />}</div></div>;
  return <div class={`call desk ${c.small ? 'small' : ''}`} role="region" aria-label={`Call with ${c.name}`}>
    {/* Always mounted: this element also plays the other person's voice. */}
    <Media stream={c.remote} class="them" hidden={!showThem} />
    <div class="call-top"><div><b>{c.name}</b><small class="num">{c.phase === 'live' ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}${c.small ? '' : `, ${mb(c.bytes)} used`}` : PHASE[c.phase]}</small></div><button class="iconbtn" onClick={() => setSmall(!c.small)} aria-label={c.small ? 'Make call bigger' : 'Make call smaller'}><Icon name="small" size={20} /></button></div>
    <div class="call-mid">{!showThem && <><Avatar name={c.name} /><p>{c.phase === 'live' ? (c.theirCamera ? '' : 'Sound only') : PHASE[c.phase]}</p></>}</div>
    {c.local && c.camera && !c.paused && <Media stream={c.local} muted class="mine front" />}
    {c.paused ? <p class="call-tip" role="status">Weak network. Your picture is paused so the sound stays clear.</p> : c.quality === 'weak' && c.phase === 'live' && <p class="call-tip" role="status">Weak network. Try moving near a window or outside.</p>}
    <div class="call-btns"><Btn icon={c.muted ? 'micOff' : 'mic'} label={c.muted ? 'Unmute' : 'Mute'} on={c.muted} onClick={toggleMute} /><Btn icon={c.camera ? 'video' : 'camOff'} label={c.camera ? 'Camera off' : 'Camera on'} on={!c.camera} onClick={() => void toggleCamera()} />{c.camera && <Btn icon="flip" label="Flip" onClick={() => void flipCamera()} />}<Btn icon="chat" label="Chat" onClick={() => { go(`/visit/${c.appt}`); setSmall(true); }} /><Btn icon="x" label="End" cls="end" onClick={() => hangUp()} /></div>
  </div>;
}
