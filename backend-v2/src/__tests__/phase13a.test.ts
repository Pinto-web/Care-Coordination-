import { randomUUID } from 'crypto';
import supertest from 'supertest';
import { and, eq, inArray } from 'drizzle-orm';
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
  clientActions,
} from '../db/schema';
import { shiftDateStr, getLocalClock } from '../shared/timezone';

const request = supertest(app);
const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const domain = '@phase13atest.dev';
const hospName = `Phase13A Clinic ${run}`;

const createdUserIds: string[] = [];
const createdUsernames: string[] = [];
const createdCodes: string[] = [];
const createdClientUuids: string[] = [];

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
let docEmail = '';
let patToken = '';
let patRefresh = '';
let patUsername = '';
let medId = '';

beforeAll(async () => {
  const admin = await signup(`p13aadm${run}`, 'hospital_admin', { hospital: hospName });
  adminToken = admin.accessToken;

  const codeRes = await request
    .post('/api/v1/hospital/generate-code')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ hospital: hospName });
  expect(codeRes.status).toBe(201);
  const code = codeRes.body.code ?? codeRes.body.doctorCode?.code;
  if (code) createdCodes.push(code);

  const doc = await signup(`p13adoc${run}`, 'doctor', { hospital: hospName, doctorCode: code });
  docToken = doc.accessToken;
  docEmail = doc.user.email;

  const pat = await signup(`p13apat${run}`, 'patient', { hospital: hospName, timezone: 'UTC' });
  patToken = pat.accessToken;
  patRefresh = pat.refreshToken;
  patUsername = pat.user.patientUsername;

  await request
    .post('/api/v1/hospital/select-doctor')
    .set('Authorization', `Bearer ${patToken}`)
    .send({ patientUsername: patUsername, hospital: hospName, doctorEmail: docEmail, doctorName: doc.user.name });

  // Prescribe medication with pillsRemaining=5, refillThreshold=7 and 2 slots so refill dedup & adherence denominator can be tested
  const medRes = await request
    .post('/api/v1/medications')
    .set('Authorization', `Bearer ${docToken}`)
    .send({
      patientUsername: patUsername,
      name: 'Atorvastatin',
      dosage: '20mg',
      criticality: 'high',
      nfcCode: 'STATIN-777',
      totalPills: 30,
      pillsRemaining: 5,
      refillThreshold: 7,
      timeSlots: [
        { slot: 'Morning', time: '08:00 AM' },
        { slot: 'Evening', time: '08:00 PM' },
      ],
    });
  expect(medRes.status).toBe(201);
  medId = medRes.body.id ?? medRes.body.medication?.id;
});

afterAll(async () => {
  const db = getDb();
  if (createdClientUuids.length > 0) {
    await db.delete(clientActions).where(inArray(clientActions.clientUuid, createdClientUuids));
  }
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

describe('Phase 13A — Backend, Care-Engine & Data Integrity Hardening', () => {
  test('GET /health is exempt from /api rate limiter', async () => {
    const res = await request.get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('healthy');
    expect(res.headers['ratelimit-limit']).toBeUndefined();
  });

  test('Invalid date query params return 400 instead of producing NaN-NaN-NaN', async () => {
    const r1 = await request
      .get(`/api/v1/risk?patientUsername=${encodeURIComponent(patUsername)}&date=not-a-date`)
      .set('Authorization', `Bearer ${docToken}`);
    expect(r1.status).toBe(400);

    const r2 = await request
      .get(`/api/v1/wellness?patientUsername=${encodeURIComponent(patUsername)}&date=2026-02-30`)
      .set('Authorization', `Bearer ${patToken}`);
    expect(r2.status).toBe(400);

    expect(() => shiftDateStr('invalid', -1)).toThrow(/Invalid date string/i);
  });

  test('Failed dose confirmation releases X-Client-Uuid so a corrected retry succeeds and subsequent replay deduplicates', async () => {
    const clientUuid = randomUUID();
    createdClientUuids.push(clientUuid);

    // First attempt with wrong NFC tag → 400 (must NOT burn clientUuid)
    const bad = await request
      .post(`/api/v1/medications/${medId}/confirm`)
      .set('Authorization', `Bearer ${patToken}`)
      .set('X-Client-Uuid', clientUuid)
      .send({ slot: 'Morning', confirmationMethod: 'nfc', nfcTag: 'WRONG-TAG' });
    expect(bad.status).toBe(400);

    // Corrected retry with same clientUuid → 200 (succeeds, not wrongly marked duplicate!)
    const ok = await request
      .post(`/api/v1/medications/${medId}/confirm`)
      .set('Authorization', `Bearer ${patToken}`)
      .set('X-Client-Uuid', clientUuid)
      .send({ slot: 'Morning', confirmationMethod: 'nfc', nfcTag: 'STATIN-777' });
    expect(ok.status).toBe(200);
    expect(ok.body.duplicate).toBeUndefined();
    expect(ok.body.medication.pillsRemaining).toBe(4);

    // Replay of already-succeeded clientUuid → 200 { duplicate: true }
    const replay = await request
      .post(`/api/v1/medications/${medId}/confirm`)
      .set('Authorization', `Bearer ${patToken}`)
      .set('X-Client-Uuid', clientUuid)
      .send({ slot: 'Morning', confirmationMethod: 'nfc', nfcTag: 'STATIN-777' });
    expect(replay.status).toBe(200);
    expect(replay.body.duplicate).toBe(true);
  });

  test('Adherence rate denominator in GET /hospital/my-patients excludes pending logs', async () => {
    // At this point Morning is 'taken' and Evening is still 'pending' → rate must be 100%, not 50%
    const res = await request
      .get('/api/v1/hospital/my-patients')
      .set('Authorization', `Bearer ${docToken}`);
    expect(res.status).toBe(200);
    const list = res.body as Array<{ patientUsername: string; adherenceRate: number }>;
    const row = list.find((p) => p.patientUsername === patUsername);
    expect(row).toBeDefined();
    expect(row!.adherenceRate).toBe(100);
  });

  test('REFILL_NEEDED alert is deduplicated across multiple low-pill confirmations and auto-resolved on refill', async () => {
    // Confirm Evening dose too (pillsRemaining: 4 → 3, still <= 7)
    const confirm2 = await request
      .post(`/api/v1/medications/${medId}/confirm`)
      .set('Authorization', `Bearer ${patToken}`)
      .send({ slot: 'Evening', confirmationMethod: 'nfc', nfcTag: 'STATIN-777' });
    expect(confirm2.status).toBe(200);

    const db = getDb();
    const openRefills = await db
      .select()
      .from(caregiverAlerts)
      .where(and(
        eq(caregiverAlerts.patientUsername, patUsername),
        eq(caregiverAlerts.triggerType, 'REFILL_NEEDED'),
      ));
    expect(openRefills).toHaveLength(1);
    expect(openRefills[0]!.message).toContain('3 pills remaining');
    expect(openRefills[0]!.resolvedAt).toBeNull();

    // Refill medication → auto-resolves the open REFILL_NEEDED alert
    const refillRes = await request
      .post(`/api/v1/medications/${medId}/refill`)
      .set('Authorization', `Bearer ${docToken}`)
      .send({ amount: 30 });
    expect(refillRes.status).toBe(200);

    const [afterRefill] = await db
      .select()
      .from(caregiverAlerts)
      .where(eq(caregiverAlerts.id, openRefills[0]!.id));
    expect(afterRefill!.resolvedAt).not.toBeNull();
    expect(afterRefill!.resolvedBy).toBe('system:refilled');
  });

  test('POST /risk/simulate-missed-event succeeds repeatedly without 23505 duplicate crash', async () => {
    const r1 = await request
      .post('/api/v1/risk/simulate-missed-event')
      .set('Authorization', `Bearer ${docToken}`)
      .send({ patientUsername: patUsername });
    expect(r1.status).toBe(200);
    expect(r1.body.log.status).toBe('missed');

    const r2 = await request
      .post('/api/v1/risk/simulate-missed-event')
      .set('Authorization', `Bearer ${docToken}`)
      .send({ patientUsername: patUsername });
    expect(r2.status).toBe(200);
    expect(r2.body.log.status).toBe('missed');
  });

  test('Historical dateOverride on GET /risk uses hour 23 so missed check-in is evaluated accurately', async () => {
    const yesterday = shiftDateStr(getLocalClock(new Date(), 'UTC').dateStr, -1);
    const res = await request
      .get(`/api/v1/risk?patientUsername=${encodeURIComponent(patUsername)}&date=${yesterday}`)
      .set('Authorization', `Bearer ${docToken}`);
    expect(res.status).toBe(200);
    expect(res.body.assessment.missedCheckin).toBe(true);
  });

  test('DELETE /wellness triggers immediate risk re-evaluation via coordinator', async () => {
    const sub = await request
      .post('/api/v1/wellness')
      .set('Authorization', `Bearer ${patToken}`)
      .send({ patientUsername: patUsername, mood: 'Poor', painLevel: 9, symptoms: ['Chest pain'] });
    expect(sub.status).toBe(201);

    const del = await request
      .delete(`/api/v1/wellness?patientUsername=${encodeURIComponent(patUsername)}`)
      .set('Authorization', `Bearer ${patToken}`);
    expect(del.status).toBe(200);

    const db = getDb();
    const events = await db
      .select()
      .from(clinicalEvents)
      .where(and(
        eq(clinicalEvents.patientUsername, patUsername),
        eq(clinicalEvents.eventType, 'CHECKIN_RESET'),
      ));
    expect(events.some((e) => (e.payload ?? '').includes('wellness_reset'))).toBe(true);
  });

  test('POST /notifications/digest/flush restricts global flush to hospital_admin only', async () => {
    const docRes = await request
      .post('/api/v1/notifications/digest/flush')
      .set('Authorization', `Bearer ${docToken}`);
    expect(docRes.status).toBe(403);

    const adminRes = await request
      .post('/api/v1/notifications/digest/flush')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminRes.status).toBe(200);
  });

  test('Concurrent refresh token rotation allows at most one winner (atomic UPDATE ... RETURNING)', async () => {
    const [a, b] = await Promise.all([
      request.post('/api/v1/auth/refresh').send({ refreshToken: patRefresh }),
      request.post('/api/v1/auth/refresh').send({ refreshToken: patRefresh }),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 401]);
  });
});
