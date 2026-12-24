import { useEffect, useState } from 'preact/hooks';
import { DISPOSITIONS } from '../../../shared/constants.ts';
import { api, me, refresh, useData } from '../api.ts';
import { date, dayTime, MODE, STATUS } from '../format.ts';
import { live } from '../live.ts';
import { careFor, go, say } from '../store.ts';
import { attempt, Button, Card, Data, Link, Notice, Page, PrivateTag, Tag } from '../ui.tsx';
import { Chat } from './chat.tsx';
import { statusTone } from './patient.tsx';
import { Medicines, RxStatus } from './start.tsx';

function Advice({ id }: { id: string }) {
  const s = useData(`/visits/${id}/summary`);
  return <Data of={s}>{(d) => <>
    {d.notes.map((n: any) => <Card title={`What ${n.author} said`} key={n.id}>
      {(n.disposition === 'emergency' || n.disposition === 'refer') && <Notice tone={n.disposition === 'emergency' ? 'bad' : 'warn'}><b>{n.disposition === 'emergency' ? 'Go for emergency care now' : 'Please go to a clinic or hospital'}</b>{n.body.referTo && <span>{n.body.referTo}</span>}</Notice>}
      <p class="pre" style={{ fontSize: '1.1rem' }}>{n.body.advice}</p><p class="muted">Diagnosis: {n.body.diagnosis}. {DISPOSITIONS[n.disposition as keyof typeof DISPOSITIONS]}.</p></Card>)}
    {d.prescriptions.map((x: any) => <article class="rx" key={x.id}><div class="cloth" /><div class="rx-body"><div class="row"><h2 class="grow">Your medicines</h2><RxStatus s={x.status} /></div><Medicines items={x.items} /><Link to={`/rx/${x.id}`} class="btn main">Show pharmacy code</Link></div></article>)}
    {d.followUps.map((f: any) => <Notice icon="calendar" key={f.id}><b>Come back by {date(f.dueDate)}</b><span>{f.reason}</span></Notice>)}
  </>}</Data>;
}

function PrivacyCard({ v }: { v: any }) {
  const set = (on: boolean) => attempt(async () => { await api('POST', `/visits/${v.id}/private`, { private: on }); say(on ? 'This visit is private' : 'Your parents can see this visit'); refresh('/visits', '/patients'); });
  return <Card>{v.private ? <><p><b>Only you and your health workers can see this visit.</b> <span class="muted">If your life or someone else's is in danger, they may need to tell someone who can help.</span></p><Button kind="plain" onClick={() => confirm('Let your parents see this visit, its advice and its medicines?') && set(false)}>Share it with my parents</Button></>
    : <><p>If your parents use this app for you, they can see this visit.</p><Button kind="soft" icon="lock" onClick={() => set(true)}>Keep it private</Button></>}</Card>;
}

export function PatientVisit({ id }: { id: string }) {
  const visit = useData(`/visits/${id}`), isLive = live.use(), [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => { tick((n) => n + 1); if (!isLive && !document.hidden) void visit.reload(); }, 20_000); return () => clearInterval(t); }, [isLive, id]);
  // A call or notice can open a child's visit directly. Keep the "caring for" bar honest.
  const pid = visit.data?.patient.id;
  const worker = me.get()?.role === 'worker';
  useEffect(() => { if (pid && !worker) careFor(pid === me.get()?.id ? '' : pid); }, [pid]);
  const act = (what: string, done?: string) => attempt(async () => { await api('POST', `/visits/${id}/${what}`); if (done) say(done); refresh('/visits', '/family', '/outreach'); });
  return <Page title={worker ? visit.data?.patient.name ?? 'Visit' : visit.data?.provider ? visit.data.provider.name : 'Your visit'} back={worker ? (pid ? `/person/${pid}` : '/') : '/visits'} narrow><Data of={visit}>{(v) => {
    const early = v.startsAt - Date.now() > 30 * 60_000;
    return <>
      <div class="row"><Tag tone={statusTone(v.status)}>{STATUS[v.status as keyof typeof STATUS]}</Tag><span class="muted">{MODE[v.mode as keyof typeof MODE]}{v.startsAt && `, ${dayTime(v.startsAt)}`}</span>{v.private && <PrivateTag />}</div>
      {worker && v.private && <Notice tone="warn" icon="lock"><b>Private visit. Do not tell the parents.</b></Notice>}
      {worker && v.provider && <p>With <b>{v.provider.name}</b>. Stay with {v.patient.name} until the visit is finished, if you can.</p>}
      {!worker && v.helper && <p class="muted">{v.helper.name}, a community health worker, is helping with this visit.</p>}
      {v.mayBePrivate && v.patient.id === me.get()?.id && v.status !== 'cancelled' && <PrivacyCard v={v} />}
      {v.status === 'booked' && <Card title={early ? `See you ${dayTime(v.startsAt)}` : 'It is almost time'}><p>{early ? 'You can join 30 minutes before. Charge your phone and find a place with good network where you can talk privately.' : 'Find a quiet, private place. Tap the button so we know you are here.'}</p>
        <div class="row">{!early && <Button big icon="check" onClick={() => act('ready', 'Good. Please wait here.')}>I am ready</Button>}<Button kind="soft" onClick={() => confirm('Cancel this visit?') && act('cancel', 'Visit cancelled').then(() => go(worker ? '/' : '/visits', true))}>Cancel visit</Button></div></Card>}
      {v.status === 'waiting' && <Notice icon="clock"><b>{v.provider ? `${v.provider.name} knows you are here.` : v.ahead > 0 ? `${v.ahead} ${v.ahead === 1 ? 'person is' : 'people are'} ahead of you` : 'You are next'}</b><span>Keep this app open. {v.mode === 'chat' ? 'They will write to you here.' : 'Your phone will ring here.'} Urgent patients are seen first.</span>
        <span><Link to="/emergency">Getting worse? See what to do</Link></span></Notice>}
      {v.status === 'waiting' && <Button kind="plain" onClick={() => confirm('Leave the line?') && act('cancel', 'You left the line').then(() => go('/', true))}>Leave the line</Button>}
      {v.status === 'in_progress' && v.mode !== 'chat' && <Notice tone="good" icon={v.mode}><span>{v.provider.name} will call you here. If the call drops, keep writing below.</span></Notice>}
      {v.status === 'no_show' && <Notice tone="warn"><b>We could not reach you</b><span><Link to={worker ? `/person/${pid}` : '/book'}>{worker ? 'Ask for care again' : 'Book another visit'}</Link></span></Notice>}
      {v.status === 'completed' && <Advice id={id} />}
      {v.status !== 'cancelled' && <Chat visit={v} other={v.provider?.name ?? 'your nurse or doctor'} />}
    </>;
  }}</Data></Page>;
}
