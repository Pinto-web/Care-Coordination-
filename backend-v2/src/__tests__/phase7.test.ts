import supertest from 'supertest';
import { eq, inArray, sql } from 'drizzle-orm';
import app from '../server';
import { env } from '../config/env';
import { getDb, getPool, closeDb } from '../db';
import {
  users,
  medications,
  adherenceLogs,
  caregiverAlerts,
  clinicalEvents,
  clinicalNotes,
  riskAssessments,
  auditLogs,
  doctorCodes,
  patientDoctorAssignments,
  refreshTokens,
} from '../db/schema';
import { schedulerService } from '../modules/scheduler/scheduler.service';
import { getLocalClock, isValidTimeZone, resolveTimeZone } from '../shared/timezone';

const request = supertest(app);
const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const domain = '@phase7test.dev';

const createdUserIds: string[] = [];
const createdUsernames: string[] = [];
const createdDoctorCodes: string[] = [];

async function signup(name: string, role: string, extra: Record<string, unknown> = {}) {
  const email = `${name}${domain}`;
  const res = await request.post('/api/v1/auth/signup').send({
    name,
    email,
    password: 'SecurePass123!',
    role,
    ...extra,
  });
  expect(res.status).toBe(201);
  createdUserIds.push(res.body.user.id);
  if (res.body.user.patientUsername) createdUsernames.push(res.body.user.patientUsername);
  return {
    email,
    user: res.body.user,
    accessToken: res.body.accessToken as string,
    refreshToken: res.body.refreshToken as string,
  };
}

let adminToken = '';
let istPatient: Awaited<ReturnType<typeof signup>>;
let nyPatient: Awaited<ReturnType<typeof signup>>;
let docHospitalA: Awaited<ReturnType<typeof signup>>;
let docHospitalB: Awaited<ReturnType<typeof signup>>;

beforeAll(async () => {
  const admin = await signup(`p7admin${run}`, 'hospital_admin');
  adminToken = admin.accessToken;

  const codeA = await request
    .post('/api/v1/hospital/generate-code')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ hospitalName: 'Apex Heart Institute', specialization: 'Cardiology' });
  expect(codeA.status).toBe(201);
  createdDoctorCodes.push(codeA.body.doctorCode.code);

  const codeB = await request
    .post('/api/v1/hospital/generate-code')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ hospitalName: 'Metro Medical Center', specialization: 'Geriatrics' });
  expect(codeB.status).toBe(201);
  createdDoctorCodes.push(codeB.body.doctorCode.code);

  docHospitalA = await signup(`p7doca${run}`, 'doctor', { doctorCode: codeA.body.doctorCode.code });
  docHospitalB = await signup(`p7docb${run}`, 'doctor', { doctorCode: codeB.body.doctorCode.code });

  istPatient = await signup(`p7ist${run}`, 'patient', {
    hospital: 'Apex Heart Institute',
    timezone: 'Asia/Kolkata',
  });
  nyPatient = await signup(`p7ny${run}`, 'patient', {
    hospital: 'Apex Heart Institute',
    timezone: 'America/New_York',
  });
});

afterAll(async () => {
  const db = getDb();
  if (createdUsernames.length > 0) {
    await db.delete(clinicalNotes).where(inArray(clinicalNotes.patientUsername, createdUsernames));
    await db.delete(caregiverAlerts).where(inArray(caregiverAlerts.patientUsername, createdUsernames));
    await db.delete(clinicalEvents).where(inArray(clinicalEvents.patientUsername, createdUsernames));
    await db.delete(adherenceLogs).where(inArray(adherenceLogs.patientUsername, createdUsernames));
    await db.delete(riskAssessments).where(inArray(riskAssessments.patientUsername, createdUsernames));
    await db.delete(medications).where(inArray(medications.patientUsername, createdUsernames));
  }
  if (createdUserIds.length > 0) {
    await db.delete(auditLogs).where(inArray(auditLogs.actorId, createdUserIds));
    await db.delete(patientDoctorAssignments).where(inArray(patientDoctorAssignments.patientId, createdUserIds));
    await db.delete(refreshTokens).where(inArray(refreshTokens.userId, createdUserIds));
  }
  if (createdDoctorCodes.length > 0) {
    await db.delete(doctorCodes).where(inArray(doctorCodes.code, createdDoctorCodes));
  }
  await db.delete(users).where(sql`${users.email} like ${'%' + domain}`);
  await closeDb();
});

describe('Phase 7 — Timezone & TIMESTAMPTZ', () => {
  test('timezone helpers validate IANA zones and compute accurate local clocks', () => {
    expect(isValidTimeZone('Asia/Kolkata')).toBe(true);
    expect(isValidTimeZone('America/New_York')).toBe(true);
    expect(isValidTimeZone('Not/A_Zone')).toBe(false);
    expect(resolveTimeZone('Not/A_Zone')).toBe('Asia/Kolkata');

    // 2026-06-15 04:30 UTC -> 10:00 IST (same day) and 00:30 EDT (same day)
    const instant = new Date('2026-06-15T04:30:00Z');
    const ist = getLocalClock(instant, 'Asia/Kolkata');
    const ny = getLocalClock(instant, 'America/New_York');
    expect(ist.dateStr).toBe('2026-06-15');
    expect(ist.hour).toBe(10);
    expect(ist.minute).toBe(0);
    expect(ny.dateStr).toBe('2026-06-15');
    expect(ny.hour).toBe(0);
    expect(ny.minute).toBe(30);
  });

  test('signup rejects invalid timezone and PATCH /auth/me/timezone updates valid zone', async () => {
    const bad = await request.post('/api/v1/auth/signup').send({
      name: `p7badtz${run}`,
      email: `p7badtz${run}${domain}`,
      password: 'SecurePass123!',
      role: 'patient',
      timezone: 'Mars/Olympus',
    });
    expect(bad.status).toBe(400);

    const ok = await request
      .patch('/api/v1/auth/me/timezone')
      .set('Authorization', `Bearer ${nyPatient.accessToken}`)
      .send({ timezone: 'America/New_York' });
    expect(ok.status).toBe(200);
    expect(ok.body.timezone).toBe('America/New_York');
  });

  test('scheduler markMissedDoses evaluates deadlines in each patient timezone', async () => {
    // Prescribe an 08:00 AM Morning med to both IST and NY patients
    const m1 = await request
      .post('/api/v1/medications')
      .set('Authorization', `Bearer ${docHospitalA.accessToken}`)
      .send({
        patientUsername: istPatient.user.patientUsername,
        name: 'IST-Med',
        dosage: '10mg',
        nfcCode: `NFC-IST-${run}`,
        timeSlots: [{ slot: 'Morning', time: '08:00 AM' }],
      });
    expect(m1.status).toBe(201);

    const m2 = await request
      .post('/api/v1/medications')
      .set('Authorization', `Bearer ${docHospitalA.accessToken}`)
      .send({
        patientUsername: nyPatient.user.patientUsername,
        name: 'NY-Med',
        dosage: '10mg',
        nfcCode: `NFC-NY-${run}`,
        timeSlots: [{ slot: 'Morning', time: '08:00 AM' }],
      });
    expect(m2.status).toBe(201);

    // At 2026-06-15T04:30:00Z -> 10:00 AM in Asia/Kolkata (past 08:00 + 60m grace),
    // but 00:30 AM in America/New_York (before 08:00 AM)
    const changed = await schedulerService.markMissedDoses(new Date('2026-06-15T04:30:00Z'));
    expect(changed).toContain(istPatient.user.patientUsername);
    expect(changed).not.toContain(nyPatient.user.patientUsername);
  });

  test('core timestamp columns are migrated to TIMESTAMPTZ', async () => {
    const { rows } = await getPool().query(`
      SELECT table_name, column_name, data_type
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND (
          (table_name = 'users' AND column_name = 'created_at') OR
          (table_name = 'caregiver_alerts' AND column_name = 'created_at') OR
          (table_name = 'refresh_tokens' AND column_name = 'expires_at')
        )
    `);
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      expect(r.data_type).toBe('timestamp with time zone');
    }
  });
});

describe('Phase 7 — Revocable Refresh Tokens, tokenType & /auth/logout', () => {
  test('rotates refresh tokens, detects replay of revoked token, and rejects wrong token types', async () => {
    const user = await signup(`p7rot${run}`, 'patient');

    // Refresh token must NOT work on protected routes as a Bearer token
    const asAccess = await request
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${user.refreshToken}`);
    expect(asAccess.status).toBe(401);

    // Access token must NOT work as a refresh token
    const asRefresh = await request
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: user.accessToken });
    expect(asRefresh.status).toBe(401);

    // First refresh rotates cleanly
    const rotated = await request
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: user.refreshToken });
    expect(rotated.status).toBe(200);
    expect(rotated.body.accessToken).toBeDefined();
    expect(rotated.body.refreshToken).toBeDefined();
    expect(rotated.body.refreshToken).not.toBe(user.refreshToken);

    // Replaying the old rotated token returns 401 AND revokes all sessions for the user
    const replay = await request
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: user.refreshToken });
    expect(replay.status).toBe(401);

    // Even the rotated successor is now revoked by reuse detection
    const afterReuse = await request
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: rotated.body.refreshToken });
    expect(afterReuse.status).toBe(401);
  });

  test('POST /api/v1/auth/logout revokes the refresh token', async () => {
    const user = await signup(`p7logout${run}`, 'patient');

    const out = await request
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ refreshToken: user.refreshToken });
    expect(out.status).toBe(200);
    expect(out.body.success).toBe(true);

    const retry = await request
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: user.refreshToken });
    expect(retry.status).toBe(401);
  });
});

describe('Phase 7 — UUID Param Validation, Doctor Scoping, Production Guards & Audit Logs', () => {
  test('invalid UUID params return 400 instead of 500', async () => {
    const badMed = await request
      .delete('/api/v1/medications/not-a-uuid')
      .set('Authorization', `Bearer ${docHospitalA.accessToken}`);
    expect(badMed.status).toBe(400);

    const badAdh = await request
      .post('/api/v1/adherence/mark-missed/not-a-uuid')
      .set('Authorization', `Bearer ${docHospitalA.accessToken}`);
    expect(badAdh.status).toBe(400);

    const badAlert = await request
      .post('/api/v1/caregiver/alerts/not-a-uuid/acknowledge')
      .set('Authorization', `Bearer ${docHospitalA.accessToken}`)
      .send({});
    expect(badAlert.status).toBe(400);

    const badSos = await request
      .post('/api/v1/sos/not-a-uuid/resolve')
      .set('Authorization', `Bearer ${docHospitalA.accessToken}`)
      .send({});
    expect(badSos.status).toBe(400);

    const badInv = await request
      .delete('/api/v1/hospital/admin-invitations/not-a-uuid')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(badInv.status).toBe(400);
  });

  test('cross-hospital unassigned doctor is blocked (403) until assigned to the patient', async () => {
    const pUser = istPatient.user.patientUsername as string;

    // Doc B (Metro Medical Center) cannot view Doc A's roster
    const otherRoster = await request
      .get(`/api/v1/hospital/doctors/${encodeURIComponent(docHospitalA.email)}/patients`)
      .set('Authorization', `Bearer ${docHospitalB.accessToken}`);
    expect(otherRoster.status).toBe(403);

    // Doc B cannot view Hospital A patient's dossier, risk, or medications
    expect((await request.get(`/api/v1/hospital/patients/${pUser}/dossier`).set('Authorization', `Bearer ${docHospitalB.accessToken}`)).status).toBe(403);
    expect((await request.get(`/api/v1/risk?patientUsername=${pUser}`).set('Authorization', `Bearer ${docHospitalB.accessToken}`)).status).toBe(403);
    expect((await request.get(`/api/v1/medications?patientUsername=${pUser}`).set('Authorization', `Bearer ${docHospitalB.accessToken}`)).status).toBe(403);

    // Doc A (same hospital) CAN view the dossier
    const okA = await request
      .get(`/api/v1/hospital/patients/${pUser}/dossier`)
      .set('Authorization', `Bearer ${docHospitalA.accessToken}`);
    expect(okA.status).toBe(200);

    // Once patient explicitly assigns Doc B, Doc B is granted access
    const assign = await request
      .post('/api/v1/hospital/select-doctor')
      .set('Authorization', `Bearer ${istPatient.accessToken}`)
      .send({
        patientUsername: pUser,
        doctorEmail: docHospitalB.email,
        doctorName: docHospitalB.user.name,
      });
    expect(assign.status).toBe(200);

    const okB = await request
      .get(`/api/v1/hospital/patients/${pUser}/dossier`)
      .set('Authorization', `Bearer ${docHospitalB.accessToken}`);
    expect(okB.status).toBe(200);
  });

  test('POST /api/v1/risk/simulate-missed-event is blocked in production mode', async () => {
    const originalEnv = env.NODE_ENV;
    (env as { NODE_ENV: string }).NODE_ENV = 'production';
    try {
      const res = await request
        .post('/api/v1/risk/simulate-missed-event')
        .set('Authorization', `Bearer ${docHospitalA.accessToken}`)
        .send({ patientUsername: istPatient.user.patientUsername });
      expect(res.status).toBe(403);
    } finally {
      (env as { NODE_ENV: string }).NODE_ENV = originalEnv;
    }
  });

  test('sensitive actions write entries into audit_logs', async () => {
    // Trigger and resolve an SOS so SOS audit events are recorded too
    const sosRes = await request
      .post('/api/v1/sos')
      .set('Authorization', `Bearer ${istPatient.accessToken}`)
      .send({ clientUuid: `phase7-sos-${run}` });
    expect(sosRes.status).toBe(201);

    const resolveRes = await request
      .post(`/api/v1/sos/${sosRes.body.alert.id}/resolve`)
      .set('Authorization', `Bearer ${docHospitalB.accessToken}`)
      .send({ note: 'Verified safe' });
    expect(resolveRes.status).toBe(200);

    const db = getDb();
    const rows = await db
      .select({ action: auditLogs.action })
      .from(auditLogs)
      .where(inArray(auditLogs.actorId, createdUserIds));

    const actions = new Set(rows.map((r) => r.action));
    expect(actions.has('AUTH_SIGNUP')).toBe(true);
    expect(actions.has('AUTH_LOGOUT')).toBe(true);
    expect(actions.has('DOCTOR_CODE_GENERATED')).toBe(true);
    expect(actions.has('MEDICATION_CREATED')).toBe(true);
    expect(actions.has('SOS_TRIGGERED')).toBe(true);
    expect(actions.has('SOS_RESOLVED')).toBe(true);
  });
});
