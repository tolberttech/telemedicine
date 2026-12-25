// Used by both the server and the phone app, so the two can never disagree.

export const APP_NAME = 'KolaCare';

export const COUNTIES = [
  'Bomi', 'Bong', 'Gbarpolu', 'Grand Bassa', 'Grand Cape Mount', 'Grand Gedeh', 'Grand Kru',
  'Lofa', 'Margibi', 'Maryland', 'Montserrado', 'Nimba', 'River Cess', 'River Gee', 'Sinoe',
] as const;

export type Role = 'patient' | 'worker' | 'doctor' | 'nurse' | 'admin';
export type Mode = 'video' | 'audio' | 'chat';
export type Urgency = 'routine' | 'soon' | 'urgent';
export type VisitStatus = 'booked' | 'waiting' | 'in_progress' | 'completed' | 'cancelled' | 'no_show';

export const TRAVEL_TIMES = {
  under_1h: 'Less than 1 hour',
  '1_to_3h': '1 to 3 hours',
  over_3h: 'More than 3 hours',
} as const;

export const RELATIONS = { mother: 'Mother', father: 'Father', grandparent: 'Grandparent', other: 'Other family or guardian' } as const;

/** Reporting categories. Free text goes in the note; this keeps clinic reports countable. */
export const DIAGNOSES = [
  'Malaria', 'Typhoid / enteric fever', 'Respiratory infection', 'Pneumonia', 'Tuberculosis (suspected or known)',
  'Diarrhoea / dehydration', 'Skin infection or rash', 'Urinary infection', 'Sexually transmitted infection', 'HIV care',
  'Hypertension', 'Diabetes', 'Asthma', 'Anaemia', 'Malnutrition', 'Pregnancy care', 'After-birth care', 'Family planning',
  'Child wellness / immunization', 'Injury or wound', 'Pain (back, joint, muscle)', 'Stomach pain / ulcer', 'Headache / migraine',
  'Eye problem', 'Ear, nose or throat', 'Dental problem', 'Mental health', 'Epilepsy / seizures', 'Viral haemorrhagic fever (suspected)',
  'Medication review', 'Other',
] as const;

export const DISPOSITIONS = {
  home: 'Care at home',
  follow_up: 'Needs a follow-up visit',
  refer: 'Referred to a clinic or hospital',
  emergency: 'Sent for emergency care',
} as const;

export const HISTORY_KINDS = {
  allergy: 'Allergy',
  condition: 'Health condition',
  medication: 'Medicine I take',
  surgery: 'Operation',
  immunization: 'Vaccine',
  family: 'Family history',
} as const;

/** Believable limits, checked on the phone before anything is saved to send later, and again on the server. */
export const VITAL_LIMITS = {
  temp: [30, 45, 'Temperature'], systolic: [50, 280, 'Upper blood pressure'], diastolic: [20, 180, 'Lower blood pressure'], pulse: [20, 260, 'Pulse'],
  breathing: [4, 100, 'Breaths per minute'], oxygen: [40, 100, 'Oxygen'], weight: [0.3, 350, 'Weight'], glucose: [10, 900, 'Blood sugar'],
} as const;

export const PROBLEMS = { call: 'Call did not work', network: 'Slow or not sending', wrong: 'Something is wrong in the app', unclear: 'I do not understand something', check: 'Phone check', other: 'Something else' } as const;

export const SLOT_MINUTES = 30;
export const RX_VALID_DAYS = 30;
/** Liberia is on GMT all year, so clinic-local time and UTC are the same. */
export const TIME_ZONE = 'Africa/Monrovia';

/** Accepts 0770000000, 770000000, +231770000000 or 231 77 000 0000. Returns +231XXXXXXXXX or null. */
export function normalizePhone(input: string): string | null {
  let d = input.replace(/[^\d]/g, '').replace(/^00/, '');
  if (d.startsWith('231') && d.length === 12) d = d.slice(3);
  else if (d.startsWith('0')) d = d.slice(1);
  return /^\d{9}$/.test(d) ? '+231' + d : null;
}
