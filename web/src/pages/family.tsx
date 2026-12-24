import { useEffect, useRef, useState } from 'preact/hooks';
import { RELATIONS } from '../../../shared/constants.ts';
import { api, type Child, clinic, isTeen, refresh, useData } from '../api.ts';
import { dayTime, STATUS } from '../format.ts';
import { careFor, caringFor, go, say } from '../store.ts';
import { attempt, Avatar, Button, Card, Data, Dialog, Field, FormError, Icon, Link, Notice, Page, Select, Tag, useForm } from '../ui.tsx';
import { PatientFields } from './start.tsx';

const open = (id: string) => { careFor(id); go('/'); };

/** The child on screen, or null when it is the signed-in person. */
export function useChild(): { id: string; name: string; age?: number } | null {
  const id = caringFor.use(), fam = useData<Child[]>(id ? '/family' : null);
  if (!id) return null;
  const c = fam.data?.find((x) => x.id === id);
  return { id, name: c?.name ?? 'your child', age: c?.age };
}
/** Shown to every parent of a teenager, whether or not anything is private, so the note itself gives nothing away. */
export function TeenNote({ child }: { child: { name: string; age?: number } | null }) {
  const from = clinic.use().teenPrivacyFrom;
  return child && isTeen(child.age) ? <Notice icon="lock">From age {from}, young people can keep some visits private so they feel safe asking for help. You may not see everything here.</Notice> : null;
}
export const KeepPrivate = ({ name }: { name?: string }) => <label class="checkline"><input type="checkbox" name="private" /><span>{name ? `${name} wants this kept private from their parents` : 'Keep this private from my parents'}<small>{name ? 'Parents' : 'They'} will not see this visit, its medicines or its reminders. Texts will only say you have a message. If a life is in danger, a health worker may need to tell someone who can help.</small></span></label>;

/** Always on screen while caring for a child, so nobody books or writes about the wrong person. */
export function CaringBar() {
  const id = caringFor.use(), fam = useData<Child[]>(id ? '/family' : null), c = fam.data?.find((x) => x.id === id);
  const since = useRef(0);
  useEffect(() => { since.current = Date.now(); }, [id]);
  // The link ended, or the child turned 18. Only a list fetched after opening this child counts: a saved one may be older than the child.
  useEffect(() => { if (id && fam.data && fam.at! > since.current && (!c || c.grown)) { say('You can no longer open that record.'); open(''); } }, [fam.data, id]);
  if (!id) return null;
  return <div class="caring" role="status"><Icon name="users" size={20} /><span class="grow">Caring for <b>{c?.name ?? 'your child'}</b></span><button type="button" onClick={() => open('')}>Back to me</button></div>;
}

export function FamilyCard({ short }: { short?: boolean }) {
  const fam = useData<Child[]>('/family'), [on, setOn] = useState<Child | null>(null);
  if (short && fam.data === undefined) return null;
  return <Card title="My children" action={<Link to="/add-child" class="btn soft"><Icon name="plus" size={20} />Add</Link>}>
    <Data of={fam} blank={<p class="muted">Add your children to get care for them from this phone.</p>}>{(l) => <ul class="list">{l.map((c) => <li key={c.id} class="item"><Avatar name={c.name} />
      {c.grown ? <div><b>{c.name}</b><p>Is 18 now, so only they can open their record. To sign in they use the code <b style={{ display: 'inline' }}>{c.code}</b> and a password from the clinic.</p></div>
        : <><div><b>{c.name}</b><p>{c.age < 1 ? 'Under 1 year' : `${c.age} ${c.age === 1 ? 'year' : 'years'}`}</p>{c.visit && <Tag tone={c.visit.status === 'booked' ? 'info' : 'warn'}>{c.visit.status === 'booked' ? dayTime(c.visit.startsAt!) : STATUS[c.visit.status as keyof typeof STATUS]}</Tag>}</div>
          {!short && <Button kind="plain" onClick={() => setOn(c)} aria-label={`Carers of ${c.name}`}>Carers</Button>}<Button kind="soft" onClick={() => open(c.id)} aria-label={`Open care for ${c.name}`}>Open</Button></>}</li>)}</ul>}</Data>
    {on && <Carers c={on} onClose={() => setOn(null)} />}</Card>;
}
function Carers({ c, onClose }: { c: Child; onClose: () => void }) {
  const [code, setCode] = useState<{ code: string; patientCode: string } | null>(null);
  return <Dialog title={`Who cares for ${c.name}`} onClose={onClose}>
    <p>You{c.carers?.length ? `, ${c.carers.join(', ')}` : ' only'}</p>
    {code ? <><p>On their own phone, they open <b>Profile</b>, tap <b>Add</b>, then <b>This child already has a record</b>, and enter:</p><dl class="facts num" style={{ fontSize: '1.2rem' }}><dt>Patient code</dt><dd>{code.patientCode}</dd><dt>Family code</dt><dd>{code.code}</dd></dl><Notice tone="warn">Give this only to someone you trust. They will see all of {c.name}'s health record. The code works once, for 24 hours.</Notice></>
      : <Button icon="plus" onClick={() => attempt(async () => setCode(await api('POST', `/family/${c.id}/share`)))}>Add another carer</Button>}
    <Button kind="plain" onClick={() => confirm(`Stop managing ${c.name}'s care? You will no longer see their record.`) && attempt(async () => { await api('DELETE', `/family/${c.id}`); refresh('/family'); say('Removed'); onClose(); })}>Stop managing {c.name}</Button></Dialog>;
}

export function AddChild() {
  const [dob, setDob] = useState(''), mine = useData('/patients/me/record');
  const form = useForm(async (v) => { const c = await api('POST', '/family/children', { ...v, consent: v.consent === 'on' }); refresh('/family'); say(`${v.name} added`); open(c.id); });
  return <Page title="Add a child" back="/profile" narrow>
    <Link to="/link-child" class="btn soft wide">This child already has a record</Link>
    <Data of={mine}>{({ patient: p }) => <form class="stack" onSubmit={form.submit}><Card><PatientFields dob={dob} setDob={setDob} short child home={p} /><Select label="You are the child's" name="relation" options={RELATIONS} blank="Choose one" required /></Card>
      <label class="checkline"><input type="checkbox" name="consent" required /><span>I am this child's parent or guardian, and I agree to care by phone or internet<small>You can manage their care until they turn 18. As teenagers they may keep some visits private. From 18, only they can open their record.</small></span></label>
      <FormError form={form} /><Button type="submit" big wide busy={form.busy}>Add child</Button></form>}</Data></Page>;
}
export function LinkChild() {
  const form = useForm(async (v) => { const c = await api('POST', '/family/link', v); refresh('/family'); say(`${c.name} added`); open(c.id); });
  return <Page title="Add a child with a record" back="/add-child" narrow><form class="stack" onSubmit={form.submit}><Card>
    <Field label="Child's patient code" name="code" required maxLength={20} autocomplete="off" autocapitalize="characters" /><Field label="Family code or password" name="secret" required maxLength={200} autocomplete="off" autocapitalize="none" hint="The family code from the child's other parent, or the password the clinic gave you." />
    <Select label="You are the child's" name="relation" options={RELATIONS} blank="Choose one" required /></Card><FormError form={form} /><Button type="submit" big wide busy={form.busy}>Add child</Button></form></Page>;
}
