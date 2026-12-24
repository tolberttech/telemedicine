import { useState } from 'preact/hooks';
import { normalizePhone } from '../../../shared/constants.ts';
import { api, ApiError, isTeen, me, outbox, refresh, sendOrKeep, useData } from '../api.ts';
import { ago, date, dayTime, STATUS, ymd } from '../format.ts';
import { go, say } from '../store.ts';
import { attempt, Avatar, Button, Card, Choices, Data, Dialog, Empty, Field, FormError, Icon, Link, MODES, Notice, Page, PrivateTag, Tag, useForm } from '../ui.tsx';
import { NotHere } from '../app.tsx';
import { AccountCards } from './account.tsx';
import { KeepPrivate } from './family.tsx';
import { Book, DANGER, Emergency, Reason, statusTone } from './patient.tsx';
import { readVitals, VitalFields, VitalsForm, vitalsLine } from './record.tsx';
import { PatientFields } from './start.tsx';
import { PatientVisit } from './visit.tsx';

// For community health workers: one phone for a whole village, often without network.
interface Person {
  id: string; name: string; phone: string | null; code: string; age: number; sex: string; county: string; community: string; guardian: string; allergies: string[]; vitals: any[];
  visits: { id: string; status: keyof typeof STATUS; mode: string; private: boolean; at: number; provider: string | null }[];
  followUp: { dueDate: string; reason: string; provider: { id: string; name: string } } | null;
}
const usePeople = () => useData<Person[]>('/outreach/people');
const openVisit = (p: Person) => p.visits.find((v) => ['waiting', 'in_progress', 'booked'].includes(v.status));
const soon = () => ymd(Date.now() + 3 * 86_400_000);

const Due = ({ d }: { d: string }) => <Tag tone={d < ymd() ? 'bad' : 'info'}>{d < ymd() ? 'Late, was due' : 'Check by'} {date(d)}</Tag>;
function Row({ p }: { p: Person }) {
  const v = openVisit(p);
  return <li><Link to={v ? `/visit/${v.id}` : `/person/${p.id}`} class="item"><Avatar name={p.name} /><div><b>{p.name}</b><p>{p.age} years, {p.community || p.county}</p>{p.followUp && !v && <Due d={p.followUp.dueDate} />}</div>{v ? <Tag tone={statusTone(v.status)}>{v.status === 'waiting' ? 'In line' : STATUS[v.status]}</Tag> : <Icon name="right" size={18} />}</Link></li>;
}

function Home() {
  const l = usePeople(), waiting = outbox.use(), user = me.use()!;
  const now = l.data?.filter(openVisit) ?? [], check = l.data?.filter((p) => !openVisit(p) && p.followUp && p.followUp.dueDate <= soon()).sort((a, b) => a.followUp!.dueDate.localeCompare(b.followUp!.dueDate)) ?? [];
  return <Page title={`Hello, ${user.name.split(' ')[0]}`} narrow>
    <section class="care"><div class="cloth" /><div><h2>Is someone sick?</h2><p>Write down what you see and get a nurse or doctor for them. It works without network and sends when you have signal.</p><Link to="/help" class="btn main big">Help someone now</Link></div></section>
    {!!waiting.length && <Card title="Waiting for signal"><ul class="list">{waiting.map((w) => <li class="item" key={w.id}><Icon name={w.error ? 'alert' : 'clock'} /><div><b class="clip">{w.label}</b><p>{w.error ? `Not sent: ${w.error}` : `Saved on this phone ${ago(w.at)}${ago(w.at) === 'just now' ? '' : ' ago'}. Keep the app, and open it where there is signal.`}</p></div></li>)}</ul></Card>}
    {!!now.length && <Card title="Getting care now"><ul class="list">{now.map((p) => <Row p={p} key={p.id} />)}</ul></Card>}
    {!!check.length && <Card title="Go and check on"><ul class="list">{check.map((p) => <Row p={p} key={p.id} />)}</ul></Card>}
    <Link to="/emergency" class="sos"><Icon name="alert" /><span class="grow">Emergency: what to do now</span><Icon name="right" size={18} /></Link>
  </Page>;
}

function People() {
  const l = usePeople(), [q, setQ] = useState(''), t = q.trim().toLowerCase();
  return <Page title="People I help" narrow actions={<Link to="/link" class="btn soft"><Icon name="plus" size={20} />Has a record</Link>}><Card><Field label="Find a person" name="q" type="search" value={q} onInput={(e: any) => setQ(e.currentTarget.value)} placeholder="Name, town or patient code" autocomplete="off" />
    <Data of={l} blank={<Empty icon="users" action={<Link to="/help" class="btn main">Help someone now</Link>}>People appear here after you ask for care for them.</Empty>}>{(all) => { const hit = all.filter((p) => !t || `${p.name} ${p.community} ${p.code}`.toLowerCase().includes(t)); return hit.length ? <ul class="list">{hit.map((p) => <Row p={p} key={p.id} />)}</ul> : <Empty icon="search">Nobody matches.</Empty>; }}</Data></Card></Page>;
}

function PersonPage({ id }: { id: string }) {
  const l = usePeople(), [measure, setMeasure] = useState(false), p = l.data?.find((x) => x.id === id);
  if (l.data && !p) return <NotHere />;
  return <Page title={p?.name ?? 'Person'} back="/people" narrow><Data of={l}>{() => p && <>
    {!!p.allergies.length && <div class="allergy"><Icon name="alert" /><span>Allergy: {p.allergies.join('; ')}</span></div>}
    {p.followUp && <Notice icon="calendar"><b>Check again by {date(p.followUp.dueDate)}</b><span>{p.followUp.provider.name}: {p.followUp.reason}</span></Notice>}
    {openVisit(p) ? <Link to={`/visit/${openVisit(p)!.id}`} class="btn main big wide">Open the visit</Link> : <Link to={`/help/${id}`} class="btn main big wide">Get care now</Link>}
    <div class="row"><Link to={`/book/${id}${p.followUp ? `?with=${p.followUp.provider.id}` : ''}`} class="btn soft">Book a time</Link><Button kind="soft" icon="heart" onClick={() => setMeasure(true)}>Measure</Button></div>
    <Card title="Visits you helped with">{p.visits.length ? <ul class="list">{p.visits.map((v) => <li key={v.id}><Link to={`/visit/${v.id}`} class="item"><div><b>{dayTime(v.at)}</b><p>{v.provider ?? 'Next free nurse or doctor'}</p>{v.private && <PrivateTag />}</div><Tag tone={statusTone(v.status)}>{STATUS[v.status]}</Tag></Link></li>)}</ul> : <p class="muted">None yet.</p>}</Card>
    {!!p.vitals.length && <Card title="What you measured"><ul class="list">{p.vitals.map((v) => <li class="item" key={v.at}><div><b class="num">{vitalsLine(v)}</b><p>{dayTime(v.at)}</p></div></li>)}</ul></Card>}
    <Card title="Details"><dl class="facts"><dt>Patient code</dt><dd class="num"><b>{p.code}</b></dd><dt>Age</dt><dd>{p.age} years, {p.sex}</dd><dt>Home</dt><dd>{[p.community, p.county].filter(Boolean).join(', ')}</dd>{p.guardian && <><dt>Guardian</dt><dd>{p.guardian}</dd></>}{p.phone && <><dt>Phone</dt><dd><a href={`tel:${p.phone}`}>{p.phone}</a></dd></>}</dl><p class="muted">Write the patient code on their health card. Another health worker or clinic can use it to find their record.</p></Card>
    <Button kind="plain" onClick={() => confirm(`Stop looking after ${p.name}? You will no longer see anything about them.`) && attempt(async () => { await api('DELETE', `/patients/${id}/workers/${me.get()!.id}`); refresh('/outreach'); say('Removed'); go('/people', true); })}>Stop looking after {p.name}</Button>
    {measure && <Dialog title={`Measure ${p.name}`} onClose={() => setMeasure(false)}><VitalsForm id={id} onDone={() => setMeasure(false)} /></Dialog>}</>}</Data></Page>;
}

const ageOf = (dob: string) => (dob ? Math.floor((Date.now() - Date.parse(dob)) / (365.25 * 86_400_000)) : undefined);
/** Everything about one sick person on one page, sent as one request. Checked here first: when it is sent hours later, nobody is there to correct it. */
function Help({ id }: { id?: string }) {
  const l = usePeople(), p = l.data?.find((x) => x.id === id), [signs, setSigns] = useState<string[]>([]), [step, setStep] = useState<'check' | 'danger' | 'form'>('check'), [reason, setReason] = useState(''), [dob, setDob] = useState('');
  const age = id ? p?.age : ageOf(dob);
  const form = useForm(async (v) => {
    if (v.phone && !normalizePhone(v.phone)) throw new ApiError(400, { error: 'invalid', message: 'Check the phone number, or leave it empty.', field: 'phone' });
    const person = id ? undefined : { name: v.name, dob: v.dob, sex: v.sex, county: v.county, community: v.community, travelTime: v.travelTime, guardian: v.guardian ?? '', phone: v.phone ?? '' };
    const r = await sendOrKeep('POST', '/outreach/visits', { patientId: id, person, consent: v.consent === 'on', allergy: v.allergy, vitals: readVitals(v), mode: v.mode, danger: !!signs.length, private: !!v.private, writtenAt: Date.now(), reason: [...signs.map((s) => `DANGER SIGN: ${s}`), reason].join('. ') }, `Care for ${p?.name ?? v.name}`);
    refresh('/outreach');
    if (r.sent) { if (r.data.phoneTaken) say('That phone already belongs to another account, so we saved it as a contact number.'); go(`/visit/${r.data.id}`, true); }
    else { say('Saved on this phone. It will send when you have signal.'); go('/', true); }
  });
  if (id && l.data && !p) return <NotHere />;
  return <Page title={id ? `Care for ${p?.name ?? '…'}` : 'Help someone'} back={id ? `/person/${id}` : '/'} narrow>
    {step === 'check' ? <Card title="Look at them first. Is any of this happening now?"><div class="chips">{DANGER.map((d) => <button type="button" class="chip stop" key={d} aria-pressed={signs.includes(d)} onClick={() => setSigns(signs.includes(d) ? signs.filter((x) => x !== d) : [...signs, d])}>{d}</button>)}</div>
      {signs.length ? <Button kind="danger" big wide onClick={() => setStep('danger')}>Yes. What should I do?</Button> : <Button big wide onClick={() => setStep('form')}>None of these</Button>}</Card>
      : step === 'danger' ? <Emergency onAlso={() => setStep('form')} />
        : <form class="stack" onSubmit={form.submit}>{!!signs.length && <Notice tone="bad">Start the journey to the hospital now. Fill this in on the way.</Notice>}
          {!id && <Card title="Who is it?"><Link to="/people" class="btn soft wide">I have helped them before</Link><PatientFields dob={dob} setDob={setDob} short /><Field label="Phone, if they have one" name="phone" type="tel" placeholder="0770 000 000" /></Card>}
          <Card><Reason value={reason} onChange={setReason} /></Card>
          <Card title="What can you measure?"><p class="muted">Leave empty what you cannot measure.</p><VitalFields /></Card>
          <Card title="Allergies">{!!p?.allergies.length && <p>Already written: {p.allergies.join('; ')}</p>}<Field label="Has any medicine made them sick before? Which one?" name="allergy" maxLength={300} placeholder="Leave empty if none" /></Card>
          <Card><Choices label="How should the nurse or doctor talk to you both?" name="mode" options={MODES} /></Card>
          {isTeen(age) && <Card><KeepPrivate name={p?.name ?? 'This patient'} /></Card>}
          <label class="checkline"><input type="checkbox" name="consent" required /><span>They agree to get care by phone, and that I help<small>Tell them: a nurse or doctor will see what you wrote. You will hear the advice and medicines from this visit, and must keep them private. For a small child, ask the parent.</small></span></label>
          <FormError form={form} /><Button type="submit" big wide busy={form.busy}>Get in line</Button></form>}
  </Page>;
}

function LinkPerson() {
  const form = useForm(async (v) => { const p = await api('POST', '/outreach/people', { ...v, consent: v.consent === 'on' }); refresh('/outreach'); say(`${p.name} added`); go(`/person/${p.id}`, true); });
  return <Page title="Add someone with a record" back="/people" narrow><form class="stack" onSubmit={form.submit}><Card><Field label="Patient code" name="code" required maxLength={20} autocomplete="off" autocapitalize="characters" hint="It is on their health card, prescription or profile." /><Field label="Date of birth" name="dob" type="date" required max={ymd()} /></Card>
    <label class="checkline"><input type="checkbox" name="consent" required /><span>They agree that I help with their care<small>You will see only the visits you help with. They can stop this at any time.</small></span></label><FormError form={form} /><Button type="submit" big wide busy={form.busy}>Add</Button></form></Page>;
}
function BookFor({ id }: { id: string }) { const p = usePeople().data?.find((x) => x.id === id); return <Book patientId={id} name={p?.name} teen={isTeen(p?.age)} backTo={`/person/${id}`} />; }
const Profile = () => { const u = me.use()!; return <Page title="My profile" narrow><Card><div class="row"><Avatar name={u.name} /><div class="grow"><b>{u.name}</b><p class="muted">Community health worker, {u.phone}</p></div></div></Card><Notice icon="lock"><b>Lock your phone with a PIN</b><span>It holds other people's health information. If it is lost, tell the clinic right away so they can turn off your account.</span></Notice><AccountCards /></Page>; };

export function Outreach({ p }: { p: string }) {
  const [, a, id] = p.split('/');
  switch (a) {
    case '': return <Home />;
    case 'people': return <People />;
    case 'person': return <PersonPage id={id} key={id} />;
    case 'help': return <Help id={id} key={id} />;
    case 'link': return <LinkPerson />;
    case 'book': return <BookFor id={id} key={id} />;
    case 'visit': return <PatientVisit id={id} key={id} />;
    case 'emergency': return <Emergency />;
    case 'profile': return <Profile />;
    default: return <NotHere />;
  }
}
