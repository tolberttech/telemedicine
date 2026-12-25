import { useState } from 'preact/hooks';
import { DISPOSITIONS, PROBLEMS } from '../../../shared/constants.ts';
import { api, clinic, loadConfig, me, refresh, useData } from '../api.ts';
import { date, dayTime, MODE, ymd } from '../format.ts';
import { go, say } from '../store.ts';
import { attempt, Avatar, Button, Card, Choices, Data, Dialog, Empty, Field, FormError, Icon, Link, Notice, Page, Select, Tag, useForm } from '../ui.tsx';
import { NotHere } from '../app.tsx';
import { AccountCards } from './account.tsx';
import { PasswordSlip, PatientList, RegisterPatient, ResetButton } from './clinic.tsx';

type Row = { label: string; count: number };
function Bars({ rows, names = {}, max = 8 }: { rows: Row[]; names?: Record<string, string>; max?: number }) {
  const [all, setAll] = useState(false), top = Math.max(1, ...rows.map((r) => r.count)), total = rows.reduce((s, r) => s + r.count, 0);
  if (!total) return <p class="muted">No finished visits in this period.</p>;
  return <><div class="bars">{(all ? rows : rows.slice(0, max)).map((r) => <div class="bar" key={r.label} title={`${names[r.label] ?? r.label}: ${r.count} of ${total}`}><span>{names[r.label] ?? r.label}</span><b>{r.count}</b><i ref={(el) => { el?.style.setProperty('--w', `${(r.count / top) * 100}%`); }} /></div>)}</div>{rows.length > max && <Button kind="plain" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${rows.length}`}</Button>}</>;
}
function Daily({ rows }: { rows: Row[] }) {
  const [on, setOn] = useState(-1), top = Math.max(1, ...rows.map((r) => r.count)), r = rows[on];
  return <><p class="muted" role="status">{r ? <><b>{r.count}</b> on {date(r.label)}</> : `Busiest day: ${top} visits. Tap a bar to see the day.`}</p>
    <div class="cols" onMouseLeave={() => setOn(-1)}>{rows.map((x, i) => <button type="button" key={x.label} aria-label={`${date(x.label)}: ${x.count} visits`} onMouseEnter={() => setOn(i)} onFocus={() => setOn(i)} onClick={() => setOn(i)}><i style={{ height: `${(x.count / top) * 100}%` }} /></button>)}</div><div class="axis"><span>{date(rows[0].label)}</span><span>{date(rows.at(-1)!.label)}</span></div></>;
}
const back = (n: number) => ymd(Date.now() - n * 86_400_000);
function Reports() {
  const [from, setFrom] = useState(back(29)), [to, setTo] = useState(ymd()), rep = useData(from && to ? `/admin/reports?from=${from}&to=${to}` : null);
  const trouble = useData<any[]>('/admin/problems'), open = trouble.data?.filter((x) => !x.doneAt).length ?? 0;
  return <Page title="Clinic report" actions={<><Button kind="soft" onClick={() => print()}>Print</Button><a class="btn soft" href={`/api/admin/reports.csv?from=${from}&to=${to}`} download><Icon name="download" size={20} />Spreadsheet</a></>}>
    <div class="row noprint"><div class="chips">{([[6, '7 days'], [29, '30 days'], [89, '90 days'], [364, '1 year']] as const).map(([n, l]) => <button type="button" class="chip" key={n} aria-pressed={from === back(n) && to === ymd()} onClick={() => { setFrom(back(n)); setTo(ymd()); }}>{l}</button>)}</div><div class="row range"><input type="date" aria-label="From" value={from} max={to} onChange={(e) => setFrom(e.currentTarget.value)} /><span>to</span><input type="date" aria-label="To" value={to} min={from} max={ymd()} onChange={(e) => setTo(e.currentTarget.value)} /></div></div>
    <Link to="/problems" class="btn soft"><Icon name="alert" size={20} />Problems reported: {open ? `${open} open` : 'none open'}</Link>
    <Data of={rep}>{(r) => { const t = r.totals; return <>
      <div class="stats"><div><b>{t.completed}</b><span>visits finished</span></div><div><b>{t.patients}</b><span>patients helped</span></div><div><b>{t.farPatients}</b><span>of them live 1 hour or more from a clinic</span></div><div><b>{t.helped}</b><span>visits with a health worker</span></div><div><b>{t.medianWait === null ? '–' : `${Math.round(t.medianWait)} min`}</b><span>usual wait to be seen</span></div>
        <div><b>{t.newPatients}</b><span>new patients</span></div><div><b>{t.missedRate === null ? '–' : `${Math.round(t.missedRate * 100)}%`}</b><span>visits missed</span></div><div><b>{t.dispensed} of {t.prescriptions}</b><span>prescriptions collected</span></div><div><b>{t.followUpsDone} of {t.followUps}</b><span>follow-ups done</span></div></div>
      <Card title="Visits finished each day"><Daily rows={r.daily} /></Card>
      <div class="grid2"><Card title="Diagnosis"><Bars rows={r.diagnosis} /></Card><Card title="County"><Bars rows={r.county} max={15} /></Card><Card title="Type of visit"><Bars rows={r.mode} names={MODE} /></Card><Card title="What happened next"><Bars rows={r.outcome} names={DISPOSITIONS} /></Card><Card title="Age"><Bars rows={r.age} /></Card><Card title="Sex"><Bars rows={r.sex} names={{ female: 'Female', male: 'Male' }} /></Card><Card title="Clinician"><Bars rows={r.provider} /></Card></div>
      <p class="muted">These are totals only. Small numbers for a county or diagnosis could still point to a person, so take care when sharing outside the clinic.</p></>; }}</Data></Page>;
}

const ROLE = { doctor: 'Doctor', nurse: 'Nurse', worker: 'Community health worker', admin: 'Admin' } as const;
function StaffForm({ s, onDone }: { s: any; onDone: (r?: any) => void }) {
  const [role, setRole] = useState<string>(s.role ?? 'doctor'), [rx, setRx] = useState<boolean>(s.id ? s.canPrescribe : true);
  const clinical = role === 'doctor' || role === 'nurse';
  const form = useForm(async (v) => { const body = { ...v, role, canPrescribe: clinical && rx }; if (s.id) { await api('PUT', `/admin/staff/${s.id}`, body); say('Saved'); onDone(); } else onDone({ ...(await api('POST', '/admin/staff', body)), name: v.name, login: v.phone }); refresh('/admin/staff'); });
  return <form class="stack" onSubmit={form.submit}>{!s.id && <Choices label="Role" name="role" value={role} onChange={(r) => { setRole(r); setRx(r === 'doctor'); }} options={Object.entries(ROLE).map(([value, label]) => ({ value, label }))} />}
    <Field label="Full name" name="name" required value={s.name} maxLength={100} />{!s.id && <Field label="Phone number" name="phone" type="tel" required placeholder="0770 000 000" />}
    {role === 'worker' && <Notice>They register people in their community and join their visits, even where there is no network. They see only visits they help with.</Notice>}
    {clinical && <><div class="fields"><Field label="Title" name="title" value={s.title} placeholder="Physician, Registered Nurse" /><Field label="Specialty" name="specialty" value={s.specialty} placeholder="General medicine" /><Field label="Licence number" name="licenceNo" value={s.licenceNo} required={rx} /><Field label="Clinic or hospital" name="facility" value={s.facility} /></div><Field label="Languages" name="languages" value={s.languages} placeholder="English, Kpelle" /><label class="checkline"><input type="checkbox" checked={rx} onChange={(e) => setRx(e.currentTarget.checked)} /><span>Can write prescriptions<small>Check their licence with the licensing board first.</small></span></label></>}
    <FormError form={form} /><Button type="submit" wide busy={form.busy}>{s.id ? 'Save' : 'Create account'}</Button></form>;
}
function Staff() {
  const list = useData<any[]>('/admin/staff'), [edit, setEdit] = useState<any>(null), [slip, setSlip] = useState<any>(null);
  const toggle = (s: any) => confirm(s.active ? `Turn off ${s.name}'s account? They will be signed out now.` : `Turn ${s.name}'s account back on?`) && attempt(async () => { const r = await api('POST', `/admin/users/${s.id}/active`, { active: !s.active }); refresh('/admin/staff'); say(s.active && r.upcoming ? `Account off. ${r.upcoming} booked visits still need another clinician or a call to the patient.` : s.active ? 'Account off' : 'Account on', !!(s.active && r.upcoming)); setEdit(null); });
  return <Page title="Staff" narrow actions={<Button icon="plus" onClick={() => setEdit({})}>Add</Button>}><Card><Data of={list}>{(l) => <ul class="list">{l.map((s) => <li key={s.id}><button type="button" class="item" onClick={() => setEdit(s)}><Avatar name={s.name} /><div><b>{s.name}</b><p>{ROLE[s.role as keyof typeof ROLE]}{s.facility && `, ${s.facility}`}</p></div>{!s.active ? <Tag tone="bad">Off</Tag> : !s.twoFactor ? <Tag tone="warn">No authenticator</Tag> : <Tag tone="good">Protected</Tag>}</button></li>)}</ul>}</Data></Card>
    {edit && <Dialog title={edit.id ? edit.name : 'Add a staff member'} onClose={() => setEdit(null)}><StaffForm s={edit} onDone={(r) => { setEdit(null); if (r) setSlip(r); }} />{edit.id && edit.id !== me.get()!.id && <div class="row"><ResetButton p={edit} staff /><Button kind="plain" onClick={() => toggle(edit)}>{edit.active ? 'Turn off account' : 'Turn on account'}</Button></div>}</Dialog>}
    {slip && <PasswordSlip {...slip} onClose={() => setSlip(null)} />}</Page>;
}

const ACTIONS: Record<string, string> = { login: 'Signed in', 'login.fail': 'Wrong password or code', 'record.view': 'Opened a health record', 'record.reason_given': 'Gave a reason to open a record', 'account.reset': 'Reset a password', 'account.disable': 'Turned off an account', 'account.enable': 'Turned on an account', 'account.register': 'New patient signed up', 'patient.register': 'Registered a patient', 'patient.search': 'Searched patients', 'patient.update': 'Changed patient details', 'visit.private': 'Made a visit private from parents', 'visit.shared': 'Shared a visit with parents', 'visit.create': 'New visit', 'visit.start': 'Started a visit', 'visit.handover': 'Handed over a patient', 'visit.cancel': 'Cancelled a visit', 'visit.no_show': 'Marked a visit missed', 'note.sign': 'Signed a note', 'note.addendum': 'Added to a note', 'rx.create': 'Wrote a prescription', 'rx.create_allergy_override': 'Prescribed despite an allergy warning', 'rx.cancel': 'Cancelled a prescription', 'rx.lookup': 'Pharmacy checked a prescription', 'rx.dispense': 'Pharmacy gave medicine', 'staff.create': 'Added staff', 'staff.update': 'Changed staff details', 'settings.update': 'Changed settings', 'report.export': 'Downloaded a report', '2fa.enable': 'Turned on authenticator', 'password.change': 'Changed password', 'password.reset': 'Reset own password', 'password.reset_request': 'Asked for a reset code', 'history.add': 'Added health history', 'history.remove': 'Removed health history', 'vitals.add': 'Added measurements', 'followup.create': 'Set a follow-up', 'family.add_child': 'Added a child', 'family.link': 'Linked a parent and child', 'family.unlink': 'Removed a parent from a child', 'family.share': 'Made a family code', 'worker.link': 'Health worker added a person', 'worker.link_fail': 'Health worker typed a wrong patient code', 'worker.unlink': 'Ended a health worker\'s access', 'problem.report': 'Reported a problem', 'problem.done': 'Marked a problem', 'followup.close': 'Closed a follow-up' };
function Activity() {
  const [action, setAction] = useState(''), [before, setBefore] = useState(0), l = useData<any[]>(`/admin/audit?action=${action}${before ? `&before=${before}` : ''}`);
  return <Page title="Activity"><p class="muted">Who did what, and when. Nobody can change or delete this list from the app. Health details are not shown here.</p><div class="chips">{([['', 'Everything'], ['record', 'Records opened'], ['login', 'Sign-ins'], ['account', 'Accounts'], ['rx', 'Prescriptions']] as const).map(([v, t]) => <button type="button" class="chip" key={v} aria-pressed={action === v} onClick={() => { setAction(v); setBefore(0); }}>{t}</button>)}</div>
    <Card><Data of={l} blank={<Empty icon="list">Nothing here.</Empty>}>{(rows) => <div class="table" tabIndex={0} role="region" aria-label="Activity list"><table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Patient code</th><th>Address</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td class="num">{dayTime(r.at)}</td><td>{r.actor ?? 'No account'}</td><td>{ACTIONS[r.action] ?? r.action}{r.detail && <><br /><small>{r.detail}</small></>}</td><td class="num">{r.patientCode}</td><td class="num">{r.ip}</td></tr>)}</tbody></table></div>}</Data></Card>
    <div class="row">{!!before && <Button kind="soft" onClick={() => setBefore(0)}>Newest</Button>}{l.data?.length === 50 && <Button kind="soft" onClick={() => { setBefore(l.data!.at(-1).id); scrollTo(0, 0); }}>Older</Button>}</div></Page>;
}

function Problems() {
  const l = useData<any[]>('/admin/problems'), mark = (x: any) => attempt(async () => { await api('POST', `/admin/problems/${x.id}/done`, { done: !x.doneAt }); refresh('/admin/problems'); });
  return <Page title="Problems reported" back="/" narrow><Card><Data of={l} blank={<Empty icon="check">Nobody has reported a problem.</Empty>}>{(rows) => <ul class="list">{rows.map((x) => <li class="item" key={x.id} style={{ flexWrap: 'wrap' }}><div style={{ flexBasis: '60%' }}><b>{PROBLEMS[x.kind as keyof typeof PROBLEMS]}</b><p class="pre" style={{ color: 'var(--ink)' }}>{x.text}</p><p>{x.name}, {ROLE[x.role as keyof typeof ROLE] ?? 'Patient'}{x.phone && <>, <a href={`tel:${x.phone}`}>{x.phone}</a></>}</p><small>{dayTime(x.writtenAt)}. {x.device}</small></div><Button kind={x.doneAt ? 'plain' : 'soft'} icon={x.doneAt ? undefined : 'check'} onClick={() => mark(x)}>{x.doneAt ? 'Open again' : 'Solved'}</Button></li>)}</ul>}</Data></Card></Page>;
}

function Settings() {
  const c = clinic.use(), [lines, setLines] = useState(c.emergency);
  const form = useForm(async (v) => { await api('PUT', '/admin/settings', { clinicName: v.clinicName, helpPhone: v.helpPhone, teenPrivacyFrom: Number(v.teenPrivacyFrom), emergency: lines }); await loadConfig(); say('Saved'); });
  const set = (i: number, k: string) => (e: any) => { const x = e.currentTarget.value; setLines(lines.map((l, j) => (j === i ? { ...l, [k]: x } : l))); };
  return <Page title="Settings" narrow><form class="stack" onSubmit={form.submit}><Card title="Clinic"><Field label="Name shown to patients" name="clinicName" required value={c.clinicName} maxLength={60} /><Field label="Help phone number" name="helpPhone" type="tel" value={c.helpPhone} hint="For people who cannot sign in." /></Card>
    <Card title="Private care for teenagers"><Select label="Can keep visits private from parents" name="teenPrivacyFrom" value={String(c.teenPrivacyFrom)} options={{ 0: 'Not allowed', ...Object.fromEntries([10, 11, 12, 13, 14, 15, 16, 17].map((n) => [n, `From age ${n}`])) }} hint="Agree this with your medical lead and a lawyer. Visits that are already private stay private if you change it." /></Card>
    <Card title="Emergency numbers"><Notice tone="warn">Call each number yourself before you save it. Patients see these in an emergency.</Notice>{lines.map((l, i) => <div class="row" key={i} style={{ flexWrap: 'nowrap', alignItems: 'end' }}><div class="grow"><Field label="Name" name={`l${i}`} value={l.label} onInput={set(i, 'label')} required maxLength={40} /></div><div class="grow"><Field label="Number" name={`n${i}`} type="tel" value={l.number} onInput={set(i, 'number')} required /></div><button type="button" class="iconbtn" aria-label={`Remove ${l.label}`} onClick={() => setLines(lines.filter((_, j) => j !== i))}><Icon name="x" /></button></div>)}{lines.length < 5 && <Button kind="soft" icon="plus" onClick={() => setLines([...lines, { label: '', number: '' }])}>Add a number</Button>}</Card>
    {!c.smsReset && <Notice>Text messages are not set up. Reminders only appear inside the app, and patients cannot reset their own password.</Notice>}<FormError form={form} /><Button type="submit" big wide busy={form.busy}>Save settings</Button></form><AccountCards /></Page>;
}
export function Admin({ p }: { p: string }) {
  switch (p.split('/')[1]) {
    case '': return <Reports />;
    case 'problems': return <Problems />;
    case 'staff': return <Staff />;
    case 'patients': return <Page title="Patients" narrow actions={<Link to="/register-patient" class="btn main"><Icon name="plus" size={20} />Register</Link>}><Notice icon="record">Admins can help patients sign in. Only their clinicians can open health records.</Notice><PatientList /></Page>;
    case 'register-patient': return <RegisterPatient backTo="/patients" onDone={() => go('/patients', true)} />;
    case 'activity': return <Activity />;
    case 'settings': return <Settings />;
    default: return <NotHere />;
  }
}
