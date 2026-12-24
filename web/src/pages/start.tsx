import { useState } from 'preact/hooks';
import { APP_NAME, COUNTIES, TRAVEL_TIMES } from '../../../shared/constants.ts';
import { api, clinic, type Me, signedIn } from '../api.ts';
import { date, rxCode, ymd } from '../format.ts';
import { go, path, say, sharedPhone } from '../store.ts';
import { Button, Choices, Field, FormError, Link, Notice, Password, Select, Tag, useForm } from '../ui.tsx';

function Gate({ title, children }: { title: string; children: any }) {
  document.title = title;
  return <div class="gate">
    <div><div class="cloth" /><header class="gate-top"><img src="/icon.svg" alt="" width="52" height="52" /><h1>{clinic.use().clinicName || APP_NAME}</h1><p>See a doctor or nurse from where you are.</p></header></div>
    <main class="gate-main"><h2 style={{ fontSize: '1.45rem' }}>{title}</h2>{children}</main>
  </div>;
}
const SharedPhone = () => <label class="checkline"><input type="checkbox" name="shared" /><span>Other people use this phone<small>We will not save your health information on it, and you will be signed out sooner.</small></span></label>;

function SignIn() {
  const [needCode, setNeedCode] = useState(false);
  const form = useForm(async (v) => {
    sharedPhone.set(!!v.shared);
    try { await signedIn(await api<Me>('POST', '/auth/login', { login: v.login, password: v.password, code: v.code ?? '', shared: !!v.shared })); go('/', true); }
    catch (e: any) { if (e.code === 'code_needed') { setNeedCode(true); if (!needCode) return; } throw e; }
  });
  return <Gate title="Sign in">
    <form class="stack" onSubmit={form.submit}>
      <FormError form={form} />
      <Field label="Phone number or patient code" name="login" required autocomplete="username" autocapitalize="characters" placeholder="0770 000 000" />
      <Password label="Password" name="password" />
      {needCode && <Field label="6-digit code from your authenticator app" name="code" required inputmode="numeric" autocomplete="one-time-code" maxLength={7} />}
      <SharedPhone />
      <Button type="submit" big wide busy={form.busy}>Sign in</Button>
    </form>
    <Link to="/register" class="btn soft big wide">I am new here</Link>
    <div class="row" style={{ justifyContent: 'space-between' }}><Link to="/forgot">Forgot password?</Link><Link to="/pharmacy">I work at a pharmacy</Link></div>
  </Gate>;
}

/** Shared by patients signing up and by staff signing someone up. */
export function PatientFields({ dob, setDob, short, child: own, home }: { dob: string; setDob: (d: string) => void; short?: boolean; /** Added by a parent, who is the guardian already. */ child?: boolean; home?: { county: string; community: string; travelTime: string } }) {
  const child = dob && Date.parse(dob) > Date.now() - 18 * 365.25 * 86_400_000;
  return <>
    <Field label="Full name" name="name" required maxLength={100} autocomplete={short ? 'off' : 'name'} />
    <Field label="Date of birth" name="dob" type="date" required max={ymd()} min="1900-01-01" value={dob} onInput={(e: any) => setDob(e.currentTarget.value)} hint="If you do not know the day, choose the 1st of January." />
    {child && !own && <Field label="Parent or guardian's name" name="guardian" required maxLength={100} />}
    <Choices label="Sex" name="sex" options={[{ value: 'female', label: 'Female' }, { value: 'male', label: 'Male' }]} />
    <Select label="County" name="county" options={COUNTIES} blank="Choose a county" required value={home?.county} />
    <Field label="Town, village or community" name="community" maxLength={120} value={home?.community} />
    {home ? <input type="hidden" name="travelTime" value={home.travelTime} /> : <Choices label="How long does it take to reach the nearest clinic?" name="travelTime" options={Object.entries(TRAVEL_TIMES).map(([value, label]) => ({ value, label }))} />}
  </>;
}
function Register() {
  const [dob, setDob] = useState('');
  const form = useForm(async (v) => {
    sharedPhone.set(!!v.shared);
    await signedIn(await api<Me>('POST', '/auth/register', { ...v, consent: v.consent === 'on', shared: !!v.shared }));
    go('/', true);
  });
  return <Gate title="Create your account">
    <form class="stack" onSubmit={form.submit}>
      <PatientFields dob={dob} setDob={setDob} />
      <Field label="Phone number" name="phone" type="tel" required autocomplete="tel" placeholder="0770 000 000" hint="You will sign in with this number." />
      <Password label="Choose a password" name="password" auto="new-password" hint="At least 8 letters or numbers. Three small words are easy to remember." />
      <SharedPhone />
      <label class="checkline"><input type="checkbox" name="consent" required /><span>I agree to get care by phone or internet<small>A doctor or nurse cannot examine you in person and may send you to a clinic. Your record is private: only you and the health workers caring for you can open it, and you can see who did.</small></span></label>
      <FormError form={form} />
      <Button type="submit" big wide busy={form.busy}>Create account</Button>
    </form>
    <Link to="/">I already have an account</Link>
  </Gate>;
}

function Forgot() {
  const cfg = clinic.use();
  const [phone, setPhone] = useState('');
  const ask = useForm(async (v) => { await api('POST', '/auth/reset/request', v); setPhone(v.phone); });
  const confirm = useForm(async (v) => { await api('POST', '/auth/reset/confirm', { ...v, phone }); say('Password changed. Please sign in.'); go('/', true); });
  return <Gate title="Forgot your password?">
    {!cfg.smsReset ? <Notice>Contact the clinic{cfg.helpPhone && <> on <a href={`tel:${cfg.helpPhone}`}>{cfg.helpPhone}</a></>}. They will check who you are and give you a new password.</Notice>
      : !phone ? <form class="stack" onSubmit={ask.submit}><FormError form={ask} /><Field key="phone" label="Phone number" name="phone" type="tel" required autocomplete="tel" /><Button type="submit" big wide busy={ask.busy}>Send me a code</Button></form>
        : <form class="stack" onSubmit={confirm.submit}><Notice tone="good" icon="check">If this number has an account, a code is on its way by text message.</Notice><FormError form={confirm} />
          <Field key="code" label="6-digit code" name="code" required inputmode="numeric" autocomplete="one-time-code" maxLength={6} /><Password label="New password" name="password" auto="new-password" /><Button type="submit" big wide busy={confirm.busy}>Change password</Button></form>}
    <Link to="/">Back to sign in</Link>
  </Gate>;
}

export function Medicines({ items }: { items: any[] }) {
  return <ol>{items.map((m) => <li key={m.drug}><b>{m.drug} {m.strength}</b> <span class="muted">{m.form}</span><p>{m.dose}, {m.frequency.toLowerCase()}, for {m.days} {m.days === 1 ? 'day' : 'days'}</p><p class="muted">Give {m.quantity}{m.instructions && `. ${m.instructions}`}</p></li>)}</ol>;
}
export const RxStatus = ({ s }: { s: string }) => s === 'active' ? <Tag tone="good">Ready to use</Tag> : s === 'dispensed' ? <Tag>Already used</Tag> : s === 'expired' ? <Tag tone="warn">Too old to use</Tag> : <Tag tone="bad">Cancelled</Tag>;

function Pharmacy() {
  const [rx, setRx] = useState<any>(null);
  const preset = new URLSearchParams(location.search).get('code') ?? '';
  const find = useForm(async (v) => setRx(await api('POST', '/pharmacy/lookup', v)));
  const give = useForm(async (v) => setRx(await api('POST', '/pharmacy/dispense', { ...v, code: rx.code })));
  return <Gate title="Check a prescription">
    {!rx ? <form class="stack" onSubmit={find.submit}><FormError form={find} /><Field label="Prescription code" name="code" required value={preset} autocapitalize="characters" autocomplete="off" maxLength={14} hint="The 10 letters and numbers on the patient's phone or text." /><Button type="submit" big wide busy={find.busy}>Check code</Button></form>
      : <><article class="rx"><div class="cloth" /><div class="rx-body"><div class="row"><span class="rx-code grow">{rxCode(rx.code)}</span><RxStatus s={rx.status} /></div>
        <p><b>{rx.patient.name}</b>, {rx.patient.age} years</p><Medicines items={rx.items} />
        <p class="muted">{rx.prescriber.name}{rx.prescriber.title && `, ${rx.prescriber.title}`}{rx.prescriber.licence && `. Licence ${rx.prescriber.licence}`}. Written {date(rx.createdAt)}.</p>
        {rx.dispensedAt && <Notice tone="good" icon="check">Given on {date(rx.dispensedAt)} by {rx.dispensedBy}</Notice>}</div></article>
        {rx.status === 'active' && <form class="stack" onSubmit={give.submit}><FormError form={give} /><Field label="Your pharmacy's name and town" name="pharmacy" required minLength={3} maxLength={120} /><Button type="submit" big wide icon="check" busy={give.busy}>Medicine given to patient</Button><small>Check the patient's name first. A code can only be used once.</small></form>}
        <Button kind="soft" wide onClick={() => setRx(null)}>Check another code</Button></>}
    <Link to="/">Back</Link>
  </Gate>;
}

export function Start() {
  const p = path.use().split('?')[0];
  return p === '/register' ? <Register /> : p === '/forgot' ? <Forgot /> : p === '/pharmacy' ? <Pharmacy /> : <SignIn />;
}
export const PharmacyPage = Pharmacy;
