# KolaCare

Telemedicine for Liberia. Patients see a doctor or nurse by video, voice call or chat, on low-cost phones and weak networks.
"KolaCare" is a working name: change it in Settings, `shared/constants.ts`, `web/index.html` and `web/public/app.webmanifest`.

## Try it

Needs Node 22.18 or newer.

```sh
npm install
npm run build
npm run seed     # invented people, development only
npm start        # http://localhost:8080
```

| Role | Phone | Password (all) |
|---|---|---|
| Patient | 0770000004 | `palm-river-canoe` |
| Nurse | 0770000003 | |
| Doctor | 0770000002 | |
| Health worker | 0770000010 | |
| Admin | 0770000001 | |

To see a call, open a patient in one browser and a doctor in another (or a private window). Camera and microphone need `https` or `localhost`.

While working on the code: `npm run dev` (server) and `npm run dev:web` (screens at :5173).

## What each person can do

- **Patient:** ask for care now (danger signs are checked first) or book a time; call or chat; send photos and voice notes; see advice, prescriptions, follow-ups and their full record; see who opened that record.
- **Parent or carer:** add children under 18 to their own account and do all of the above for them. A yellow bar shows whose care is open. Teenagers can keep some visits private from them. Another parent joins with a one-time family code.
- **Community health worker:** bring care to people without a smartphone. One form registers the person, saves measurements and asks for a nurse or doctor. It works without network and sends later. Calls, advice, prescriptions and follow-up reminders come to the worker's phone. An admin creates the account under Staff.
- **Nurse:** see the waiting line, assess patients, record measurements, hand over to a doctor, register people who have no phone. Can prescribe only if an admin allows it.
- **Doctor:** all of that, plus notes, prescriptions with an allergy check, follow-ups and booking hours.
- **Admin:** staff accounts, password resets, reports (print or spreadsheet), activity log, emergency numbers. **Admins cannot open health records.**
- **Pharmacy (no account):** checks a prescription code at `/pharmacy` and marks it as given, once.

## Weak and missing networks

- The app is about 42 kB for patients on the first visit, then opens from the phone. Staff screens download only for staff.
- Pages already opened stay readable offline.
- Messages, photos, voice notes, requests for care, bookings, measurements and history wait on the phone and send later. Each has a unique key, so a resend never creates a duplicate.
- Prescribing, signing notes and calls need a network. Notes are saved on the phone while you type.
- In calls, the picture shrinks and then stops before the sound suffers. The screen shows how much data was used.

## Going live

1. Point a domain at a server with ports 80, 443, 3478 (tcp+udp) and 49160-49400 (udp) open.
2. `cp .env.example .env` and fill it in. Make `DATA_KEY` with `openssl rand -base64 32` and **keep a copy offline: without it, records cannot be read again.**
3. `DOMAIN=care.example.org TURN_SECRET=<same as .env> docker compose up -d --build`
4. `docker compose exec app node scripts/create-admin.ts "Full Name" 0770000000`
5. Check everything: `docker compose exec app npm run ready -- --sms 0770000000` (your own number). It lists what to fix and changes no settings.
6. On every phone, on its own mobile network: Profile, **Test this phone**. It tests the network, ringing, microphone, call relay and offline use, and can send the result to the admin.

The server copies the database to `DATA_DIR/backups` once a day, checks that the copy opens with today's key, and keeps the newest 14 (`BACKUP_KEEP`). These copies are on the same machine, so **also copy them to another place, separate from the key.** To make one now: `npm run backup`. To go back to a copy: stop the server, put the copy in place of `DATA_DIR/clinic.db`, delete `clinic.db-wal` and `clinic.db-shm` if they are there, and start again with the same `DATA_KEY`.

Anyone signed in can use Profile, **Report a problem**, even without network. Admins read these under Reports, Problems reported.

Run **one** copy of the server: live events and calls are held in its memory.

### Before real patients use it

- [ ] A clinician reviews the danger signs (`web/src/pages/patient.tsx`), the diagnosis list (`shared/constants.ts`) and the allergy families (`server/safety.ts`). The allergy check only compares names. It does not check drug interactions or doses.
- [ ] Call every emergency number, then set them in Settings. The defaults are 911 (police, may go unanswered) and 4455 (public health line, not an ambulance).
- [ ] Ask the Ministry of Health and a Liberian lawyer about telehealth, e-prescription and data protection rules, including where the server may be.
- [ ] Agree the private-care age with a clinician and a lawyer who know Liberian law, and when staff must break privacy to protect a young person (danger to life, abuse). Train staff on it.
- [ ] Agree with the Ministry of Health how community health workers will use this, and train them on consent, privacy among neighbours and danger signs.
- [ ] Practise going back to a backup once, on another machine.
- [ ] Back up before every update. The server changes the database by itself when it starts.
- [ ] Set up an SMS gateway. Without one, reminders appear only inside the app.
- [ ] Test calls on Lonestar MTN and Orange, on the phones your patients own.
- [ ] Get an independent security test.

## Security

- Every API route must say who may use it, or the server will not start (`server/app.ts`).
- Clinicians open a record only if they have a visit with the patient, assessed them or registered them. Otherwise they must give a reason; access lasts 24 hours and the patient is told (`server/access.ts`).
- Community health workers never see the full record: only what they wrote, recorded allergies, and visits they helped with. Patients can see who their worker is and stop it in their record. To add someone who already has a record, the worker needs the patient code and birth date (`server/routes/outreach.ts`). Workers stay signed in for 7 days, so their phones need a PIN; turn off the account at once if a phone is lost. Records already saved on a lost phone that stays offline cannot be erased from here.
- Parents act for a child under their own name, so messages and the activity log show who did what. Access stops by itself on the child's 18th birthday. If a link is wrong or disputed, an admin can remove it under Patients, Family (`server/family.ts`).
- A teenager can keep a visit private from linked parents (from age 13 by default; an admin changes the age under Settings, or turns it off). The clinician can also make a visit private. Parents then see no trace of it: no visit, notes, medicines, measurements, reminders, calls or opened-record entries, and texts say only "You have a new message in the app". Parents of teenagers always see a general note that some visits may be private. Any new message about a patient must go through `notifyPatient` or `sendPatient`, which respect this, never `notify`. What the app cannot hide: a parent who knows the teenager's password, reads their phone, or overhears a call. Before resetting a teenager's password, staff should speak to the teenager.
- Reasons for visits, notes, messages, files, history, measurements and prescriptions are encrypted in the database (AES-256-GCM). Names, phone numbers, birth dates and places are not, so they can be searched: use an encrypted disk.
- Passwords use scrypt; accounts lock for 15 minutes after 8 wrong tries; staff use authenticator codes. Text messages never contain health details.
- Signed notes and the activity log cannot be changed: the database itself refuses. Corrections are added below the note.
- Calls are encrypted between the two phones, and are not recorded.
- "Other people use this phone" stores nothing personal on the device. On other phones, saved pages are protected only by the phone's own lock.

## Tests

```sh
npm run typecheck
npm test            # server: privacy, double booking, resends, prescriptions, reminders, reports
npm run build && npm run test:e2e   # real browsers, with live video calls (npx playwright install chromium first).
                                    # Install coturn too, or the call relay tests are skipped
```

## Map

`server/` Fastify API, SQLite, call signalling, reminders. `web/` Preact app. `shared/` lists used by both. `scripts/` seed, backup, first admin, check before going live.
