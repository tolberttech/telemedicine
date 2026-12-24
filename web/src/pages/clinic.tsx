import { useEffect, useRef, useState } from 'preact/hooks';
import { DIAGNOSES, DISPOSITIONS, RELATIONS, SLOT_MINUTES } from '../../../shared/constants.ts';
import { api, type ApiError, isTeen, load, me, refresh, save, useData } from '../api.ts';
import { call, startCall } from '../call.ts';
import { ago, clock, date, day, dayTime, MODE, STATUS, URGENCY, ymd } from '../format.ts';
import { go, path, say } from '../store.ts';
import { Area, attempt, Avatar, Button, Card, Choices, Data, Dialog, Empty, Field, FormError, Icon, Link, Notice, Page, PrivateTag, Select, Tabs, Tag, useForm } from '../ui.tsx';
import { NotHere } from '../app.tsx';
import { AccountCards } from './account.tsx';
import { Chat } from './chat.tsx';
import { Book, statusTone } from './patient.tsx';
import { Allergies, RecordView } from './record.tsx';
import { Medicines, PatientFields, RxStatus } from './start.tsx';

const who = (p: any) => `${p.age} years, ${p.sex}, ${p.county}`;
const urgencyTone = (u: string) => (u === 'urgent' ? 'bad' : u === 'soon' ? 'warn' : '') as any;

// --- Today
function Today() {
  const queue = useData<any[]>('/queue'), mine = useData<any[]>('/visits'), [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => { tick((n) => n + 1); void queue.reload(); }, 60_000); return () => clearInterval(t); }, []);
  const start = (id: string) => attempt(async () => { try { await api('POST', `/visits/${id}/start`); } finally { refresh('/queue', '/visits'); } go(`/visit/${id}`); });
  return <Page title="Today">
    <div class="grid2">
      <Card title="Waiting for care" action={queue.data && <Tag tone={queue.data.length ? 'warn' : ''}>{queue.data.length}</Tag>}><Data of={queue} blank={<Empty icon="check">Nobody is waiting.</Empty>}>{(l) => <ul class="list">{l.map((v) => <li key={v.id} class={v.urgency}><div class="item" style={{ alignItems: 'flex-start' }}><div class="stack" style={{ gap: '8px' }}>
        <div><div class="row" style={{ gap: '8px' }}><b>{v.patient.name}</b>{v.private && <PrivateTag />}{v.urgency !== 'routine' && <Tag tone={urgencyTone(v.urgency)}>{URGENCY[v.urgency as keyof typeof URGENCY]}</Tag>}</div><p>{who(v.patient)}</p></div>
        <p class="clip" style={{ color: 'var(--ink)' }}>{v.reason}</p>{v.triage && <p class="triage"><b>{v.triagedBy}</b>{v.triage}</p>}
        <p class="row" style={{ gap: '6px', flexWrap: 'nowrap' }}><Icon name={v.mode} size={18} />{MODE[v.mode as keyof typeof MODE]}, waiting {ago(v.createdAt)}{v.helper && ', with a health worker'}</p></div><Button onClick={() => start(v.id)}>Start</Button></div></li>)}</ul>}</Data></Card>
      <Card title="My visits"><Data of={mine} blank={<Empty icon="calendar">No booked visits. Patients can only book you if your hours are set. <Link to="/hours">Set my hours</Link></Empty>}>{(l) => <ul class="list">{l.map((v) => <li key={v.id} class={v.urgency}><Link to={`/visit/${v.id}`} class="item"><div><b>{v.patient.name}</b><p>{v.startsAt ? dayTime(v.startsAt) : `Waiting ${ago(v.createdAt)}`}, {MODE[v.mode as keyof typeof MODE].toLowerCase()}</p><p class="clip">{v.reason}</p>{v.private && <PrivateTag />}</div><Tag tone={statusTone(v.status)}>{v.status === 'waiting' ? 'Ready now' : STATUS[v.status as keyof typeof STATUS]}</Tag></Link></li>)}</ul>}</Data></Card>
    </div></Page>;
}

// --- Notes: saved on the phone at every key press and on the server every few seconds
const EMPTY = { complaint: '', findings: '', diagnosis: '', diagnosisDetail: '', plan: '', advice: '', referTo: '', disposition: '' };
function Notes({ v }: { v: any }) {
  const key = `note:${me.get()!.id}:${v.id}`, [n, setN] = useState<typeof EMPTY | null>(null), [saved, setSaved] = useState(''), dirty = useRef(false);
  useEffect(() => { void (async () => {
    const local = await load<typeof EMPTY>('drafts', key);
    if (local) return setN({ ...EMPTY, ...local });
    const s = await api('GET', `/visits/${v.id}/summary`).catch(() => null);
    setN({ ...EMPTY, ...(s?.notes.find((x: any) => x.mine)?.body ?? { complaint: v.reason }) });
  })(); }, [v.id]);
  useEffect(() => {
    if (!n || !dirty.current) return;
    void save('drafts', key, n); setSaved('Saved on this phone');
    const t = setTimeout(() => { const { disposition: _d, ...body } = n; api('PUT', `/visits/${v.id}/note`, body).then(() => setSaved('Saved'), (e: ApiError) => setSaved(e.offline ? 'Saved on this phone. Will send when there is network.' : e.message)); }, 2500);
    return () => clearTimeout(t);
  }, [n]);
  const set = (k: keyof typeof EMPTY) => (e: any) => { dirty.current = true; const x = typeof e === 'string' ? e : e.currentTarget.value; setN((p) => ({ ...p!, [k]: x })); };
  const form = useForm(async () => {
    if (!confirm('Sign and finish this visit? The note cannot be changed after you sign it.')) return;
    await api('POST', `/visits/${v.id}/finish`, n);
    await save('drafts', key, undefined); say('Visit finished'); refresh('/visits', '/queue', '/patients');
  });
  if (!n) return <div class="loading"><i /><i /></div>;
  return <form class="stack" onSubmit={form.submit}>
    <Card title="Clinical note" action={<small role="status">{saved}</small>}>
      <Area label="What the patient told you" name="complaint" value={n.complaint} onInput={set('complaint')} /><Area label="What you found" name="findings" value={n.findings} onInput={set('findings')} />
      <div class="fields"><Select label="Diagnosis" name="diagnosis" options={DIAGNOSES} blank="Choose one" required value={n.diagnosis} onInput={set('diagnosis')} /><Field label="More detail" name="diagnosisDetail" value={n.diagnosisDetail} onInput={set('diagnosisDetail')} maxLength={500} /></div>
      <Area label="Plan" name="plan" value={n.plan} onInput={set('plan')} hint="For other clinicians. The patient does not see this." /></Card>
    <Card title="For the patient"><Area label="Advice" name="advice" required rows={4} value={n.advice} onInput={set('advice')} hint="Use simple words. Say when to come back and which signs mean go to hospital." />
      <Choices label="What happens next?" name="disposition" value={n.disposition as any} onChange={set('disposition') as any} options={Object.entries(DISPOSITIONS).map(([value, label]) => ({ value, label }))} />
      {(n.disposition === 'refer' || n.disposition === 'emergency') && <Field label="Which clinic or hospital?" name="referTo" required={n.disposition === 'refer'} value={n.referTo} onInput={set('referTo')} maxLength={200} />}</Card>
    <FormError form={form} /><Button type="submit" big wide icon="check" busy={form.busy}>Sign and finish visit</Button></form>;
}

// --- Medicines
const DRUG = { drug: '', strength: '', form: 'Tablet', dose: '', frequency: 'Twice a day', days: '', quantity: '', instructions: '' };
const HOW_OFTEN = ['Once a day, morning', 'Once a day, night', 'Twice a day', 'Three times a day', 'Four times a day', 'Every 8 hours', 'Every 12 hours', 'When needed', 'One time only'];
const FORMS = ['Tablet', 'Capsule', 'Syrup', 'Oral powder (ORS)', 'Cream', 'Drops', 'Inhaler', 'Injection', 'Suppository', 'Other'];
function Prescribe({ v, done }: { v: any; done: () => void }) {
  const [items, setItems] = useState([{ ...DRUG }]), [warn, setWarn] = useState<ApiError['warnings']>(), [reason, setReason] = useState('');
  const form = useForm(async () => {
    try { await api('POST', `/visits/${v.id}/prescriptions`, { items: items.map((i) => ({ ...i, days: Number(i.days) })), overrideReason: reason }); say('Prescription sent to the patient'); refresh('/visits', '/patients'); done(); }
    catch (e: any) { if (e.code === 'allergy_warning') { setWarn(e.warnings); return; } throw e; }
  });
  const edit = (i: number, k: string) => (e: any) => { const x = e.currentTarget.value; setWarn(undefined); setItems(items.map((it, j) => (j === i ? { ...it, [k]: x } : it))); };
  return <form class="stack" onSubmit={form.submit}>{items.map((it, i) => <fieldset class="drug" key={i}><div class="row"><h3 class="grow">Medicine {i + 1}</h3>{items.length > 1 && <Button kind="plain" onClick={() => setItems(items.filter((_, j) => j !== i))}>Remove</Button>}</div>
    <div class="fields"><Field label="Name" name={`drug${i}`} required minLength={2} value={it.drug} onInput={edit(i, 'drug')} autocomplete="off" /><Field label="Strength" name={`strength${i}`} required placeholder="500 mg" value={it.strength} onInput={edit(i, 'strength')} /><Select label="Form" name={`form${i}`} options={FORMS} value={it.form} onInput={edit(i, 'form')} /><Field label="Amount each time" name={`dose${i}`} required placeholder="1 tablet" value={it.dose} onInput={edit(i, 'dose')} />
      <Select label="How often" name={`freq${i}`} options={HOW_OFTEN} value={it.frequency} onInput={edit(i, 'frequency')} /><Field label="Number of days" name={`days${i}`} type="number" inputmode="numeric" min={1} max={180} required value={it.days} onInput={edit(i, 'days')} /><Field label="Total to give" name={`qty${i}`} required placeholder="14 tablets" value={it.quantity} onInput={edit(i, 'quantity')} /><Field label="Instructions" name={`ins${i}`} placeholder="Take with food" value={it.instructions} onInput={edit(i, 'instructions')} maxLength={300} /></div></fieldset>)}
    {items.length < 12 && <Button kind="soft" icon="plus" onClick={() => setItems([...items, { ...DRUG }])}>Add another medicine</Button>}
    {warn && <Notice tone="bad"><b>Stop. This may match a recorded allergy.</b>{warn.map((w) => <span key={w.drug + w.allergy}>{w.drug}, and the record says: {w.allergy}</span>)}<Field label="If you still want to prescribe it, say why" name="override" value={reason} onInput={(e: any) => setReason(e.currentTarget.value)} required minLength={5} maxLength={300} /></Notice>}
    <FormError form={form} /><Button type="submit" big wide busy={form.busy} kind={warn ? 'danger' : 'main'}>{warn ? 'Prescribe anyway' : 'Send prescription'}</Button></form>;
}
function Medicine({ v }: { v: any }) {
  const s = useData(`/visits/${v.id}/summary`), [open, setOpen] = useState(false), can = me.get()?.canPrescribe;
  return <div class="stack"><Data of={s}>{(d) => <>{d.prescriptions.map((x: any) => <article class="rx" key={x.id}><div class="cloth" /><div class="rx-body"><div class="row"><h2 class="grow">Prescription</h2><RxStatus s={x.status} /></div><Medicines items={x.items} /><div class="row"><Link to={`/rx/${x.id}`} class="btn soft">Open</Link>{x.status === 'active' && <Button kind="plain" onClick={() => confirm('Cancel this prescription? The patient will be told.') && attempt(async () => { await api('POST', `/prescriptions/${x.id}/cancel`); refresh('/visits'); })}>Cancel it</Button>}</div></div></article>)}
    {!can ? <Notice>Your account cannot prescribe. Hand the patient over to a doctor if they need medicine.</Notice> : open || !d.prescriptions.length ? <Card title="New prescription"><Prescribe v={v} done={() => setOpen(false)} /></Card> : <Button kind="soft" icon="plus" onClick={() => setOpen(true)}>New prescription</Button>}</>}</Data></div>;
}
function FollowUpForm({ v, done }: { v: any; done: () => void }) {
  const [due, setDue] = useState(''), inDays = (n: number) => ymd(Date.now() + n * 86_400_000);
  const form = useForm(async (x) => { await api('POST', `/visits/${v.id}/follow-up`, x); say('Follow-up set. The patient will be reminded.'); refresh('/visits', '/follow-ups', '/patients'); done(); });
  return <form class="stack" onSubmit={form.submit}><div class="chips">{([[2, '2 days'], [7, '1 week'], [14, '2 weeks'], [30, '1 month'], [90, '3 months']] as const).map(([n, l]) => <button type="button" class="chip" aria-pressed={due === inDays(n)} onClick={() => setDue(inDays(n))}>{l}</button>)}</div><Field label="Date" name="dueDate" type="date" required min={inDays(1)} value={due} onInput={(e: any) => setDue(e.currentTarget.value)} /><Field label="Why?" name="reason" required maxLength={500} placeholder="Check blood pressure again" hint="The patient will see this." /><FormError form={form} /><Button type="submit" wide busy={form.busy}>Set follow-up</Button></form>;
}
function HandoverForm({ v }: { v: any }) {
  const people = useData<any[]>('/providers');
  const form = useForm(async (x) => { await api('POST', `/visits/${v.id}/handover`, { urgency: x.urgency, note: x.note, providerId: x.providerId || undefined }); say('Patient handed over'); refresh('/visits', '/queue'); go('/', true); });
  return <form class="stack" onSubmit={form.submit}><Choices label="How urgent is it?" name="urgency" options={[{ value: 'routine', label: 'Can wait' }, { value: 'soon', label: 'See soon' }, { value: 'urgent', label: 'Urgent' }]} /><Area label="What should the doctor know?" name="note" required maxLength={1000} hint="Main problem, measurements, and what worries you." />
    <Select label="Who should see them?" name="providerId" blank="Next free doctor" options={Object.fromEntries((people.data ?? []).filter((p) => p.id !== me.get()!.id && p.role === 'doctor').map((p) => [p.id, p.name]))} /><FormError form={form} /><Button type="submit" wide busy={form.busy}>Hand over</Button></form>;
}

// --- The visit itself
function RecordPane({ id }: { id: string }) {
  const r = useData(`/patients/${id}/record`);
  if (r.error?.code === 'reason_required') return <AskReason id={id} onDone={r.reload} />;
  return <Data of={r}>{(d) => <div class="stack"><RecordView data={d} /></div>}</Data>;
}
function FinishedNotes({ v }: { v: any }) {
  const s = useData(`/visits/${v.id}/summary`), mine = v.provider?.id === me.get()!.id;
  const form = useForm(async (x, f) => { await api('POST', `/visits/${v.id}/addendum`, x); f?.reset(); void s.reload(); });
  return <Data of={s}>{(d) => <div class="stack">{!d.notes.length && <Empty icon="record">No signed note for this visit.</Empty>}{d.notes.map((n: any) => <Card title={`Note by ${n.author}`} action={n.signedAt ? <Tag tone="good">Signed</Tag> : <Tag>Draft</Tag>} key={n.id}><dl class="stack">{([['Told us', n.body.complaint], ['Found', n.body.findings], ['Diagnosis', [n.body.diagnosis, n.body.diagnosisDetail].filter(Boolean).join('. ')], ['Plan', n.body.plan], ['Advice to patient', n.body.advice], ['Next', [n.disposition && DISPOSITIONS[n.disposition as keyof typeof DISPOSITIONS], n.body.referTo].filter(Boolean).join(': ')]] as const).filter((x) => x[1]).map(([k, x]) => <div key={k}><dt><small>{k}</small></dt><dd class="pre">{x}</dd></div>)}</dl>
    {n.signedAt && <p class="muted">Signed {dayTime(n.signedAt)}</p>}{n.addenda.map((a: any) => <Notice icon="plus" key={a.at}><b>Added by {a.by}, {dayTime(a.at)}</b><span class="pre">{a.text}</span></Notice>)}</Card>)}
    {mine && v.status === 'completed' && <Card title="Add to the note"><form class="stack" onSubmit={form.submit}><Area label="Correction or new information" name="text" required maxLength={4000} hint="The signed note stays as it was. This is added below it." /><FormError form={form} /><Button type="submit" kind="soft" busy={form.busy}>Add</Button></form></Card>}</div>}</Data>;
}
function Workspace({ id }: { id: string }) {
  const visit = useData(`/visits/${id}`), [tab, setTab] = useState<'chat' | 'record' | 'notes' | 'medicine'>('record'), [dlg, setDlg] = useState<'' | 'follow' | 'hand'>(''), inCall = call.use();
  const wide = matchMedia('(min-width: 1000px)').matches;
  return <Page title={visit.data?.patient.name ?? 'Visit'} back="/"><Data of={visit}>{(v) => {
    const mine = v.provider?.id === me.get()!.id, active = v.status === 'in_progress' && mine, act = (what: string, msg: string) => attempt(async () => { await api('POST', `/visits/${id}/${what}`); say(msg); refresh('/visits', '/queue'); });
    const setPrivate = (on: boolean) => attempt(async () => { await api('POST', `/visits/${id}/private`, { private: on }); say(on ? 'Parents can no longer see this visit' : 'Parents can see this visit'); refresh('/visits', '/patients'); });
    const begin = () => attempt(async () => { await api('POST', `/visits/${id}/start`); refresh('/visits', '/queue'); });
    return <>
      <Card><div class="row"><Avatar name={v.patient.name} /><div class="grow"><p><b>{who(v.patient)}</b></p><p class="muted">{v.startsAt ? dayTime(v.startsAt) : `Asked for care ${ago(v.createdAt)} ago`}, wants {MODE[v.mode as keyof typeof MODE].toLowerCase()}</p></div>{v.urgency !== 'routine' && <Tag tone={urgencyTone(v.urgency)}>{URGENCY[v.urgency as keyof typeof URGENCY]}</Tag>}<Tag tone={statusTone(v.status)}>{STATUS[v.status as keyof typeof STATUS]}</Tag></div>
        {v.private ? <Notice tone="warn" icon="lock"><b>Private visit. Do not tell the parents.</b><span>They cannot see this visit, or anything you write or prescribe in it. Before you call, ask if it is safe to talk.{!v.hasLogin && ' This patient has no sign-in of their own, so tell them your advice and the pharmacy code by voice. An admin can give them a password.'}</span>{v.canShare && <span><Button kind="soft" onClick={() => setPrivate(false)}>Undo: not private</Button></span>}</Notice>
          : v.mayBePrivate && active && <div class="row"><Button kind="soft" icon="lock" onClick={() => confirm(`Hide this visit from ${v.patient.name}'s parents? This covers notes, medicines, measurements and history from this visit.`) && setPrivate(true)}>Make private</Button><small class="grow">Under 18: parents can see this visit.</small></div>}
        {v.helper && <p class="row" style={{ gap: '6px', flexWrap: 'nowrap' }}><Icon name="users" size={18} /><span>Health worker is with them: <b>{v.helper.name}</b>, <a href={`tel:${v.helper.phone}`}>{v.helper.phone}</a>. They can measure things for you.</span></p>}
        {v.carers?.map((c: any) => <p key={c.id} class="row" style={{ gap: '6px' }}><Icon name="users" size={18} /><span>{RELATIONS[c.relation as keyof typeof RELATIONS]}: <b>{c.name}</b>{c.phone && <>, <a href={`tel:${c.phone}`}>{c.phone}</a></>}</span></p>)}
        <p class="pre">{v.reason}</p>{v.triage && <p class="triage"><b>Handed over by {v.triagedBy}: </b>{v.triage}</p>}
        {active ? <div class="row"><Button icon="audio" disabled={!!inCall} onClick={() => void startCall(id, v.patient.name, false)}>Voice call</Button><Button icon="video" kind="soft" disabled={!!inCall} onClick={() => void startCall(id, v.patient.name, true)}>Video</Button><Button kind="soft" icon="right" onClick={() => setDlg('hand')}>Hand over</Button><Button kind="soft" icon="clock" onClick={() => setDlg('follow')}>Follow-up</Button><Button kind="plain" onClick={() => confirm('Mark this patient as not reached?') && act('no-show', 'Marked as missed').then(() => go('/', true))}>Cannot reach patient</Button></div>
          : ['booked', 'waiting'].includes(v.status) && (mine || !v.provider) ? <div class="row"><Button big onClick={begin}>Start visit</Button>{mine && <Button kind="plain" onClick={() => confirm('Cancel this visit? The patient will be told.') && act('cancel', 'Visit cancelled').then(() => go('/', true))}>Cancel visit</Button>}</div> : null}</Card>
      <div class="room"><div class="stack">
        {active || v.status === 'completed' ? <><Tabs value={wide && tab === 'chat' ? 'record' : tab} onChange={setTab} tabs={[...(wide ? [] : [{ id: 'chat' as const, label: 'Chat', icon: 'chat' as const }]), { id: 'record', label: 'Record', icon: 'record' }, { id: 'notes', label: 'Notes', icon: 'list' }, { id: 'medicine', label: 'Medicine', icon: 'pill' }]} />
          {tab === 'notes' ? (active ? <><SafetyLine id={v.patient.id} /><Notes v={v} /></> : <FinishedNotes v={v} />) : tab === 'medicine' ? <><SafetyLine id={v.patient.id} /><Medicine v={v} /></> : tab === 'chat' && !wide ? <Chat visit={v} other={v.patient.name} /> : <RecordPane id={v.patient.id} />}</>
          : <Empty icon="record">Start the visit to open the record and write notes.</Empty>}</div>
        {wide && (active || v.status !== 'waiting') && <Chat visit={v} other={v.patient.name} />}</div>
      {dlg === 'follow' && <Dialog title="Set a follow-up" onClose={() => setDlg('')}><FollowUpForm v={v} done={() => setDlg('')} /></Dialog>}
      {dlg === 'hand' && <Dialog title="Hand over to a doctor" onClose={() => setDlg('')}><HandoverForm v={v} /></Dialog>}</>;
  }}</Data></Page>;
}
/** Allergies stay on screen wherever decisions about medicine are made. */
function SafetyLine({ id }: { id: string }) { const r = useData(`/patients/${id}/record`); return r.data ? r.data.history.some((h: any) => h.kind === 'allergy') ? <Allergies history={r.data.history} /> : <Notice tone="warn">No allergies recorded. Ask before you prescribe.</Notice> : null; }

// --- Patients
function AskReason({ id, onDone }: { id: string; onDone: () => void }) {
  const form = useForm(async (v) => { await api('POST', `/patients/${id}/access`, v); onDone(); });
  return <Card title="Why do you need this record?"><p>You have no visit with this patient. The patient will be told that you opened the record, and can read your reason. It stays open for 24 hours.</p><form class="stack" onSubmit={form.submit}><Area label="Reason" name="reason" required maxLength={300} placeholder="Patient phoned the clinic about test results" /><FormError form={form} /><Button type="submit" busy={form.busy}>Open record</Button></form></Card>;
}
export function PatientList({ to }: { to?: (p: any) => string }) {
  const [q, setQ] = useState(''), [term, setTerm] = useState('');
  useEffect(() => { const t = setTimeout(() => setTerm(q.trim()), 500); return () => clearTimeout(t); }, [q]);
  const list = useData<any[]>(`/patients${term.length >= 2 ? `?q=${encodeURIComponent(term)}` : ''}`), admin = me.get()?.role === 'admin';
  return <Card><Field label="Find a patient" name="q" type="search" value={q} onInput={(e: any) => setQ(e.currentTarget.value)} placeholder="Name, phone or patient code" autocomplete="off" />
    <Data of={list} blank={<Empty icon="search">{term.length >= 2 ? 'No patient matches. Check the spelling, or register them.' : 'Your patients will appear here.'}</Empty>}>{(l) => <ul class="list">{l.map((p) => { const inner = <><Avatar name={p.name} /><div><b>{p.name}</b><p>{who(p)}</p><p class="num">{p.code}{p.phone && `, ${p.phone}`}</p></div>{!p.active && <Tag tone="bad">Off</Tag>}</>; return <li key={p.id}>{to ? <Link to={to(p)} class="item">{inner}<Icon name="right" size={18} /></Link> : <div class="item wrap">{inner}{admin && p.age < 18 && <FamilyButton p={p} />}{admin && <ResetButton p={p} />}</div>}</li>; })}</ul>}</Data></Card>;
}
function FamilyButton({ p }: { p: any }) { const [open, setOpen] = useState(false); return <><Button kind="soft" onClick={() => setOpen(true)}>Family</Button>{open && <FamilyDialog p={p} onClose={() => setOpen(false)} />}</>; }
function FamilyDialog({ p, onClose }: { p: any; onClose: () => void }) {
  const url = `/admin/patients/${p.id}/family`, l = useData<any[]>(url);
  const form = useForm(async (v, f) => { await api('POST', url, v); f?.reset(); say('Added'); void l.reload(); });
  return <Dialog title={`Who cares for ${p.name}`} onClose={onClose}><Data of={l} blank={<p class="muted">Nobody yet.</p>}>{(rows) => <ul class="list" style={{ margin: 0 }}>{rows.map((g) => <li class="item" key={g.id}><div><b>{g.name}</b><p>{RELATIONS[g.relation as keyof typeof RELATIONS]}, {g.phone}</p></div><Button kind="plain" onClick={() => confirm(`Stop ${g.name} from managing ${p.name}'s care?`) && attempt(async () => { await api('DELETE', `${url}/${g.id}`); void l.reload(); })}>Remove</Button></li>)}</ul>}</Data>
    <form class="stack" onSubmit={form.submit}><h3>Add someone</h3><Notice tone="warn">Check that they are the parent or legal guardian first. They will see this child's health record.</Notice><Field label="Their patient code" name="guardianCode" required maxLength={20} autocomplete="off" /><Select label="They are the child's" name="relation" options={RELATIONS} /><FormError form={form} /><Button type="submit" busy={form.busy}>Add</Button></form></Dialog>;
}
export function ResetButton({ p, staff }: { p: any; staff?: boolean }) {
  const [pw, setPw] = useState('');
  return <><Button kind="soft" onClick={() => confirm(`Give ${p.name} a new temporary password? Check who they are first. They will be signed out everywhere.`) && attempt(async () => setPw((await api('POST', `/admin/users/${p.id}/reset`, { twoFactor: !!staff })).password))}>Reset password</Button>{pw && <PasswordSlip name={p.name} login={p.phone ?? p.code} password={pw} onClose={() => setPw('')} />}</>;
}
export const PasswordSlip = ({ name, login, password, onClose }: { name: string; login: string; password: string; onClose: () => void }) => <Dialog title="Write this down now" onClose={onClose}><p>{name} signs in with:</p><dl class="facts" style={{ fontSize: '1.15rem' }}><dt>Sign in</dt><dd class="num">{login}</dd><dt>Password</dt><dd class="num">{password}</dd></dl><Notice>This password is shown only once. They will choose their own when they first sign in.</Notice><Button wide onClick={onClose}>Done</Button></Dialog>;

export function RegisterPatient({ backTo, onDone }: { backTo: string; onDone: (id: string) => void }) {
  const [dob, setDob] = useState(''), [slip, setSlip] = useState<any>(null);
  const form = useForm(async (v) => { const r = await api('POST', '/patients', { ...v, consent: v.consent === 'on' }); setSlip({ ...r, name: v.name, login: v.phone || r.code }); });
  return <Page title="Register a patient" back={backTo} narrow><form class="stack" onSubmit={form.submit}><Card><PatientFields dob={dob} setDob={setDob} short /><Field label="Phone number, if they have one" name="phone" type="tel" placeholder="0770 000 000" hint="Without a phone, they sign in with a patient code." />{!!dob && Date.parse(dob) > Date.now() - 18 * 365.25 * 86_400_000 && <><Field label="Parent's patient code, if they have an account" name="guardianCode" maxLength={20} autocomplete="off" hint="The parent can then manage this child from their own phone." /><Select label="Parent is the child's" name="relation" options={RELATIONS} /></>}</Card>
    <Card title="Emergency contact"><Field label="Name" name="emergencyName" maxLength={100} /><Field label="Phone" name="emergencyPhone" type="tel" maxLength={30} /></Card>
    <label class="checkline"><input type="checkbox" name="consent" required /><span>The patient agrees to get care by phone or internet<small>Explain it in their language: care from a distance has limits, and their record is private.</small></span></label><FormError form={form} /><Button type="submit" big wide busy={form.busy}>Register patient</Button></form>
    {slip && <PasswordSlip name={slip.name} login={slip.login} password={slip.password} onClose={() => { refresh('/patients'); onDone(slip.id); }} />}</Page>;
}
function PatientPage({ id }: { id: string }) {
  const r = useData(`/patients/${id}/record`), needs = r.error?.code === 'reason_required';
  return <Page title={r.data?.patient.name ?? 'Patient'} back="/patients" actions={r.data && !needs && <Link to={`/book-for/${id}`} class="btn main">Book a visit</Link>}>{needs ? <AskReason id={id} onDone={r.reload} /> : <Data of={r}>{(d) => <RecordView data={d} />}</Data>}</Page>;
}
function PastVisit({ id }: { id: string }) {
  const s = useData(`/visits/${id}`);
  return <Page title={s.data ? `Visit, ${day(s.data.endedAt ?? s.data.createdAt)}` : 'Visit'} back={s.data ? `/patient/${s.data.patient.id}` : '/patients'} narrow>{s.error?.status === 404 ? <Empty icon="record">Another clinician handled this visit. The summary is in the patient's record.</Empty> : <Data of={s}>{(v) => <><Card>{v.private && <Notice tone="warn" icon="lock"><b>Private visit. Do not tell the parents.</b></Notice>}<p class="pre">{v.reason}</p></Card><FinishedNotes v={v} /><Chat visit={v} other={v.patient.name} /></>}</Data>}</Page>;
}

// --- Follow-ups and hours
function FollowUps() {
  const f = useData<any[]>('/follow-ups'), close = (id: string, status: string) => attempt(async () => { await api('POST', `/follow-ups/${id}/close`, { status }); refresh('/follow-ups'); });
  return <Page title="Follow-ups" narrow><Card><Data of={f} blank={<Empty icon="check">No open follow-ups. Set one during a visit.</Empty>}>{(l) => <ul class="list">{l.map((x) => { const late = x.dueDate < ymd(); return <li class="item" key={x.id} style={{ flexWrap: 'wrap' }}><div style={{ flexBasis: '55%' }}><b><Link to={`/patient/${x.patient.id}`}>{x.patient.name}</Link></b><p>{x.reason}</p><Tag tone={late ? 'bad' : 'info'}>{late ? 'Late, was due' : 'Due'} {date(x.dueDate)}</Tag> {x.private && <PrivateTag />}</div><Button kind="soft" icon="check" onClick={() => close(x.id, 'done')}>Done</Button><Button kind="plain" onClick={() => confirm('Remove this follow-up?') && close(x.id, 'cancelled')}>Remove</Button></li>; })}</ul>}</Data></Card></Page>;
}
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const TIMES = Object.fromEntries(Array.from({ length: 1440 / SLOT_MINUTES + 1 }, (_, i) => [String(i * SLOT_MINUTES), i * SLOT_MINUTES === 1440 ? 'Midnight' : clock(i * SLOT_MINUTES)]));
function Hours() {
  const h = useData<any[]>('/me/availability'), [rows, setRows] = useState<any[] | null>(null), first = useRef(true);
  useEffect(() => { if (h.data && h.at && (first.current || !rows)) { setRows(h.data); if (!h.error) first.current = false; } }, [h.data]);
  const form = useForm(async () => { await api('PUT', '/me/availability', rows); say('Your hours are saved'); refresh('/me/availability', '/providers'); });
  const set = (i: number, k: string) => (e: any) => { const x = Number(e.currentTarget.value); setRows(rows!.map((r, j) => (j === i ? { ...r, [k]: x } : r))); };
  return <Page title="My hours" narrow><p class="muted">Patients can book {SLOT_MINUTES}-minute visits in these hours. Visits already booked do not change.</p>{!rows ? <Data of={h}>{() => null}</Data> : <form class="stack" onSubmit={form.submit}>{[1, 2, 3, 4, 5, 6, 0].map((d) => <Card key={d} title={DAYS[d]} action={<Button kind="plain" icon="plus" onClick={() => setRows([...rows, { weekday: d, start: 540, end: 1020 }])}>Add hours</Button>}>
    {rows.some((r) => r.weekday === d) ? rows.map((r, i) => r.weekday === d && <div class="row" key={i} style={{ flexWrap: 'nowrap', alignItems: 'end' }}><div class="grow"><Select label="From" name={`s${i}`} options={TIMES} value={String(r.start)} onInput={set(i, 'start')} /></div><div class="grow"><Select label="To" name={`e${i}`} options={TIMES} value={String(r.end)} onInput={set(i, 'end')} /></div><button type="button" class="iconbtn" aria-label={`Remove ${DAYS[d]} hours`} onClick={() => setRows(rows.filter((_, j) => j !== i))}><Icon name="x" /></button></div>) : <p class="muted">Not working</p>}</Card>)}
    <FormError form={form} /><Button type="submit" big wide busy={form.busy}>Save my hours</Button></form>}</Page>;
}
function Profile() { const u = me.use()!; return <Page title="My profile" narrow><Card><div class="row"><Avatar name={u.name} /><div class="grow"><b>{u.name}</b><p class="muted">{u.title || (u.role === 'nurse' ? 'Nurse' : 'Doctor')}, {u.phone}</p></div>{u.canPrescribe && <Tag tone="good">Can prescribe</Tag>}</div></Card><AccountCards /></Page>; }

function BookFor({ id }: { id: string }) { const r = useData(`/patients/${id}/record`); return <Book patientId={id} name={r.data?.patient.name} teen={isTeen(r.data?.patient.age)} backTo={`/patient/${id}`} />; }

export function Clinic({ p }: { p: string }) {
  const [, a, id] = p.split('/'); path.use();
  switch (a) {
    case '': return <Today />;
    case 'visit': return <Workspace id={id} key={id} />;
    case 'patients': return <Page title="Patients" narrow actions={<Link to="/register-patient" class="btn main"><Icon name="plus" size={20} />Register</Link>}><PatientList to={(x) => `/patient/${x.id}`} /></Page>;
    case 'register-patient': return <RegisterPatient backTo="/patients" onDone={(x) => go(`/patient/${x}`, true)} />;
    case 'patient': return <PatientPage id={id} key={id} />;
    case 'book-for': return <BookFor id={id} key={id} />;
    case 'past': return <PastVisit id={id} key={id} />;
    case 'follow-ups': return <FollowUps />;
    case 'hours': return <Hours />;
    case 'profile': return <Profile />;
    default: return <NotHere />;
  }
}
