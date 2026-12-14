import supertest from 'supertest';
import { eq, inArray } from 'drizzle-orm';
import app from '../server';
import { getDb, closeDb } from '../db';
import {
  users,
  doctorCodes,
  medications,
  adherenceLogs,
  wellnessCheckins,
  caregiverAlerts,
  clinicalEvents,
  riskAssessments,
  auditLogs,
  refreshTokens,
  careLinks,
  appointments,
  patientDocuments,
} from '../db/schema';
import { schedulerService } from '../modules/scheduler/scheduler.service';
import { digestService } from '../modules/notifications/digest.service';

const request = supertest(app);
const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const domain = '@phase14test.dev';
const hospName = `Phase14 Clinic ${run}`;

const createdUserIds: string[] = [];
const createdUsernames: string[] = [];
const createdCodes: string[] = [];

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
    user: res.body.user,
    accessToken: res.body.accessToken as string,
    refreshToken: res.body.refreshToken as string,
  };
}

let adminToken = '';
let docToken = '';
let patToken = '';
let patRefresh = '';
let patEmail = '';
let patUsername = '';
let cgToken = '';
let strangerToken = '';
let warfarinMedId = '';

beforeAll(async () => {
  const admin = await signup(`p14adm${run}`, 'hospital_admin', { hospital: hospName });
  adminToken = admin.accessToken;

  const codeRes = await request
    .post('/api/v1/hospital/generate-code')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ hospital: hospName });
  expect(codeRes.status).toBe(201);
  const code = codeRes.body.code ?? codeRes.body.doctorCode?.code;
  if (code) createdCodes.push(code);

  const doc = await signup(`p14doc${run}`, 'doctor', { hospital: hospName, doctorCode: code });
  docToken = doc.accessToken;

  const pat = await signup(`p14pat${run}`, 'patient', { hospital: hospName, timezone: 'UTC' });
  patToken = pat.accessToken;
  patRefresh = pat.refreshToken;
  patEmail = pat.user.email;
  patUsername = pat.user.patientUsername;

  await request
    .post('/api/v1/hospital/select-doctor')
    .set('Authorization', `Bearer ${patToken}`)
    .send({ patientUsername: patUsername, hospital: hospName, doctorEmail: doc.user.email, doctorName: doc.user.name });

  const cg = await signup(`p14cg${run}`, 'caregiver', { timezone: 'UTC' });
  cgToken = cg.accessToken;

  const stranger = await signup(`p14str${run}`, 'caregiver', { timezone: 'UTC' });
  strangerToken = stranger.accessToken;

  const lc = await request.get('/api/v1/care-circle/link-code').set('Authorization', `Bearer ${patToken}`);
  const linkRes = await request
    .post('/api/v1/care-circle/link')
    .set('Authorization', `Bearer ${cgToken}`)
    .send({ code: lc.body.linkCode, relationship: 'Son' });
  expect(linkRes.status).toBe(200);

  // Prescribe Warfarin Sodium (active anticoagulant) with Morning & Evening slots
  const medRes = await request
    .post('/api/v1/medications')
    .set('Authorization', `Bearer ${docToken}`)
    .send({
      patientUsername: patUsername,
      name: 'Warfarin Sodium',
      dosage: '5mg',
      criticality: 'critical',
      nfcCode: 'WARF-001',
      timeSlots: [
        { slot: 'Morning', time: '08:00 AM' },
        { slot: 'Evening', time: '08:00 PM' },
      ],
    });
  expect(medRes.status).toBe(201);
  warfarinMedId = medRes.body.id;
});

afterAll(async () => {
  const db = getDb();
  if (createdUsernames.length > 0) {
    await db.delete(appointments).where(inArray(appointments.patientUsername, createdUsernames));
    await db.delete(patientDocuments).where(inArray(patientDocuments.patientUsername, createdUsernames));
    await db.delete(caregiverAlerts).where(inArray(caregiverAlerts.patientUsername, createdUsernames));
    await db.delete(clinicalEvents).where(inArray(clinicalEvents.patientUsername, createdUsernames));
    await db.delete(adherenceLogs).where(inArray(adherenceLogs.patientUsername, createdUsernames));
    await db.delete(wellnessCheckins).where(inArray(wellnessCheckins.patientUsername, createdUsernames));
    await db.delete(riskAssessments).where(inArray(riskAssessments.patientUsername, createdUsernames));
    await db.delete(medications).where(inArray(medications.patientUsername, createdUsernames));
  }
  if (createdUserIds.length > 0) {
    await db.delete(careLinks).where(inArray(careLinks.patientId, createdUserIds));
    await db.delete(careLinks).where(inArray(careLinks.caregiverId, createdUserIds));
    await db.delete(refreshTokens).where(inArray(refreshTokens.userId, createdUserIds));
    await db.delete(auditLogs).where(inArray(auditLogs.actorId, createdUserIds));
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
  if (createdCodes.length > 0) {
    await db.delete(doctorCodes).where(inArray(doctorCodes.code, createdCodes));
  }
  await closeDb();
});

describe('Sections 1, 3 & 4 — Clinical Safety, Reporting, Quiet Hours, Records & Governance', () => {
  test('Drug–drug interaction check flags HIGH bleeding risk for Ibuprofen + Warfarin and duplicate therapy', async () => {
    const res = await request
      .post('/api/v1/medications/check-interactions')
      .set('Authorization', `Bearer ${docToken}`)
      .send({ patientUsername: patUsername, medicationName: 'Ibuprofen 400mg' });
    expect(res.status).toBe(200);
    expect(res.body.hasHighSeverity).toBe(true);
    expect(res.body.warnings.some((w: { type: string; severity: string }) => w.type === 'DRUG_INTERACTION' && w.severity === 'HIGH')).toBe(true);

    const dup = await request
      .post('/api/v1/medications/check-interactions')
      .set('Authorization', `Bearer ${cgToken}`)
      .send({ patientUsername: patUsername, medicationName: 'Apixaban 5mg' });
    expect(dup.status).toBe(200);
    expect(dup.body.warnings.some((w: { type: string }) => w.type === 'DUPLICATE_THERAPY')).toBe(true);
  });

  test('Daily vitals trigger Rule R9 (CRITICAL) on SpO2 < 92% and Rule R10 (HIGH) on elevated BP', async () => {
    const crit = await request
      .post('/api/v1/wellness')
      .set('Authorization', `Bearer ${patToken}`)
      .send({
        patientUsername: patUsername,
        mood: 'Good',
        painLevel: 0,
        bpSystolic: 185,
        bpDiastolic: 112,
        spo2: 89,
        heartRate: 92,
      });
    expect(crit.status).toBe(201);
    expect(crit.body.checkin.spo2).toBe(89);

    const riskCrit = await request
      .get(`/api/v1/risk?patientUsername=${encodeURIComponent(patUsername)}`)
      .set('Authorization', `Bearer ${docToken}`);
    expect(riskCrit.status).toBe(200);
    expect(riskCrit.body.assessment.riskLevel).toBe('CRITICAL');
    expect(riskCrit.body.assessment.riskScore).toBe(98);

    // Update to borderline elevated BP with normal SpO2 → R10 HIGH
    const high = await request
      .post('/api/v1/wellness')
      .set('Authorization', `Bearer ${patToken}`)
      .send({
        patientUsername: patUsername,
        mood: 'Good',
        painLevel: 0,
        bpSystolic: 158,
        bpDiastolic: 96,
        spo2: 97,
        heartRate: 78,
      });
    expect(high.status).toBe(201);

    const riskHigh = await request
      .get(`/api/v1/risk?patientUsername=${encodeURIComponent(patUsername)}`)
      .set('Authorization', `Bearer ${docToken}`);
    expect(riskHigh.status).toBe(200);
    expect(riskHigh.body.assessment.riskLevel).toBe('HIGH');
    expect(riskHigh.body.assessment.riskScore).toBe(74);
  });

  test('Dose snooze pauses scheduler missed-dose marking and structured skip records skipReason', async () => {
    const snoozeRes = await request
      .post(`/api/v1/medications/${warfarinMedId}/snooze`)
      .set('Authorization', `Bearer ${patToken}`)
      .send({ slot: 'Morning', minutes: 60 });
    expect(snoozeRes.status).toBe(200);
    expect(snoozeRes.body.snoozedUntil).toBeDefined();

    // Scheduler tick right now must respect snoozedUntil and NOT mark Morning as missed
    await schedulerService.markMissedDoses(new Date());
    const db = getDb();
    const logsAfterSnooze = await db
      .select()
      .from(adherenceLogs)
      .where(eq(adherenceLogs.medicationId, warfarinMedId));
    const morningLog = logsAfterSnooze.find((l) => l.slot === 'Morning');
    expect(morningLog?.status).toBe('pending');

    // Structured skip with reason on Evening slot
    const skipRes = await request
      .post(`/api/v1/medications/${warfarinMedId}/skip`)
      .set('Authorization', `Bearer ${patToken}`)
      .send({ slot: 'Evening', reason: 'Paused by doctor' });
    expect(skipRes.status).toBe(200);
    expect(skipRes.body.log.status).toBe('skipped');
    expect(skipRes.body.log.skipReason).toBe('Paused by doctor');
  });

  test('1-tap 30-day clinical visit report returns summaryText, printableHtml, vitals & skipped doses (blocks unlinked stranger)', async () => {
    const denied = await request
      .get(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/clinical-report`)
      .set('Authorization', `Bearer ${strangerToken}`);
    expect(denied.status).toBe(403);

    const ok = await request
      .get(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/clinical-report`)
      .set('Authorization', `Bearer ${docToken}`);
    expect(ok.status).toBe(200);
    expect(ok.body.summaryText).toContain('MEDCARE 30-DAY CLINICAL VISIT SUMMARY');
    expect(ok.body.summaryText).toContain('Warfarin Sodium');
    expect(ok.body.printableHtml).toContain('<!doctype html>');
    expect(ok.body.latestVitals?.bpSystolic).toBe(158);
    expect(ok.body.skippedDoses.length).toBeGreaterThanOrEqual(1);
  });

  test('Per-caregiver quiet hours & digest preferences hold LOW/MEDIUM digests during quiet window', async () => {
    const upd = await request
      .patch('/api/v1/notifications/preferences')
      .set('Authorization', `Bearer ${cgToken}`)
      .send({ quietHoursEnabled: true, quietHoursStart: 22, quietHoursEnd: 7, digestIntervalMinutes: 45 });
    expect(upd.status).toBe(200);
    expect(upd.body.quietHoursEnabled).toBe(true);
    expect(upd.body.digestIntervalMinutes).toBe(45);

    const getPrefs = await request
      .get('/api/v1/notifications/preferences')
      .set('Authorization', `Bearer ${cgToken}`);
    expect(getPrefs.status).toBe(200);
    expect(getPrefs.body.safetyNotice).toMatch(/bypass/i);

    // Insert 2 GROUP alerts for patUsername and flush at 23:00 UTC (inside caregiver's 22..7 quiet window)
    const db = getDb();
    await db.insert(caregiverAlerts).values([
      { patientUsername: patUsername, title: 'Quiet Test 1', message: 'msg1', severity: 'LOW', alertStrategy: 'GROUP', triggerType: 'REFILL_NEEDED' },
      { patientUsername: patUsername, title: 'Quiet Test 2', message: 'msg2', severity: 'LOW', alertStrategy: 'GROUP', triggerType: 'REFILL_NEEDED' },
    ]);

    const lateNight = new Date();
    lateNight.setUTCHours(23, 0, 0, 0);
    const held = await digestService.flushPendingDigests(lateNight);
    expect(held.alertsFlushed).toBe(0);

    // At 09:00 UTC (outside quiet window), digest flushes normally
    const morning = new Date();
    morning.setUTCHours(9, 0, 0, 0);
    const flushed = await digestService.flushPendingDigests(morning);
    expect(flushed.alertsFlushed).toBeGreaterThanOrEqual(2);
  });

  test('Closed-loop ML retrain endpoint restricts to hospital_admin and handles graceful status', async () => {
    const forbidden = await request
      .post('/api/v1/caregiver/ml/retrain')
      .set('Authorization', `Bearer ${docToken}`);
    expect(forbidden.status).toBe(403);

    const adminRes = await request
      .post('/api/v1/caregiver/ml/retrain')
      .set('Authorization', `Bearer ${adminToken}`);
    // Either 200 (retrained or ml_service_not_configured) or 503 if ML URL is set but daemon isn't running locally
    expect([200, 503]).toContain(adminRes.status);
  });

  test('Appointments & Document Vault CRUD with care-circle authorization', async () => {
    const createAppt = await request
      .post('/api/v1/records/appointments')
      .set('Authorization', `Bearer ${docToken}`)
      .send({
        patientUsername: patUsername,
        title: 'INR Blood Check & Cardiology Follow-up',
        doctorName: 'Dr. Patel',
        location: 'Room 204',
        scheduledAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      });
    expect(createAppt.status).toBe(201);
    const apptId = createAppt.body.appointment.id;

    // Stranger cannot read appointments
    const denied = await request
      .get(`/api/v1/records/appointments?patientUsername=${encodeURIComponent(patUsername)}`)
      .set('Authorization', `Bearer ${strangerToken}`);
    expect(denied.status).toBe(403);

    const patchAppt = await request
      .patch(`/api/v1/records/appointments/${apptId}`)
      .set('Authorization', `Bearer ${cgToken}`)
      .send({ status: 'completed' });
    expect(patchAppt.status).toBe(200);
    expect(patchAppt.body.appointment.status).toBe('completed');

    // Document Vault
    const createDoc = await request
      .post('/api/v1/records/documents')
      .set('Authorization', `Bearer ${cgToken}`)
      .send({
        patientUsername: patUsername,
        title: 'Dec 2026 Lipid Panel',
        category: 'Lab Report',
        notes: 'LDL 92 mg/dL, HDL 54 mg/dL',
      });
    expect(createDoc.status).toBe(201);
    const docId = createDoc.body.document.id;

    const listDocs = await request
      .get(`/api/v1/records/documents?patientUsername=${encodeURIComponent(patUsername)}`)
      .set('Authorization', `Bearer ${patToken}`);
    expect(listDocs.status).toBe(200);
    expect((listDocs.body as Array<{ id: string }>).some((d) => d.id === docId)).toBe(true);

    const delDoc = await request
      .delete(`/api/v1/records/documents/${docId}`)
      .set('Authorization', `Bearer ${cgToken}`);
    expect(delDoc.status).toBe(200);
  });

  test('Hospital Admin audit-logs endpoint enforces admin RBAC and returns enriched entries', async () => {
    const denied = await request
      .get('/api/v1/hospital/audit-logs')
      .set('Authorization', `Bearer ${docToken}`);
    expect(denied.status).toBe(403);

    const ok = await request
      .get('/api/v1/hospital/audit-logs?limit=25')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(ok.status).toBe(200);
    expect(Array.isArray(ok.body)).toBe(true);
    expect(ok.body.length).toBeGreaterThanOrEqual(1);
  });

  test('Self-service change-password rejects wrong current password, revokes old refresh token, and allows new login', async () => {
    const wrong = await request
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${patToken}`)
      .send({ currentPassword: 'WrongPassword!', newPassword: 'NewSecurePass456!' });
    expect(wrong.status).toBe(401);

    const ok = await request
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${patToken}`)
      .send({ currentPassword: 'SecurePass123!', newPassword: 'NewSecurePass456!' });
    expect(ok.status).toBe(200);
    expect(ok.body.accessToken).toBeDefined();
    expect(ok.body.refreshToken).toBeDefined();

    // Previous refresh token must be revoked
    const staleRefresh = await request
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: patRefresh });
    expect(staleRefresh.status).toBe(401);

    // Login with new password succeeds
    const loginNew = await request
      .post('/api/v1/auth/login')
      .send({ email: patEmail, password: 'NewSecurePass456!' });
    expect(loginNew.status).toBe(200);
  });
});
