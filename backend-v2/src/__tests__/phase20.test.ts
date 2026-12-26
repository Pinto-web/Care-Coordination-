import supertest from 'supertest';
import { eq, inArray } from 'drizzle-orm';
import app from '../server';
import { getDb, closeDb } from '../db';
import {
  users,
  careLinks,
  caregiverAlerts,
  adherenceLogs,
  wellnessCheckins,
  medications,
  medicationTimeSlots,
  patientAllergies,
  patientDiseases,
  clinicalEvents,
  riskAssessments,
  auditLogs,
} from '../db/schema';
import { coordinator } from '../modules/coordinator/coordinator.service';
import { getLocalClock, shiftDateStr } from '../shared/timezone';

const request = supertest(app);
const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const domain = '@phase20test.dev';
const hospName = `Phase20 Clinic ${run}`;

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
let unlinkedCgToken = '';
let patToken = '';
let patId = '';
let patUsername = '';

beforeAll(async () => {
  const admin = await signup(`p20adm${run}`, 'hospital_admin', { hospital: hospName });
  adminToken = admin.accessToken;

  const pat = await signup(`p20pat${run}`, 'patient', { hospital: hospName });
  patToken = pat.accessToken;
  patId = pat.user.id;
  patUsername = pat.user.patientUsername;

  const cg = await signup(`p20cg${run}`, 'caregiver', { hospital: hospName });
  cgToken = cg.accessToken;

  const unlinked = await signup(`p20unlinked${run}`, 'caregiver', { hospital: hospName });
  unlinkedCgToken = unlinked.accessToken;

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
    await db.delete(caregiverAlerts).where(inArray(caregiverAlerts.patientUsername, createdUsernames));
    await db.delete(adherenceLogs).where(inArray(adherenceLogs.patientUsername, createdUsernames));
    await db.delete(wellnessCheckins).where(inArray(wellnessCheckins.patientUsername, createdUsernames));
    await db.delete(medications).where(inArray(medications.patientUsername, createdUsernames));
    await db.delete(clinicalEvents).where(inArray(clinicalEvents.patientUsername, createdUsernames));
    await db.delete(riskAssessments).where(inArray(riskAssessments.patientUsername, createdUsernames));
  }
  if (createdUserIds.length > 0) {
    await db.delete(patientAllergies).where(inArray(patientAllergies.patientId, createdUserIds));
    await db.delete(patientDiseases).where(inArray(patientDiseases.patientId, createdUserIds));
    await db.delete(careLinks).where(inArray(careLinks.patientId, createdUserIds));
    await db.delete(auditLogs).where(inArray(auditLogs.actorId, createdUserIds));
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
  await closeDb();
});

describe('Phase 20 — Explainable ML Persistence, Vitals Trends, and Clinical Visit Summary', () => {
  test('Coordinator persists mlReasoning and mlConfidence on raised alerts (and deterministic notice for HIGH)', async () => {
    const resMed = await coordinator.reconcile(
      patUsername,
      {
        riskLevel: 'MEDIUM',
        riskScore: 48,
        missedDosesCount: 1,
        adherencePct7Days: 82,
        riskFactors: ['1 missed medication dose today'],
        recommendation: 'Monitor and remind patient.',
      },
      'DOSE_MISSED',
    );
    expect(resMed.action).toBe('raised');

    const db = getDb();
    const [medAlert] = await db
      .select()
      .from(caregiverAlerts)
      .where(eq(caregiverAlerts.id, resMed.alertId!))
      .limit(1);
    expect(medAlert).toBeDefined();
    expect(medAlert!.mlReasoning).toBeTruthy();

    // Escalate to HIGH -> deterministic rule engine bypass notice + confidence 1.0
    const resHigh = await coordinator.reconcile(
      patUsername,
      {
        riskLevel: 'HIGH',
        riskScore: 82,
        missedDosesCount: 2,
        adherencePct7Days: 55,
        riskFactors: ['Critical medication missed'],
        recommendation: 'Contact patient immediately.',
      },
      'DOSE_MISSED',
    );
    expect(resHigh.action).toBe('escalated');

    const [highAlert] = await db
      .select()
      .from(caregiverAlerts)
      .where(eq(caregiverAlerts.id, resHigh.alertId!))
      .limit(1);
    expect(highAlert!.alertStrategy).toBe('SEND');
    expect(highAlert!.mlConfidence).toBe(1);
    expect(highAlert!.mlReasoning).toMatch(/Deterministic clinical rule engine/i);
  });

  test('GET /api/v1/risk/trends returns chronological adherence & vitals series and enforces privacy RBAC', async () => {
    const db = getDb();
    const today = getLocalClock(new Date(), 'Asia/Kolkata').dateStr;
    const yesterday = shiftDateStr(today, -1);

    await db.insert(adherenceLogs).values([
      { patientUsername: patUsername, medicationName: 'Amlodipine', slot: 'Morning' as const, scheduledTime: '08:00', date: yesterday, status: 'taken' as const },
      { patientUsername: patUsername, medicationName: 'Amlodipine', slot: 'Night' as const, scheduledTime: '21:00', date: yesterday, status: 'missed' as const },
      { patientUsername: patUsername, medicationName: 'Amlodipine', slot: 'Morning' as const, scheduledTime: '08:00', date: today, status: 'taken' as const },
    ]);

    await db.insert(wellnessCheckins).values([
      {
        patientUsername: patUsername,
        date: yesterday,
        mood: 'Good' as const,
        painLevel: 3,
        bpSystolic: 138,
        bpDiastolic: 86,
        bloodGlucose: 142,
        spo2: 97,
        heartRate: 74,
      },
      {
        patientUsername: patUsername,
        date: today,
        mood: 'Fair' as const,
        painLevel: 5,
        bpSystolic: 146,
        bpDiastolic: 90,
        bloodGlucose: 158,
        spo2: 96,
        heartRate: 78,
      },
    ]);

    // Hospital admin blocked by non-clinical privacy boundary
    const admRes = await request
      .get(`/api/v1/risk/trends?patientUsername=${patUsername}&days=14`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(admRes.status).toBe(403);

    // Unlinked caregiver blocked
    const unlRes = await request
      .get(`/api/v1/risk/trends?patientUsername=${patUsername}&days=14`)
      .set('Authorization', `Bearer ${unlinkedCgToken}`);
    expect(unlRes.status).toBe(403);

    // Linked caregiver succeeds
    const cgRes = await request
      .get(`/api/v1/risk/trends?patientUsername=${patUsername}&days=14`)
      .set('Authorization', `Bearer ${cgToken}`);
    expect(cgRes.status).toBe(200);
    expect(cgRes.body.days).toBe(14);
    expect(cgRes.body.points).toHaveLength(14);
    expect(cgRes.body.summary.totalTaken).toBe(2);
    expect(cgRes.body.summary.totalMissed).toBe(1);
    expect(cgRes.body.summary.avgAdherencePct).toBe(67);
    expect(cgRes.body.summary.checkinDays).toBe(2);
    expect(cgRes.body.summary.latestVitals.bpSystolic).toBe(146);
    expect(cgRes.body.summary.latestVitals.spo2).toBe(96);
  });

  test('GET /api/v1/records/visit-summary aggregates clinical sheet and blocks hospital_admin', async () => {
    const db = getDb();

    await db.update(users).set({ age: 74, weightKg: 66, egfr: 48 }).where(eq(users.id, patId));

    const [med] = await db
      .insert(medications)
      .values({
        patientUsername: patUsername,
        name: 'Metformin',
        dosage: '500mg',
        category: 'Diabetes',
        prescribedByDoctor: 'Dr. Nair',
        overrideReason: 'Monitoring eGFR every 3 months',
        nfcCode: `NFC-${run}`,
      })
      .returning();

    await db.insert(medicationTimeSlots).values({
      medicationId: med!.id,
      slot: 'Morning' as const,
      time: '08:00 AM',
    });

    await db.insert(patientAllergies).values({
      patientId: patId,
      allergen: 'Penicillin',
      reaction: 'Hives',
      severity: 'Severe',
    });

    await db.insert(patientDiseases).values({
      patientId: patId,
      diseaseName: 'Type 2 Diabetes',
      severity: 'Chronic' as const,
      diagnosedByDoctor: 'Dr. Nair',
    });

    // Hospital admin blocked
    const admRes = await request
      .get(`/api/v1/records/visit-summary?patientUsername=${patUsername}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(admRes.status).toBe(403);

    // Patient self-export succeeds
    const patRes = await request
      .get('/api/v1/records/visit-summary')
      .set('Authorization', `Bearer ${patToken}`);
    expect(patRes.status).toBe(200);
    expect(patRes.body.patient.age).toBe(74);
    expect(patRes.body.patient.egfr).toBe(48);
    expect(patRes.body.activeMedications).toHaveLength(1);
    expect(patRes.body.activeMedications[0].name).toBe('Metformin');
    expect(patRes.body.activeMedications[0].overrideReason).toMatch(/Monitoring eGFR/i);
    expect(patRes.body.activeMedications[0].timeSlots).toHaveLength(1);
    expect(patRes.body.allergies).toHaveLength(1);
    expect(patRes.body.allergies[0].allergen).toBe('Penicillin');
    expect(patRes.body.conditions).toHaveLength(1);
    expect(patRes.body.recentVitals.length).toBeGreaterThanOrEqual(2);
    expect(patRes.body.adherence30d.adherencePct).toBe(67);
  });
});
