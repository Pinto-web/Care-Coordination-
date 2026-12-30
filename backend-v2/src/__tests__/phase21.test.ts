import supertest from 'supertest';
import { eq, inArray } from 'drizzle-orm';
import app from '../server';
import { getDb, closeDb } from '../db';
import {
  users,
  doctorCodes,
  careLinks,
  caregiverAlerts,
  careHandoffs,
  adherenceLogs,
  wellnessCheckins,
  medications,
  medicationTimeSlots,
  patientAllergies,
  patientDiseases,
  patientDoctorAssignments,
  clinicalEvents,
  riskAssessments,
  auditLogs,
} from '../db/schema';
import { schedulerService } from '../modules/scheduler/scheduler.service';
import { parsePrescriptionLabel } from '../modules/medications/labelParser';
import { getLocalClock } from '../shared/timezone';

const request = supertest(app);
const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const domain = '@phase21test.dev';
const hospName = `Phase21 Clinic ${run}`;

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

let adminToken = '';
let docToken = '';
let docEmail = '';
let cgToken = '';
let patToken = '';
let patId = '';
let patUsername = '';

beforeAll(async () => {
  const admin = await signup(`p21adm${run}`, 'hospital_admin', { hospital: hospName });
  adminToken = admin.accessToken;

  const codeRes = await request
    .post('/api/v1/hospital/generate-code')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ hospitalName: hospName, specialization: 'Geriatrics' });
  expect(codeRes.status).toBe(201);
  const doctorCode = (codeRes.body.doctorCode?.code ?? codeRes.body.code) as string;
  createdCodes.push(doctorCode);

  const doc = await signup(`p21doc${run}`, 'doctor', {
    hospital: hospName,
    specialization: 'Geriatrics',
    doctorCode,
  });
  docToken = doc.accessToken;
  docEmail = doc.user.email;

  const pat = await signup(`p21pat${run}`, 'patient', { hospital: hospName });
  patToken = pat.accessToken;
  patId = pat.user.id;
  patUsername = pat.user.patientUsername;

  // Assign patient to doctor
  const assignRes = await request
    .post('/api/v1/hospital/select-doctor')
    .set('Authorization', `Bearer ${patToken}`)
    .send({ patientUsername: patUsername, hospital: hospName, doctorEmail: docEmail });
  expect(assignRes.status).toBe(200);

  const cg = await signup(`p21cg${run}`, 'caregiver', { hospital: hospName });
  cgToken = cg.accessToken;

  const linkCodeRes = await request
    .get('/api/v1/care-circle/link-code')
    .set('Authorization', `Bearer ${patToken}`);
  expect(linkCodeRes.status).toBe(200);

  const linkRes = await request
    .post('/api/v1/care-circle/link')
    .set('Authorization', `Bearer ${cgToken}`)
    .send({ code: linkCodeRes.body.linkCode });
  expect(linkRes.status).toBe(200);
});

afterAll(async () => {
  const db = getDb();
  if (createdUsernames.length > 0) {
    await db.delete(careHandoffs).where(inArray(careHandoffs.patientUsername, createdUsernames));
    await db.delete(caregiverAlerts).where(inArray(caregiverAlerts.patientUsername, createdUsernames));
    await db.delete(adherenceLogs).where(inArray(adherenceLogs.patientUsername, createdUsernames));
    await db.delete(wellnessCheckins).where(inArray(wellnessCheckins.patientUsername, createdUsernames));
    await db.delete(medications).where(inArray(medications.patientUsername, createdUsernames));
    await db.delete(clinicalEvents).where(inArray(clinicalEvents.patientUsername, createdUsernames));
    await db.delete(riskAssessments).where(inArray(riskAssessments.patientUsername, createdUsernames));
  }
  if (createdUserIds.length > 0) {
    await db.delete(patientDoctorAssignments).where(inArray(patientDoctorAssignments.patientId, createdUserIds));
    await db.delete(patientAllergies).where(inArray(patientAllergies.patientId, createdUserIds));
    await db.delete(patientDiseases).where(inArray(patientDiseases.patientId, createdUserIds));
    await db.delete(careLinks).where(inArray(careLinks.patientId, createdUserIds));
    await db.delete(auditLogs).where(inArray(auditLogs.actorId, createdUserIds));
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
  if (createdCodes.length > 0) {
    await db.delete(doctorCodes).where(inArray(doctorCodes.code, createdCodes));
  }
  await closeDb();
});

describe('Phase 21 — Alert Claiming, Escalation Ladder, Proactive Forecast, Safety Queue & Label Parser', () => {
  test('Caregiver alert claiming ("I\'ve got this"), handoff log, and auto-escalation ladder', async () => {
    const db = getDb();

    // Seed two unacknowledged HIGH alerts created 15 minutes ago: one gets claimed, one stays unclaimed
    const fifteenMinsAgo = new Date(Date.now() - 15 * 60_000);
    const [claimedAlert, unclaimedAlert] = await db
      .insert(caregiverAlerts)
      .values([
        {
          patientUsername: patUsername,
          title: 'HIGH missed dose A',
          message: 'Patient missed morning Warfarin.',
          severity: 'HIGH',
          alertStrategy: 'SEND',
          triggerType: 'MISSED_MEDICATION',
          createdAt: fifteenMinsAgo,
        },
        {
          patientUsername: patUsername,
          title: 'HIGH missed dose B',
          message: 'Patient missed evening insulin.',
          severity: 'HIGH',
          alertStrategy: 'SEND',
          triggerType: 'MISSED_MEDICATION',
          createdAt: fifteenMinsAgo,
        },
      ])
      .returning();

    // Caregiver claims alert A
    const claimRes = await request
      .post(`/api/v1/caregiver/alerts/${claimedAlert!.id}/claim`)
      .set('Authorization', `Bearer ${cgToken}`)
      .send({ note: 'Calling Mom now to check' });
    expect(claimRes.status).toBe(200);
    expect(claimRes.body.alert.claimedByName).toBeTruthy();
    expect(claimRes.body.alert.handoffNote).toBe('Calling Mom now to check');

    // Run escalation ladder: unclaimed alert B escalates 0 -> 1, claimed alert A does NOT escalate
    const escalatedCount = await schedulerService.escalateUnacknowledgedAlerts(new Date(), 10, 20);
    expect(escalatedCount).toBeGreaterThanOrEqual(1);

    const [reloadedA] = await db.select().from(caregiverAlerts).where(eq(caregiverAlerts.id, claimedAlert!.id)).limit(1);
    const [reloadedB] = await db.select().from(caregiverAlerts).where(eq(caregiverAlerts.id, unclaimedAlert!.id)).limit(1);
    expect(reloadedA!.escalationTier).toBe(0);
    expect(reloadedB!.escalationTier).toBe(1);

    // Care Circle Handoff Log (post + list; hospital_admin blocked)
    const postRes = await request
      .post('/api/v1/caregiver/handoffs')
      .set('Authorization', `Bearer ${cgToken}`)
      .send({ patientUsername: patUsername, message: 'Picked up Metformin refill from pharmacy' });
    expect(postRes.status).toBe(201);

    const listRes = await request
      .get(`/api/v1/caregiver/handoffs?patientUsername=${patUsername}`)
      .set('Authorization', `Bearer ${docToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.some((h: { message: string }) => /Metformin refill/i.test(h.message))).toBe(true);

    const admRes = await request
      .get(`/api/v1/caregiver/handoffs?patientUsername=${patUsername}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(admRes.status).toBe(403);
  });

  test('Proactive refill run-out check and GET /api/v1/risk/forecast (48h adherence risk + refills)', async () => {
    const db = getDb();
    const today = getLocalClock(new Date(), 'Asia/Kolkata').dateStr;

    // Medication with 4 pills remaining at 2 doses/day -> 2 days until run-out (CRITICAL)
    const [med] = await db
      .insert(medications)
      .values({
        patientUsername: patUsername,
        name: 'Metformin',
        dosage: '500mg',
        prescribedByDoctor: 'Dr. Test',
        pillsRemaining: 4,
        totalPills: 60,
        nfcCode: `P21-MET-${run}`,
      })
      .returning();

    await db.insert(medicationTimeSlots).values([
      { medicationId: med!.id, slot: 'Morning' as const, time: '08:00 AM' },
      { medicationId: med!.id, slot: 'Night' as const, time: '09:00 PM' },
    ]);

    // Seed elevated pain + missed doses to trigger elevated 48h adherence forecast
    await db.insert(wellnessCheckins).values({
      patientUsername: patUsername,
      date: today,
      mood: 'Poor' as const,
      sleepQuality: 'Poor' as const,
      painLevel: 7,
    });
    await db.insert(adherenceLogs).values([
      { patientUsername: patUsername, medicationName: 'Metformin', slot: 'Morning' as const, scheduledTime: '08:00', date: today, status: 'missed' as const },
      { patientUsername: patUsername, medicationName: 'Metformin', slot: 'Night' as const, scheduledTime: '21:00', date: today, status: 'missed' as const },
    ]);

    // Scheduler proactive refill check raises deduped REFILL_NEEDED alert
    const raised1 = await schedulerService.checkProactiveRefills();
    expect(raised1).toBeGreaterThanOrEqual(1);
    const raised2 = await schedulerService.checkProactiveRefills();
    expect(raised2).toBe(0); // deduped within 48h

    // Forecast API blocks hospital_admin
    const admRes = await request
      .get(`/api/v1/risk/forecast?patientUsername=${patUsername}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(admRes.status).toBe(403);

    const fcRes = await request
      .get(`/api/v1/risk/forecast?patientUsername=${patUsername}`)
      .set('Authorization', `Bearer ${cgToken}`);
    expect(fcRes.status).toBe(200);
    expect(fcRes.body.urgentRefillsCount).toBeGreaterThanOrEqual(1);
    expect(fcRes.body.refillForecast[0].daysUntilRunOut).toBe(2);
    expect(fcRes.body.refillForecast[0].urgency).toBe('CRITICAL');
    expect(['MODERATE', 'HIGH']).toContain(fcRes.body.adherenceRisk48h.riskLevel);
    expect(fcRes.body.adherenceRisk48h.topDrivers.length).toBeGreaterThan(0);
  });

  test('Doctor Safety Review Queue flags unreviewed caregiver OTC and clears after POST /:id/verify', async () => {
    const db = getDb();

    // Add caregiver OTC medication (unreviewed)
    const [otc] = await db
      .insert(medications)
      .values({
        patientUsername: patUsername,
        name: 'Vitamin D3',
        dosage: '1000 IU',
        category: 'OTC / Supplement',
        prescribedByDoctor: 'Caregiver (OTC)',
        pillsRemaining: 30,
        nfcCode: `P21-OTC-${run}`,
      })
      .returning();

    const queueRes1 = await request
      .get('/api/v1/hospital/safety-queue')
      .set('Authorization', `Bearer ${docToken}`);
    expect(queueRes1.status).toBe(200);
    const entry1 = queueRes1.body.items.find((i: { patientUsername: string }) => i.patientUsername === patUsername);
    expect(entry1).toBeDefined();
    expect(entry1.unreviewedOtcMedications.some((m: { id: string }) => m.id === otc!.id)).toBe(true);

    // Caregiver cannot call verify (403)
    const cgVerify = await request
      .post(`/api/v1/medications/${otc!.id}/verify`)
      .set('Authorization', `Bearer ${cgToken}`)
      .send({ note: 'Trying to verify' });
    expect(cgVerify.status).toBe(403);

    // Doctor verifies the OTC
    const docVerify = await request
      .post(`/api/v1/medications/${otc!.id}/verify`)
      .set('Authorization', `Bearer ${docToken}`)
      .send({ note: 'Approved daily supplement' });
    expect(docVerify.status).toBe(200);
    expect(docVerify.body.medication.doctorReviewedAt).toBeTruthy();

    // Safety queue no longer lists it as unreviewed OTC
    const queueRes2 = await request
      .get('/api/v1/hospital/safety-queue')
      .set('Authorization', `Bearer ${docToken}`);
    const entry2 = queueRes2.body.items.find((i: { patientUsername: string }) => i.patientUsername === patUsername);
    expect(entry2?.unreviewedOtcMedications ?? []).toHaveLength(0);
  });

  test('Prescription label parser extracts structured fields and runs live Phase 15-16 safety checks', async () => {
    const unit = parsePrescriptionLabel('Rx: Tab Amlodipine 5mg 1-0-1 after food #30');
    expect(unit.medicationName).toBe('Amlodipine');
    expect(unit.dosage).toBe('5mg');
    expect(unit.timeSlots.map((s) => s.slot)).toEqual(['Morning', 'Night']);
    expect(unit.mealRelation).toBe('After Meal');
    expect(unit.pillsCount).toBe(30);
    expect(unit.confidence).toBe('high');

    // Add Penicillin allergy and test live safety check via POST /medications/parse-label with Amoxicillin
    const db = getDb();
    await db.insert(patientAllergies).values({
      patientId: patId,
      allergen: 'Penicillin',
      reaction: 'Anaphylaxis',
      severity: 'Severe',
    });

    const apiRes = await request
      .post('/api/v1/medications/parse-label')
      .set('Authorization', `Bearer ${docToken}`)
      .send({
        patientUsername: patUsername,
        labelText: 'Cap Amoxicillin 500mg TDS after meal Qty: 15',
      });
    expect(apiRes.status).toBe(200);
    expect(apiRes.body.parsed.medicationName).toBe('Amoxicillin');
    expect(apiRes.body.parsed.dosage).toBe('500mg');
    expect(apiRes.body.parsed.timeSlots.map((s: { slot: string }) => s.slot)).toEqual(['Morning', 'Afternoon', 'Night']);
    expect(apiRes.body.parsed.pillsCount).toBe(15);
    expect(apiRes.body.safety.hasHighSeverity).toBe(true);
    expect(apiRes.body.safety.warnings.some((w: { type: string }) => w.type === 'ALLERGY_CONFLICT')).toBe(true);
  });
});
