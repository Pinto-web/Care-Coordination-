import supertest from 'supertest';
import { eq, inArray } from 'drizzle-orm';
import app from '../server';
import { getDb, closeDb } from '../db';
import {
  users,
  careLinks,
  caregiverAlerts,
  alertFeedback,
  adherenceLogs,
  clinicalEvents,
  riskAssessments,
  auditLogs,
} from '../db/schema';
import { coordinator, inferMlTriggerType } from '../modules/coordinator/coordinator.service';
import { getLocalClock, shiftDateStr } from '../shared/timezone';

const request = supertest(app);
const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const domain = '@phase19test.dev';
const hospName = `Phase19 ML Clinic ${run}`;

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
let cgToken = '';
let cgId = '';
let patToken = '';
let patId = '';
let patUsername = '';

beforeAll(async () => {
  const admin = await signup(`p19adm${run}`, 'hospital_admin', { hospital: hospName });
  adminToken = admin.accessToken;

  const pat = await signup(`p19pat${run}`, 'patient', { hospital: hospName });
  patToken = pat.accessToken;
  patId = pat.user.id;
  patUsername = pat.user.patientUsername;

  const cg = await signup(`p19cg${run}`, 'caregiver', { hospital: hospName });
  cgToken = cg.accessToken;
  cgId = cg.user.id;

  // Link caregiver to patient via link code
  const codeRes = await request
    .get('/api/v1/care-circle/link-code')
    .set('Authorization', `Bearer ${patToken}`);
  expect(codeRes.status).toBe(200);

  const linkRes = await request
    .post('/api/v1/care-circle/link')
    .set('Authorization', `Bearer ${cgToken}`)
    .send({ code: codeRes.body.linkCode });
  expect(linkRes.status).toBe(200);
});

afterAll(async () => {
  const db = getDb();
  if (createdUsernames.length > 0) {
    await db.delete(alertFeedback).where(inArray(alertFeedback.patientUsername, createdUsernames));
    await db.delete(caregiverAlerts).where(inArray(caregiverAlerts.patientUsername, createdUsernames));
    await db.delete(adherenceLogs).where(inArray(adherenceLogs.patientUsername, createdUsernames));
    await db.delete(clinicalEvents).where(inArray(clinicalEvents.patientUsername, createdUsernames));
    await db.delete(riskAssessments).where(inArray(riskAssessments.patientUsername, createdUsernames));
  }
  if (createdUserIds.length > 0) {
    await db.delete(careLinks).where(inArray(careLinks.patientId, createdUserIds));
    await db.delete(auditLogs).where(inArray(auditLogs.actorId, createdUserIds));
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
  await closeDb();
});

describe('Phase 19 — ML v3 Personalization Context, Trigger Inference, and Admin Metrics', () => {
  test('inferMlTriggerType distinguishes single triggers vs multi-factor combinations', () => {
    expect(inferMlTriggerType('DOSE_MISSED', ['1 missed medication dose today'])).toBe('MISSED_MEDICATION');
    expect(inferMlTriggerType('CHECKIN_MISSED', ['Missed daily check-in'])).toBe('CHECKIN_MISSED');
    expect(inferMlTriggerType('CHECKIN_SUBMITTED', ['Elevated pain score (7/10)'])).toBe('WELLNESS_SYMPTOM_ALERT');
    expect(
      inferMlTriggerType('CHECKIN_SUBMITTED', ['1 missed medication dose today', 'Elevated pain score (7/10)']),
    ).toBe('HIGH_RISK_COMBINATION');
  });

  test('captureMlContext computes 30d adherence trend, quiet hours, weekend, and Bayesian caregiverActedRate30d', async () => {
    const db = getDb();
    const today = getLocalClock(new Date(), 'Asia/Kolkata').dateStr;

    // Seed 30-day adherence logs: 4 taken in earlier days + 1 missed = 80% 30-day adherence
    await db.insert(adherenceLogs).values([
      { patientUsername: patUsername, medicationName: 'Metformin', slot: 'Morning' as const, scheduledTime: '08:00', date: shiftDateStr(today, -15), status: 'taken' as const },
      { patientUsername: patUsername, medicationName: 'Metformin', slot: 'Morning' as const, scheduledTime: '08:00', date: shiftDateStr(today, -14), status: 'taken' as const },
      { patientUsername: patUsername, medicationName: 'Metformin', slot: 'Morning' as const, scheduledTime: '08:00', date: shiftDateStr(today, -13), status: 'taken' as const },
      { patientUsername: patUsername, medicationName: 'Metformin', slot: 'Morning' as const, scheduledTime: '08:00', date: shiftDateStr(today, -12), status: 'taken' as const },
      { patientUsername: patUsername, medicationName: 'Metformin', slot: 'Morning' as const, scheduledTime: '08:00', date: shiftDateStr(today, -11), status: 'missed' as const },
    ]);

    // Seed 3 historical caregiver feedback rows: 3 'acted' -> Bayesian (3 + 2.75) / (3 + 5) = 0.7188
    const insertedAlerts = await db
      .insert(caregiverAlerts)
      .values([
        { patientUsername: patUsername, title: 'Alert 1', message: 'm1', severity: 'MEDIUM', triggerType: 'MISSED_MEDICATION', resolvedAt: new Date() },
        { patientUsername: patUsername, title: 'Alert 2', message: 'm2', severity: 'LOW', triggerType: 'CHECKIN_MISSED', resolvedAt: new Date() },
        { patientUsername: patUsername, title: 'Alert 3', message: 'm3', severity: 'MEDIUM', triggerType: 'WELLNESS_SYMPTOM_ALERT', resolvedAt: new Date() },
      ])
      .returning();

    await db.insert(alertFeedback).values(
      insertedAlerts.map((a) => ({
        alertId: a.id,
        patientUsername: patUsername,
        caregiverId: cgId,
        label: 'acted',
        alertSeverity: a.severity,
        alertStrategy: 'SEND',
        triggerType: a.triggerType,
      })),
    );

    // Enable caregiver quiet hours covering all 24h (0..23 -> start=0, end=23 or start=hour, end=(hour+2)%24)
    const cgHour = getLocalClock(new Date(), 'Asia/Kolkata').hour;
    await db
      .update(users)
      .set({
        quietHoursEnabled: true,
        quietHoursStart: cgHour,
        quietHoursEnd: (cgHour + 2) % 24,
      })
      .where(eq(users.id, cgId));

    const ctx = await coordinator.captureMlContext(patUsername, 1, 65, 'MISSED_MEDICATION');

    expect(ctx.triggerType).toBe('MISSED_MEDICATION');
    expect(ctx.adherenceRate7Day).toBe(65);
    expect(ctx.adherenceRate30Day).toBe(80);
    expect(ctx.adherenceDelta).toBe(-15);
    expect(ctx.isQuietHours).toBe(true);
    expect(typeof ctx.isWeekend).toBe('boolean');
    expect(ctx.caregiverActedRate30d).toBeCloseTo(0.7188, 3);
  });

  test('GET /api/v1/caregiver/ml/metrics requires hospital_admin and returns feedback count', async () => {
    const cgRes = await request
      .get('/api/v1/caregiver/ml/metrics')
      .set('Authorization', `Bearer ${cgToken}`);
    expect(cgRes.status).toBe(403);

    const patRes = await request
      .get('/api/v1/caregiver/ml/metrics')
      .set('Authorization', `Bearer ${patToken}`);
    expect(patRes.status).toBe(403);

    const admRes = await request
      .get('/api/v1/caregiver/ml/metrics')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(admRes.status).toBe(200);
    expect(['online', 'offline', 'ml_service_not_configured']).toContain(admRes.body.status);
    expect(admRes.body.eligibleFeedbackCount).toBeGreaterThanOrEqual(3);
  });
});
