import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DESK, open, shot, URL_ } from './helpers.ts';

test('a full visit: ask, triage, call, prescribe, collect', async () => {
  const patient = await open('0770000004'), nurse = await open('0770000003'), doctor = await open('0770000002', DESK);
  await shot(patient, 'patient-home', true);
  await patient.getByRole('link', { name: 'See a nurse or doctor now' }).click();
  await shot(patient, 'patient-danger-signs');
  await patient.getByRole('button', { name: 'None of these' }).click();
  await patient.getByRole('button', { name: 'Headache' }).click();
  await patient.getByRole('radio', { name: /^Video/ }).check();
  await shot(patient, 'patient-ask', true);
  await patient.getByRole('button', { name: 'Get in line' }).click();
  await patient.getByText(/ahead of you|You are next/).waitFor();
  await shot(patient, 'patient-waiting');

  const row = nurse.locator('li', { hasText: 'Martha Dolo' });
  await row.waitFor();
  await shot(nurse, 'nurse-today', true);
  await row.getByRole('button', { name: 'Start' }).click();
  await nurse.getByRole('button', { name: 'Hand over' }).click();
  await nurse.getByRole('radio', { name: 'See soon' }).check();
  await nurse.getByLabel('What should the doctor know?').fill('Headache for two days. BP 150/96.');
  await nurse.getByRole('dialog').getByRole('button', { name: 'Hand over' }).click();

  await shot(doctor, 'doctor-today');
  await doctor.locator('li', { hasText: 'Headache for two days' }).getByRole('button', { name: 'Start' }).click();
  await doctor.getByText('Penicillin: rash and swelling').first().waitFor();
  await shot(doctor, 'doctor-workspace');

  // Chat both ways
  await patient.getByText('is with you now').or(patient.getByText('will call you here')).first().waitFor();
  await patient.getByLabel('Message', { exact: true }).fill('Good morning doctor');
  await patient.getByRole('button', { name: 'Send', exact: true }).click();
  await doctor.getByText('Good morning doctor').waitFor();

  // Video call
  await doctor.getByRole('button', { name: 'Video', exact: true }).click();
  await patient.getByRole('alertdialog').waitFor();
  await shot(patient, 'patient-ringing');
  await patient.getByRole('button', { name: 'Video', exact: true }).click();
  for (const p of [patient, doctor]) {
    await p.locator('.call-top small', { hasText: 'used' }).waitFor({ timeout: 20_000 });
    await p.waitForFunction(() => { const v = document.querySelector<HTMLVideoElement>('.call .them'); return !!v && v.videoWidth > 0 && v.currentTime > 0.5; }, undefined, { timeout: 20_000 });
  }
  await shot(patient, 'patient-call'); await shot(doctor, 'doctor-call');
  await patient.getByRole('button', { name: 'Camera off' }).click();
  await doctor.getByText('Sound only').waitFor();
  await patient.getByRole('button', { name: 'Camera on' }).click();
  await doctor.waitForFunction(() => { const v = document.querySelector<HTMLVideoElement>('.call .them'); return !!v && !v.hidden && v.videoWidth > 0; });

  // The live connection drops for a moment. The call itself must survive.
  await doctor.evaluate(() => dispatchEvent(new Event('online')));
  await patient.getByRole('button', { name: 'Chat' }).click();
  await shot(patient, 'patient-call-small');

  // Prescribe: the allergy warning must stop the first try
  await doctor.getByRole('tab', { name: 'Medicine' }).click();
  await doctor.getByLabel('Name', { exact: true }).fill('Amoxicillin');
  await doctor.getByLabel('Strength').fill('500 mg');
  await doctor.getByLabel('Amount each time').fill('1 capsule');
  await doctor.getByLabel('Number of days').fill('7');
  await doctor.getByLabel('Total to give').fill('14 capsules');
  await doctor.getByRole('button', { name: 'Send prescription' }).click();
  await doctor.getByText('Stop. This may match a recorded allergy.').waitFor();
  await shot(doctor, 'doctor-allergy');
  await doctor.getByLabel('Name', { exact: true }).fill('Paracetamol');
  await doctor.getByRole('button', { name: 'Send prescription' }).click();
  await doctor.getByRole('heading', { name: 'Prescription' }).waitFor();

  await doctor.getByRole('tab', { name: 'Notes' }).click();
  await doctor.getByLabel('Diagnosis').selectOption('Headache / migraine');
  await doctor.getByLabel('Advice').fill('Take paracetamol when the pain is bad. Drink water and rest.');
  await doctor.getByRole('radio', { name: 'Care at home' }).check();
  await shot(doctor, 'doctor-notes');
  await doctor.getByRole('button', { name: 'Sign and finish visit' }).click();
  await patient.getByText('Take paracetamol when the pain is bad').waitFor();
  assert.equal(await patient.locator('.call').count(), 0, 'finishing the visit ends the call');
  await shot(patient, 'patient-advice', true);
  await patient.getByRole('link', { name: 'Show pharmacy code' }).click();
  await patient.locator('svg.qr').waitFor();
  await shot(patient, 'patient-prescription', true);

  const code = await patient.locator('.rx-body .grow .rx-code').innerText();
  const shop = await open('');
  await shop.goto(`${URL_}/pharmacy?code=${code}`);
  await shop.getByRole('button', { name: 'Check code' }).click();
  await shop.getByText('Paracetamol').waitFor();
  await shop.getByLabel(/pharmacy's name/).fill('Gbarnga Pharmacy');
  await shot(shop, 'pharmacy', true);
  await shop.getByRole('button', { name: 'Medicine given to patient' }).click();
  await patient.getByText('Already used').waitFor().catch(async () => { await patient.reload(); await patient.getByText('Already used').waitFor(); });
});
