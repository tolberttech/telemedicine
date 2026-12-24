import { type ComponentChildren, Fragment } from 'preact';
import { useState } from 'preact/hooks';
import { DISPOSITIONS, HISTORY_KINDS, RELATIONS, TRAVEL_TIMES, VITAL_LIMITS } from '../../../shared/constants.ts';
import { api, ApiError, isTeen, me, refresh, sendOrKeep } from '../api.ts';
import { date, dayTime } from '../format.ts';
import { say } from '../store.ts';
import { attempt, Button, Card, Dialog, Empty, Field, FormError, Icon, Link, PrivateTag, Select, Tag, useForm } from '../ui.tsx';
import { RxStatus } from './start.tsx';

export async function kept(r: { sent: boolean }, done: string) { say(r.sent ? done : 'No network. Saved on your phone, and we will send it when you have signal.'); refresh('/patients', '/outreach'); }

const VITALS: { key: string; label: string; unit: string; step?: string }[] = [
  { key: 'temp', label: 'Temperature', unit: '°C', step: '0.1' }, { key: 'pulse', label: 'Pulse', unit: 'per min' }, { key: 'breathing', label: 'Breaths', unit: 'per min' },
  { key: 'oxygen', label: 'Oxygen', unit: '%' }, { key: 'weight', label: 'Weight', unit: 'kg', step: '0.1' }, { key: 'glucose', label: 'Blood sugar', unit: 'mg/dL' },
];
/** The measuring boxes, with believable limits checked on the phone so nothing is refused hours later. */
export const VitalFields = () => { const lim = (k: string) => { const [min, max] = VITAL_LIMITS[k as keyof typeof VITAL_LIMITS]; return { min, max }; };
  return <div class="fields" style={{ gridTemplateColumns: '1fr 1fr' }}><Field label="Blood pressure, top" name="systolic" type="number" inputmode="numeric" placeholder="120" {...lim('systolic')} /><Field label="Bottom number" name="diastolic" type="number" inputmode="numeric" placeholder="80" {...lim('diastolic')} />
    {VITALS.map((x) => <Field key={x.key} label={`${x.label} (${x.unit})`} name={x.key} type="number" step={x.step ?? '1'} inputmode="decimal" {...lim(x.key)} />)}</div>; };
/** Takes the measurements out of a form's answers. */
export function readVitals(v: Record<string, string>) {
  const out: Record<string, number> = {};
  for (const k of Object.keys(VITAL_LIMITS)) if (v[k] !== undefined && v[k] !== '') out[k] = Number(v[k]);
  if ((out.systolic === undefined) !== (out.diastolic === undefined)) throw new ApiError(400, { error: 'invalid', message: 'Blood pressure needs both numbers.', field: out.systolic === undefined ? 'systolic' : 'diastolic' });
  return out;
}
export function VitalsForm({ id, onDone }: { id: string; onDone: () => void }) {
  const form = useForm(async (v) => {
    const body = { ...readVitals(v), takenAt: Date.now() };
    await kept(await sendOrKeep('POST', `/patients/${id}/vitals`, body, 'Measurements'), 'Measurements saved');
    onDone();
  });
  return <form class="stack" onSubmit={form.submit}><p class="muted">Fill in only what you measured.</p>
    <VitalFields />
    <FormError form={form} /><Button type="submit" wide busy={form.busy}>Save</Button></form>;
}
function HistoryForm({ id, teen, onDone }: { id: string; teen: boolean; onDone: () => void }) {
  const form = useForm(async (v) => { await kept(await sendOrKeep('POST', `/patients/${id}/history`, { ...v, private: !!v.private }, 'Medical history'), 'Added to the record'); onDone(); });
  return <form class="stack" onSubmit={form.submit}><Select label="What is it?" name="kind" options={HISTORY_KINDS} blank="Choose one" required /><Field label="Tell us about it" name="text" required maxLength={300} placeholder="Example: Penicillin gives me a rash" />{teen && <label class="checkline"><input type="checkbox" name="private" /><span>Keep this private from parents</span></label>}<FormError form={form} /><Button type="submit" wide busy={form.busy}>Add</Button></form>;
}
export const vitalsLine = (v: any) => [v.systolic && `BP ${v.systolic}/${v.diastolic}`, ...VITALS.map((x) => v[x.key] !== undefined && `${x.label} ${v[x.key]} ${x.unit}`)].filter(Boolean).join(', ');

export const Allergies = ({ history }: { history: any[] }) => {
  const a = history.filter((h) => h.kind === 'allergy');
  return a.length ? <div class="allergy"><Icon name="alert" /><span>Allergy: {a.map((x) => x.text).join('; ')}</span></div> : null;
};

/** The same record for the patient and the clinician, so both are talking about the same page. */
export function RecordView({ data: r, extra }: { data: any; extra?: ComponentChildren }) {
  const [open, setOpen] = useState<'' | 'vitals' | 'history'>('');
  const own = me.get()?.role === 'patient', p = r.patient, close = () => setOpen('');
  return <>
    <Allergies history={r.history} />
    <div class="grid2">
      <Card title="Health history" action={<Button kind="soft" icon="plus" onClick={() => setOpen('history')}>Add</Button>}>
        {r.history.length ? <ul class="list">{r.history.map((h: any) => <li key={h.id} class="item"><div><small>{HISTORY_KINDS[h.kind as keyof typeof HISTORY_KINDS]}</small><b>{h.text}</b>{h.private && <PrivateTag />}<p>Added by {h.by}, {date(h.at)}</p></div>
          {(!own || h.byRole === 'patient') && <button class="iconbtn muted" aria-label={`Remove ${h.text}`} onClick={() => confirm(`Remove "${h.text}"?`) && attempt(async () => { await api('DELETE', `/history/${h.id}`); refresh('/patients'); })}><Icon name="x" size={20} /></button>}</li>)}</ul>
          : <Empty icon="record">{own ? 'Add allergies, health conditions and medicines. It helps the doctor give safe care.' : 'Nothing recorded yet. Ask about allergies first.'}</Empty>}
      </Card>
      <Card title="Measurements" action={<Button kind="soft" icon="plus" onClick={() => setOpen('vitals')}>Add</Button>}>
        {r.vitals.length ? <ul class="list">{r.vitals.slice(0, 8).map((v: any) => <li key={v.id} class="item"><div><b class="num">{vitalsLine(v)}</b><p>{dayTime(v.at)}, by {v.by}</p></div></li>)}</ul> : <Empty icon="heart">No blood pressure, temperature or weight yet.</Empty>}
      </Card>
      <Card title="Past visits">
        {r.visits.length ? <ul class="list">{r.visits.map((v: any) => <li key={v.id}><Link to={own ? `/visit/${v.id}` : `/past/${v.id}`} class="item"><div><b>{v.diagnosis || 'Visit'}</b><p>{v.provider}, {date(v.at)}</p>{v.private && <PrivateTag />}</div>{v.disposition && v.disposition !== 'home' && <Tag tone={v.disposition === 'emergency' ? 'bad' : 'info'}>{DISPOSITIONS[v.disposition as keyof typeof DISPOSITIONS]}</Tag>}<Icon name="right" size={18} /></Link></li>)}</ul> : <Empty icon="calendar">No finished visits yet.</Empty>}
      </Card>
      <Card title="Prescriptions">
        {r.prescriptions.length ? <ul class="list">{r.prescriptions.map((x: any) => <li key={x.id}><Link to={`/rx/${x.id}`} class="item"><div><b>{x.items.map((m: any) => m.drug).join(', ')}</b><p>{x.prescriber.name}, {date(x.createdAt)}</p>{x.private && <PrivateTag />}</div><RxStatus s={x.status} /></Link></li>)}</ul> : <Empty icon="pill">No prescriptions yet.</Empty>}
      </Card>
      <Card title="Details"><dl class="facts">
        <dt>Patient code</dt><dd class="num">{p.code}</dd><dt>Born</dt><dd>{date(p.dob)} ({p.age} years)</dd><dt>Sex</dt><dd>{p.sex === 'female' ? 'Female' : 'Male'}</dd>
        {p.phone && <><dt>Phone</dt><dd><a href={`tel:${p.phone}`}>{p.phone}</a></dd></>}<dt>Home</dt><dd>{[p.community, p.county].filter(Boolean).join(', ')}</dd><dt>Nearest clinic</dt><dd>{TRAVEL_TIMES[p.travelTime as keyof typeof TRAVEL_TIMES]}</dd>
        {r.carers?.map((c: any) => <Fragment key={c.id}><dt>{RELATIONS[c.relation as keyof typeof RELATIONS]}</dt><dd>{c.name}{!own && c.phone && <>, <a href={`tel:${c.phone}`}>{c.phone}</a></>}</dd></Fragment>)}
        {r.workers?.map((w: any) => <Fragment key={w.id}><dt>Health worker</dt><dd>{w.name}, <a href={`tel:${w.phone}`}>{w.phone}</a>{own && <> <Button kind="plain" onClick={() => confirm(`Stop ${w.name} from helping with this care? They will no longer see anything about it.`) && attempt(async () => { await api('DELETE', `/patients/${p.id}/workers/${w.id}`); refresh('/patients'); say('Stopped'); })}>Stop</Button></>}</dd></Fragment>)}
        {!r.carers?.length && p.guardian && <><dt>Guardian</dt><dd>{p.guardian}</dd></>}<dt>Emergency contact</dt><dd>{p.emergencyName || p.emergencyPhone ? `${p.emergencyName} ${p.emergencyPhone}` : 'Not given'}</dd><dt>Blood group</dt><dd>{p.bloodGroup || 'Not known'}</dd></dl></Card>
      {extra}
    </div>
    {open === 'vitals' && <Dialog title="Add measurements" onClose={close}><VitalsForm id={p.id} onDone={close} /></Dialog>}
    {open === 'history' && <Dialog title="Add to health history" onClose={close}><HistoryForm id={p.id} teen={isTeen(p.age) && (!own || p.id === me.get()?.id)} onDone={close} /></Dialog>}
  </>;
}
