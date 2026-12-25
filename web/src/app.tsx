import { useEffect, useState } from 'preact/hooks';
import { api, clinic, discard, isTeen, me, online, outbox, refresh, useData } from './api.ts';
import { CallView } from './callview.tsx';
import { ago } from './format.ts';
import { startLive, stopLive } from './live.ts';
import { careFor, caringFor, go, path, toast } from './store.ts';
import { Button, Card, Data, Dialog, Empty, Icon, type IconName, lazy, Link, Page } from './ui.tsx';
import { MustSetUp } from './pages/account.tsx';
import { AddChild, CaringBar, LinkChild, useChild } from './pages/family.tsx';
import { Book, CareNow, Emergency, Home, MyRecord, PatientProfile, RxPage, Visits } from './pages/patient.tsx';
import { PharmacyPage, Start } from './pages/start.tsx';
import { PatientVisit } from './pages/visit.tsx';

const Clinic = lazy(() => import('./pages/clinic.tsx').then((m) => m.Clinic));
const Outreach = lazy(() => import('./pages/outreach.tsx').then((m) => m.Outreach));
const Trouble = lazy(() => import('./pages/trouble.tsx').then((m) => m.Trouble));
const Admin = lazy(() => import('./pages/admin.tsx').then((m) => m.Admin));

const NAV: Record<string, [string, IconName, string][]> = {
  patient: [['/', 'home', 'Home'], ['/visits', 'calendar', 'Visits'], ['/record', 'record', 'Record'], ['/profile', 'user', 'Profile']],
  worker: [['/', 'home', 'Home'], ['/people', 'users', 'People'], ['/profile', 'user', 'Profile']],
  clinician: [['/', 'list', 'Today'], ['/patients', 'users', 'Patients'], ['/follow-ups', 'clock', 'Follow-ups'], ['/hours', 'calendar', 'My hours'], ['/profile', 'user', 'Profile']],
  admin: [['/', 'chart', 'Reports'], ['/staff', 'users', 'Staff'], ['/patients', 'user', 'Patients'], ['/activity', 'list', 'Activity'], ['/settings', 'gear', 'Settings']],
};

function Notifications() {
  const n = useData<any[]>('/notifications');
  useEffect(() => { if (n.data?.some((x) => !x.readAt)) void api('POST', '/notifications/read').then(() => refresh('/notifications'), () => {}); }, [!!n.data]);
  return <Page title="Messages and reminders" back="/" narrow><Card><Data of={n} blank={<Empty icon="bell">Nothing new.</Empty>}>{(l) => <ul class="list">{l.map((x) => <li key={x.id}><Link to={x.link} class="item"><div><b>{x.title}</b><p>{x.body}</p><small>{ago(x.at)}{ago(x.at) === 'just now' ? '' : ' ago'}</small></div></Link></li>)}</ul>}</Data></Card></Page>;
}

function NetPill() {
  const up = online.use(), waiting = outbox.use(), [open, setOpen] = useState(false);
  const failed = waiting.filter((w) => w.error).length;
  if (up && !waiting.length) return null;
  return <><button class="netpill" onClick={() => setOpen(true)}><Icon name={up ? 'clock' : 'noNet'} size={16} />{failed ? `${failed} not sent` : waiting.length ? `${waiting.length} waiting` : 'No network'}</button>
    {open && <Dialog title={up ? 'Waiting to send' : 'No network'} onClose={() => setOpen(false)}>{!up && <p>You can still read what is saved, write messages and ask for care. We will send everything when you have signal.</p>}
      {!!waiting.length && <ul class="list" style={{ margin: 0 }}>{waiting.map((w) => <li class="item" key={w.id}><div><b class="clip">{w.label}</b><p>{w.error ?? `Saved ${ago(w.at)}${ago(w.at) === 'just now' ? '' : ' ago'}`}</p></div>{w.error && <Button kind="soft" onClick={() => void discard(w.id)}>Remove</Button>}</li>)}</ul>}<Button wide onClick={() => setOpen(false)}>OK</Button></Dialog>}</>;
}

function Bell() {
  const n = useData<any[]>('/notifications'), fresh = n.data?.some((x) => !x.readAt);
  return <Link to="/notifications" class="iconbtn" aria-label={fresh ? 'Messages and reminders, new' : 'Messages and reminders'}><Icon name="bell" />{fresh && <i class="dot" />}</Link>;
}

function PatientApp({ p }: { p: string }) {
  const [, a, id] = p.split('/'), child = useChild();
  switch (a) {
    case '': return <Home />;
    case 'add-child': return <AddChild />;
    case 'link-child': return <LinkChild />;
    case 'now': return <CareNow />;
    case 'book': return <Book patientId={child?.id} name={child?.name} teen={!child && isTeen(me.get()?.age)} />;
    case 'visits': return <Visits />;
    case 'visit': return <PatientVisit id={id} key={id} />;
    case 'record': return <MyRecord />;
    case 'emergency': return <Emergency />;
    case 'profile': return <PatientProfile />;
    default: return <NotHere />;
  }
}
export const NotHere = () => <Page title="Page not found" narrow><Empty icon="search" action={<Link to="/" class="btn main">Go home</Link>}>This page does not exist, or you cannot open it.</Empty></Page>;

const Toast = () => { const t = toast.use(); return <div aria-live="polite">{t && <div class={`toast ${t.bad ? 'bad' : ''}`}>{t.text}</div>}</div>; };

export function App() {
  const user = me.use(), full = path.use(), cfg = clinic.use(), p = full.split('?')[0];
  useEffect(() => { if (user) startLive(); else stopLive(); }, [user?.id, user?.mustChange, user?.mustSet2fa]);
  // Notices about a child carry ?for=<child>. Switch to that child before any screen loads.
  const child = caringFor.use(), target = new URLSearchParams(full.split('?')[1]).get('for');
  useEffect(() => { if (user?.role === 'patient' && target) { careFor(target === user.id ? '' : target); go(p, true); } }, [target, user?.id]);
  if (!user) return <><Start /><Toast /></>;
  if (user.mustChange || user.mustSet2fa) return <><MustSetUp /><Toast /></>;
  if (p === '/pharmacy') return <PharmacyPage />;
  if (target && user.role === 'patient') return null;
  const role = user.role === 'doctor' || user.role === 'nurse' ? 'clinician' : user.role, tab = `/${p.split('/')[1]}`;
  const under: Record<string, string> = role === 'patient' ? { '/visit': '/visits', '/rx': '/record' } : role === 'worker' ? { '/person': '/people', '/book': '/people', '/link': '/people', '/visit': '/', '/help': '/' } : { '/patient': '/patients', '/past': '/patients', '/visit': '/' };
  const at = tab === '/check' || tab === '/problem' ? (role === 'admin' ? '/settings' : '/profile') : tab === '/problems' ? '/' : under[tab] ?? tab;
  return <div class="shell">
    <header class="top"><div><Link to="/"><strong>{cfg.clinicName}</strong></Link><span class="grow" /><NetPill /><Bell /></div><div class="cloth" style={{ minHeight: 0, padding: 0 }} /></header>
    {role === 'patient' && <CaringBar />}
    <nav class="nav" aria-label="Main">{NAV[role].map(([to, icon, label]) => <Link key={to} to={to} aria-current={at === to ? 'page' : undefined}><Icon name={icon} /><span>{label}</span></Link>)}</nav>
    {p === '/check' || p === '/problem' ? <Trouble p={p} key={p} /> : p === '/notifications' ? <Notifications /> : tab === '/rx' && role !== 'admin' ? <RxPage id={p.split('/')[2]} key={p} /> : role === 'patient' ? <PatientApp p={p} key={child} /> : role === 'worker' ? <Outreach p={p} /> : role === 'admin' ? <Admin p={p} /> : <Clinic p={p} />}
    <CallView /><Toast />
  </div>;
}
