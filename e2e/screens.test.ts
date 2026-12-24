import { test } from 'node:test';
import { DESK, open, shot } from './helpers.ts';

test('admin and clinic screens open and fit small phones', async () => {
  const a = await open('0770000001', DESK);
  await a.getByText('visits finished', { exact: true }).waitFor();
  await shot(a, 'admin-report', true);
  await a.setViewportSize({ width: 320, height: 640 });
  await shot(a, 'admin-report-phone');
  for (const [name, wait] of [['Staff', 'Comfort Weah'], ['Patients', 'Hawa Kamara'], ['Activity', 'Signed in'], ['Settings', 'Emergency numbers']]) {
    await a.getByRole('navigation').getByRole('link', { name }).click();
    await a.getByText(wait).first().waitFor();
    await shot(a, `admin-${name.toLowerCase()}`);
  }
  const d = await open('0770000005', { width: 320, height: 640 });
  for (const [name, wait] of [['Patients', 'Find a patient'], ['Follow-ups', 'Follow-ups'], ['My hours', 'Monday'], ['Profile', 'Authenticator app']]) {
    await d.getByRole('navigation').getByRole('link', { name }).click();
    await d.getByText(wait).first().waitFor();
    await shot(d, `doctor-${name.toLowerCase().replace(' ', '-')}`);
  }
});
