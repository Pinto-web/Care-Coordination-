import supertest from 'supertest';
import { inArray, sql } from 'drizzle-orm';
import app from '../server';
import { getDb, closeDb } from '../db';
import {
  users,
  medications,
  adherenceLogs,
  wellnessCheckins,
  caregiverAlerts,
  clinicalEvents,
  riskAssessments,
  auditLogs,
  refreshTokens,
  careLinks,
} from '../db/schema';

const request = supertest(app);
const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const domain = '@phase11test.dev';
const hospitalName = `Phase11 Clinic ${run}`;

const createdUserIds: string[] = [];
const createdUsernames: string[] = [];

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
  };
}

let adminToken = '';
let patientToken = '';
let patientUsername = '';
let linkedCaregiverToken = '';
let strangerCaregiverToken = '';

beforeAll(async () => {
  const admin = await signup(`p11admin${run}`, 'hospital_admin', { hospital: hospitalName });
  adminToken = admin.accessToken;

  const patient = await signup(`p11pat${run}`, 'patient', { hospital: hospitalName });
  patientToken = patient.accessToken;
  patientUsername = patient.user.patientUsername;

  const cg = await signup(`p11care${run}`, 'caregiver');
  linkedCaregiverToken = cg.accessToken;

  const stranger = await signup(`p11stranger${run}`, 'caregiver');
  strangerCaregiverToken = stranger.accessToken;

  // Link caregiver to patient
  const lc = await request.get('/api/v1/care-circle/link-code').set('Authorization', `Bearer ${patientToken}`);
  expect(lc.status).toBe(200);
  const linked = await request
    .post('/api/v1/care-circle/link')
    .set('Authorization', `Bearer ${linkedCaregiverToken}`)
    .send({ code: lc.body.linkCode, relationship: 'Daughter' });
  expect(linked.status).toBe(200);

  // Patient submits wellness check-in so overview stats are non-trivial
  const well = await request
    .post('/api/v1/wellness')
    .set('Authorization', `Bearer ${patientToken}`)
    .send({ patientUsername, mood: 'Good', painLevel: 1, symptoms: [] });
  expect(well.status).toBe(201);
});

afterAll(async () => {
  const db = getDb();
  if (createdUsernames.length > 0) {
    await db.delete(caregiverAlerts).where(inArray(caregiverAlerts.patientUsername, createdUsernames));
    await db.delete(clinicalEvents).where(inArray(clinicalEvents.patientUsername, createdUsernames));
    await db.delete(adherenceLogs).where(inArray(adherenceLogs.patientUsername, createdUsernames));
    await db.delete(wellnessCheckins).where(inArray(wellnessCheckins.patientUsername, createdUsernames));
    await db.delete(riskAssessments).where(inArray(riskAssessments.patientUsername, createdUsernames));
    await db.delete(medications).where(inArray(medications.patientUsername, createdUsernames));
  }
  if (createdUserIds.length > 0) {
    await db.delete(careLinks).where(inArray(careLinks.patientId, createdUserIds));
    await db.delete(auditLogs).where(inArray(auditLogs.actorId, createdUserIds));
    await db.delete(refreshTokens).where(inArray(refreshTokens.userId, createdUserIds));
  }
  await db.delete(users).where(sql`${users.email} like ${'%' + domain}`);
  await closeDb();
});

describe('Phase 11 — Caregiver OTC Entry & Dose Override', () => {
  let otcMedId = '';

  test('unlinked caregiver is blocked from adding OTC or overriding doses → 403', async () => {
    const res = await request
      .post('/api/v1/medications')
      .set('Authorization', `Bearer ${strangerCaregiverToken}`)
      .send({
        patientUsername,
        name: 'Vitamin C',
        dosage: '500mg',
        category: 'OTC / Supplement',
        prescribedByDoctor: 'Caregiver (OTC)',
        criticality: 'low',
        nfcCode: `OTC-BLOCK-${run}`,
        timeSlots: [{ slot: 'Morning', time: '08:00 AM' }],
      });
    expect(res.status).toBe(403);
  });

  test('linked caregiver adds OTC supplement and records caregiver_override confirmation', async () => {
    const createRes = await request
      .post('/api/v1/medications')
      .set('Authorization', `Bearer ${linkedCaregiverToken}`)
      .send({
        patientUsername,
        name: 'Vitamin D3',
        dosage: '1000 IU',
        category: 'OTC / Supplement',
        prescribedByDoctor: 'Caregiver (OTC)',
        criticality: 'low',
        nfcCode: `OTC-${run}`,
        timeSlots: [{ slot: 'Morning', time: '08:00 AM' }],
      });
    expect(createRes.status).toBe(201);
    otcMedId = createRes.body.id;

    // Stranger cannot override this medication
    const blockedOverride = await request
      .post(`/api/v1/medications/${otcMedId}/confirm`)
      .set('Authorization', `Bearer ${strangerCaregiverToken}`)
      .send({ slot: 'Morning', confirmationMethod: 'caregiver_override' });
    expect(blockedOverride.status).toBe(403);

    // Linked caregiver overrides cleanly
    const overrideRes = await request
      .post(`/api/v1/medications/${otcMedId}/confirm`)
      .set('Authorization', `Bearer ${linkedCaregiverToken}`)
      .send({ slot: 'Morning', confirmationMethod: 'caregiver_override' });
    expect(overrideRes.status).toBe(200);
    expect(overrideRes.body.success).toBe(true);
    expect(overrideRes.body.log.confirmationMethod).toBe('caregiver_override');
    expect(overrideRes.body.medication.pillsRemaining).toBe(29);
  });
});

describe('Phase 11 — Hospital Admin Privacy-Safe Overview & Directory', () => {
  test('non-admin roles are rejected from /overview and /patients-directory → 403', async () => {
    expect((await request.get('/api/v1/hospital/overview').set('Authorization', `Bearer ${patientToken}`)).status).toBe(403);
    expect((await request.get('/api/v1/hospital/overview').set('Authorization', `Bearer ${linkedCaregiverToken}`)).status).toBe(403);
    expect((await request.get('/api/v1/hospital/patients-directory').set('Authorization', `Bearer ${linkedCaregiverToken}`)).status).toBe(403);
  });

  test('GET /api/v1/hospital/overview returns aggregate stats with zero clinical payloads', async () => {
    const res = await request
      .get(`/api/v1/hospital/overview?hospital=${encodeURIComponent(hospitalName)}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.enrolledPatients).toBe(1);
    expect(res.body.today.takenDoses).toBeGreaterThanOrEqual(1);
    expect(res.body.today.adherencePct).toBe(100);
    expect(res.body.today.checkedInPatients).toBe(1);
    expect(res.body.today.checkinCompletionPct).toBe(100);
    expect(res.body.riskDistribution).toBeDefined();
    expect(res.body.openAlerts).toBeDefined();
    expect(res.body.privacyNotice).toContain('Aggregate');
    // Ensure no medication names or patient clinical records appear anywhere in the payload
    expect(JSON.stringify(res.body)).not.toContain('Vitamin D3');
  });

  test('GET /api/v1/hospital/patients-directory returns strictly non-clinical fields + caregiver count', async () => {
    const res = await request
      .get(`/api/v1/hospital/patients-directory?hospital=${encodeURIComponent(hospitalName)}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    const row = res.body[0];
    expect(row.patientUsername).toBe(patientUsername);
    expect(row.caregiverCount).toBe(1);
    expect(row.passwordHash).toBeUndefined();
    expect(row.linkCode).toBeUndefined();
    expect(row.medications).toBeUndefined();
    expect(row.diseases).toBeUndefined();
    expect(row.clinicalNotes).toBeUndefined();
  });
});
