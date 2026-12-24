import { api, me } from './api.ts';
import { onLive, sendLive } from './live.ts';
import { dataSaver, say, store } from './store.ts';

export interface CallState {
  appt: string; phase: 'incoming' | 'preparing' | 'ringing' | 'connecting' | 'live' | 'reconnecting';
  name: string; about?: string; video: boolean; muted: boolean; camera: boolean;
  /** Our picture was paused to protect the sound. */
  paused: boolean;
  theirCamera: boolean; quality: 'good' | 'weak'; bytes: number; since: number;
  local: MediaStream | null; remote: MediaStream | null; small: boolean;
}
export const call = store<CallState | null>(null);
const patch = (p: Partial<CallState>) => { const c = call.get(); if (c) call.set({ ...c, ...p }); };

// Video steps. Sound always wins: on a poor line the picture shrinks, then stops, before the voice breaks up.
const STEPS = [
  null, // sound only
  { maxBitrate: 90_000, scaleResolutionDownBy: 2, maxFramerate: 10 },
  { maxBitrate: 220_000, scaleResolutionDownBy: 1.5, maxFramerate: 15 },
  { maxBitrate: 500_000, scaleResolutionDownBy: 1, maxFramerate: 20 },
];

let pc: RTCPeerConnection | null = null;
let offerer = false, step = 2, bad = 0, good = 0, facing: 'user' | 'environment' = 'user', totalBytes = 0, lastBytes = 0;
let pending: RTCIceCandidateInit[] = [];
let statTimer = 0, giveUp = 0, ringTimer = 0;
let lock: { release(): Promise<void> } | null = null;
let work: Promise<unknown> = Promise.resolve();
/** Offers, answers and candidates must be handled one at a time, in order. */
const inOrder = (fn: () => Promise<unknown>) => { work = work.then(fn).catch((e) => console.warn('call:', e)); };

const VIDEO = () => ({ width: { ideal: 480 }, height: { ideal: 360 }, frameRate: { max: 20 }, facingMode: facing });
async function getMedia(video: boolean) {
  const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
  try { return await navigator.mediaDevices.getUserMedia({ audio, video: video && VIDEO() }); }
  catch (e: any) {
    // No camera, or camera refused: a voice call is still a visit.
    if (video) { try { const s = await navigator.mediaDevices.getUserMedia({ audio }); say('Camera is not available. Using sound only.'); return s; } catch { /* fall through */ } }
    say(e?.name === 'NotAllowedError' ? 'Please allow the microphone: tap the lock next to the web address, then Permissions.' : 'We could not use your microphone. You can still chat.', true);
    return null;
  }
}

// --- Ringing
let audio: AudioContext | null = null;
function ring(on: boolean) {
  clearInterval(ringTimer);
  if (!on) { try { navigator.vibrate?.(0); } catch { /* not supported */ } return; }
  const beep = () => {
    try {
      audio ??= new AudioContext();
      for (const [f, at] of [[520, 0], [660, 0.25]]) {
        const o = audio.createOscillator(), g = audio.createGain();
        o.frequency.value = f; o.connect(g).connect(audio.destination);
        g.gain.setValueAtTime(0.2, audio.currentTime + at); g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + at + 0.4);
        o.start(audio.currentTime + at); o.stop(audio.currentTime + at + 0.45);
      }
      navigator.vibrate?.([400, 200, 400]);
    } catch { /* sound is blocked until the person touches the screen */ }
  };
  beep();
  ringTimer = window.setInterval(beep, 2500);
}

// --- Starting and answering
const fresh = (appt: string, name: string, video: boolean, phase: CallState['phase']): CallState =>
  ({ appt, name, video, phase, muted: false, camera: video, paused: false, theirCamera: video, quality: 'good', bytes: 0, since: 0, local: null, remote: null, small: false });

export async function startCall(appt: string, name: string, video: boolean) {
  if (call.get()) return;
  totalBytes = lastBytes = 0; facing = 'user';
  call.set(fresh(appt, name, video, 'preparing'));
  const local = await getMedia(video);
  if (!local || !call.get()) { local?.getTracks().forEach((t) => t.stop()); call.set(null); return; }
  patch({ local, camera: !!local.getVideoTracks().length });
  if (!sendLive({ t: 'call:start', appt, video })) { say('No network for a call right now. Try chat.', true); finish(); return; }
  patch({ phase: 'ringing' });
  void stayAwake();
}
export async function answer(video: boolean) {
  const c = call.get();
  if (!c || c.phase !== 'incoming') return;
  ring(false);
  totalBytes = lastBytes = 0; facing = 'user';
  patch({ phase: 'preparing' });
  const local = await getMedia(video);
  if (!local || !call.get()) { local?.getTracks().forEach((t) => t.stop()); if (call.get()) hangUp(true); return; }
  patch({ local, camera: !!local.getVideoTracks().length, phase: 'connecting' });
  sendLive({ t: 'call:join', appt: c.appt });
  void stayAwake();
}
export function hangUp(decline = false) {
  const c = call.get();
  if (c) sendLive({ t: decline ? 'call:decline' : 'call:end', appt: c.appt });
  finish();
}
function finish() {
  ring(false);
  clearInterval(statTimer); clearTimeout(giveUp);
  pc?.close(); pc = null; pending = [];
  call.get()?.local?.getTracks().forEach((t) => t.stop());
  void lock?.release().catch(() => {}); lock = null;
  call.set(null);
}
async function stayAwake() { try { lock = await (navigator as any).wakeLock?.request('screen') ?? null; } catch { /* low battery */ } }
document.addEventListener('visibilitychange', () => { if (!document.hidden && pc) void stayAwake(); });

// --- Connecting
const signal = (data: object) => { const c = call.get(); if (c) sendLive({ t: 'signal', appt: c.appt, data }); };
/** Ask for speech-quality Opus with error recovery, and silence that costs almost nothing. */
const thrifty = (sdp: string) => {
  const id = sdp.match(/a=rtpmap:(\d+) opus/)?.[1];
  return id ? sdp.replace(new RegExp(`(a=fmtp:${id} [^\r\n]*)`), '$1;usedtx=1;maxaveragebitrate=20000;stereo=0') : sdp;
};
async function describe(kind: 'offer' | 'answer', restart = false) {
  if (!pc) return;
  const d = kind === 'offer' ? await pc.createOffer({ iceRestart: restart }) : await pc.createAnswer();
  await pc.setLocalDescription(d);
  signal({ sdp: { type: d.type, sdp: thrifty(d.sdp!) } });
}

async function connectPeer(isOfferer: boolean) {
  const c = call.get();
  if (!c?.local) return;
  pc?.close(); pending = []; clearInterval(statTimer);
  offerer = isOfferer; bad = good = 0; lastBytes = 0;
  step = !c.camera ? 0 : dataSaver.get() ? 1 : 2;
  patch({ phase: 'connecting', remote: null });
  waitOrGiveUp();
  const { iceServers } = await api('GET', '/ice').catch(() => ({ iceServers: [] }));
  if (!call.get()) return;
  const peer = (pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' }));
  const remote = new MediaStream();
  peer.ontrack = (e) => { remote.addTrack(e.track); patch({ remote: new MediaStream(remote.getTracks()) }); };
  peer.onicecandidate = (e) => { if (e.candidate) signal({ ice: e.candidate.toJSON() }); };
  peer.onconnectionstatechange = () => {
    if (peer !== pc) return;
    if (peer.connectionState === 'connected') {
      clearTimeout(giveUp);
      patch({ phase: 'live', since: call.get()?.since || Date.now() });
      clearInterval(statTimer);
      statTimer = window.setInterval(() => void watchQuality(peer), 3000);
      signal({ camera: call.get()?.camera && !call.get()?.paused });
    } else if (peer.connectionState === 'disconnected' || peer.connectionState === 'failed') {
      patch({ phase: 'reconnecting', quality: 'weak' });
      waitOrGiveUp();
      if (peer.connectionState === 'failed') { if (offerer) inOrder(() => describe('offer', true)); else signal({ restart: true }); }
    }
  };
  if (offerer) {
    // Always make room for video, so either side can turn a camera on later without a new negotiation.
    const [a, v] = [c.local.getAudioTracks()[0], c.local.getVideoTracks()[0]];
    peer.addTransceiver(a, { direction: 'sendrecv' });
    peer.addTransceiver(v ?? 'video', { direction: 'sendrecv' });
    await describe('offer');
    await applyStep();
  }
}
function waitOrGiveUp() {
  clearTimeout(giveUp);
  giveUp = window.setTimeout(() => { say('The network is too weak for a call right now. Please use chat.', true); hangUp(); }, 45_000);
}
async function onSignal(d: any) {
  if ('camera' in d) return patch({ theirCamera: !!d.camera });
  if (!pc) return;
  if (d.restart && offerer) return describe('offer', true);
  if (d.ice) { if (pc.remoteDescription) await pc.addIceCandidate(d.ice).catch(() => {}); else pending.push(d.ice); }
  if (d.sdp) {
    await pc.setRemoteDescription(d.sdp);
    if (d.sdp.type === 'offer') {
      const local = call.get()?.local;
      for (const t of pc.getTransceivers()) {
        t.direction = 'sendrecv';
        const track = local?.getTracks().find((x) => x.kind === t.receiver.track.kind) ?? null;
        if (t.sender.track !== track) await t.sender.replaceTrack(track);
      }
      await describe('answer');
      await applyStep();
    }
    for (const i of pending.splice(0)) await pc.addIceCandidate(i).catch(() => {});
  }
}

// --- Adapting to the line
const videoSender = () => pc?.getTransceivers().find((t) => t.receiver.track.kind === 'video')?.sender;
async function applyStep() {
  const s = videoSender();
  if (!s?.track) return;
  const p = s.getParameters();
  if (!p.encodings?.length) return;
  const level = STEPS[step];
  p.encodings[0] = { ...p.encodings[0], active: !!level, ...(level ?? {}) };
  await s.setParameters(p).catch(() => {});
}
async function watchQuality(peer: RTCPeerConnection) {
  if (peer !== pc) return;
  let loss = 0, rtt = 0, room = Infinity, bytes = 0;
  (await peer.getStats()).forEach((r: any) => {
    if (r.type === 'remote-inbound-rtp') { loss = Math.max(loss, r.fractionLost ?? 0); rtt = Math.max(rtt, r.roundTripTime ?? 0); }
    if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') { room = r.availableOutgoingBitrate ?? Infinity; bytes += (r.bytesSent ?? 0) + (r.bytesReceived ?? 0); }
  });
  if (bytes < lastBytes) lastBytes = 0;
  totalBytes += bytes - lastBytes; lastBytes = bytes;
  const need = STEPS[step]?.maxBitrate ?? 0;
  const poor = loss > 0.08 || rtt > 1.2 || (need > 0 && room < need * 0.7);
  if (poor) { bad++; good = 0; } else { good++; bad = 0; }
  const c = call.get();
  if (c?.camera) {
    const top = dataSaver.get() ? 1 : 3;
    const before = step;
    if (bad >= 2 && step > 0) { step--; bad = 0; }
    else if (step < top && good >= (step === 0 ? 10 : 5)) { step++; good = 0; }
    if (step !== before) {
      await applyStep();
      if (!step !== !before) { patch({ paused: !step }); signal({ camera: !!step }); }
    }
  }
  patch({ bytes: totalBytes, quality: poor ? 'weak' : 'good' });
}

// --- Buttons
export function toggleMute() {
  const c = call.get(), t = c?.local?.getAudioTracks()[0];
  if (c && t) { t.enabled = c.muted; patch({ muted: !c.muted }); }
}
async function useCamera(on: boolean) {
  const c = call.get();
  if (!c?.local) return;
  c.local.getVideoTracks().forEach((t) => { t.stop(); c.local!.removeTrack(t); });
  let track: MediaStreamTrack | null = null;
  if (on) {
    try { track = (await navigator.mediaDevices.getUserMedia({ video: VIDEO() })).getVideoTracks()[0]; }
    catch { say('We could not use your camera.', true); }
  }
  if (track) c.local.addTrack(track);
  await videoSender()?.replaceTrack(track);
  step = track ? (dataSaver.get() ? 1 : 2) : 0;
  await applyStep();
  patch({ camera: !!track, paused: false, local: new MediaStream(c.local.getTracks()) });
  signal({ camera: !!track });
}
export const toggleCamera = () => useCamera(!call.get()?.camera);
export const flipCamera = () => { facing = facing === 'user' ? 'environment' : 'user'; return useCamera(true); };
export const setSmall = (small: boolean) => patch({ small });

const REASONS: Record<string, string> = { no_answer: 'No answer. You can send a message instead.', declined: 'They cannot talk right now. Try a message.', lost: 'The call was cut off.', ended: 'Call ended.', finished: 'The visit is finished.' };
onLive((m) => {
  const c = call.get();
  if (m.t === 'hello') { if (c && c.phase !== 'incoming' && c.phase !== 'preparing') sendLive({ t: 'call:join', appt: c.appt, resume: pc?.connectionState === 'connected' }); return; }
  if (m.t === 'call:ring') { if (!c) { call.set({ ...fresh(m.appt, m.from, m.video, 'incoming'), about: m.patient.id === me.get()?.id ? undefined : m.patient.name }); ring(true); } return; }
  if (!c || m.appt !== c.appt) return;
  if (m.t === 'call:ringing' && !m.reachable) say(`${c.name} does not have the app open. We sent a notice; keep ringing or send a message.`);
  if (m.t === 'call:taken') finish();
  if (m.t === 'call:peer') inOrder(() => connectPeer(m.offer));
  if (m.t === 'signal') inOrder(() => onSignal(m.data));
  if (m.t === 'call:ended' && m.reason !== 'restarted') { finish(); if (REASONS[m.reason]) say(REASONS[m.reason]); }
});
