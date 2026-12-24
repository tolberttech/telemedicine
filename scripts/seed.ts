// Invented people for trying the app out. Refuses to touch a production or non-empty database.
import { isProd } from '../server/config.ts';
import { hashPassword, humanCode, newId, seal } from '../server/crypto.ts';
import { insert, one, tx } from '../server/db.ts';
import { today } from '../server/http.ts';
import { DIAGNOSES } from '../shared/constants.ts';

if (isProd) throw new Error('The demo data is not for production.');
if (one('SELECT 1 FROM users')) throw new Error('This database already has people in it. Delete the data folder first.');

const DAY = 86_400_000, now = Date.now();
const PASSWORD = 'palm-river-canoe';
const hash = await hashPassword(PASSWORD);
// Small fixed generator, so everyone gets the same demo.
let s = 7; const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647); const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];

tx(() => {
  const user = (role: string, name: string, phone: string | null) => { const id = newId(); insert('users', { id, role, name, phone, password_hash: hash, created_at: now - 60 * DAY }); return id; };
  user('admin', 'Garmai Flomo', '+231770000001');
  const staff = ([
    ['doctor', 'Dr. Emmanuel Kollie', '+231770000002', 'Physician', 'General medicine', 'DEMO-1001', 'Phebe area clinic', 1],
    ['nurse', 'Comfort Weah', '+231770000003', 'Registered Nurse', 'Triage and primary care', 'DEMO-2001', 'Ganta health post', 0],
    ['doctor', 'Dr. Patience Sumo', '+231770000005', 'Physician', 'Women and children', 'DEMO-1002', 'Monrovia', 1],
  ] as const).map(([role, name, phone, title, specialty, licence, facility, rx]) => {
    const id = user(role, name, phone);
    insert('providers', { user_id: id, title, specialty, licence_no: licence, facility, languages: role === 'nurse' ? 'English, Mano, Gio' : 'English, Kpelle', can_prescribe: rx });
    for (let d = 0; d < 7; d++) insert('availability', { provider_id: id, weekday: d, start_min: 8 * 60, end_min: d === 0 ? 12 * 60 : 18 * 60 });
    return id;
  });
  const patient = (name: string, phone: string | null, dob: string, sex: string, county: string, community: string, travel: string) => {
    const id = user('patient', name, phone);
    insert('patients', { user_id: id, code: humanCode(6), dob, sex, county, community, travel_time: travel, consent_at: now - Math.floor(rnd() * 40) * DAY, private_enc: seal({ emergencyName: 'Family contact', emergencyPhone: '0770 000 099', guardian: '', bloodGroup: 'O+' }, 'patient') });
    return id;
  };
  const people = [
    patient('Martha Dolo', '+231770000004', '1991-04-12', 'female', 'Lofa', 'Zorzor', 'over_3h'),
    patient('Joseph Tokpa', '+231770000006', '1968-09-02', 'male', 'Nimba', 'Karnplay', '1_to_3h'),
    patient('Hawa Kamara', '+231770000007', '2001-01-23', 'female', 'Grand Cape Mount', 'Robertsport', '1_to_3h'),
    patient('Samuel Nyanfor', null, '1954-06-30', 'male', 'Grand Kru', 'Barclayville', 'over_3h'),
    patient('Ruth Gaye', '+231770000008', '1987-11-08', 'female', 'Bong', 'Gbarnga', 'under_1h'),
  ];
  const joy = patient('Joy Dolo', null, `${new Date(now).getUTCFullYear() - 5}-03-04`, 'female', 'Lofa', 'Zorzor', 'over_3h');
  insert('family_links', { guardian_id: people[0], child_id: joy, relation: 'mother', created_at: now, created_by: people[0] });
  const tina = patient('Tina Dolo', '+231770000009', `${new Date(now).getUTCFullYear() - 16}-01-15`, 'female', 'Lofa', 'Zorzor', 'over_3h');
  insert('family_links', { guardian_id: people[0], child_id: tina, relation: 'mother', created_at: now, created_by: people[0] });
  const [martha, joseph, hawa, samuel] = people, [kollie, weah] = staff;
  const moses = user('worker', 'Moses Zaza', '+231770000010');
  const mary = patient('Mary Flomo', null, '1959-07-01', 'female', 'Lofa', 'Yeala', 'over_3h');
  insert('worker_links', { worker_id: moses, patient_id: mary, created_at: now - 20 * DAY });
  const visit = (o: Record<string, unknown>) => { const id = newId(); insert('appointments', { id, updated_at: now, created_at: now, kind: 'now', mode: 'audio', status: 'waiting', ...o }); return id; };
  const note = (visitId: string, author: string, body: object, disposition: string, at: number) =>
    insert('notes', { id: newId(), appointment_id: visitId, author_id: author, body_enc: seal({ complaint: '', findings: '', diagnosis: '', diagnosisDetail: '', plan: '', advice: '', referTo: '', ...body }, 'note'), disposition, signed_at: at, updated_at: at });

  for (let i = 0; i < 70; i++) {
    const at = now - Math.floor(rnd() * 28 + 1) * DAY - Math.floor(rnd() * 6 * 3_600_000);
    const who = pick(staff), wait = (4 + rnd() * 40) * 60_000, status = rnd() < 0.88 ? 'completed' : 'no_show';
    const id = visit({ patient_id: pick(people.slice(1)), provider_id: who, mode: pick(['audio', 'audio', 'chat', 'chat', 'video']), status, reason_enc: seal('Demo visit', 'reason'), created_at: at, started_at: status === 'completed' ? at + wait : null, ended_at: at + wait + 15 * 60_000 });
    if (status === 'completed') note(id, who, { diagnosis: rnd() < 0.3 ? 'Malaria' : pick(DIAGNOSES.slice(0, 26)), advice: 'Rest, drink clean water, and come back if you do not feel better.' }, pick(['home', 'home', 'follow_up', 'refer']), at + wait + 15 * 60_000);
  }

  const past = visit({ patient_id: martha, provider_id: kollie, mode: 'video', status: 'completed', reason_enc: seal('Headaches for one week', 'reason'), created_at: now - 9 * DAY, started_at: now - 9 * DAY + 600_000, ended_at: now - 9 * DAY + 1_800_000 });
  note(past, kollie, { complaint: 'Headaches for one week, worse in the evening.', findings: 'Speaking comfortably. Home reading 148/94.', diagnosis: 'Hypertension', plan: 'Start treatment. Repeat blood pressure in two weeks.', advice: 'Take one tablet every morning. Use less salt. Go to a clinic right away if you have chest pain, weakness on one side, or trouble seeing.' }, 'follow_up', now - 9 * DAY + 1_800_000);
  insert('prescriptions', { id: newId(), code: humanCode(10), appointment_id: past, patient_id: martha, prescriber_id: kollie, created_at: now - 9 * DAY, expires_at: now + 21 * DAY, items_enc: seal([{ drug: 'Amlodipine', strength: '5 mg', form: 'Tablet', dose: '1 tablet', frequency: 'Once a day, morning', days: 30, quantity: '30 tablets', instructions: 'Take with water.' }], 'rx') });
  insert('follow_ups', { id: newId(), patient_id: martha, provider_id: kollie, appointment_id: past, due_date: today(now + 5 * DAY), reason_enc: seal('Check blood pressure again', 'follow'), created_at: now - 9 * DAY });
  for (const [kind, text] of [['allergy', 'Penicillin: rash and swelling'], ['condition', 'High blood pressure'], ['medication', 'Amlodipine 5 mg, mornings']]) insert('history', { id: newId(), patient_id: martha, kind, text_enc: seal(text, 'history'), added_by: kollie, created_at: now - 9 * DAY });
  for (const [ago, sys, dia] of [[9, 148, 94], [4, 141, 90], [1, 136, 86]]) insert('vitals', { id: newId(), patient_id: martha, taken_by: martha, taken_at: now - ago * DAY, values_enc: seal({ systolic: sys, diastolic: dia, pulse: 78 }, 'vitals') });

  const helped = visit({ patient_id: mary, provider_id: weah, helper_id: moses, status: 'completed', reason_enc: seal('Sore on left foot, not healing', 'reason'), created_at: now - 6 * DAY, started_at: now - 6 * DAY + 600_000, ended_at: now - 6 * DAY + 1_500_000 });
  note(helped, weah, { diagnosis: 'Skin infection or rash', advice: 'Wash the sore with clean water every day and keep it covered. Go to the clinic if it smells, spreads, or there is fever.' }, 'follow_up', now - 6 * DAY + 1_500_000);
  insert('follow_ups', { id: newId(), patient_id: mary, provider_id: weah, appointment_id: helped, due_date: today(now + DAY), reason_enc: seal('Look at the foot again and send a photo', 'follow'), created_at: now - 6 * DAY });

  visit({ patient_id: joseph, mode: 'audio', reason_enc: seal('Fever since yesterday and body is shaking', 'reason'), urgency: 'soon', created_at: now - 22 * 60_000 });
  visit({ patient_id: hawa, mode: 'chat', reason_enc: seal('Skin rash on my arm, I can send a picture', 'reason'), created_at: now - 9 * 60_000 });
  visit({ patient_id: samuel, mode: 'audio', reason_enc: seal('Chest feels tight when walking', 'reason'), urgency: 'urgent', needs_doctor: 1, triaged_by: weah, triage_enc: seal('72-year-old man. Chest tightness when walking for 3 days, none at rest now. BP 152/90. Please see first.', 'triage'), created_at: now - 14 * 60_000 });
  const half = 30 * 60_000, slot = Math.ceil((now + 2 * half) / half) * half;
  visit({ patient_id: people[4], provider_id: kollie, kind: 'scheduled', mode: 'video', status: 'booked', starts_at: slot, reason_enc: seal('Diabetes check', 'reason') });
});
console.log(`Demo ready. Every password is: ${PASSWORD}
  Admin    0770000001
  Doctor   0770000002
  Nurse    0770000003
  Patient  0770000004  (mother of Joy, 5, and Tina, 16)
  Teenager 0770000009
  Health worker 0770000010`);
