import { randomUUID } from 'crypto';
import supertest from 'supertest';
import { eq, inArray, sql } from 'drizzle-orm';
import app from '../server';
import { getDb, closeDb } from '../db';
import {
  users,
  doctorCodes,
  medications,
  medicationTimeSlots,
  adherenceLogs,
  wellnessCheckins,
  caregiverAlerts,
  clinicalEvents,
  riskAssessments,
  auditLogs,
  refreshTokens,
  careLinks,
} from '../db/schema';
import { schedulerService } from '../modules/scheduler/scheduler.service';

const request = supertest(app);
const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const domain = '@phase12test.dev';
const hospA = `Phase12 HospA ${run}`;
const hospB = `Phase12 HospB ${run}`;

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
  };
}

let adminAToken = '';
let docAToken = '';
let docAEmail = '';
let docBToken = '';
let docBEmail = '';
let patAToken = '';
let patAUsername = '';
let patBToken = '';
let patBUsername = '';
let patAMedId = '';

beforeAll(async () => {
  const adminA = await signup(`p12admA${run}`, 'hospital_admin', { hospital: hospA });
  adminAToken = adminA.accessToken;

  // Generate doctor code for HospA and sign up docA
  const codeARes = await request
    .post('/api/v1/hospital/generate-code')
    .set('Authorization', `Bearer ${adminAToken}`)
    .send({ hospital: hospA });
  expect(codeARes.status).toBe(201);
  const codeA = codeARes.body.code ?? codeARes.body.doctorCode?.code;
  if (codeA) createdCodes.push(codeA);

  const docA = await signup(`p12docA${run}`, 'doctor', {
    hospital: hospA,
    doctorCode: codeA,
  });
  docAToken = docA.accessToken;
  docAEmail = docA.user.email;

  // Generate doctor code for HospB and sign up docB
  const codeBRes = await request
    .post('/api/v1/hospital/generate-code')
    .set('Authorization', `Bearer ${adminAToken}`)
    .send({ hospital: hospB });
  expect(codeBRes.status).toBe(201);
  const codeB = codeBRes.body.code ?? codeBRes.body.doctorCode?.code;
  if (codeB) createdCodes.push(codeB);

  const docB = await signup(`p12docB${run}`, 'doctor', {
    hospital: hospB,
    doctorCode: codeB,
  });
  docBToken = docB.accessToken;
  docBEmail = docB.user.email;

  // Patient A assigned to docA in hospA
  const patA = await signup(`p12patA${run}`, 'patient', {
    hospital: hospA,
    timezone: 'UTC',
  });
  patAToken = patA.accessToken;
  patAUsername = patA.user.patientUsername;

  await request
    .post('/api/v1/hospital/select-doctor')
    .set('Authorization', `Bearer ${patAToken}`)
    .send({ patientUsername: patAUsername, hospital: hospA, doctorEmail: docAEmail, doctorName: docA.user.name });

  // Patient B assigned to docB in hospB
  const patB = await signup(`p12patB${run}`, 'patient', {
    hospital: hospB,
    timezone: 'UTC',
  });
  patBToken = patB.accessToken;
  patBUsername = patB.user.patientUsername;

  await request
    .post('/api/v1/hospital/select-doctor')
    .set('Authorization', `Bearer ${patBToken}`)
    .send({ patientUsername: patBUsername, hospital: hospB, doctorEmail: docBEmail, doctorName: docB.user.name });

  // Prescribe a medication with an nfcCode to patA
  const medRes = await request
    .post('/api/v1/medications')
    .set('Authorization', `Bearer ${docAToken}`)
    .send({
      patientUsername: patAUsername,
      name: 'Metformin',
      dosage: '500mg',
      criticality: 'high',
      nfcCode: 'BOTTLE-123',
      timeSlots: [{ slot: 'Morning', time: '08:00 AM' }],
    });
  expect(medRes.status).toBe(201);
  patAMedId = medRes.body.id ?? medRes.body.medication?.id;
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

describe('Phase 12 — Critical & High Security / Reliability Fixes', () => {
  test('GET /hospital/my-patients scopes doctors to own patients and blocks cross-doctor/hospital queries', async () => {
    const own = await request
      .get('/api/v1/hospital/my-patients')
      .set('Authorization', `Bearer ${docAToken}`);
    expect(own.status).toBe(200);
    const list = (Array.isArray(own.body) ? own.body : own.body.patients) as Array<{ patientUsername: string }>;
    const usernames = list.map((p) => p.patientUsername);
    expect(usernames).toContain(patAUsername);
    expect(usernames).not.toContain(patBUsername);

    const otherDoc = await request
      .get(`/api/v1/hospital/my-patients?doctorEmail=${encodeURIComponent(docBEmail)}`)
      .set('Authorization', `Bearer ${docAToken}`);
    expect(otherDoc.status).toBe(403);

    const otherPat = await request
      .get(`/api/v1/hospital/my-patients?patientUsername=${encodeURIComponent(patBUsername)}`)
      .set('Authorization', `Bearer ${docAToken}`);
    expect(otherPat.status).toBe(403);
  });

  test('GET /hospital/doctors-by-hospital strips doctorCode and linkCode for non-admins', async () => {
    const patRes = await request
      .get(`/api/v1/hospital/doctors-by-hospital?hospital=${encodeURIComponent(hospA)}`)
      .set('Authorization', `Bearer ${patAToken}`);
    expect(patRes.status).toBe(200);
    const patDocs = (Array.isArray(patRes.body) ? patRes.body : patRes.body.doctors) as Array<Record<string, unknown>>;
    expect(patDocs.length).toBeGreaterThanOrEqual(1);
    for (const d of patDocs) {
      expect(d.doctorCode).toBeUndefined();
      expect(d.linkCode).toBeUndefined();
    }

    const adminRes = await request
      .get(`/api/v1/hospital/doctors-by-hospital?hospital=${encodeURIComponent(hospA)}`)
      .set('Authorization', `Bearer ${adminAToken}`);
    expect(adminRes.status).toBe(200);
    const adminDocs = (Array.isArray(adminRes.body) ? adminRes.body : adminRes.body.doctors) as Array<Record<string, unknown>>;
    expect(adminDocs[0].doctorCode).toBeDefined();
  });

  test('GET /auth/users scopes doctors to same-hospital patients and blocks non-patient listings', async () => {
    const blocked = await request
      .get('/api/v1/auth/users?role=hospital_admin')
      .set('Authorization', `Bearer ${docAToken}`);
    expect(blocked.status).toBe(403);

    const allowed = await request
      .get('/api/v1/auth/users?role=patient')
      .set('Authorization', `Bearer ${docAToken}`);
    expect(allowed.status).toBe(200);
    const userList = (Array.isArray(allowed.body) ? allowed.body : allowed.body.users) as Array<{
      patientUsername?: string;
      doctorCode?: string;
    }>;
    const usernames = userList.map((u) => u.patientUsername);
    expect(usernames).toContain(patAUsername);
    expect(usernames).not.toContain(patBUsername);
    for (const u of userList) {
      expect(u.doctorCode).toBeUndefined();
    }
  });

  test('GET /caregiver/feedback-labels enforces patient authorization and blocks unscoped doctor export', async () => {
    const unscopedDoc = await request
      .get('/api/v1/caregiver/feedback-labels')
      .set('Authorization', `Bearer ${docAToken}`);
    expect(unscopedDoc.status).toBe(403);

    const crossHospDoc = await request
      .get(`/api/v1/caregiver/feedback-labels?patientUsername=${encodeURIComponent(patBUsername)}`)
      .set('Authorization', `Bearer ${docAToken}`);
    expect(crossHospDoc.status).toBe(403);

    const ownPatDoc = await request
      .get(`/api/v1/caregiver/feedback-labels?patientUsername=${encodeURIComponent(patAUsername)}`)
      .set('Authorization', `Bearer ${docAToken}`);
    expect(ownPatDoc.status).toBe(200);

    const adminGlobal = await request
      .get('/api/v1/caregiver/feedback-labels')
      .set('Authorization', `Bearer ${adminAToken}`);
    expect(adminGlobal.status).toBe(200);
  });

  test('POST /sos returns 409 on cross-patient clientUuid collision and deduplicates same-patient replay', async () => {
    const sharedUuid = randomUUID();

    const first = await request
      .post('/api/v1/sos')
      .set('Authorization', `Bearer ${patAToken}`)
      .send({ clientUuid: sharedUuid, lat: 10.01, lng: 76.31 });
    expect(first.status).toBe(201);

    // Same patient replay → 200 deduplicated (same alert ID)
    const replay = await request
      .post('/api/v1/sos')
      .set('Authorization', `Bearer ${patAToken}`)
      .send({ clientUuid: sharedUuid });
    expect(replay.status).toBe(200);
    expect(replay.body.alert?.id ?? replay.body.id).toBe(first.body.alert?.id ?? first.body.id);

    // Different patient with same clientUuid → 409 Conflict (never leaks patA's alert/GPS)
    const collision = await request
      .post('/api/v1/sos')
      .set('Authorization', `Bearer ${patBToken}`)
      .send({ clientUuid: sharedUuid });
    expect(collision.status).toBe(409);
    expect(collision.body.alert).toBeUndefined();
  });

  test('POST /medications/:id/confirm enforces bottle nfcCode for barcode scans', async () => {
    const wrong = await request
      .post(`/api/v1/medications/${patAMedId}/confirm`)
      .set('Authorization', `Bearer ${patAToken}`)
      .send({ slot: 'Morning', confirmationMethod: 'barcode', nfcTag: 'WRONG-999' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toMatch(/Bottle tag mismatch/i);

    const right = await request
      .post(`/api/v1/medications/${patAMedId}/confirm`)
      .set('Authorization', `Bearer ${patAToken}`)
      .send({ slot: 'Morning', confirmationMethod: 'barcode', nfcTag: 'BOTTLE-123' });
    expect(right.status).toBe(200);
  });

  test('Rule R8 clears immediately when today wellness check-in is submitted (no pre-noon false HIGH)', async () => {
    const wellRes = await request
      .post('/api/v1/wellness')
      .set('Authorization', `Bearer ${patBToken}`)
      .send({ patientUsername: patBUsername, mood: 'Good', painLevel: 0, sleepQuality: 'Good', appetite: 'Normal' });
    expect(wellRes.status).toBe(201);

    const riskRes = await request
      .get(`/api/v1/risk?patientUsername=${encodeURIComponent(patBUsername)}`)
      .set('Authorization', `Bearer ${docBToken}`);
    expect(riskRes.status).toBe(200);
    expect(riskRes.body.assessment?.riskLevel).toBe('LOW');
    const rules = (riskRes.body.ruleEngineExplanation?.triggeredRules ?? []) as Array<string | { ruleId?: string }>;
    expect(rules.some((r) => (typeof r === 'string' ? r : r.ruleId ?? '').startsWith('R8'))).toBe(false);
  });

  test('schedulerService.markMissedDoses does not fabricate yesterday missed dose for newly created late-night med', async () => {
    const db = getDb();
    const createdAt = new Date('2026-12-06T00:25:00Z');
    const [med] = await db
      .insert(medications)
      .values({
        patientUsername: patBUsername,
        name: 'LateNightStat',
        dosage: '10mg',
        nfcCode: `NFC-LATE-${run}`,
        criticality: 'low',
        active: true,
        createdAt,
        updatedAt: createdAt,
      })
      .returning();

    await db.insert(medicationTimeSlots).values({
      medicationId: med.id,
      slot: 'Night',
      time: '11:15 PM',
    });

    // Tick at 00:30 UTC on 2026-12-06 (overnight wrap would normally check 2026-12-05 11:15 PM)
    await schedulerService.markMissedDoses(new Date('2026-12-06T00:30:00Z'));

    const fabricated = await db
      .select()
      .from(adherenceLogs)
      .where(eq(adherenceLogs.medicationId, med.id));

    expect(fabricated.length).toBe(0);
  });
});
