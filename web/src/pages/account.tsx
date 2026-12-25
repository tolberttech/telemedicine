import { useState } from 'preact/hooks';
import { api, loadMe, me, outbox, signOut } from '../api.ts';
import { stopLive } from '../live.ts';
import { go, say } from '../store.ts';
import { attempt, Button, Card, Field, FormError, Icon, Link, Notice, Page, Password, Tag, useForm } from '../ui.tsx';

function PasswordForm({ onDone }: { onDone: () => void }) {
  const staff = me.get()?.role !== 'patient';
  const form = useForm(async (v, f) => { await api('POST', '/auth/password', v); f?.reset(); say('Password changed'); await loadMe(); onDone(); });
  return <form class="stack" onSubmit={form.submit}><Password label="Current password" name="current" /><Password label="New password" name="next" auto="new-password" hint={`At least ${staff ? 12 : 8} letters or numbers. Three or four small words are easy to remember.`} /><FormError form={form} /><Button type="submit" wide busy={form.busy}>Change password</Button></form>;
}
function TwoFactor() {
  const [s, setS] = useState<{ secret: string; uri: string; qr: string } | null>(null);
  const form = useForm(async (v) => { await api('POST', '/auth/2fa/enable', v); say('Authenticator app is on'); await loadMe(); });
  const begin = () => attempt(async () => {
    const r = await api('POST', '/auth/2fa/setup');
    const q = (await import('qrcode-generator')).default(0, 'M'); q.addData(r.uri); q.make();
    setS({ ...r, qr: q.createDataURL(5, 8) });
  });
  if (!s) return <><p>A second code from an app such as Google Authenticator keeps patient records safe if someone learns your password. The app works without network.</p><Button onClick={begin}>Set it up</Button></>;
  return <form class="stack" onSubmit={form.submit}><p>1. Scan this with your authenticator app, or type in the key.</p><img src={s.qr} alt="Code to scan with your authenticator app" width="200" /><p class="num"><b>{s.secret.match(/.{4}/g)!.join(' ')}</b></p><Field label="2. Enter the 6-digit code it shows" name="code" required inputmode="numeric" autocomplete="one-time-code" maxLength={7} /><FormError form={form} /><Button type="submit" busy={form.busy}>Turn on</Button></form>;
}
export function AccountCards() {
  const user = me.use()!, [open, setOpen] = useState(false);
  const leave = () => attempt(async () => {
    const n = outbox.get().length;
    if (n && !confirm(`${n} ${n === 1 ? 'thing has' : 'things have'} not been sent yet and will be lost. Sign out anyway?`)) return;
    await signOut(); stopLive(); go('/', true);
  });
  return <>{user.role !== 'patient' && <Card title="Authenticator app" action={user.twoFactor && <Tag tone="good">On</Tag>}>{user.twoFactor ? <p class="muted">You need a code each time you sign in. If you lose your phone, ask an admin to reset it.</p> : <TwoFactor />}</Card>}
    <Card title="Password">{open ? <PasswordForm onDone={() => setOpen(false)} /> : <Button kind="soft" onClick={() => setOpen(true)}>Change password</Button>}</Card>
    <Card title="Help"><ul class="list"><li><Link to="/check" class="item"><Icon name="audio" /><div><b>Test this phone</b><p>Check the network, microphone and calls</p></div><Icon name="right" size={18} /></Link></li><li><Link to="/problem" class="item"><Icon name="alert" /><div><b>Report a problem</b><p>Tell the clinic what is not working</p></div><Icon name="right" size={18} /></Link></li></ul></Card>
    <Button kind="soft" icon="out" wide onClick={leave}>Sign out</Button></>;
}
/** Shown before anything else when an account still needs a password or authenticator app. */
export function MustSetUp() {
  const user = me.use()!;
  return <Page title={user.mustChange ? 'Choose your own password' : 'Set up your authenticator app'} narrow>{user.mustChange ? <><Notice>You signed in with a temporary password. Choose one only you know.</Notice><Card><PasswordForm onDone={() => {}} /></Card></> : <Card><TwoFactor /></Card>}
    <Button kind="plain" onClick={() => attempt(async () => { await signOut(); go('/', true); })}>Sign out</Button></Page>;
}
