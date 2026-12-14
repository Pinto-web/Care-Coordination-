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
} from '../db/schema';
import { schedulerService } from '../modules/scheduler/scheduler.service';
import { coordinator } from '../modules/coordinator/coordinator.service';
import { getLocalClock, shiftDateStr } from '../shared/timezone';

const request = supertest(app);
const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const domain = '@phase9test.dev';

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

let p72h: Awaited<ReturnType<typeof signup>>;
let pCheckinStreak: Awaited<ReturnType<typeof signup>>;
let pIstCheckin: Awaited<ReturnType<typeof signup>>;
let pNyCheckin: Awaited<ReturnType<typeof signup>>;

beforeAll(async () => {
  p72h = await signup(`p9med72h${run}`, 'patient', { timezone: 'Asia/Kolkata' });
  pCheckinStreak = await signup(`p9chk${run}`, 'patient', { timezone: 'Asia/Kolkata' });
  pIstCheckin = await signup(`p9ist${run}`, 'patient', { timezone: 'Asia/Kolkata' });
  pNyCheckin = await signup(`p9ny${run}`, 'patient', { timezone: 'America/New_York' });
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
    await db.delete(auditLogs).where(inArray(auditLogs.actorId, createdUserIds));
    await db.delete(refreshTokens).where(inArray(refreshTokens.userId, createdUserIds));
  }
  await db.delete(users).where(sql`${users.email} like ${'%' + domain}`);
  await closeDb();
});

describe('Phase 9 — Multi-Day Context Risk Rules & Missed Check-in Scheduler', () => {
  test('R7: 3 missed doses across the last 72 hours escalates risk to HIGH even with 0 missed today', async () => {
    const db = getDb();
    const pUser = p72h.user.patientUsername as string;
    const today = getLocalClock(new Date(), 'Asia/Kolkata').dateStr;
    const d1 = shiftDateStr(today, -1);
    const d2 = shiftDateStr(today, -2);

    // Patient completed today's check-in (so today looks fine in isolation)
    await db.insert(wellnessCheckins).values({
      patientUsername: pUser,
      date: today,
      mood: 'Good',
      painLevel: 0,
      symptoms: [],
    });

    // Seed 3 missed low-criticality doses across the previous 2 days
    await db.insert(adherenceLogs).values([
      { patientUsername: pUser, medicationName: 'Vitamin D', scheduledTime: '08:00 AM', slot: 'Morning', date: d1, status: 'missed' },
      { patientUsername: pUser, medicationName: 'Vitamin D', scheduledTime: '08:00 PM', slot: 'Night', date: d1, status: 'missed' },
      { patientUsername: pUser, medicationName: 'Vitamin D', scheduledTime: '08:00 AM', slot: 'Morning', date: d2, status: 'missed' },
    ]);

    const res = await request
      .get(`/api/v1/risk?patientUsername=${pUser}`)
      .set('Authorization', `Bearer ${p72h.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.assessment.riskLevel).toBe('HIGH');
    expect(res.body.ruleEngineExplanation.triggeredRules.map((r: { ruleId: string }) => r.ruleId)).toContain('R7');
  });

  test('R8: 2+ consecutive missed daily check-ins escalates risk to HIGH', async () => {
    const db = getDb();
    const pUser = pCheckinStreak.user.patientUsername as string;
    const today = getLocalClock(new Date(), 'Asia/Kolkata').dateStr;
    const threeDaysAgo = shiftDateStr(today, -3);

    // Patient had a check-in 3 days ago, then missed d-2 and d-1 (2+ consecutive missed days)
    await db.insert(wellnessCheckins).values({
      patientUsername: pUser,
      date: threeDaysAgo,
      mood: 'Good',
      painLevel: 0,
      symptoms: [],
    });

    const res = await request
      .get(`/api/v1/risk?patientUsername=${pUser}`)
      .set('Authorization', `Bearer ${pCheckinStreak.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.assessment.riskLevel).toBe('HIGH');
    expect(res.body.ruleEngineExplanation.triggeredRules.map((r: { ruleId: string }) => r.ruleId)).toContain('R8');
  });

  test('scheduler markMissedCheckins respects patient timezones and is idempotent', async () => {
    const istUser = pIstCheckin.user.patientUsername as string;
    const nyUser = pNyCheckin.user.patientUsername as string;

    // 2026-06-15T07:30:00Z -> 13:00 (1 PM) in Asia/Kolkata (past noon cutoff!),
    // but 03:30 (3:30 AM) in America/New_York (before noon cutoff!)
    const instant = new Date('2026-06-15T07:30:00Z');
    const first = await schedulerService.markMissedCheckins(instant);
    const firstNames = first.map((m) => m.patientUsername);
    expect(firstNames).toContain(istUser);
    expect(firstNames).not.toContain(nyUser);

    // Process the CHECKIN_MISSED event through coordinator -> records clinical event
    const hit = first.find((m) => m.patientUsername === istUser)!;
    await coordinator.handleEvent(hit.patientUsername, 'CHECKIN_MISSED', { role: 'system' }, { date: hit.date });

    // Re-running markMissedCheckins for the same date must be idempotent (istUser not returned again)
    const second = await schedulerService.markMissedCheckins(instant);
    expect(second.map((m) => m.patientUsername)).not.toContain(istUser);
  });

  test('coordinator decideStrategy guarantees SEND for HIGH/CRITICAL regardless of ML', async () => {
    const pUser = pIstCheckin.user.patientUsername as string;
    expect(await coordinator.decideStrategy(pUser, 'HIGH', 1, 95)).toBe('SEND');
    expect(await coordinator.decideStrategy(pUser, 'CRITICAL', 2, 95)).toBe('SEND');
  });
});
