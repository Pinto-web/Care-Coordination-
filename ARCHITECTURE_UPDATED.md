# Care Coordination Platform: Architecture (Updated)

Status: **Proposal for approval.** Nothing here should be implemented until the items in Section 0 are confirmed. This revision adds the four-role model.
Audience: the project team and the coding agent (OpenCode).
Scope: final-year B.Tech project. Practical, explainable, demonstrable. Not a production healthcare system.

This document is the updated companion to `ARCHITECTURE.md`. The original document is retained unchanged. The technology stack is intentionally the same as the original proposal:

- **Client:** Expo / React Native / TypeScript
- **Backend:** Node + Express + TypeScript
- **Database:** PostgreSQL 15+ with Drizzle ORM
- **ML:** Python / FastAPI sidecar
- **Validation:** zod
- **Auth:** JWT access tokens + rotating refresh tokens, argon2id password hashing

The architecture changes in this revision are about **people, roles and relationships**, not about replacing the stack. The platform now models four roles — **patient, caregiver, doctor and hospital admin** — and the hospitals, care teams, prescriptions and verification codes that connect them.

---

## 0. Read this first

### 0.1 What this revision changes

The original proposal modelled two roles: `CAREGIVER` and `ELDERLY`. That model covers home care, but it cannot represent a hospital, a prescribing doctor, or a hospital administrator. This revision keeps every original flow and adds the missing roles and relationships.

| Area | Original | Updated |
|---|---|---|
| Roles | Caregiver, elderly | Patient, caregiver, doctor, hospital admin |
| Care relationship | Caregiver ↔ elderly | Caregiver ↔ patient, many-to-many, at most one primary |
| Clinical relationship | None | Doctor ↔ patient, many-to-many, at most one primary |
| Hospital | None | Hospital ↔ doctor, hospital ↔ admin, hospital ↔ patient |
| Prescribing | Caregiver configures medications | Doctor prescribes; caregiver coordinates schedules and may add OTC entries |
| Onboarding | Caregiver creates elderly profile + pairing code | Caregiver or hospital admin creates patient profile + pairing code; doctor redeems a hospital-issued code; hospital admin is seeded or invited |
| Alerts | Caregiver-facing | Caregiver-owned; doctors see assigned patients; hospital admins see aggregates and a non-clinical patient directory |
| API | Two-role endpoints | Four-role endpoints with hospital and care-team scoping |
| Stack | Expo / Express / PostgreSQL / Python ML | **Unchanged** |

### 0.2 Decisions that need approval

These decisions fill the gaps created by the four-role model. Each has a recommendation. Nothing is implemented until approved.

| # | Issue | Recommendation |
|---|-------|----------------|
| D1 | **Expo Go is not enough.** Remote push is unavailable in Expo Go on Android from SDK 53, and NFC needs native code Expo Go does not ship. | Build an Android **development build** in Milestone 0 and use it for the rest of the project. Expo Go remains usable only for screens that need neither push nor NFC. |
| D2 | One app for all roles vs. separate apps. | **One Expo app**, four role-based route groups. Patient and caregiver screens are native-first. Doctor and hospital-admin screens are information-dense and use the **Expo web target** (`expo start --web`) on a laptop for the review demo. Same codebase, same API. |
| D3 | The spec offers only "I'm Okay" for check-in. A check-in with one possible answer carries little signal. | Add a second button, **"Not feeling well"**. It is a self-report, not a diagnosis. Rules treat it as a MEDIUM concern. |
| D4 | The spec lets ML decide how alerts are prioritized but also forbids ML from suppressing safety alerts. | ML has authority **only over delivery timing of LOW and MEDIUM caregiver alerts** (send now vs. hold for digest). HIGH and EMERGENCY are never ML-controlled. Doctor and hospital-admin notifications are outside the ML path. |
| D5 | ML needs a label. "Caregiver acknowledged" is a weak proxy (ignoring may mean busy, not "unimportant"). | Add a one-tap **"Useful / Not needed"** feedback when the caregiver resolves an alert. This is the primary real-world label. Synthetic data simulates it. |
| D6 | Who creates medications and schedules? | **Doctors prescribe** medications and clinical schedules. **Caregivers** coordinate reminder preferences, can add non-prescription (OTC) entries, and can confirm on behalf with a caregiver override (`resolved_via = 'CAREGIVER'`). **Patients** confirm their own doses. |
| D7 | How does a patient log in? Passwords are a poor fit for elderly users. | A caregiver or hospital admin creates the patient profile; the patient device **pairs with a one-time code**. Patients never handle a password. |
| D8 | Milestone order: event history is Milestone 8 but everything earlier writes events. | Move the event log to **Milestone 3**. Reordered list in Section 15. |
| D9 | Malayalam UI. The users are in Kerala. | Use i18n keys from day one; ship **English + Malayalam for the patient side**. Caregiver, doctor and admin sides are English only. |
| D10 | SOS "calling/location" feasibility. | No automated calls or SMS. SOS = push to all caregivers + assigned doctor + repeated re-notification + one-tap **call** buttons (dialer deep link) + best-effort location. Reasons in Section 9. |
| D11 | Secondary caregivers. | Schema supports many caregivers per patient. UI for inviting a second caregiver is a **stretch goal after the four-role MVP**, not required for the core demo. Escalation to a secondary caregiver is only demonstrable once it exists. |
| D12 | Order NFC tags now. | Tags are cheap, but shipping and hardware surprises are schedule risks. Order 5-10 **NTAG213** stickers this week, even though NFC integration is a late milestone. |
| D13 | **Doctor onboarding.** A doctor must not be able to self-declare a hospital affiliation. | A hospital admin issues a **6-character doctor code** bound to that hospital and a specialization. The doctor redeems the code during registration. Codes are hashed, single-use, expire after 24 hours, and are locked after 5 failed attempts. |
| D14 | **Hospital admin onboarding.** Who creates the first admin? | The project operator seeds the first hospital and owner admin. The owner or an existing admin can invite additional admins with a one-time **hospital admin invite code**. Self-registration without a code is disabled. |
| D15 | **Care-team assignment authority.** Who decides which doctor sees a patient? | A caregiver can assign a doctor to their linked patient. A hospital admin can assign a doctor from their hospital. The doctor can end their own assignment. The patient can view the care team but cannot change it. |
| D16 | **Hospital admin visibility.** Should a hospital admin see clinical records? | No. Hospital admins see **aggregate operational data** and a **non-clinical patient directory** (demographics and care team) — patient counts, adherence rates, alert counts, doctor workload. They do not see medication names, check-in notes, diagnoses or individual alert details. |
| D17 | **Primary relationships.** Can a patient have more than one caregiver or doctor? | Yes. Many caregivers and many doctors are supported. **At most one primary caregiver** and **at most one primary doctor** are enforced by partial unique indexes; a patient may also have none (R19). |
| D18 | **Doctor notifications.** Should doctors receive every caregiver alert? | No. Doctors receive **HIGH and EMERGENCY** clinical notifications for assigned patients. Routine alerts stay in the caregiver's alert stream and the doctor's in-app patient timeline. The caregiver remains the alert owner. |

### 0.3 The central idea, stated as architecture

```
Facts about the patient's day          ->  events (append-only)
Events + recent history                 ->  rule engine: "what is happening, how concerning?"   (deterministic, explainable)
Rule output                             ->  alert coordinator: one consolidated "care situation" per patient
Alert + caregiver history               ->  ML prioritizer: "interrupt now, or hold for digest?" (LOW/MEDIUM only)
Caregiver response + feedback           ->  events -> training data

Doctor actions                          ->  prescriptions, diagnoses, care-team changes -> clinical events
Hospital admin actions                  ->  hospital directory, doctor codes, rosters -> audit log
```

Three properties to protect in every design choice:

1. **The rule engine owns safety.** ML can never suppress, downgrade or delay an EMERGENCY or HIGH alert.
2. **Every alert explains itself** in plain language, from structured rule evidence.
3. **Input mechanisms are adapters.** Button, NFC, or anything later all produce the same domain operation.

A fourth property is added for the four-role model:

4. **Access follows relationships, not role names alone.** A doctor sees a patient because an active care-team assignment exists; a caregiver sees a patient because an active care relationship exists; a hospital admin sees a patient's directory record because the patient is in that hospital's care network, while clinical data remains hidden.

---

## 1. High-level system architecture

A **modular monolith** plus one small Python service for ML inference. No broker, no microservices.

```
                ┌──────────────────────────────────────────────────────┐
                │           Expo app (React Native, TypeScript)        │
                │  (patient)   (caregiver)   (doctor)   (hospital-admin)│
                │  native-first: patient, caregiver                    │
                │  web target: doctor, hospital admin                  │
                └───────┬───────────────────────────────▲──────────────┘
                        │ HTTPS REST (JWT)              │ Expo push (FCM)
                        ▼                               │
┌───────────────────────────────────────────────────────┴──────────────┐
│                     Backend: Node + Express + TypeScript              │
│                                                                        │
│  HTTP layer:  routes -> validation (zod) -> auth/authz middleware      │
│                                                                        │
│  Domain modules:  auth | care-circle | directory | medication |        │
│                   wellness | sos | events | coordination |             │
│                   notifications | scheduler                            │
│                                                                        │
│  ┌──────────────────────── care-engine (pure TS library) ───────────┐ │
│  │ CareContext types | rules | assess() | feature extraction         │ │
│  └───────────────────────────────────────────────────────────────────┘ │
└──────────┬───────────────────────────────────┬────────────────────────┘
           │ Drizzle                           │ HTTP, 300 ms timeout,
           ▼                                   │ fallback to baseline
    ┌─────────────┐                            ▼
    │ PostgreSQL  │                   ┌─────────────────┐
    │    15+      │                   │  ml-service     │
    └─────────────┘                   │  Python/FastAPI │
                                      │  loads .joblib  │
                                      └─────────────────┘

Offline tooling (same repo, not part of the running system):
  tools/simulator (TS, reuses care-engine)  ->  ml/data/*.csv  ->  ml/train.py  ->  ml/models/*.joblib
```

Why these boundaries:

- **`care-engine` is a pure library** (no DB, no HTTP). It is unit-testable with table-driven tests, reusable by the simulator, and easy to show in a review ("this is the brain; here are its tests").
- **ML is a separate process** only because scikit-learn lives in Python. It is stateless: features in, score out. If it is down, the system behaves exactly like the rule-only baseline.
- **Feature extraction lives in TypeScript**, not Python. The same code produces features for live inference, simulation and training export, which prevents train/serve skew.
- **The directory module is separate from the clinical modules.** Hospitals, doctor affiliations, admin rosters and doctor codes are administrative data; medications, check-ins, risk and alerts are clinical data. Keeping them separate makes hospital-scoped authorization easier to reason about.

---

## 2. Mobile architecture

### 2.1 Stack

Expo (latest stable SDK at project start; SDK 57 is current per Expo's docs), TypeScript, **expo-router** (file-based routing, close to Next.js conventions and therefore familiar to a React web developer), **TanStack Query** for server state, plain `StyleSheet` with a `theme.ts` token file. No Redux, no UI kit, no chart library.

The four-role expansion does not add a client library. Doctor and hospital-admin screens use the same Expo app and the same TanStack Query client, rendered through the Expo web target for desktop-sized layouts.

### 2.2 Route structure and role separation

```
app/
  _layout.tsx                 root: loads session, redirects by role
  (auth)/
    login.tsx                 staff login (caregiver, doctor, hospital admin)
    register.tsx              caregiver self-registration
    register-doctor.tsx       doctor registration with hospital-issued code
    register-hospital.tsx     hospital admin registration with invite code
    pair.tsx                  patient device: enter pairing code
  (patient)/
    _layout.tsx               no tab bar, large header
    index.tsx                 HOME: status, next dose, check-in, SOS
    medicines.tsx             today's list, large rows
    care-team.tsx             hospital and assigned doctor
    sos.tsx                   hold-to-confirm + countdown + sent state
    settings.tsx              language, phone, notification preferences
  (caregiver)/
    _layout.tsx               tabs: Overview | Alerts | Medications | Care team | Settings
    index.tsx                 overview for selected patient
    alerts/index.tsx
    alerts/[id].tsx           explanation, related events, actions, feedback
    history.tsx               timeline + adherence
    medications/...           OTC entries, reminder preferences, schedule coordination
    patients/new.tsx          create patient profile, then issue pairing code
    patients/[id]/care-team.tsx
    settings.tsx              profile and notification preferences
  (doctor)/
    _layout.tsx               tabs: Patients | Alerts | Profile
    index.tsx                 assigned-patient roster
    patients/[id].tsx         clinical dossier
    patients/[id]/diagnoses.tsx
    patients/[id]/prescriptions.tsx
    patients/[id]/history.tsx
    alerts/index.tsx          HIGH/EMERGENCY notifications for assigned patients
    alerts/[id].tsx           explanation and related events (read-only)
    profile.tsx               profile and hospital affiliations
  (hospital-admin)/
    _layout.tsx               tabs: Overview | Patients | Doctors | Codes | Admins | Settings
    index.tsx                 aggregate operational dashboard
    doctors/index.tsx
    doctors/[id].tsx          workload and assignment summary
    codes/index.tsx           issue and revoke doctor codes
    admins/index.tsx          invite additional admins
    patients/index.tsx        enrolled-patient directory (non-clinical)
    patients/new.tsx          create patient profile + enrollment
    patients/[id].tsx         demographics and care team
    settings.tsx              hospital profile
```

Role guard: the root layout reads the role from the stored session and redirects. The **server** still enforces everything; client guards are UX only.

Route groups are the only structural change. The original `(elderly)` group becomes `(patient)`, and two new groups are added: `(doctor)` and `(hospital-admin)`.

### 2.3 Internal layering

```
src/
  api/          typed fetch client, one file per resource, types from packages/shared
  features/     per feature: hooks (useNextDose, useAlerts, usePatientRoster...) + feature components
  components/ui Button, Card, Text, Screen, StatusBadge (the small design system)
  i18n/         en.json, ml.json, setup
  lib/          auth storage, offline queue, notifications, nfc (later), time formatting
  theme.ts
```

Rules:

- **No business logic in the app.** The app never computes risk, adherence verdicts, alert text or permissions. It renders what the server returns (including `explanation` strings).
- Server state via TanStack Query (`refetchInterval` on dashboard screens). No global store. Session lives in one React context.
- Forms: `react-hook-form` + the **same zod schemas** as the backend (from `packages/shared`).
- Role-specific API clients share the same transport and error handling. A doctor client never receives caregiver-only fields, because the server does not return them.

### 2.4 Role-specific UX constraints

**Patient**

- Minimum body text 20sp, primary buttons at least 64dp tall, high contrast, respects system font scaling.
- At most one primary action per screen state. Home shows: greeting, one status sentence, **next medicine card with a large TAKEN button**, check-in card, SOS.
- SOS is always visible and visually distinct, never adjacent to the TAKEN button.
- Malayalam strings must be reviewed on a real device (font rendering, line wrapping). Do not rely on emulator screenshots.

**Caregiver**

- Alert-first dashboard: the open care situation is the first card, not a chart.
- Patient switcher is always visible; the caregiver may have more than one linked patient.
- Medication screens show the prescribing doctor and the schedule. Clinical fields are read-only for caregivers; OTC entries are clearly marked.

**Doctor**

- Roster first, then one patient dossier. The dossier shows diagnoses, active prescriptions, adherence, wellness summary, risk level and recent alerts.
- Prescription and diagnosis forms are explicit; every write is attributed to the doctor and hospital.
- The doctor can see the care team but cannot remove a caregiver.
- The Expo web target is the desktop review surface. Push delivery for HIGH/EMERGENCY alerts requires the native build; on the web target, the same alerts fall back to in-app polling.

**Hospital admin**

- Aggregate dashboard plus a non-clinical patient directory: patient counts, adherence distribution, alert counts, doctor workload, demographics and care team.
- No medication names, check-in notes, diagnoses or individual alert details.
- Doctor-code, admin-invite and patient-enrollment screens are the primary daily tools.

### 2.5 Offline behaviour

The patient phone may have weak connectivity. Implement a small **retry queue** (AsyncStorage) for three actions: dose confirmation, check-in, SOS. Each carries a client-generated `clientEventId` (UUID) and a device `occurredAt`. The UI must show an unambiguous state for SOS: *Sending / Sent / Not sent, tap to retry or call*. Nothing more elaborate than this.

Caregiver, doctor and hospital-admin screens use TanStack Query caching and polling. They do not queue mutations offline; clinical writes require a live server response.

---

## 3. Backend architecture

### 3.1 Style

Modular monolith, three layers per module. No dependency injection framework, no repository interfaces for their own sake.

```
route  ->  service  ->  repository (Drizzle queries)
 |            |
 zod          business rules, transactions, authorization checks
```

### 3.2 Modules

| Module | Responsibility |
|--------|----------------|
| `auth` | staff register/login, refresh rotation, patient pairing, device registration, doctor-code redemption, hospital-admin invite redemption |
| `care-circle` | patient profiles, caregiver relationships, care-team assignments, patient creation and pairing codes |
| `directory` | hospitals, doctor affiliations, hospital-admin rosters, doctor codes, hospital-admin invites |
| `medication` | prescriptions, OTC entries, schedules, dose materialization, dose confirmation, adherence queries |
| `wellness` | daily check-in rows, completion, misses |
| `sos` | SOS fast path (separate from ordinary alerting) |
| `events` | append-only patient event log, audit log, timeline queries |
| `coordination` | context builder, risk assessment persistence, alert coordinator, prioritizer adapter |
| `notifications` | push sending, receipts, delivery records, digest |
| `scheduler` | periodic tick: materialize, detect misses, timers, retries |

`directory` is new. It owns the hospital side of the model and is the only module that writes `hospitals`, `hospital_doctors`, `hospital_admins`, `doctor_codes` and `hospital_admin_invites`. Clinical modules read those tables through the authorization helper; they do not manage them.

### 3.3 The one pattern that holds it together

Every state change that matters follows the same shape, in **one DB transaction**, then a coordination step after commit:

```ts
// inside a service method
const event = await db.transaction(async (tx) => {
  await doseRepo.markTaken(tx, dose.id, ...);          // update state table
  return eventLog.append(tx, { type: 'MEDICATION_TAKEN', ... }); // append fact
});
await coordinator.handle(event);                        // rules -> alerts -> delivery
```

State tables answer "what is true now". The event log answers "what happened and when". This is **not** full event sourcing: state tables are not rebuilt from events. That keeps the code understandable.

Explicit function calls are used instead of an internal event emitter. They are easier to trace in a debugger and easier to explain in a review.

Doctor and hospital-admin writes follow the same pattern. A prescription writes the medication row, its schedules and a `PRESCRIPTION_CREATED` event in one transaction. A doctor-code issuance writes the code row and an `audit_log` entry in one transaction.

### 3.4 Scheduler (no job queue)

A single in-process loop, `setInterval` every 60 s with an overlap guard. All work is expressed as **idempotent queries**, so a restart or a missed tick loses nothing:

```
tick(now):
  1. materialize doses for next 48 h and today's check-in rows   (INSERT ... ON CONFLICT DO NOTHING)
  2. doses: status=SCHEDULED AND grace_deadline < now  -> MISSED + MEDICATION_MISSED event -> coordinator
  3. check-ins: PENDING AND window_end < now          -> MISSED + WELLNESS_CHECKIN_MISSED event -> coordinator
  4. alert timers: unacknowledged SOS/HIGH re-notify, escalate to a secondary caregiver if one exists, digest flush
  5. delivery retries: alert_deliveries PENDING/FAILED with attempts < N
  6. expire unused doctor codes and hospital-admin invites (housekeeping; no clinical effect)
```

All time comparisons use an injected `Clock` (`SystemClock` in prod, `FakeClock` in tests and demos). Section 12.4 explains why this matters for demonstrations.

If reliability needs grow later, `pg-boss` (Postgres-backed queue) is the upgrade path. It is not needed now.

### 3.5 Processing model: what is synchronous

| Path | Mode |
|------|------|
| Patient action -> event -> coordinator -> alert creation | Synchronous up to *creating* the alert and delivery rows. Response returns after commit. |
| Caregiver action (acknowledge, resolve, care-team change) -> event -> coordinator | Synchronous; response returns after commit. |
| Doctor action (prescription, diagnosis, stop medication) -> event -> coordinator | Synchronous; response returns after commit. |
| Hospital-admin action (code issue, invite, roster change) -> audit log | Synchronous; no clinical coordinator step. |
| Push sending | Attempted immediately after commit, **outside** the request's critical path; failures are retried by the scheduler tick. |
| Missed-dose/check-in detection, escalations, digest | Scheduler-driven (asynchronous to users, but just a loop in the same process). |
| SOS | Dedicated fast path (Section 9). Never waits on rules or ML. |

---

## 4. Database design

PostgreSQL 15+. Conventions: `uuid` primary keys (`gen_random_uuid()`), `timestamptz` everywhere (UTC), enums as `text` with `CHECK` constraints (easier to migrate than native enums), `jsonb` only for evidence/payload/feature snapshots.

### 4.1 Tables

The SQL below is illustrative shorthand, matching the original document's style. `uuid pk` means `uuid primary key default gen_random_uuid()`.

```sql
-- DIRECTORY -------------------------------------------------------------
hospitals (
  id uuid pk,
  name text not null,
  city text not null default 'Central City',
  address text,
  status text not null default 'ACTIVE' check (status in ('ACTIVE','SUSPENDED')),
  created_at timestamptz default now(),
  unique (name, city)
)

-- IDENTITY --------------------------------------------------------------
users (
  id uuid pk,
  role text not null check (role in ('PATIENT','CAREGIVER','DOCTOR','HOSPITAL_ADMIN')),
  full_name text not null,
  email text unique,                       -- staff only
  password_hash text,                      -- staff only
  phone text,
  language text default 'en',              -- 'en' | 'ml'
  timezone text not null default 'Asia/Kolkata',
  status text not null default 'ACTIVE' check (status in ('ACTIVE','SUSPENDED','DEACTIVATED')),
  created_by uuid references users(id),    -- caregiver/admin who created a patient
  created_at timestamptz default now(),
  check (
    (role = 'PATIENT' and email is null and password_hash is null)
    or
    (role <> 'PATIENT' and email is not null and password_hash is not null)
  )
)

patient_profiles (
  user_id uuid pk references users(id),
  date_of_birth date,
  primary_hospital_id uuid references hospitals(id),
  checkin_window_start time not null default '07:00',   -- patient local time
  checkin_window_end   time not null default '11:00',
  notes text
)

doctor_profiles (
  user_id uuid pk references users(id),
  license_number text,
  primary_specialization text
)

hospital_doctors (
  id uuid pk,
  hospital_id uuid not null references hospitals(id),
  doctor_id uuid not null references users(id),
  specialization text,
  is_primary boolean default false,
  status text not null default 'ACTIVE' check (status in ('ACTIVE','INACTIVE')),
  joined_at timestamptz default now(),
  unique (hospital_id, doctor_id)
)

hospital_admins (
  id uuid pk,
  hospital_id uuid not null references hospitals(id),
  admin_id uuid not null references users(id),
  is_owner boolean default false,
  status text not null default 'ACTIVE' check (status in ('ACTIVE','INACTIVE')),
  joined_at timestamptz default now(),
  unique (hospital_id, admin_id)
)

care_relationships (
  id uuid pk,
  caregiver_id uuid not null references users(id),
  patient_id uuid not null references users(id),
  is_primary boolean default false,
  relationship_label text,                  -- 'Son', 'Daughter', 'Nurse'...
  status text not null default 'ACTIVE' check (status in ('ACTIVE','REVOKED')),
  created_at timestamptz default now(),
  unique (caregiver_id, patient_id)
)

care_team_assignments (
  id uuid pk,
  patient_id uuid not null references users(id),
  doctor_id uuid not null references users(id),
  hospital_id uuid not null references hospitals(id),
  is_primary boolean default false,
  assigned_by uuid references users(id),    -- caregiver or hospital admin
  assigned_at timestamptz default now(),
  status text not null default 'ACTIVE' check (status in ('ACTIVE','ENDED')),
  unique (patient_id, doctor_id, hospital_id)
)

doctor_codes (
  id uuid pk,
  hospital_id uuid not null references hospitals(id),
  code_hash text not null unique,
  specialization text,
  issued_by uuid references users(id),
  expires_at timestamptz not null,
  used_by_doctor_id uuid references users(id),
  used_at timestamptz,
  revoked_at timestamptz,
  failed_attempts int default 0,
  created_at timestamptz default now()
)

hospital_admin_invites (
  id uuid pk,
  hospital_id uuid not null references hospitals(id),
  email text not null,
  code_hash text not null unique,
  invited_by uuid references users(id),
  expires_at timestamptz not null,
  used_at timestamptz,
  revoked_at timestamptz,
  failed_attempts int default 0,
  created_at timestamptz default now()
)

devices (
  id uuid pk, user_id uuid not null references users(id),
  platform text, push_token text, push_token_active boolean default true,
  last_seen_at timestamptz, revoked_at timestamptz
)

refresh_tokens (
  id uuid pk, user_id uuid not null, device_id uuid, token_hash text not null, expires_at timestamptz not null, revoked_at timestamptz
)

pairing_codes (
  id uuid pk, patient_id uuid not null references users(id), created_by uuid references users(id),
  code_hash text not null, expires_at timestamptz not null, used_at timestamptz,
  failed_attempts int default 0
)

-- CLINICAL --------------------------------------------------------------
disease_details (
  id uuid pk,
  patient_id uuid not null references users(id),
  disease_name text not null,
  diagnosis_date date,
  severity text check (severity in ('MILD','MODERATE','SEVERE','CHRONIC')),
  notes text,
  diagnosed_by_doctor_id uuid not null references users(id),
  hospital_id uuid not null references hospitals(id),
  created_at timestamptz default now()
)

medications (
  id uuid pk,
  patient_id uuid not null references users(id),
  prescribed_by_doctor_id uuid references users(id),    -- null for caregiver OTC
  prescribing_hospital_id uuid references hospitals(id),
  created_by_user_id uuid references users(id),
  source text not null default 'PRESCRIPTION' check (source in ('PRESCRIPTION','CAREGIVER_OTC')),
  name text not null, strength text, form text, instructions text,
  active boolean default true, created_at timestamptz default now(),
  check (
    (source = 'PRESCRIPTION' and prescribed_by_doctor_id is not null and prescribing_hospital_id is not null)
    or
    (source = 'CAREGIVER_OTC' and prescribed_by_doctor_id is null and prescribing_hospital_id is null)
  )
)

medication_schedules (             -- ONE ROW PER TIME OF DAY
  id uuid pk, medication_id uuid not null references medications(id),
  local_time time not null,        -- in the PATIENT's timezone
  days_of_week smallint[] not null default '{1,2,3,4,5,6,7}',
  dose_text text not null,         -- '1 tablet'
  grace_minutes int not null default 30,
  start_date date not null, end_date date,
  active boolean default true,
  created_by uuid references users(id)
)

scheduled_doses (                  -- MATERIALIZED, rolling 48 h
  id uuid pk,
  schedule_id uuid not null references medication_schedules(id),
  medication_id uuid not null, patient_id uuid not null,
  due_at timestamptz not null,
  grace_deadline timestamptz not null,
  status text not null default 'SCHEDULED' check (status in ('SCHEDULED','TAKEN','MISSED')),
  resolved_at timestamptz,
  resolved_via text check (resolved_via in ('UI','NFC','SYSTEM','CAREGIVER')),
  was_late boolean default false,  -- taken after being marked MISSED
  unique (schedule_id, due_at)
)

nfc_tags (                         -- table created in Milestone 13
  id uuid pk, patient_id uuid not null, medication_id uuid references medications(id),
  tag_uid text not null, label text, active boolean default true,
  unique (patient_id, tag_uid)
)

-- WELLNESS --------------------------------------------------------------
daily_checkins (
  id uuid pk, patient_id uuid not null, local_date date not null,
  window_start timestamptz not null, window_end timestamptz not null,
  status text not null default 'PENDING' check (status in ('PENDING','COMPLETED','MISSED')),
  response text check (response in ('OKAY','NOT_WELL')),
  completed_at timestamptz,
  unique (patient_id, local_date)
)

-- EVENT LOG (append-only, patient-scoped) -------------------------------
events (
  id uuid pk,
  patient_id uuid not null references users(id),
  type text not null,
  occurred_at timestamptz not null,       -- when it happened (device time, clamped)
  recorded_at timestamptz not null default now(),
  source text not null check (source in ('UI','NFC','SYSTEM','CAREGIVER','DOCTOR','HOSPITAL_ADMIN')),
  actor_user_id uuid references users(id),
  ref_type text, ref_id uuid,             -- e.g. ('scheduled_dose', id)
  payload jsonb not null default '{}',
  client_event_id uuid,                   -- idempotency for device-originated events
  unique (patient_id, client_event_id)
)

-- AUDIT LOG (append-only, staff, directory and security actions) ---------
audit_log (
  id uuid pk,
  actor_user_id uuid references users(id),
  actor_role text not null,
  hospital_id uuid references hospitals(id),
  action text not null,                   -- 'DOCTOR_CODE_ISSUED', 'DOCTOR_AFFILIATED'...
  target_type text, target_id uuid,
  payload jsonb not null default '{}',
  occurred_at timestamptz not null default now()
)

-- COORDINATION ----------------------------------------------------------
risk_assessments (                 -- rule engine output log, one per evaluation
  id uuid pk, patient_id uuid not null, evaluated_at timestamptz not null,
  trigger_event_id uuid references events(id),
  level text check (level in ('NORMAL','LOW','MEDIUM','HIGH','EMERGENCY')),
  hits jsonb not null,             -- [{ruleId, level, evidence}]
  ruleset_version text not null
)

alerts (
  id uuid pk, patient_id uuid not null,
  kind text not null check (kind in ('SOS','CONCERN')),
  level text not null check (level in ('LOW','MEDIUM','HIGH','EMERGENCY')),
  peak_level text not null check (peak_level in ('LOW','MEDIUM','HIGH','EMERGENCY')),
  status text not null default 'OPEN' check (status in ('OPEN','ACKNOWLEDGED','RESOLVED','AUTO_RESOLVED')),
  title text not null,
  summary text not null,            -- human-readable explanation
  reasons jsonb not null,           -- [{ruleId, text, evidence}]
  dedupe_key text,                  -- one open CONCERN per patient
  assessment_id uuid references risk_assessments(id),
  created_at timestamptz default now(), updated_at timestamptz,
  acknowledged_at timestamptz, acknowledged_by uuid,
  resolved_at timestamptz, resolved_by uuid,
  resolution text check (resolution in ('ACTION_TAKEN','CHECKED_OK','FALSE_ALARM','OTHER')),
  feedback text check (feedback in ('USEFUL','NOT_NEEDED')),
  note text
)

alert_prioritizations (            -- also the ML training/audit table
  id uuid pk, alert_id uuid not null references alerts(id), caregiver_id uuid not null,
  decided_at timestamptz not null, mode text not null check (mode in ('RULES_ONLY','SHADOW','ACTIVE')),
  model_version text, feature_schema_version text,
  features jsonb not null,         -- exact vector used
  score real,                      -- P(actionable), null if ML not consulted
  decision text check (decision in ('NOTIFY_NOW','DIGEST')),
  baseline_decision text           -- what the rules-only policy would have done
)

alert_deliveries (
  id uuid pk, alert_id uuid not null,
  recipient_id uuid not null, recipient_role text not null check (recipient_role in ('CAREGIVER','DOCTOR')),
  channel text not null check (channel in ('PUSH','DIGEST_PUSH','IN_APP')),
  status text not null default 'PENDING' check (status in ('PENDING','SENT','FAILED','DEAD')),
  attempts int default 0, expo_ticket_id text, error text,
  created_at timestamptz default now(), sent_at timestamptz
)
```

**Indexes**

```sql
-- identity and relationships
create index on users (role, status);
create index on patient_profiles (primary_hospital_id);
create index on hospital_doctors (hospital_id, status);
create index on hospital_doctors (doctor_id, status);
create unique index on hospital_doctors (doctor_id) where is_primary and status = 'ACTIVE';
create index on hospital_admins (hospital_id, status);
create index on hospital_admins (admin_id, status);
create unique index on hospital_admins (hospital_id) where is_owner and status = 'ACTIVE';
create index on care_relationships (caregiver_id, status);
create index on care_relationships (patient_id, status);
create unique index on care_relationships (patient_id) where is_primary and status = 'ACTIVE';
create index on care_team_assignments (patient_id, status);
create index on care_team_assignments (doctor_id, status);
create index on care_team_assignments (hospital_id, status);
create unique index on care_team_assignments (patient_id) where is_primary and status = 'ACTIVE';
create index on doctor_codes (hospital_id, used_at);
create index on hospital_admin_invites (hospital_id, used_at);
create index on hospital_admin_invites (hospital_id, email) where used_at is null;
create index on pairing_codes (patient_id, expires_at);
create index on refresh_tokens (user_id, expires_at);
create index on devices (user_id, push_token_active);

-- clinical
create index on disease_details (patient_id, diagnosis_date desc);
create index on medications (patient_id, active);
create index on medications (prescribed_by_doctor_id, active);
create index on scheduled_doses (patient_id, due_at);
create index on scheduled_doses (status, grace_deadline) where status = 'SCHEDULED';
create index on events (patient_id, occurred_at desc);
create index on events (patient_id, type, occurred_at desc);
create index on audit_log (actor_user_id, occurred_at desc);
create index on audit_log (hospital_id, occurred_at desc);
create index on risk_assessments (patient_id, evaluated_at desc);
create index on alerts (patient_id, status);
create unique index on alerts (patient_id) where kind = 'CONCERN' and status in ('OPEN','ACKNOWLEDGED');
create index on alert_prioritizations (alert_id);
create index on alert_prioritizations (caregiver_id, decided_at desc);
create index on alert_deliveries (recipient_id, status);
create index on alert_deliveries (alert_id);
create unique index on alert_deliveries (alert_id, recipient_id, channel);
```

### 4.2 Design notes

- **Four roles, one identity table.** `users.role` determines which profile table and which workspace apply. Staff roles have email/password; `PATIENT` rows have neither. A check constraint enforces this.
- **Schedules vs. doses.** A *schedule* is configuration ("08:00 daily, 1 tablet"). A *scheduled dose* is one concrete occurrence. Doses are materialized ahead (48 h) by the scheduler, idempotently through the `(schedule_id, due_at)` unique key. Adherence is computed from `scheduled_doses`, never from free-form history.
- **Caregiver–patient is many-to-many.** `care_relationships` supports several caregivers per patient and several patients per caregiver. The partial unique index enforces at most one primary caregiver per patient.
- **Doctor–patient is many-to-many.** `care_team_assignments` records the doctor, the hospital context and who assigned them. The partial unique index enforces at most one primary doctor per patient.
- **Doctor–hospital is many-to-many.** A doctor can be affiliated with more than one hospital. `hospital_doctors.is_primary` marks the main affiliation; the partial unique index enforces at most one primary hospital per doctor.
- **Admin–hospital is many-to-many.** A hospital can have several admins; at most one is the owner. The partial unique index enforces at most one owner per hospital.
- **Hospital–patient is explicit for the home hospital and derived for care teams.** `patient_profiles.primary_hospital_id` records the patient's home hospital. A patient is also "in" a hospital's care network when an active `care_team_assignment` links them to a doctor affiliated with that hospital. Hospital-admin queries use both paths, with a role-appropriate projection (aggregate or non-clinical directory).
- **Doctor codes are hashed.** The plaintext code is shown once to the hospital admin and never stored. Redemption compares a hash, marks `used_by_doctor_id`, and writes an audit entry. Codes expire after 24 hours and lock after 5 failed attempts. Revocation sets `revoked_at`; rows are not deleted, so the audit trail remains.
- **Admin invites are hashed.** The plaintext invite code is shown once to the inviting admin and never stored. Redemption compares a hash, sets `used_at`, and writes an audit entry. Invites expire after 72 hours and lock after 5 failed attempts. Revocation sets `revoked_at`; rows are not deleted, so the audit trail remains.
- **Prescription authority is explicit.** `medications.source` distinguishes `PRESCRIPTION` (doctor-created, with `prescribed_by_doctor_id`) from `CAREGIVER_OTC` (caregiver-created, no prescriber). Clinical fields on a prescription cannot be edited by a caregiver.
- **Alerts are patient-scoped, not role-scoped.** One alert belongs to one patient. `alert_deliveries` fans out to caregivers and doctors with different channels. The alert lifecycle (acknowledge/resolve) is caregiver-owned; doctor deliveries are informational.
- **Time handling.** Schedules are stored in the **patient's** local time (`Asia/Kolkata`). Conversion to UTC happens at materialization (use Luxon). A caregiver in another time zone sees both: "8:00 AM IST (their time)". India has no DST, but the caregiver may be in a country that does; UTC storage makes this a display concern only.
- **One open concern per patient.** The partial unique index enforces the "care situation" idea: new signals update the existing open alert instead of spawning a new one. This is the deterministic half of alert-fatigue reduction.
- **`alert_prioritizations` stores the feature vector used.** That single table is the future training set and the audit trail for ML decisions.
- **Two append-only logs.** `events` holds patient clinical facts. `audit_log` holds staff, directory and security actions. They are deliberately separate: clinical queries should not have to filter hospital-administration noise, and audit queries should not expose clinical payloads.
- **Retention.** Keep everything for the project; no deletion logic beyond an account-delete endpoint.

---

## 5. User, role and relationship model

This section is the core of the revision.

### 5.1 Role catalogue

| Role | Account creation | Credentials | Primary workspace | Scope |
|---|---|---|---|---|
| `PATIENT` | Created by a caregiver or hospital admin; device paired with a one-time code | **None** — pairing code only | Patient app (native) | Own record only |
| `CAREGIVER` | Self-registration | Email + password | Caregiver app (native) | Linked patients via active `care_relationships` |
| `DOCTOR` | Registration with a hospital-issued doctor code | Email + password | Doctor workspace (Expo web target) | Assigned patients via active `care_team_assignments`; own hospital affiliations |
| `HOSPITAL_ADMIN` | Seeded owner, or invited by an existing admin | Email + password | Hospital-admin workspace (Expo web target) | Own hospitals via active `hospital_admins` (one active hospital context at a time); aggregate operational data and a non-clinical patient directory |

One role per user. A person who is both a caregiver and a doctor needs two accounts; this keeps authorization and audit simple. Because `users.email` is unique, those accounts use different email addresses.

### 5.2 Relationship map

```
                         ┌──────────────┐
                         │   HOSPITAL   │
                         └──┬───┬───┬───┘
                            │   │   │
          ┌─────────────────┘   │   └─────────────────┐
          │                     │                     │
          ▼                     ▼                     ▼
  hospital_doctors       hospital_admins       doctor_codes
          │                     │                     │
          ▼                     ▼                     ▼
       DOCTOR              HOSPITAL_ADMIN        (redeemed by DOCTOR)
          │
          │ care_team_assignments
          ▼
  ┌───────────────┐        care_relationships        ┌───────────────┐
  │    PATIENT    │◄────────────────────────────────►│   CAREGIVER   │
  └───┬───┬───┬───┘                                  └───────────────┘
      │   │   │
      │   │   └── daily_checkins
      │   └────── events / risk_assessments / alerts
      └────────── medications ──► medication_schedules ──► scheduled_doses
                       │
                       └── prescribed_by_doctor_id ──► DOCTOR
```

Cardinalities:

```
HOSPITAL 1 ──< HOSPITAL_DOCTORS >── * DOCTOR
HOSPITAL 1 ──< HOSPITAL_ADMINS >── * HOSPITAL_ADMIN
HOSPITAL 1 ──< DOCTOR_CODES >── 0..1 DOCTOR
HOSPITAL 1 ──< PATIENT_PROFILES (primary_hospital_id)

PATIENT 1 ──< CARE_RELATIONSHIPS >── * CAREGIVER
PATIENT 1 ──< CARE_TEAM_ASSIGNMENTS >── * DOCTOR
PATIENT 1 ──< DISEASE_DETAILS
PATIENT 1 ──< MEDICATIONS >── 1 DOCTOR (prescriber, nullable for OTC)
PATIENT 1 ──< DAILY_CHECKINS
PATIENT 1 ──< EVENTS
PATIENT 1 ──< RISK_ASSESSMENTS
PATIENT 1 ──< ALERTS >──< ALERT_DELIVERIES >── CAREGIVER / DOCTOR
```

#### Relationship matrix

| From | To | Cardinality | How it is represented |
|---|---|---|---|
| Patient | Caregiver | Many-to-many; at most one primary caregiver per patient | `care_relationships` |
| Patient | Doctor | Many-to-many; at most one primary doctor per patient | `care_team_assignments` |
| Patient | Hospital | At most one home hospital; many care-team hospitals | `patient_profiles.primary_hospital_id`; `care_team_assignments.hospital_id` |
| Caregiver | Doctor | Many-to-many through a shared patient | `care_relationships` + `care_team_assignments` |
| Caregiver | Hospital | Many-to-many through the patient's care team | `care_relationships` + `care_team_assignments.hospital_id` |
| Doctor | Hospital | Many-to-many; at most one primary hospital per doctor | `hospital_doctors` |
| Hospital admin | Hospital | Many-to-many; at most one owner per hospital | `hospital_admins` |
| Hospital admin | Doctor | One hospital network to many doctors | `hospital_doctors` |
| Hospital admin | Patient | One hospital network to many patients | `patient_profiles.primary_hospital_id`; `care_team_assignments` |
| Doctor | Patient | Prescriptions, diagnoses and alert deliveries | `medications.prescribed_by_doctor_id`; `disease_details.diagnosed_by_doctor_id`; `alert_deliveries` |

Caregiver–doctor and caregiver–hospital are **derived** relationships: they exist only while the shared patient has an active care-team assignment. They are not separate tables, and ending the assignment removes the derived access.

### 5.3 Relationship tables and rules

| Relationship | Table | Cardinality | Rules |
|---|---|---|---|
| Caregiver ↔ patient | `care_relationships` | Many-to-many | At most one primary caregiver per patient (partial unique). `ACTIVE` grants read/coordination access; `REVOKED` ends access but keeps history. |
| Doctor ↔ patient | `care_team_assignments` | Many-to-many | At most one primary doctor per patient (partial unique). `ACTIVE` grants read/clinical access. `ENDED` ends access but keeps prescriptions and events attributed. |
| Doctor ↔ hospital | `hospital_doctors` | Many-to-many | At most one primary hospital per doctor. `ACTIVE` affiliation is required before a doctor can be assigned to a patient in that hospital. |
| Admin ↔ hospital | `hospital_admins` | Many-to-many | At most one owner per hospital. `ACTIVE` grants hospital-admin scope. |
| Hospital ↔ patient | `patient_profiles.primary_hospital_id` + `care_team_assignments` | At most one home hospital per patient; many care-team hospitals | The primary hospital is the patient's home hospital. Care-team assignments add hospital context. |
| Doctor code | `doctor_codes` | Hospital → one doctor | Issued by a hospital admin. Single-use, hashed, 24-hour expiry, 5-attempt lock. Redemption creates the doctor account (first code) or adds a `hospital_doctors` affiliation (additional code). |
| Admin invite | `hospital_admin_invites` | Hospital → one admin | Issued by the owner or an existing admin. Single-use, hashed, 72-hour expiry, 5-attempt lock. Redemption creates the admin account (first invite) or adds a `hospital_admins` affiliation (additional hospital). |
| Prescription | `medications` | Doctor → patient | `source = PRESCRIPTION`, `prescribed_by_doctor_id` and `prescribing_hospital_id` required. Doctor must have an active assignment and an active affiliation with that hospital. |
| OTC entry | `medications` | Caregiver → patient | `source = CAREGIVER_OTC`, `prescribed_by_doctor_id` and `prescribing_hospital_id` null. Caregiver must have an active care relationship. |
| Diagnosis | `disease_details` | Doctor → patient | `diagnosed_by_doctor_id` and `hospital_id` required. Doctor must have an active assignment and an active affiliation with that hospital. |
| Alert | `alerts` + `alert_deliveries` | Patient → caregivers and doctors | Alert is patient-scoped. Caregivers own acknowledge/resolve. Doctors receive HIGH/EMERGENCY deliveries and can read assigned-patient alerts. |

### 5.4 Access matrix

Symbols:

- **Own** — the patient's own record.
- **Linked** — an active caregiver relationship.
- **Assigned** — an active doctor care-team assignment with an active affiliation at the assignment's hospital.
- **Hospital** — an active hospital-admin scope and a patient in that hospital's network.
- **Aggregate** — aggregate counts and rates only; no patient-level clinical fields.
- **—** — no access.

| Resource | Patient | Caregiver | Doctor | Hospital admin |
|---|---|---|---|---|
| Patient profile | Own read; limited update (language, phone, notification preferences) | Linked read; update non-clinical fields | Assigned read | Home hospital read/update non-clinical; care-network hospital read |
| Care team | Own read | Linked read/assign | Own assignments read; can end own assignment | Hospital read/manage within hospital |
| Medications | Own read; confirm doses | Linked read; create OTC; manage reminder preferences and schedules | Assigned read/create/update/stop prescriptions | Aggregate only |
| Scheduled doses | Own read/confirm | Linked read; caregiver override | Assigned read | Aggregate only |
| Daily check-ins | Own read/submit | Linked read | Assigned read | Aggregate only |
| Risk assessment | Own simplified status | Linked read | Assigned read | Aggregate only |
| Alerts | SOS status only; no caregiver alert stream | Linked read/acknowledge/resolve | Assigned read; HIGH/EMERGENCY delivery | Aggregate only |
| Diagnoses | Own read | Linked read | Assigned read/create/update | — |
| Doctor codes | — | — | Redeem own code | Hospital create/revoke/list |
| Hospital roster | — | Read public directory | Own hospitals read | Hospital manage |
| Hospital analytics | — | — | Own patient panel | Aggregate only |

### 5.5 Onboarding flows

**Caregiver**

```
Caregiver registers (email + password)
  -> creates patient profile
  -> care_relationships row (is_primary = true)
  -> app shows a 6-digit pairing code (10 min, single use)
  -> patient device enters the code
```

**Patient**

```
Caregiver creates the patient profile
  -> POST /caregiver/patients
  -> POST /caregiver/patients/:id/pairing-codes

OR

Hospital admin creates the patient profile for a hospital enrollment
  -> POST /hospital/patients
  -> POST /hospital/patients/:id/pairing-codes

Patient app: "Enter code"
  -> POST /auth/pair
  -> device session (role PATIENT, bound to that patient)
```

The caregiver can do this in person during setup, which is the realistic scenario for elderly users. A hospital admin can do the same for a patient enrolled at the hospital. The creator sets `primary_hospital_id` when the patient is enrolled at a hospital; it remains null for a purely home-care patient until a hospital is chosen. A caregiver or hospital admin can change the home hospital later through the non-clinical patient update endpoint.

**Doctor**

```
Hospital admin issues a doctor code
  -> code is bound to hospital + specialization, expires in 24 h
  -> doctor registers with email, password and code
  -> POST /auth/register (role DOCTOR, doctorCode)
  -> users(role=DOCTOR) + doctor_profiles + hospital_doctors
  -> code marked used; audit_log entry written
```

A doctor cannot choose a hospital that did not issue the code. An existing doctor adds another hospital by redeeming a new code from that hospital's admin through `POST /me/affiliations`; the endpoint adds a `hospital_doctors` row and does not create a second account.

**Hospital admin**

```
Project operator seeds the first hospital + owner admin
  -> owner or an existing admin logs in
  -> enters the invitee's email; the app shows a one-time invite code
  -> admin shares the code out of band
  -> invite code is single-use, hashed, expires in 72 h
  -> invitee registers with the code
  -> users(role=HOSPITAL_ADMIN) + hospital_admins
```

An existing hospital admin who is invited to a second hospital redeems that invite through `POST /me/affiliations`; this adds a `hospital_admins` row without creating another account.

Self-registration without an invite is disabled. This prevents an arbitrary user from claiming a hospital.

**Care-team assignment**

```
Caregiver selects hospital + doctor
  -> POST /patients/:id/care-team  body: { doctorId, hospitalId }
  -> care_team_assignments row (assigned_by = caregiver)

OR

Hospital admin selects doctor from own hospital
  -> POST /patients/:id/care-team  body: { doctorId, hospitalId }
  -> care_team_assignments row (assigned_by = admin)

Doctor can end the assignment
  -> DELETE /patients/:id/care-team/:assignmentId
```

The patient can view the care team but cannot change it. The caregiver remains the primary non-clinical coordinator. The server validates that the doctor has an active `hospital_doctors` affiliation with the selected hospital and that the caller has authority over the patient.

**Prescription**

```
Doctor (assigned) creates a prescription
  -> medications row (source = PRESCRIPTION, prescribed_by_doctor_id, prescribing_hospital_id)
  -> medication_schedules rows
  -> PRESCRIPTION_CREATED event
  -> scheduler materializes scheduled_doses

Caregiver creates an OTC entry
  -> medications row (source = CAREGIVER_OTC, no prescriber)
  -> medication_schedules rows
  -> OTC_MEDICATION_ADDED event
```

### 5.6 Scoping rules

Two identifiers drive every authorization decision:

| Identifier | Meaning | Used by |
|---|---|---|
| `patientId` | Clinical scope | Patient, caregiver, doctor, alert, medication, check-in, risk, event queries |
| `hospitalId` | Administrative scope | Hospital admin, doctor affiliation, doctor codes, hospital rosters, aggregate analytics |

The policy helper is the only place that decides access:

```ts
assertCanAccessPatient(auth, patientId, scope, hospitalId?)
  // PATIENT:          auth.userId === patientId
  // CAREGIVER:        active care_relationships(caregiver_id = auth.userId, patient_id)
  // DOCTOR:           active care_team_assignments(doctor_id = auth.userId, patient_id) AND
  //                   active hospital_doctors affiliation for the assignment's hospital
  // HOSPITAL_ADMIN:   hospitalId is one of auth.hospitalIds AND the patient is in that
  //                   hospital's network (primary_hospital_id OR active care-team doctor
  //                   affiliated with the hospital)
  //
  // scope: 'read' | 'clinical' | 'coordinate' | 'admin' | 'confirm'
  // CAREGIVER:        read, coordinate
  // DOCTOR:           read, clinical
  // HOSPITAL_ADMIN:   read (limited), admin (hospital data only)
  // PATIENT:          read (own), confirm (own)

assertCanAdministerHospital(auth, hospitalId)
  // HOSPITAL_ADMIN: active hospital_admins(admin_id = auth.userId, hospital_id)

assertCanPrescribe(auth, patientId)
  // clinical write authority (prescriptions and diagnoses): DOCTOR with an active
  // care_team_assignment for patientId AND an active hospital_doctors affiliation
  // for the assignment's hospital
```

Every repository query for patient-scoped data includes the scope predicate. Route handlers do not perform ad hoc relationship checks. This is the same discipline as the original `assertCanAccessElderly`, extended to four roles.

### 5.7 Lifecycle and revocation

| Event | Effect |
|---|---|
| Caregiver relationship revoked | Caregiver loses access immediately; historical events and alerts remain. |
| Caregiver account deactivated | Active `care_relationships` rows are set `REVOKED`; linked patients keep their history and any other caregivers. |
| Doctor account deactivated | Active `care_team_assignments` rows are set `ENDED`; prescriptions and diagnoses remain attributed. |
| Doctor assignment ended | Doctor loses access to that patient; prescriptions and diagnoses remain attributed. |
| Doctor affiliation deactivated | Doctor cannot be newly assigned at that hospital and loses access to patients assigned through it immediately; existing assignments must be ended explicitly so the roster stays accurate. |
| Hospital admin suspended | Admin loses hospital scope; hospital and other admins remain. |
| Hospital admin account deactivated | Active `hospital_admins` rows are set `INACTIVE`; owner deactivation is blocked until ownership is transferred. |
| Hospital suspended | Hidden from the directory; new doctor codes, admin invites and patient enrollments are blocked, and existing unused codes are not redeemable; existing admins retain read access to existing data. |
| Owner deactivated or suspended | Blocked until ownership is transferred to another admin; prevents an ownerless hospital. |
| Ownership transferred | Transaction sets the old owner `is_owner = false`, then the new owner `is_owner = true`; the partial unique index prevents duplicates. |
| Patient deactivated | Device refresh tokens revoked; data retained per retention policy. |
| Primary caregiver/doctor changed | Transaction sets the old row `is_primary = false`, then the new row `is_primary = true`; the partial unique index prevents duplicates. |
| Doctor code expired/used/revoked | Cannot be redeemed; a new code must be issued. |
| Admin invite expired/used/revoked | Cannot be redeemed; the owner or an existing admin must issue a new invite. |

---

## 6. API structure

REST, JSON, prefix `/api/v1`. Resource-oriented. All request bodies validated with zod schemas from `packages/shared`. Standard error shape `{ error: { code, message, details? } }`. Every mutating device-originated call accepts `clientEventId` for idempotency.

### 6.1 Auth and identity

```
POST /auth/register            caregiver, doctor (with doctorCode), hospital admin (with inviteCode)
POST /auth/login               staff
POST /auth/refresh             staff and patient device
POST /auth/logout              any authenticated session
POST /auth/pair                patient device + pairing code -> tokens
PUT  /devices/me               register/update push token
GET  /me                       session profile (role, scope, hospitalIds, activeHospitalId)
PATCH /me/profile              name, phone, language, notification preferences
POST /me/affiliations          DOCTOR: { doctorCode } adds a hospital; HOSPITAL_ADMIN: { inviteCode } joins a hospital
DELETE /me                     deactivate own staff account, or unpair this patient device
```

Registration payloads:

| Role | Required fields |
|---|---|
| `CAREGIVER` | `fullName`, `email`, `password`, `phone?`, `language?` |
| `DOCTOR` | `fullName`, `email`, `password`, `doctorCode`, `phone?`, `licenseNumber?` |
| `HOSPITAL_ADMIN` | `fullName`, `email`, `password`, `inviteCode`, `phone?` |

`PATCH /me/profile` is role-limited: staff may edit name, phone and language; patients may edit phone, language and notification preferences. Patient name and date of birth are managed by the caregiver or hospital admin. `POST /me/affiliations` is limited to doctors and hospital admins; it redeems a doctor code or admin invite for an additional hospital and never creates a second account.

### 6.2 Patient endpoints ("me", scoped to the token's own patient)

```
GET  /me/home                           one aggregated payload for the home screen
GET  /me/doses?from&to
POST /me/medication-confirmations       body: { doseId? | medicationId? | tagUid?, source: 'UI'|'NFC', occurredAt, clientEventId }
GET  /me/checkin/today
POST /me/checkins                       body: { response: 'OKAY'|'NOT_WELL', occurredAt, clientEventId }
POST /me/sos                            body: { occurredAt, clientEventId, location? }
POST /me/sos/:id/cancel
GET  /me/care-team                      hospital and assigned doctors (read-only)
GET  /me/diagnoses                       own diagnosis list (read-only)
GET  /me/nfc-tags                       tags linked to this patient
POST /me/nfc-tags                       body: { medicationId, tagUid, label? } (assisted setup)
DELETE /me/nfc-tags/:tagId
```

`/me/medication-confirmations` is deliberately the only patient-facing entry point for "I took it". Caregiver overrides use the caregiver endpoint in Section 6.3; both call the same `MedicationService.confirmIntake()`. The server resolves which dose is meant from `doseId`, or from `medicationId`/`tagUid` plus the nearest due dose. `source` is recorded and nothing else depends on it.

### 6.3 Caregiver endpoints

```
GET    /caregiver/patients
POST   /caregiver/patients              create patient profile + relationship
GET    /caregiver/patients/:id
PATCH  /caregiver/patients/:id          non-clinical fields only
POST   /caregiver/patients/:id/pairing-codes
GET    /caregiver/patients/:id/devices            paired patient devices
DELETE /caregiver/patients/:id/devices/:deviceId  revoke a lost patient device
GET    /caregiver/patients/:id/status   current assessment, today's doses, today's check-in, open alerts
GET    /caregiver/patients/:id/adherence?days=7|30
GET    /caregiver/patients/:id/timeline?from&to&types
GET    /caregiver/patients/:id/medications
GET    /caregiver/patients/:id/diagnoses            read-only clinical history
POST   /caregiver/patients/:id/medications          OTC only (source = CAREGIVER_OTC)
PATCH  /caregiver/patients/:id/medications/:medId   reminder preferences and schedule; no clinical fields
POST   /caregiver/patients/:id/medications/:medId/stop   stop an OTC entry only
POST   /caregiver/patients/:id/medication-confirmations  body: { doseId, occurredAt, clientEventId, note? } -> resolved_via = 'CAREGIVER'
GET    /caregiver/patients/:id/care-team
POST   /caregiver/patients/:id/care-team            body: { doctorId, hospitalId, isPrimary? }
PATCH  /caregiver/patients/:id/care-team/:assignmentId   set primary doctor
DELETE /caregiver/patients/:id/care-team/:assignmentId
GET    /caregiver/patients/:id/caregivers           list linked caregivers (stretch UI)
POST   /caregiver/patients/:id/caregivers           link a secondary caregiver (stretch UI)
PATCH  /caregiver/patients/:id/caregivers/:relationshipId   set primary / update label (stretch UI)
DELETE /caregiver/patients/:id/caregivers/:relationshipId
GET    /caregiver/patients/:id/nfc-tags
POST   /caregiver/patients/:id/nfc-tags             body: { medicationId, tagUid, label? }
DELETE /caregiver/patients/:id/nfc-tags/:tagId
GET    /caregiver/alerts?status=&patientId=
POST   /caregiver/alerts/:id/acknowledge
POST   /caregiver/alerts/:id/resolve                body: { resolution, feedback?, note? }
```

Caregivers cannot create a `PRESCRIPTION` medication. If they submit `source = PRESCRIPTION`, the server rejects it with `403`.

`POST /caregiver/patients` takes `fullName`, `dateOfBirth?`, `phone?`, `language?` and `primaryHospitalId?`. OTC creation takes `name`, `strength?`, `form?`, `instructions?` and `schedules[]` (`localTime`, `daysOfWeek`, `doseText`, `graceMinutes?`, `startDate`, `endDate?`). `PATCH` accepts reminder preferences and schedule fields only.

### 6.4 Doctor endpoints

```
GET   /doctor/patients                  assigned-patient roster
GET   /doctor/patients/:id              clinical dossier
GET   /doctor/patients/:id/status
GET   /doctor/patients/:id/adherence?days=7|30
GET   /doctor/patients/:id/wellness
GET   /doctor/patients/:id/risk
GET   /doctor/patients/:id/timeline?from&to&types
GET   /doctor/patients/:id/care-team
GET   /doctor/patients/:id/diagnoses
POST  /doctor/patients/:id/diagnoses    body: { diseaseName, diagnosisDate?, severity?, notes? }
PATCH /doctor/patients/:id/diagnoses/:diagnosisId
GET   /doctor/patients/:id/prescriptions
POST  /doctor/patients/:id/prescriptions
PATCH /doctor/patients/:id/prescriptions/:medId
POST  /doctor/patients/:id/prescriptions/:medId/stop
GET   /doctor/alerts                    HIGH/EMERGENCY alerts for assigned patients
GET   /doctor/profile
PATCH /doctor/profile
```

A doctor can act only on patients with an active `care_team_assignments` row. The prescribing hospital on a prescription (`prescribing_hospital_id`) and the `hospital_id` on a diagnosis come from the care-team assignment's `hospital_id`, which must be an active affiliation, not from the request body. Personal contact fields use `PATCH /me/profile`; `PATCH /doctor/profile` covers professional fields, including the primary hospital affiliation (`hospital_doctors.is_primary`). Hospital-specific specialization is controlled by the hospital affiliation, not by the doctor alone.

`POST /doctor/patients/:id/prescriptions` takes the medication fields plus `schedules[]`; `PATCH` accepts clinical fields and schedules. `POST /doctor/patients/:id/diagnoses` takes `diseaseName`, `diagnosisDate?`, `severity?` and `notes?`.

### 6.5 Hospital admin endpoints

```
GET   /hospital/overview                aggregate dashboard
GET   /hospital                          hospital profile
PATCH /hospital                          name, city, address
GET   /hospital/doctors                  roster with workload counts
GET   /hospital/doctors/:id              workload and assignment summary
PATCH /hospital/doctors/:id              update affiliation status/specialization
POST  /hospital/doctor-codes             issue a code
GET   /hospital/doctor-codes             list issued codes (masked)
DELETE /hospital/doctor-codes/:id        revoke an unused code
GET   /hospital/admins
POST  /hospital/admins/invite            invite an additional admin
PATCH /hospital/admins/:id               suspend/reactivate an admin or transfer ownership (owner only)
GET   /hospital/admin-invites            list pending admin invites (masked)
DELETE /hospital/admin-invites/:id       revoke an unused invite
GET   /hospital/patients                 enrolled and care-network patient list (non-clinical fields only)
POST  /hospital/patients                 create patient profile + hospital enrollment
GET   /hospital/patients/:id             limited patient record (demographics + care team)
PATCH /hospital/patients/:id             non-clinical fields (demographics; home hospital limited to the active hospital)
POST  /hospital/patients/:id/pairing-codes
GET   /hospital/analytics/adherence      aggregate adherence distribution
GET   /hospital/analytics/wellness       aggregate check-in completion
GET   /hospital/analytics/risk           aggregate risk distribution
GET   /hospital/analytics/alerts         aggregate alert counts by level and day
```

**Hospital context.** Every `/hospital/...` request and every shared `/patients/...` request made by a hospital admin is scoped to one hospital. A hospital admin with more than one active affiliation selects an active hospital; the client sends `X-Hospital-Id` (or `?hospitalId=` for GETs), and the server validates it against `hospital_admins`. `GET /me` returns `hospitalIds` and the default `activeHospitalId`. A single-hospital admin does not need to send the header.

Hospital-admin responses never include medication names, check-in notes, diagnosis text or individual alert reasons. Demographic and care-team fields are the only patient-level data returned. Clinical fields are omitted at the projection layer, not hidden in the client.

Patient-level write operations (`PATCH /hospital/patients/:id`, `POST /hospital/patients/:id/pairing-codes`) are limited to the patient's home hospital. A hospital that only has a care-team relationship gets read-only directory access.

`POST /hospital/doctor-codes` takes `{ specialization? }`; `POST /hospital/admins/invite` takes `{ email }`; `PATCH /hospital/doctors/:id` takes `{ status?, specialization? }`; `PATCH /hospital/admins/:id` takes `{ status? }` or `{ transferOwnershipTo }`; patient create/update take the non-clinical profile fields.

### 6.6 Shared directory and care-team endpoints

```
GET    /hospitals                        active hospital directory for authenticated staff (not patients)
GET    /hospitals/:id/doctors            doctor directory for care-team selection
GET    /patients/:id/care-team
POST   /patients/:id/care-team                  body: { doctorId, hospitalId, isPrimary? } — caregiver or hospital admin
PATCH  /patients/:id/care-team/:assignmentId    caregiver or hospital admin (primary flag)
DELETE /patients/:id/care-team/:assignmentId    caregiver, hospital admin, or the assigned doctor (own assignment only)
GET    /patients/:id/medications                role-projected (caregiver, doctor; patient uses /me/*; hospital admin gets 403)
```

The `/caregiver/...` and `/doctor/...` routes above are the primary client contracts. The shared routes exist for resources that are identical across roles; they call the same service and policy helper and apply the same role projection. For a hospital admin, the `hospitalId` in a care-team body must match the active hospital context; the selected doctor must have an active affiliation with that hospital.

`GET /hospitals` is a name-and-city directory for authenticated staff. `GET /hospitals/:id/doctors` is readable by caregivers for any hospital; doctors and hospital admins are limited to hospitals where they have an active affiliation.

### 6.7 Alerts

```
GET  /alerts?patientId=&status=          caregiver: linked patients; doctor: assigned patients; patient and hospital admin: 403
GET  /alerts/:id                         role-projected; patient and hospital admin: 403
POST /alerts/:id/acknowledge             caregiver only; doctor: 403
POST /alerts/:id/resolve                 caregiver only; doctor: 403
```

Hospital admins use the aggregate `/hospital/analytics/alerts` endpoint instead of individual alerts. The `/caregiver/alerts` and `/doctor/alerts` routes in Sections 6.3 and 6.4 are role-scoped aliases of these endpoints; they call the same service and policy helper.

### 6.8 Dev-only and health

```
POST /dev/clock/advance
POST /dev/scenarios/:name
GET  /health
```

`/dev/*` is guarded by `NODE_ENV !== 'production'`; `/health` is always available.

### 6.9 Error shape

```json
{
  "error": {
    "code": "FORBIDDEN_PATIENT_SCOPE",
    "message": "You do not have an active relationship with this patient.",
    "details": {}
  }
}
```

Common codes: `UNAUTHENTICATED`, `FORBIDDEN_ROLE`, `FORBIDDEN_PATIENT_SCOPE`, `FORBIDDEN_HOSPITAL_SCOPE`, `INVALID_PAIRING_CODE`, `INVALID_DOCTOR_CODE`, `INVALID_INVITE_CODE`, `VALIDATION_ERROR`, `CONFLICT`, `NOT_FOUND`.

---

## 7. Event model

### 7.1 Clinical event catalogue (patient-scoped, `events`)

| Event | Persisted? | Source | Created by | Processing |
|-------|-----------|--------|-----------|------------|
| `MEDICATION_TAKEN` | Yes | UI / NFC / CAREGIVER | confirmation endpoint | Sync: coordinator runs after commit |
| `MEDICATION_MISSED` | Yes | SYSTEM | scheduler at grace expiry | Coordinator runs from scheduler |
| `WELLNESS_CHECKIN_COMPLETED` | Yes (payload: response) | UI | check-in endpoint | Sync |
| `WELLNESS_CHECKIN_MISSED` | Yes | SYSTEM | scheduler at window end | Coordinator runs from scheduler |
| `SOS_TRIGGERED` | Yes | UI | SOS fast path | Dedicated fast path, Section 9 |
| `SOS_CANCELLED` | Yes | UI | patient within short window | Fast path |
| `ALERT_CREATED` | Yes | SYSTEM | alert coordinator | n/a |
| `ALERT_ESCALATED` | Yes | SYSTEM | level raised on an existing alert | n/a |
| `ALERT_ACKNOWLEDGED` | Yes | CAREGIVER | caregiver action | Stops re-notify timers |
| `ALERT_RESOLVED` | Yes (payload: resolution, feedback) | CAREGIVER | caregiver action | Closes the alert |
| `ALERT_AUTO_RESOLVED` | Yes | SYSTEM | condition cleared (e.g. late dose) | n/a |
| `PATIENT_ENROLLED` | Yes | CAREGIVER / HOSPITAL_ADMIN | patient creation endpoint | n/a |
| `PATIENT_PAIRED` | Yes | SYSTEM | pairing endpoint | n/a |
| `CAREGIVER_LINKED` | Yes | CAREGIVER | care-circle service | n/a |
| `CAREGIVER_REVOKED` | Yes | CAREGIVER / SYSTEM | care-circle service | Authorization cache invalidation |
| `CARE_TEAM_ASSIGNED` | Yes | CAREGIVER / HOSPITAL_ADMIN | care-team endpoint | n/a |
| `CARE_TEAM_ENDED` | Yes | CAREGIVER / HOSPITAL_ADMIN / DOCTOR | care-team endpoint | n/a |
| `PRESCRIPTION_CREATED` | Yes (payload: medicationId) | DOCTOR | prescription endpoint | Sync: coordinator may re-evaluate risk |
| `PRESCRIPTION_UPDATED` | Yes | DOCTOR | prescription endpoint | Sync |
| `PRESCRIPTION_STOPPED` | Yes | DOCTOR | prescription endpoint | Sync |
| `DIAGNOSIS_RECORDED` | Yes (payload: diagnosisId) | DOCTOR | diagnosis endpoint | n/a |
| `DIAGNOSIS_UPDATED` | Yes (payload: diagnosisId) | DOCTOR | diagnosis endpoint | n/a |
| `OTC_MEDICATION_ADDED` | Yes | CAREGIVER | medication endpoint | n/a |
| `OTC_MEDICATION_UPDATED` | Yes | CAREGIVER | medication endpoint | n/a |
| `OTC_MEDICATION_STOPPED` | Yes | CAREGIVER | medication endpoint | n/a |

### 7.2 Audit catalogue (staff, directory and security actions, `audit_log`)

| Action | Actor | Hospital-scoped? |
|---|---|---|
| `HOSPITAL_CREATED` | operator / owner | Yes |
| `HOSPITAL_UPDATED` | hospital admin | Yes |
| `DOCTOR_CODE_ISSUED` | hospital admin | Yes |
| `DOCTOR_CODE_REVOKED` | hospital admin | Yes |
| `DOCTOR_CODE_REDEEMED` | doctor | Yes |
| `HOSPITAL_ADMIN_INVITED` | hospital admin | Yes |
| `HOSPITAL_ADMIN_INVITE_REVOKED` | hospital admin | Yes |
| `HOSPITAL_ADMIN_JOINED` | invitee | Yes |
| `HOSPITAL_DOCTOR_AFFILIATED` | hospital admin / doctor | Yes |
| `HOSPITAL_DOCTOR_DEAFFILIATED` | hospital admin | Yes |
| `HOSPITAL_ADMIN_SUSPENDED` | owner / operator | Yes |
| `HOSPITAL_ADMIN_REACTIVATED` | owner / operator | Yes |
| `HOSPITAL_OWNERSHIP_TRANSFERRED` | owner | Yes |
| `PATIENT_DEVICE_REVOKED` | caregiver | No |

The split is deliberate:

- `events` answers "what happened to this patient?"
- `audit_log` answers "who changed the hospital directory or revoked a device, and when?"

### 7.3 Why "missed" is an event

A missed dose is an absence, which nothing triggers naturally. The scheduler turns the absence into a timestamped fact, which means the rule engine, the timeline and the training export treat it like any other occurrence.

### 7.4 Late confirmation

If the patient taps TAKEN after the dose was marked MISSED (allowed until the next dose for that medication or 4 hours, whichever is sooner): the dose becomes `TAKEN` with `was_late = true`, a `MEDICATION_TAKEN` event is recorded with `payload.late = true`, and the coordinator re-evaluates. The original `MEDICATION_MISSED` event is **not** deleted; history stays truthful.

A caregiver override follows the same path with `resolved_via = 'CAREGIVER'` and `payload.override = true`. The event records both the patient's original state and the caregiver's action.

### 7.5 Event history becomes training data

`events` + `alerts` + `alert_prioritizations` together contain: what happened, what the rules concluded, what the prioritizer saw and decided, and how the caregiver responded. `tools/export-training-data.ts` joins these into the same CSV schema the simulator produces.

Doctor and hospital-admin actions are excluded from the ML training set. They are clinical and operational context, not caregiver notification decisions.

---

## 8. Rule-engine architecture

### 8.1 Shape

A **pure function** in `packages/care-engine`:

```ts
assess(ctx: CareContext, config: RuleConfig): RiskAssessment

type CareContext = {
  now: Date;
  timezone: string;
  doses:      { id: string; dueAt: Date; status: 'TAKEN'|'MISSED'|'SCHEDULED'; wasLate: boolean }[];  // last 7 days
  checkins:   { localDate: string; status: 'COMPLETED'|'MISSED'|'PENDING'; response?: 'OKAY'|'NOT_WELL' }[]; // last 7 days
  sosActive: boolean;
};

type RuleHit = { ruleId: string; level: Level; text: string; evidence: Record<string, unknown> };
type RiskAssessment = { level: Level; hits: RuleHit[]; rulesetVersion: string };
```

`ContextBuilder` (in the backend, because it queries the DB) builds `CareContext`. Rules never touch the database. Each rule is a small object `{ id, evaluate(ctx, config) -> RuleHit | null }`. Final level = the highest hit level; explicit combination rules exist for multi-signal cases rather than hidden weights.

The rule engine is patient-level and role-agnostic. It does not know whether the reader is a caregiver, doctor or hospital admin. The API projection decides how much of the assessment each role sees.

### 8.2 Ruleset v1 (all thresholds in `RuleConfig`, none hard-coded)

| Rule ID | Condition | Level | Explanation text (template) |
|---------|-----------|-------|-----------------------------|
| `MED_SINGLE_MISS` | exactly 1 missed dose in the last 24 h | LOW | "1 medication dose missed in the last 24 hours." |
| `MED_REPEATED_MISS` | >= 2 missed in 24 h, or >= 3 in 72 h | MEDIUM | "{n} medication doses missed in the last {window}." |
| `CHECKIN_MISSED` | today's check-in missed | LOW | "Daily check-in not completed today." |
| `CHECKIN_REPEATED_MISS` | >= 2 consecutive days missed | MEDIUM | "No check-in for {n} days in a row." |
| `CHECKIN_NOT_WELL` | latest check-in = NOT_WELL (D3) | MEDIUM | "Reported not feeling well at {time}." |
| `COMBO_MED_CHECKIN` | >= 1 missed dose in 24 h AND today's check-in missed | HIGH | "Missed medication and no check-in today." |
| `SOS_ACTIVE` | SOS unresolved | EMERGENCY | "SOS pressed at {time}." (handled by fast path; listed for completeness) |

Scenarios A-D from the handover map to LOW, MEDIUM, HIGH and EMERGENCY exactly. **They become the first four unit tests.**

### 8.3 Explanation output

Each hit carries `text` (for people) and `evidence` (for machines). The alert's `summary` is composed as:

> **Moderate concern.** 2 medication doses missed in the last 24 hours (Amlodipine 08:00, Metformin 13:00).

The alert detail screen lists each hit, with a link to the underlying events. No opaque scores are shown to the caregiver.

### 8.4 Persistence discipline

- Every evaluation writes a `risk_assessments` row (level, hits, `ruleset_version`).
- Bump `RULESET_VERSION` whenever rules or default thresholds change; training data then records which rules were live.
- Persisting assessments is what makes "current status" on the caregiver and doctor dashboards a simple read and gives the ML features a history of levels.
- Hospital-admin analytics read only the level column and timestamps; they never read `hits` or `reasons`.

### 8.5 Persistence of escalation by time (deterministic)

An alert that stays unacknowledged gets re-notified or escalated by the scheduler using fixed timers (for example HIGH: re-notify at 15 min, escalate to a secondary caregiver at 30 min if one exists). These are rules, not ML decisions. Timer values live in `RuleConfig`.

---

## 9. Alert architecture (including SOS)

### 9.1 Two distinct paths

```
                    ┌────────────── SOS FAST PATH ──────────────┐
patient presses SOS │ persist event + alert(kind=SOS,EMERGENCY) │
(hold 2 s + 5 s     │ + delivery rows to ALL caregivers          │ -> push immediately
 cancel window)     │ + assigned doctor                          │ -> re-notify every 60 s until acknowledged
                    │ NO rules, NO ML, NO consolidation         │
                    └────────────────────────────────────────────┘

                    ┌────────────── CONCERN PATH ───────────────┐
any other event     │ context -> assess() -> reconcile alert    │
                    │ -> prioritize (ML, LOW/MEDIUM only)       │ -> deliver or digest
                    └────────────────────────────────────────────┘
```

The SOS path has **no dependency on the ML service, the rule engine or scheduler state**, so a failure elsewhere cannot delay it.

### 9.2 The "care situation" consolidation (deterministic, always on)

The coordinator keeps at most one open CONCERN alert per patient.

```
reconcile(assessment, openAlert):
  level NORMAL, openAlert exists  -> AUTO_RESOLVED (+ ALERT_AUTO_RESOLVED event)
  level > NORMAL, no openAlert    -> create alert (+ ALERT_CREATED)            -> needs notification decision
  level higher than openAlert     -> update, raise level, ALERT_ESCALATED      -> needs notification decision
  level same or lower             -> update reasons quietly, no new notification
```

Ten minutes of small signals therefore produce one evolving alert, not ten pushes.

### 9.3 Baseline delivery policy (rules only; this is what runs before any ML exists)

| Level | Caregiver | Doctor | Hospital admin |
|-------|-----------|--------|----------------|
| LOW | In-app only, included in digest | In-app patient timeline only | Aggregate count only |
| MEDIUM | Push now | In-app patient timeline only | Aggregate count only |
| HIGH | Push now, timers to re-notify and escalate if a secondary caregiver exists | Push now on clinical channel (native; web falls back to in-app) | Aggregate count only |
| EMERGENCY | Push now on max-importance channel, re-notify until acknowledged | Push now on clinical channel (native; web falls back to in-app) | Aggregate count only |

The caregiver remains the alert owner. A doctor delivery is informational; it does not change the alert status. Hospital admins never receive patient-level alerts.

### 9.4 ML-adjusted delivery (LOW and MEDIUM caregiver alerts only)

```
p = P(alert is actionable)        // from ML service
LOW:     p >= T_low  -> NOTIFY_NOW,  else DIGEST        (baseline was DIGEST: ML may promote)
MEDIUM:  p >= T_med  -> NOTIFY_NOW,  else DIGEST        (baseline was NOTIFY: ML may defer)
```

Guardrails, enforced in code outside the model:

1. Deferral is **never dropping.** Every alert stays visible in the dashboard with its true level.
2. Maximum deferral (for example 3 h LOW, 1 h MEDIUM), after which the digest flushes regardless of score.
3. Any level increase re-enters the decision; a MEDIUM that becomes HIGH bypasses ML.
4. ML unavailable, slow (> 300 ms) or erroring -> baseline policy, logged as `RULES_ONLY`.
5. The app shows *why* a delivery was held: "Held for your 6 PM summary (low priority)".

Modes via config: `ML_MODE=off | shadow | active`. **Shadow** logs the ML decision next to the baseline decision without acting on it. It is the safe way to gather evidence before enabling ML and is itself a good demo artifact.

Doctor notifications and hospital-admin aggregates bypass the ML prioritizer entirely. A HIGH/EMERGENCY doctor push is always sent when the alert is created or escalated.

### 9.5 Digest

The scheduler sends one summary push per caregiver at configured digest times (caregiver's timezone, for example 09:00 and 19:00) if deferred alerts exist, and flushes early when the maximum deferral passes.

Doctors do not receive a digest. Their routine view is the in-app patient timeline; their push channel is reserved for HIGH/EMERGENCY.

### 9.6 Alert lifecycle

```
OPEN ──acknowledge──> ACKNOWLEDGED ──resolve(resolution, feedback?)──> RESOLVED
  └────────────── condition clears ──────────────────────────────────> AUTO_RESOLVED
```

Caregiver actions are recorded as events (`ALERT_ACKNOWLEDGED`, `ALERT_RESOLVED`). `feedback` (USEFUL / NOT_NEEDED) is optional but prompted with one tap (D5). SOS alerts cannot be auto-resolved; a caregiver must resolve them.

Doctors can read the alert and its reasons for assigned patients, but cannot acknowledge or resolve it. This preserves a single accountable responder per patient.

### 9.7 SOS feasibility and limits (D10)

| Capability | Decision | Reason |
|-----------|----------|--------|
| Push to caregivers | Yes | Core path; max-importance Android channel |
| Push to assigned doctor | Yes | Clinical awareness; same fast path, separate delivery rows |
| Repeated re-notification | Yes | Mitigates a single missed push |
| Caregiver one-tap call buttons (dialer deep link) | Yes | No permissions, reliable |
| Patient "Call 112 / caregiver" buttons on the SOS screen | Yes (dialer deep link) | The phone dialer is the right tool; do not automate it |
| Automated SMS/phone call | **No** | Indian SMS sending requires sender/template registration (DLT) and costs money; automated calls are out of scope |
| Location | Best effort | Foreground location permission when SOS is pressed; attach coordinates if quickly available; never block SOS on it |
| Works if the phone is offline | No | Show "Not sent" clearly and offer direct call buttons |

Include an honest on-screen/report disclaimer: this is an academic prototype, not a replacement for emergency services.

### 9.8 Doctor and hospital-admin visibility

- **Doctor:** can read alerts and reasons for patients with an active care-team assignment. Receives HIGH/EMERGENCY pushes. Cannot acknowledge or resolve.
- **Hospital admin:** sees only aggregate counts (open alerts by level, alerts per day, alerts per doctor) and a non-clinical patient directory. Cannot read titles, summaries, reasons or clinical fields.
- **Caregiver:** owns the alert lifecycle for linked patients. This is unchanged from the original design.

---

## 10. ML integration architecture

### 10.1 Purpose (keep this wording)

> Given a rule-generated alert and the caregiver's historical response behaviour, estimate whether the alert is likely to need prompt attention, in order to choose between immediate notification and a digest, reducing notification noise without touching safety-critical alerts.

The model does **not** predict whether a person is in danger, and the report should say so explicitly.

The ML surface is caregiver notifications only. Doctor notifications and hospital-admin aggregates are not scored.

### 10.2 Problem definition

- **Unit:** one candidate notification decision (a new or escalated LOW/MEDIUM alert for one caregiver).
- **Target `y`:** *actionable* = 1 if the caregiver marked feedback `USEFUL`, or resolved with `ACTION_TAKEN`; 0 if feedback `NOT_NEEDED`, resolution `FALSE_ALARM`/`CHECKED_OK` with no action, or the alert auto-resolved without ever being acknowledged. Document this definition and its weaknesses.
- **Model output:** calibrated probability `p`. A thresholding policy (9.4) converts `p` to a decision. Thresholds are chosen on validation data to meet a stated recall target.

### 10.3 Features (computed in TypeScript, `care-engine/features.ts`)

```
Alert:       level_ordinal, n_rule_hits, has_med_signal, has_checkin_signal, is_escalation
Volume:      alerts_last_24h, alerts_last_7d, minutes_since_last_alert, n_open_unacked_alerts
Caregiver:   ack_rate_7d, ack_rate_30d, median_ack_minutes_30d, not_needed_rate_30d, escalations_last_7d
Time:        caregiver_local_hour, day_of_week, is_night
Patient ctx: missed_doses_24h, missed_doses_7d, adherence_rate_7d, missed_checkins_7d, consecutive_missed_checkins
```

A `feature_schema.json` (name, type, order, version) is the contract. Backend, simulator and Python all validate against it.

### 10.4 Models

Train and compare on the same split: **logistic regression** (baseline, most explainable), **random forest**, and **gradient boosting** (`HistGradientBoostingClassifier` from scikit-learn, which avoids an XGBoost dependency). Select by PR-AUC and calibration (Brier score), with a preference for the simpler model when results are close. Explainability: logistic-regression coefficients or permutation importance; SHAP is optional.

### 10.5 Serving

```
ml/
  train.py             reads CSV, trains, evaluates, writes models/alert_prioritizer_vN.joblib + metrics.json
  serve/app.py         FastAPI: POST /score {features} -> {score, model_version}; GET /health
  feature_schema.json  (copied/generated from care-engine)
```

The backend's `Prioritizer` has two implementations behind one interface: `RulesOnlyPrioritizer` and `MlPrioritizer`. `MlPrioritizer` calls the service with a 300 ms timeout and falls back to rules on any failure.

### 10.6 Training data: honest framing

| Source | Use |
|--------|-----|
| **Synthetic** (`tools/simulator`) | Primary. Validates the pipeline and lets you study behaviour under controlled assumptions. |
| **Real pilot** (team families, with consent, optional) | Small, used for sanity checks and a qualitative appendix, not for claims of accuracy. |

The simulator generates patient event streams and caregiver behaviour profiles (responsive, busy, ignores low-priority, night-unavailable, inconsistent), runs them through the **real** `assess()` and feature extractor, and emits labelled rows. Because labels come from assumed caregiver behaviour, results on synthetic data show that the pipeline works, **not** that the approach works for real caregivers. State this in the report. Split by **simulated caregiver** (group split) plus a temporal split to avoid leakage.

### 10.7 Evaluation plan

- Classification: PR-AUC, recall at chosen threshold, calibration curve.
- **Operational metric (the headline):** notifications reduced versus the rules-only baseline at a fixed recall of actionable alerts, per level.
- Baselines to beat: rules-only policy; "always notify MEDIUM"; a simple level-and-hour heuristic.
- Safety check: confirm by test that no EMERGENCY/HIGH alert is ever deferred.
- Shadow-mode replay on the real app data when available.

---

## 11. NFC integration architecture

### 11.1 Principle

NFC is an **input adapter** on the patient client. The domain operation is `confirm medication intake`, and only one server endpoint implements it.

```
 [TAKEN button] ─┐
 [NFC tag scan] ─┼─> confirmIntake({ doseId | medicationId | tagUid, source })
 [future input] ─┘            |
                              v
             POST /me/medication-confirmations
                              v
        MedicationService.confirmIntake() -> dose TAKEN -> MEDICATION_TAKEN event
```

Nothing in the rule engine, scheduler or dashboard knows or cares about `source`, apart from displaying it in the timeline.

### 11.2 Client structure

```
lib/medication-input/
  types.ts            interface MedicationInput { start(); stop(); onConfirm(cb) }
  manual.ts           button-driven (works today)
  nfc.ts              react-native-nfc-manager, foreground reading (added Milestone 13)
  dev-simulator.ts    dev-build-only "simulate tag tap" button for testing before tags arrive
```

### 11.3 Tag design

- **Identify by tag UID**, mapped to a medication in `nfc_tags`. Nothing needs to be written onto the tag, so blank NTAG213 stickers work immediately.
- Registration flow: the caregiver selects the patient's medication, taps **"Link NFC tag"**, and taps the tag with the caregiver's phone; the UID is stored against the patient and medication. Assisted setup on the patient phone is also allowed through `POST /me/nfc-tags`.
- Scan flow: the patient opens the medicines screen; the phone reads a tag; the server resolves the nearest due dose for that medication and confirms it, or returns "No dose due now" so the UI can say so plainly.
- Scope it down: **foreground scanning only** for the project. Launching the app from a tap with the screen off needs NDEF records and intent filters, which is a stretch goal, not a requirement.
- UIDs can be cloned. Acceptable for this project; note it as a limitation.

### 11.4 Requirements

- Requires a **development build** (native module, plus manifest NFC permission through its config plugin), which is already mandated by D1.
- The patient's phone must have NFC and it must be enabled. Check support at startup and hide the NFC affordance otherwise.

NFC dose confirmation is patient-only. Caregivers may read a tag's UID to register it on behalf of a linked patient during setup; doctors and hospital admins do not use NFC.

---

## 12. Authentication and authorization

### 12.1 Authentication

| Item | Decision |
|------|----------|
| Staff login | Email + password, hashed with argon2id (or bcrypt if native builds are troublesome) |
| Patient login | Pairing code -> long-lived device session (refresh token bound to the device). No password. |
| Doctor registration | Email + password + a hospital-issued 6-character doctor code |
| Hospital-admin registration | Email + password + a single-use hospital-admin invite code; the first owner is seeded |
| Additional hospital affiliation | An authenticated doctor or hospital admin redeems a new code via `POST /me/affiliations`; no second account is created |
| Tokens | Short-lived access JWT (15 min) + rotating refresh token; refresh tokens stored **hashed** in `refresh_tokens` |
| Client storage | `expo-secure-store` for tokens. (Note: SecureStore has no web implementation; wrap it in a small storage module with a web fallback if using the web demo.) |
| Logout / lost phone | Revoke the device's refresh tokens; a caregiver can revoke the patient device; the operator can revoke a staff session |
| Abuse controls | `express-rate-limit` on `/auth/*`, especially `/auth/pair`, `/auth/register` and `/auth/login`; pairing codes single-use, 10-minute expiry, locked after 5 failed attempts |
| Doctor codes | Hashed, single-use, 24-hour expiry, locked after 5 failed attempts |
| Admin invites | Hashed, single-use, 72-hour expiry, bound to the invited email, locked after 5 failed attempts |

### 12.2 Authorization

Relationship-based, enforced in the **service layer** through one policy helper, never ad hoc in routes.

```ts
assertCanAccessPatient(auth, patientId, scope, hospitalId?)
  // PATIENT:          auth.userId === patientId
  // CAREGIVER:        active care_relationships(caregiver_id = auth.userId, patient_id)
  // DOCTOR:           active care_team_assignments(doctor_id = auth.userId, patient_id) AND
  //                   active hospital_doctors affiliation for the assignment's hospital
  // HOSPITAL_ADMIN:   hospitalId is one of auth.hospitalIds AND the patient is in that
  //                   hospital's network (primary_hospital_id OR active care-team doctor
  //                   affiliated with the hospital)
  //
  // scope: 'read' | 'clinical' | 'coordinate' | 'admin' | 'confirm'
  // CAREGIVER:        read, coordinate
  // DOCTOR:           read, clinical
  // HOSPITAL_ADMIN:   read (limited), admin (hospital data only)
  // PATIENT:          read (own), confirm (own)

assertCanAdministerHospital(auth, hospitalId)
  // HOSPITAL_ADMIN: active hospital_admins(admin_id = auth.userId, hospital_id)

assertCanPrescribe(auth, patientId)
  // clinical write authority (prescriptions and diagnoses): DOCTOR with an active
  // care_team_assignment for patientId AND an active hospital_doctors affiliation
  // for the assignment's hospital
```

Endpoints keyed by a resource id (`/alerts/:id`, `/medications/:id`, `/schedules/:id`) first load the resource's owning patient (`patient_id`, or `medication_id -> patient_id` for schedules), then call the helper. Patient tokens are additionally restricted to `/me/*`, `/devices/me` and the auth endpoints. Caregiver-only actions (acknowledge, resolve) check role first. Care-team management checks the caller's relationship and the assignment's status. Doctor-only actions (diagnoses, prescriptions) check the assignment first. Hospital-admin actions check the hospital scope first.

**Mandatory tests:**

- A caregiver linked to patient A gets 403/404 on patient B's data across every endpoint.
- A doctor assigned to patient A gets 403/404 on patient B's data.
- A doctor cannot prescribe for a patient without an active assignment.
- A doctor cannot acknowledge or resolve an alert.
- A hospital admin cannot read patient-level medications, check-ins, diagnoses, individual alerts or alert reasons.
- A hospital admin from hospital A cannot access hospital B's roster, codes or analytics.
- A patient token cannot reach caregiver, doctor or hospital-admin endpoints.
- A revoked caregiver relationship or ended doctor assignment immediately loses access.
- A used, expired or revoked doctor code cannot be redeemed.
- A used, expired or revoked hospital-admin invite cannot be redeemed.

### 12.3 Privacy (one section for the report)

Medication and health-related data is sensitive, and India's DPDP Act 2023 is relevant to this kind of data. At project level: collect the minimum, show a consent screen during pairing, do not log PII, HTTPS in any hosted deployment, provide account/data deletion, and state that the system is not a medical device.

The four-role model adds two privacy rules:

- **Hospital admins see aggregates and a non-clinical patient directory, not clinical records.** This is enforced at the query projection layer.
- **Doctor access is time-bounded by the care-team assignment.** When an assignment ends, clinical access ends; historical records remain attributed for audit.

### 12.4 Clock injection (testing and demos)

All services take a `Clock`. `POST /dev/clock/advance` (dev only) moves a fake clock so a demo can show "30 minutes later, the dose is marked missed" in seconds. Without this, demonstrating missed-dose logic means waiting in the room.

---

## 13. Notification approach

| Notification | Mechanism | Recipients | Notes |
|-------------|-----------|------------|-------|
| Medication reminders | **Local scheduled notifications** from the synced dose list (`expo-notifications`) | Patient | Works offline; no server push dependency. Reschedule on every sync for the next 48 h. Reminder at due time and again at +15 min. |
| Caregiver alerts | **Expo Push Service** from the backend (`expo-server-sdk`), through FCM on Android | Caregivers | Needs a dev build and FCM credentials. Tickets stored, receipts checked, `DeviceNotRegistered` tokens deactivated. |
| Doctor HIGH/EMERGENCY alerts | Expo Push, `clinical` channel (native build); in-app polling on the web target | Assigned doctors | Informational; does not change alert ownership. |
| Doctor routine updates | In-app polling via TanStack Query | Assigned doctors | No push for LOW/MEDIUM. |
| Hospital-admin digest | In-app polling / dashboard | Hospital admins | Aggregate and non-clinical directory data; no patient-level push. |
| Caregiver digest | Same push channel, separate Android notification channel | Caregivers | Low importance. |
| In-app | Dashboard polling via TanStack Query (`refetchInterval` 15-30 s while foregrounded) | All roles | Fallback when push is delayed or unavailable. |
| Real-time sockets | **Not used** | — | Polling plus push is enough and far simpler. |

Android channels: `sos` (max importance, sound, bypass where permitted), `alerts` (high), `clinical` (high, doctor), `digest` (default), `reminders` (high).

Known platform issue: **battery optimisation on some Android vendors (Xiaomi, Oppo, Vivo and others) delays or kills local notifications and background pushes.** The setup flow should include a one-time "keep this app running" instruction page for the patient phone. Test on the actual phone that will be used in the demo.

---

## 14. Project directory structure

npm workspaces monorepo. (npm is recommended over pnpm here because Expo monorepo support has historically been smoothest with it; confirm against current Expo docs in Milestone 0.) The two architecture files currently sit at the repository root; the tree below shows where they belong once the monorepo is created.

```
care-coordination/
├── package.json                  # workspaces: apps/*, packages/*, tools/*
├── docker-compose.yml            # postgres, ml-service (optional), backend (optional)
├── docs/
│   ├── ARCHITECTURE.md           # original document, retained unchanged
│   ├── ARCHITECTURE_UPDATED.md   # this document
│   ├── rules.md                  # rule table, kept in sync with ruleset version
│   ├── api.md
│   └── ml-report-notes.md        # data provenance, label definition, limitations
├── apps/
│   ├── mobile/                   # Expo app
│   │   ├── app/                  # expo-router routes (Section 2.2)
│   │   │   ├── (auth)/
│   │   │   ├── (patient)/
│   │   │   ├── (caregiver)/
│   │   │   ├── (doctor)/
│   │   │   └── (hospital-admin)/
│   │   └── src/{api,features,components,i18n,lib}/
│   └── backend/
│       ├── drizzle/              # SQL migrations
│       └── src/
│           ├── index.ts          # bootstrap: http server + scheduler
│           ├── config.ts         # env parsing (zod)
│           ├── clock.ts
│           ├── http/             # app.ts, middleware (auth, error, validate, rateLimit)
│           ├── db/               # client.ts, schema.ts
│           ├── modules/
│           │   ├── auth/         {routes,service,repo}.ts
│           │   ├── care-circle/  # patient profiles, caregiver relationships, care team
│           │   ├── directory/    # hospitals, doctor affiliations, admins, codes, admin invites
│           │   ├── medication/
│           │   ├── wellness/
│           │   ├── sos/
│           │   ├── events/       # eventLog.append(), auditLog.append(), timeline queries
│           │   ├── coordination/ # contextBuilder, coordinator, alertReconciler, prioritizer/
│           │   ├── notifications/# expoPush.ts, deliveryWorker.ts, digest.ts
│           │   └── scheduler/    # tick.ts, jobs/
│           └── __tests__/        # integration tests (supertest)
├── packages/
│   ├── shared/                   # zod schemas, API types, event type constants, enums
│   └── care-engine/              # PURE: rules/, assess.ts, features.ts, types.ts, config.ts (+ unit tests)
├── tools/
│   ├── simulator/                # synthetic event + caregiver behaviour generator (uses care-engine)
│   ├── export-training-data.ts
│   └── demo-scenarios.ts         # scripted scenarios for the live demo
└── ml/
    ├── data/                     # generated CSVs (gitignored)
    ├── models/
    ├── feature_schema.json
    ├── train.py
    ├── serve/app.py
    └── requirements.txt
```

If workspace friction appears (Metro resolution, TypeScript build steps), fall back to `apps/backend/src/engine/` with no DB imports. **The boundary matters more than the package.**

---

## 15. Development milestones (reordered)

Dependency logic: the event log and scheduler must exist before features that write events; the rule engine is pure and can be built in parallel with UI; the alert UI needs the coordinator; ML needs the simulator and the feedback loop; the doctor and hospital-admin workspaces need the directory and care-team model.

| M | Milestone | Contents | Exit criteria |
|---|-----------|----------|---------------|
| **0** | **Tracer bullet** | Monorepo, docker Postgres, backend `/health`, Expo **dev build** on the Android phone, test push token round trip, NFC availability check, shared package wiring | Phone builds and runs; backend reachable from phone (LAN/tunnel); a test push arrives |
| **1** | Backend shell + DB | Config, migrations, error/validation middleware, `Clock`, test setup | Migrations run; one integration test passes |
| **2** | **Users, auth, pairing** | Caregiver register/login, patient creation, pairing, doctor registration with code, hospital-admin seed/invite, additional affiliations, refresh rotation, authorization helper; hospital, doctor and admin tables; seeded hospital, owner admin and doctor code | Caregiver, doctor, hospital-admin and patient sessions work; cross-patient and cross-hospital access tests pass |
| **3** | **Event log + scheduler skeleton** | `events` table, `audit_log` table, `eventLog.append`, `auditLog.append`, timeline endpoint, tick loop, fake clock endpoint | Events appear in a timeline; tick runs idempotently |
| **4** | **Medication** | Prescription and OTC medication services, schedules, materialization, patient home + TAKEN, local reminders, missed detection (scheduler), adherence query | Dose goes SCHEDULED -> MISSED/TAKEN with events recorded; prescription attribution is correct |
| **5** | **Wellness** | Check-in rows, completion, misses, patient check-in card | Check-in events recorded; misses detected |
| **6** | **SOS** | Fast path, deliveries to caregivers and assigned doctor, push, re-notify, call buttons, hold-to-confirm + cancel | SOS reaches caregiver phone within seconds; survives ML service being down |
| **7** | **Caregiver dashboard (basic)** | Status, adherence, timeline, medication management screens, care-team screen | Caregiver sees the patient's day accurately; cannot edit clinical fields |
| **8** | **Rule engine** | `care-engine` rules + tests, context builder, `risk_assessments` | Scenarios A-D pass as tests; explanation text correct |
| **9** | **Alert system** | Reconciler, baseline delivery policy, digest, alert screens (explanation, acknowledge, resolve, feedback), escalation timers | End-to-end: missed events -> one consolidated alert -> push -> acknowledge |
| **10** | **Doctor workspace** | Roster, patient dossier, diagnoses, prescriptions, adherence/wellness/risk views, HIGH/EMERGENCY alerts | Doctor can prescribe and diagnose only assigned patients; cross-patient tests pass |
| **11** | **Hospital admin workspace** | Hospital profile, doctor codes, doctor roster, admin invites, multi-hospital context, patient directory, aggregate analytics | Code issuance/redeem flow works; hospital-scoped access tests pass; no clinical fields leak |
| **12** | **ML** | Simulator, dataset, training/evaluation, `ml-service`, shadow mode, then active mode | Report-ready metrics; shadow comparison; guardrail tests pass |
| **13** | **NFC** | Tag registration, scan adapter, tag-to-dose resolution | Tag tap confirms a dose through the same endpoint |
| **14** | **Hardening** | Malayalam review on device, battery-optimisation guide, accessibility pass, hosting, demo rehearsal | Rehearsed demo on the real devices |

**Parallelisation for a team:** UI work (M4-M7, M10-M11) and the pure rule engine plus simulator (M8, M12 data) can proceed at the same time once `packages/shared` types and the `CareContext` type from M8 are agreed. Define those two contracts early.

---

## 16. Recommended technologies and libraries

**Unchanged from the original proposal.** No new library is required for the four-role expansion.

### Backend
| Library | Why |
|---------|-----|
| `express`, `typescript`, `tsx` | Your stated choice; `tsx` for dev without build steps |
| `zod` | One validation library for API, config and shared contracts |
| `drizzle-orm` + `drizzle-kit` + `pg` | TypeScript-first, SQL-like, good support for partial indexes and check constraints (harder in Prisma's schema language). Prisma is an acceptable alternative if the team prefers it. |
| `luxon` | Reliable time zone conversion for schedule materialization |
| `jose` or `jsonwebtoken`, `argon2`/`bcrypt` | Auth |
| `helmet`, `express-rate-limit` | Basic hardening |
| `pino` | Structured logs (without PII) |
| `expo-server-sdk` | Expo push sending and receipts |
| `vitest`, `supertest` | Unit and integration tests |

### Mobile
| Library | Why |
|---------|-----|
| `expo`, `expo-router` | File-based routing; matches web-React habits |
| `@tanstack/react-query` | Server state, polling, retries |
| `react-hook-form` + `zod` | Forms sharing backend schemas |
| `expo-secure-store` | Token storage |
| `expo-notifications`, `expo-device` | Local reminders + push token |
| `expo-localization`, `i18next`, `react-i18next` | English/Malayalam |
| `@react-native-async-storage/async-storage` | Offline retry queue |
| `expo-location` | Best-effort SOS location |
| `react-native-nfc-manager` | NFC (Milestone 13) |
| `date-fns` | Formatting; use `Intl.DateTimeFormat` for other time zones |

### ML
`python >= 3.11`, `pandas`, `scikit-learn`, `joblib`, `fastapi`, `uvicorn`, `pydantic`. Optional: `matplotlib`, `shap`.

### Deliberately not used
Redis, Kafka/RabbitMQ, Socket.IO/WebSockets, GraphQL, Redux, TypeORM, Kubernetes, microservices, UI kits, chart libraries (adherence is drawn with simple Views), neural networks.

---

## 17. Architectural decisions and trade-offs

| ID | Decision | Alternative | Why this, and what it costs |
|----|----------|-------------|-----------------------------|
| AD-1 | One Expo app, four role-based route groups | Separate apps for patient/caregiver/doctor/admin | One codebase, one auth, one design system. Cost: the information-dense doctor and admin screens are cramped on a phone. Mitigation: Expo web target for the review demo. |
| AD-2 | Event log + state tables | Full event sourcing | Gives history and training data without the complexity of replay. Cost: two writes per change, handled by one transaction helper. |
| AD-3 | Scheduler loop over idempotent queries | `pg-boss`, cron per job, Redis queue | No job state to lose; restart-safe; nothing new to learn. Cost: one-minute granularity (fine). |
| AD-4 | Missed events materialized by scheduler | Compute "missed" on read | Makes absences first-class facts for rules, timeline and training. Cost: a scheduler must be running (see risk R4). |
| AD-5 | Pure `care-engine` library | Rules inside services | Testable, reusable by the simulator, easy to present. Cost: a workspace package boundary. |
| AD-6 | ML scoped to LOW/MEDIUM caregiver delivery timing | ML scoring all alerts or deciding emergencies | Defensible safety story; preserves the honest framing. Cost: smaller ML surface, but that surface is where alert fatigue actually lives. |
| AD-7 | Features computed in TypeScript | Features in Python | Prevents train/serve skew; single source of truth. |
| AD-8 | Python sidecar for inference | Export logistic regression coefficients and score in Node | Lets you swap RF/gradient boosting freely and demonstrates a real ML boundary. Cost: one more process. If logistic regression wins clearly, scoring in Node is a legitimate simplification. |
| AD-9 | Consolidated "care situation" alert | One alert per triggering event | Directly attacks alert fatigue deterministically, before any ML. |
| AD-10 | Polling + push, no sockets | WebSockets/SSE | Fewer moving parts, works through flaky networks. Cost: up to ~30 s dashboard latency when foregrounded (push covers urgent cases). |
| AD-11 | Local notifications for reminders | Server-pushed reminders | Survives no-network; no backend dependency for the most frequent notification. Cost: rescheduling logic on the client. |
| AD-12 | Pairing code for patient onboarding | Patient signs up with email/password | Realistic for the user group. Cost: pairing flow to build and secure. |
| AD-13 | Text + CHECK instead of PG enums | Native enums | Simpler migrations when event types evolve. |
| AD-14 | REST with an aggregated `/me/home` | Fine-grained calls or GraphQL | Patient screen is simple and should make one call. |
| AD-15 | **Four roles in one identity table** | Separate tables per role | One auth path, one session model, one audit actor. Cost: role-specific constraints (patient has no password) live in a check constraint and profile tables. |
| AD-16 | **Caregiver–patient and doctor–patient are many-to-many** | One caregiver / one doctor per patient | Matches real care networks and avoids rework. Cost: partial unique indexes and more complex authorization queries. |
| AD-17 | **Doctor onboarding is hospital-issued** | Doctor self-declares a hospital | Prevents fake affiliations and gives the hospital a clean roster. Cost: a code issuance/redeem flow and a dependency on the admin workspace. |
| AD-18 | **Hospital admin is hospital-scoped (one active hospital context at a time), not a super-admin** | A global admin who sees everything | Privacy and least privilege. Cost: more scoping logic and role-appropriate projections. |
| AD-19 | **Doctors prescribe; caregivers coordinate; patients confirm** | Caregiver configures everything | Matches clinical responsibility and keeps the audit trail meaningful. Cost: more roles to test, and a caregiver cannot fix a prescription without a doctor. |
| AD-20 | **Alerts stay patient-scoped with role-specific deliveries** | Separate alert tables per role | One care situation, one explanation, multiple audiences. Cost: delivery fan-out and role-specific projections. |
| AD-21 | **Hospital admins see aggregates and a non-clinical patient directory, not clinical records** | Full clinical read access | Protects patient privacy and keeps the admin role operational. Cost: some hospital reporting questions cannot be answered from the app. |
| AD-22 | **Doctor pushes only for HIGH/EMERGENCY** | Push every alert to doctors | Avoids duplicating caregiver alert fatigue. Cost: doctors may see routine changes late unless they open the patient timeline. |

---

## 18. Risks and pre-implementation checks

| # | Risk | Why it matters | Action |
|---|------|----------------|--------|
| R1 | **Expo Go cannot do Android remote push or NFC** | The original plan assumed Expo Go | Milestone 0 builds a dev build via EAS Build or locally with Android Studio (`expo run:android`). EAS free-tier builds can queue; a local build avoids that. Verify current Expo docs. |
| R2 | Synthetic-data circularity | Labels come from the same assumptions as the model; metrics can look unrealistically good | State it in the report, show the simulator's assumptions, use group splits, present shadow-mode/pilot data as a sanity check, avoid accuracy claims about real caregivers |
| R3 | Android battery optimisation | Reminders and pushes delayed on some phones | Test on the demo phone; ship the keep-alive instructions; in-app "due now" card as backup |
| R4 | Hosting that sleeps | Free tiers that idle the server stop the scheduler, so nothing gets marked missed | Demo from a laptop with Docker (plus tunnel), or host on something always-on; verify the host's current free-tier behaviour |
| R5 | Network setup for phone to backend | Android release builds block cleartext HTTP; LAN IPs change | Use an HTTPS tunnel (for example Cloudflare Tunnel or ngrok) or set the cleartext option in dev builds; put the API URL in `EXPO_PUBLIC_API_URL` |
| R6 | Time-based logic is hard to test and demo | Missed logic depends on waiting | `Clock` injection from M1, fake-clock endpoint, scripted scenarios in `tools/demo-scenarios.ts` |
| R7 | Time zones | Patient in IST, caregiver elsewhere | Everything UTC; schedules in patient local time; display both |
| R8 | Double-fire / lost events | Retried requests, flaky networks, restart mid-tick | `clientEventId` idempotency; unique constraints on doses and check-ins; idempotent scheduler queries |
| R9 | False confidence in safety | SOS depends on phone connectivity and push | Explicit disclaimer; clear "Not sent" state; call buttons; do not market it as an emergency system |
| R10 | Scope creep | Super-app drift | This document is the scope; additions require approval. Secondary caregivers, NDEF launching, location maps, SMS are all explicitly stretch or out. |
| R11 | Malayalam text quality | Machine translation of medical-adjacent UI can be wrong or confusing | Have a Malayalam-speaking family member review every patient-facing string |
| R12 | Team contract drift | Mobile and backend diverge | `packages/shared` zod schemas are the API contract; CI-style `tsc` across workspaces before merges |
| R13 | Privacy of real pilot data | Family members' health data | Consent, minimal data, separate pilot database, no real data in the repo |
| R14 | ML service down at demo | Extra process can fail | Baseline fallback is tested and demoable ("kill the ML service; alerts still flow") |
| R15 | **Role/authorization complexity** | Four roles multiply the number of access paths | One policy helper, a table-driven access matrix, and negative tests for every endpoint. No ad hoc role checks in routes. |
| R16 | **Doctor code leakage** | A shared code could let the wrong person claim a hospital affiliation | Hashed storage, single-use, 24-hour expiry, 5-attempt lock, bound hospital/specialization, audit entry on issuance and redemption. |
| R17 | **Hospital-admin overreach** | An admin might expect clinical records | Aggregate and non-clinical directory projections, explicit UI copy, and a negative test that clinical fields never appear in hospital-admin responses. |
| R18 | **Stale care-team assignments** | A doctor may keep access after leaving a hospital or a patient | End assignments explicitly; deactivating a hospital affiliation must block new assignments and all access through that hospital; authorization checks read `status`, not just row existence. |
| R19 | **Patient without a caregiver or doctor** | A patient may be enrolled but unlinked | Allow the patient record to exist and pair the device; show an empty care team. Alerts are still created and delivered to any linked caregiver; HIGH/EMERGENCY alerts are also delivered to the assigned doctor if one exists. If no responder exists, the alert remains open and is counted in the hospital admin's aggregate exception metric. The onboarding UI warns when no responder is linked. Do not block pairing on a caregiver link. |
| R20 | **Clinical authority conflict** | Caregiver and doctor may disagree about a medication | Prescriptions are doctor-owned; caregivers can add OTC entries and coordinate schedules but cannot edit clinical fields. Show the prescriber on every medication card. |
| R21 | **Hospital data scoping in queries** | A missing predicate leaks another hospital's data | Repository methods take `hospitalId` explicitly; integration tests cover cross-hospital access; no raw patient queries in the admin module. |
| R22 | **Multi-role notification fatigue** | Doctors and caregivers may receive duplicate alerts | Caregiver owns the alert; doctor gets HIGH/EMERGENCY only; admin gets aggregates. Document the delivery policy in the UI. |

### Checklist before writing code

- [ ] D1-D18 approved or amended
- [ ] Android phone model noted; NFC present and working
- [ ] NFC tags ordered
- [ ] Decision on dev-build path (EAS vs local Android Studio)
- [ ] Malayalam reviewer identified
- [ ] Rule thresholds in Section 8.2 reviewed by the team (they are starting values, not clinical guidance)
- [ ] Agreement on the two early contracts: `packages/shared` API types and `CareContext`
- [ ] Hospital seed data and first owner admin defined
- [ ] Doctor-code format, expiry and lockout confirmed
- [ ] Care-team assignment authority (caregiver vs hospital admin) confirmed
- [ ] Multi-hospital affiliation and active-hospital context agreed
- [ ] Hospital-admin aggregate and non-clinical directory fields agreed (what they can and cannot see)

---

## Appendix A: Instruction block for the coding agent

1. Implement **one milestone at a time** from Section 15. Stop at each exit criterion and report.
2. Keep business logic out of mobile components; the client renders server output.
3. Validate every request body and query with zod on the backend.
4. Authorization goes through `assertCanAccessPatient`, `assertCanAdministerHospital` and `assertCanPrescribe`; add a negative test with every new endpoint.
5. Every state change that matters writes an event in the same transaction as the state update.
6. Do not add a dependency that is not listed in Section 16 without proposing it first.
7. Rules live only in `packages/care-engine`. Thresholds only in `RuleConfig`. Bump `RULESET_VERSION` when either changes.
8. The SOS path must not import from `coordination/prioritizer` or call the ML service.
9. ML may only affect delivery timing for LOW/MEDIUM caregiver alerts, and only through the guardrails in Section 9.4.
10. Do not implement future milestones early. Do not invent requirements; raise ambiguities instead.
11. Patients never have passwords. Staff roles always do.
12. Doctor codes and hospital-admin invites are stored hashed, are single-use, and are written to `audit_log`.
13. Caregivers cannot write clinical prescription fields. Doctors cannot manage caregiver relationships. Hospital admins cannot read patient-level clinical data.
14. Hospital-admin queries must include an explicit `hospitalId` predicate; never rely on the client to filter.
