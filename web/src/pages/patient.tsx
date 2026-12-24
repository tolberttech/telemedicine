import { useEffect, useState } from 'preact/hooks';
import { COUNTIES, TRAVEL_TIMES } from '../../../shared/constants.ts';
import { clinic, isTeen, me, patientSide, refresh, sendOrKeep, useData } from '../api.ts';
import { date, day, dayTime, MODE, rxCode, STATUS, time, weekday } from '../format.ts';
import { caringFor, dataSaver, go, say } from '../store.ts';
import { Area, Avatar, Button, Card, Choices, Data, Empty, Field, FormError, Icon, Link, MODES, Notice, Page, PrivateTag, Select, Tag, useForm } from '../ui.tsx';
import { AccountCards } from './account.tsx';
import { FamilyCard, KeepPrivate, TeenNote, useChild } from './family.tsx';
import { kept, RecordView } from './record.tsx';
import { Medicines, RxStatus } from './start.tsx';

const isOpen = (v: any) => ['waiting', 'in_progress'].includes(v.status) || (v.status === 'booked' && v.startsAt > Date.now() - 3 * 3_600_000);
export const statusTone = (s: string) => (s === 'in_progress' || s === 'completed' ? 'good' : s === 'waiting' ? 'warn' : s === 'booked' ? 'info' : s === 'no_show' ? 'bad' : '') as any;

/** Added to list addresses so they show the child on screen instead of the parent. */
const whose = () => { const id = caringFor.get(); return id ? `?for=${id}` : ''; };
const recordUrl = () => `/patients/${caringFor.get() || 'me'}/record`;

function NextVisit({ v }: { v: any }) {
  const who = v.provider?.name ?? 'A nurse or doctor';
  return <section class="card next">
    {v.status === 'in_progress' ? <><h2>{who} is with you now</h2><Link to={`/visit/${v.id}`} class="btn main big">Open visit</Link></>
      : v.status === 'waiting' ? <><h2>You are in line</h2><p>{v.provider ? `${who} will start soon.` : 'The next free nurse or doctor will help you.'} Keep your phone near you.</p><Link to={`/visit/${v.id}`} class="btn main">See my place in line</Link></>
        : <><small>Your next visit</small><p class="when">{dayTime(v.startsAt)}</p><p>{MODE[v.mode as keyof typeof MODE]} with {who}</p><Link to={`/visit/${v.id}`} class="btn main">Open visit</Link></>}
  </section>;
}

export function Home() {
  const user = me.use()!, child = useChild(), visits = useData<any[]>(`/visits${whose()}`), follow = useData<any[]>(`/follow-ups${whose()}`), record = useData<any>(recordUrl());
  const next = visits.data?.filter(isOpen).sort((a, b) => (a.startsAt ?? 0) - (b.startsAt ?? 0))[0];
  const rx = record.data?.prescriptions.filter((x: any) => x.status === 'active' && x.expiresAt > Date.now()) ?? [];
  return <Page title={child ? `Care for ${child.name.split(' ')[0]}` : `Hello, ${user.name.split(' ')[0]}`} narrow>
    {next && <NextVisit v={next} />}
    <section class="care"><div class="cloth" /><div>
      <h2>{child ? `Does ${child.name.split(' ')[0]} need care?` : 'Do you need care?'}</h2><p>Talk by phone call, chat or video. No travel.</p>
      {!(next && next.kind === 'now') && <Link to="/now" class="btn main big">See a nurse or doctor now</Link>}
      <Link to="/book" class="btn soft big">Choose a doctor and time</Link>
    </div></section>
    {!child && <FamilyCard short />}
    <Link to="/emergency" class="sos"><Icon name="alert" /><span class="grow">Emergency: what to do now</span><Icon name="right" size={18} /></Link>
    {!!follow.data?.length && <Card title="Time to check again"><ul class="list">{follow.data.map((f) => <li key={f.id}><Link to={`/book?with=${f.provider.id}`} class="item"><div><b>{f.reason}</b><p>With {f.provider.name}, by {date(f.dueDate)}</p></div><span class="tag info">Book</span></Link></li>)}</ul></Card>}
    {!!rx.length && <Card title="Medicines to collect"><ul class="list">{rx.map((x: any) => <li key={x.id}><Link to={`/rx/${x.id}`} class="item"><Icon name="pill" /><div><b>{x.items.map((m: any) => m.drug).join(', ')}</b><p>Show the code at the pharmacy before {date(x.expiresAt)}</p></div><Icon name="right" size={18} /></Link></li>)}</ul></Card>}
  </Page>;
}

// General danger signs in plain words. The clinic's medical lead should review this list before launch.
export const DANGER = ['Hard to breathe', 'Heavy bleeding', 'Bad chest pain', 'Fainted or cannot wake up', 'Fits or seizures', 'Pregnant with bleeding, bad headache or fits', 'Child too weak to drink or breastfeed', 'Weak on one side, or cannot talk well'];
export function Emergency({ onAlso }: { onAlso?: () => void }) {
  const cfg = clinic.use();
  const body = <div class="emergency" role="alert"><h2>Go to the nearest hospital or clinic now</h2><p>Do not wait for an ambulance or a call back. Ask someone to take you, by any car or motorbike.</p>
    {!!cfg.emergency.length && <p>Calling for help as well? These lines may not always answer.</p>}{cfg.emergency.map((e) => <a class="callrow" key={e.number} href={`tel:${e.number.replace(/ /g, '')}`}><span>{e.label}</span><b>{e.number}</b></a>)}</div>;
  if (onAlso) return <>{body}<Button kind="soft" big wide onClick={onAlso}>Also talk to a nurse on the way</Button></>;
  return <Page title="Emergency" back="/" narrow>{body}<Card title="Go right away for any of these"><ul class="list">{DANGER.map((d) => <li class="item" key={d} style={{ minHeight: 0 }}>{d}</li>)}</ul></Card></Page>;
}

const COMMON = ['Fever', 'Cough or cold', 'Stomach pain', 'Running stomach', 'Headache', 'Skin problem', 'Pregnancy', 'Sick child', 'Blood pressure', 'Pain', 'Medicine question'];
export function Reason({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const has = (c: string) => value.split('. ').includes(c);
  return <div class="stack"><fieldset class="field"><legend>What is wrong? Tap all that fit.</legend><div class="chips">{COMMON.map((c) => <button type="button" class="chip" key={c} aria-pressed={has(c)}
    onClick={() => onChange(has(c) ? value.split('. ').filter((x) => x !== c).join('. ') : [c, value].filter(Boolean).join('. '))}>{c}</button>)}</div></fieldset>
    <Area label="Tell us more" name="reason" required maxLength={1000} value={value} onInput={(e) => onChange(e.currentTarget.value)} hint="When did it start? How bad is it?" /></div>;
}
export function CareNow() {
  const child = useChild(), [signs, setSigns] = useState<string[]>([]), [step, setStep] = useState<'check' | 'danger' | 'form'>('check'), [reason, setReason] = useState('');
  const form = useForm(async (v) => {
    try {
      const r = await sendOrKeep('POST', '/visits', { patientId: child?.id, mode: v.mode, reason: [...signs.map((s) => `DANGER SIGN: ${s}`), reason].join('. '), danger: !!signs.length, private: !!v.private }, child ? `Request for care for ${child.name}` : 'Request for care');
      refresh('/visits', '/family');
      if (r.sent) go(`/visit/${r.data.id}`, true); else { say('No network. We will send your request as soon as you have signal.'); go('/', true); }
    } catch (e: any) { if (e.code === 'already_waiting') go(`/visit/${e.visitId}`, true); else throw e; }
  });
  const flip = (d: string) => setSigns(signs.includes(d) ? signs.filter((x) => x !== d) : [...signs, d]);
  return <Page title="See someone now" back="/" narrow>
    {step === 'check' ? <Card title="First, is any of this happening right now?"><div class="chips">{DANGER.map((d) => <button type="button" class="chip stop" key={d} aria-pressed={signs.includes(d)} onClick={() => flip(d)}>{d}</button>)}</div>
      {signs.length ? <Button kind="danger" big wide onClick={() => setStep('danger')}>Yes. What should I do?</Button> : <Button big wide onClick={() => setStep('form')}>None of these</Button>}</Card>
      : step === 'danger' ? <Emergency onAlso={() => setStep('form')} />
        : <form class="stack" onSubmit={form.submit}>{!!signs.length && <Notice tone="bad">Please keep going to the hospital while you wait for a nurse.</Notice>}
          <Card><Reason value={reason} onChange={setReason} /></Card><Card><Choices label="How do you want to talk?" name="mode" options={MODES} /></Card>{!child && isTeen(me.get()?.age) && <Card><KeepPrivate /></Card>}<FormError form={form} /><Button type="submit" big wide busy={form.busy}>{child ? `Get in line for ${child.name}` : 'Get in line'}</Button></form>}
  </Page>;
}

/** Used by patients for themselves, and by staff with `patientId`. */
export function Book({ patientId, name, teen, backTo = '/' }: { patientId?: string; name?: string; /** May be kept from their parents. */ teen?: boolean; backTo?: string }) {
  const [who, setWho] = useState(new URLSearchParams(location.search).get('with') ?? ''), [dayIdx, setDay] = useState(-1), [at, setAt] = useState(0), [reason, setReason] = useState('');
  const people = useData<any[]>('/providers'), slots = useData<{ date: string; slots: number[] }[]>(who ? `/providers/${who}/slots` : null);
  const chosen = people.data?.find((p) => p.id === who);
  const idx = dayIdx >= 0 ? dayIdx : Math.max(0, slots.data?.findIndex((d) => d.slots.length) ?? 0);
  const form = useForm(async (v) => {
    try {
      const r = await sendOrKeep('POST', '/visits', { patientId, providerId: who, startsAt: at, mode: v.mode, reason, private: !!v.private }, name ? `Booking for ${name}` : 'Booking');
      refresh('/visits', '/follow-ups', '/family', '/outreach');
      say(r.sent ? 'Visit booked' : 'No network. Your booking is not confirmed yet. We will try when you have signal.'); go(r.sent ? `/visit/${r.data.id}` : backTo, true);
    } catch (e: any) { if (e.code === 'slot_taken') { setAt(0); void slots.reload(); } throw e; }
  });
  return <Page title={name ? `Book a visit for ${name}` : 'Book a visit'} back={backTo} narrow>
    {!who ? <Card title="Who do you want to see?"><Data of={people} blank={<Empty icon="users">No doctors or nurses are listed yet.</Empty>}>{(list) => <ul class="list">{list.map((p) => <li key={p.id}><button type="button" class="item" onClick={() => setWho(p.id)}><Avatar name={p.name} /><div><b>{p.name}</b><p>{[p.role === 'nurse' ? 'Nurse' : 'Doctor', p.specialty].filter(Boolean).join(', ')}</p><p>Speaks {p.languages}</p></div>{p.next ? <Tag tone="good">{day(p.next)}</Tag> : <Tag>No times</Tag>}</button></li>)}</ul>}</Data></Card>
      : <form class="stack" onSubmit={form.submit}>
        <Card><div class="row"><Avatar name={chosen?.name ?? ''} /><div class="grow"><b>{chosen?.name}</b><p class="muted">{chosen?.specialty}</p></div><Button kind="plain" onClick={() => { setWho(''); setAt(0); setDay(-1); }}>Change</Button></div></Card>
        <Card title="Choose a day and time"><Data of={slots}>{(days) => <><div class="days">{days.map((d, i) => <button type="button" class="day" key={d.date} disabled={!d.slots.length} aria-pressed={i === idx} onClick={() => { setDay(i); setAt(0); }}><small style={{ color: 'inherit' }}>{weekday(Date.parse(d.date))}</small><b>{Number(d.date.slice(8))}</b></button>)}</div>
          {days[idx].slots.length ? <><p class="muted">{date(days[idx].date)}</p><div class="times">{days[idx].slots.map((s) => <button type="button" class="chip" key={s} aria-pressed={at === s} onClick={() => setAt(s)}>{time(s)}</button>)}</div></> : <Empty icon="calendar">No free times in the next two weeks. Try another person, or see someone now.</Empty>}</>}</Data></Card>
        {!!at && <><Card><Reason value={reason} onChange={setReason} /></Card><Card><Choices label="How do you want to talk?" name="mode" options={MODES} /></Card>{teen && <Card><KeepPrivate /></Card>}</>}
        <FormError form={form} /><Button type="submit" big wide disabled={!at} busy={form.busy}>{at ? `Book ${dayTime(at)}` : 'Choose a time first'}</Button></form>}
  </Page>;
}

export function Visits() {
  const child = useChild(), visits = useData<any[]>(`/visits${whose()}`);
  const row = (v: any) => <li key={v.id}><Link to={`/visit/${v.id}`} class="item"><Icon name={v.mode} /><div><b>{v.startsAt ? dayTime(v.startsAt) : dayTime(v.createdAt)}</b><p>{v.provider?.name ?? 'Next free nurse or doctor'}</p>{v.private && <PrivateTag />}</div><Tag tone={statusTone(v.status)}>{STATUS[v.status as keyof typeof STATUS]}</Tag></Link></li>;
  return <Page title={child ? `Visits for ${child.name}` : 'My visits'} narrow actions={<Link to="/book" class="btn main"><Icon name="plus" size={20} />Book</Link>}><TeenNote child={child} /><Data of={visits} blank={<Empty icon="calendar" action={<Link to="/now" class="btn main">See someone now</Link>}>No visits yet.</Empty>}>{(all) => {
    const [open, past] = [all.filter(isOpen).sort((a, b) => (a.startsAt ?? 0) - (b.startsAt ?? 0)), all.filter((v) => !isOpen(v))];
    return <>{!!open.length && <Card title="Coming up"><ul class="list">{open.map(row)}</ul></Card>}{!!past.length && <Card title="Before"><ul class="list">{past.map(row)}</ul></Card>}</>;
  }}</Data></Page>;
}

export function MyRecord() {
  const child = useChild(), r = useData(recordUrl()), log = useData<any[]>(`/me/access-log${whose()}`);
  return <Page title={child ? `Health record of ${child.name}` : 'My health record'}><TeenNote child={child} /><Data of={r}>{(d) => <RecordView data={d} extra={<Card title="Who opened this record"><Data of={log} blank={<Empty icon="users">Nobody has opened this record yet.</Empty>}>{(l) => <ul class="list">{l.slice(0, 15).map((x) => <li class="item" key={`${x.at}${x.name}`}><div><b>{x.name}</b><p>{x.role === 'nurse' ? 'Nurse' : x.role === 'doctor' ? 'Doctor' : x.role === 'worker' ? 'Community health worker' : 'Family'}, {dayTime(x.at)}</p>{x.reason && <p>Reason given: {x.reason}</p>}</div></li>)}</ul>}</Data></Card>} />}</Data></Page>;
}

export function RxPage({ id }: { id: string }) {
  const rx = useData(`/prescriptions/${id}`), [qr, setQr] = useState('');
  const code = rx.data?.code;
  useEffect(() => {
    if (code) void import('qrcode-generator').then(({ default: make }) => { const q = make(0, 'M'); q.addData(`${location.origin}/pharmacy?code=${code}`); q.make(); let d = ''; for (let y = 0; y < q.getModuleCount(); y++) for (let x = 0; x < q.getModuleCount(); x++) if (q.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`; setQr(`${q.getModuleCount()}|${d}`); }, () => {});
  }, [code]);
  const [n, d] = qr.split('|');
  const mine = patientSide();
  return <Page title="Prescription" back={me.get()?.role === 'worker' ? (rx.data ? `/visit/${rx.data.visitId}` : '/') : mine ? '/record' : rx.data ? `/past/${rx.data.visitId}` : '/'} narrow actions={<Button kind="soft" onClick={() => print()}>Print</Button>}><Data of={rx}>{(r) => <>
    <article class="rx"><div class="cloth" /><div class="rx-body"><div class="row"><h2 class="grow">{clinic.get().clinicName}</h2><RxStatus s={r.status} /></div><p><b>{r.patient.name}</b>, {r.patient.age} years <span class="muted">({r.patient.code})</span></p><Medicines items={r.items} />
      {r.status === 'active' && <div class="row">{d && <svg class="qr" viewBox={`-1 -1 ${Number(n) + 2} ${Number(n) + 2}`} shape-rendering="crispEdges" role="img" aria-label="Prescription code to scan"><path d={d} /></svg>}<div class="grow"><small>Pharmacy code</small><p class="rx-code">{rxCode(r.code)}</p><small>Use before {date(r.expiresAt)}</small></div></div>}
      <p class="muted">{[r.prescriber.name, r.prescriber.title, r.prescriber.licence && `Licence ${r.prescriber.licence}`, date(r.createdAt)].filter(Boolean).join(', ')}</p>{r.dispensedAt && <Notice tone="good" icon="check">Collected {date(r.dispensedAt)} from {r.dispensedBy}</Notice>}</div></article>
    {mine && r.status === 'active' && <Notice>Anyone with this code can collect the medicine. Show it only at the pharmacy. It works without network.</Notice>}</>}</Data></Page>;
}

export function PatientProfile() {
  const user = me.use()!, child = useChild(), id = child?.id ?? 'me', r = useData(recordUrl()), [saver, setSaver] = useState(dataSaver.get());
  const form = useForm(async (v) => { await kept(await sendOrKeep('PATCH', `/patients/${id}/profile`, v, child ? `Details for ${child.name}` : 'My details'), 'Saved'); });
  return <Page title={child ? `Details for ${child.name}` : 'My profile'} narrow>
    {!child && <><Card><div class="row"><Avatar name={user.name} /><div class="grow"><b>{user.name}</b><p class="muted">{user.phone ?? 'No phone number'}</p></div><div><small>Patient code</small><p><b>{user.code}</b></p></div></div></Card>
    <Card><label class="checkline"><input type="checkbox" checked={saver} onChange={(e) => { dataSaver.set(e.currentTarget.checked); setSaver(e.currentTarget.checked); }} /><span>Save data<small>Uses a small, low-quality picture on video calls.</small></span></label></Card><FamilyCard /></>}
    <Data of={r}>{({ patient: p }) => <Card title={child ? 'Details' : 'My details'}><form class="stack" onSubmit={form.submit}><Select label="County" name="county" options={COUNTIES} value={p.county} required /><Field label="Town, village or community" name="community" value={p.community} maxLength={120} /><Select label="Time to nearest clinic" name="travelTime" options={TRAVEL_TIMES} value={p.travelTime} required />
      <Field label="Emergency contact's name" name="emergencyName" value={p.emergencyName} maxLength={100} /><Field label="Emergency contact's phone" name="emergencyPhone" type="tel" value={p.emergencyPhone} maxLength={30} /><input type="hidden" name="guardian" value={p.guardian} /><Select label="Blood group" name="bloodGroup" options={['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-']} blank="I do not know" value={p.bloodGroup} />
      <FormError form={form} /><Button type="submit" wide busy={form.busy}>{child ? 'Save details' : 'Save my details'}</Button></form></Card>}</Data>
    {!child && <AccountCards />}
  </Page>;
}
