import supertest from 'supertest';
import { inArray } from 'drizzle-orm';
import app from '../server';
import { getDb, closeDb } from '../db';
import {
  users,
  doctorCodes,
  careLinks,
  caregiverAlerts,
  medications,
  sideEffectReports,
  patientAllergies,
  patientDiseases,
  patientDoctorAssignments,
  clinicalEvents,
  auditLogs,
} from '../db/schema';

const request = supertest(app);
const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const domain = '@phase22test.dev';
const hospName = `Phase22 Clinic ${run}`;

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
  const admin = await signup(`p22adm${run}`, 'hospital_admin', { hospital: hospName });
  adminToken = admin.accessToken;

  const codeRes = await request
    .post('/api/v1/hospital/generate-code')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ hospitalName: hospName, specialization: 'Geriatrics' });
  expect(codeRes.status).toBe(201);
  const doctorCode = (codeRes.body.doctorCode?.code ?? codeRes.body.code) as string;
  createdCodes.push(doctorCode);

  const doc = await signup(`p22doc${run}`, 'doctor', {
    hospital: hospName,
    specialization: 'Geriatrics',
    doctorCode,
  });
  docToken = doc.accessToken;
  docEmail = doc.user.email;

  const pat = await signup(`p22pat${run}`, 'patient', { hospital: hospName });
  patToken = pat.accessToken;
  patId = pat.user.id;
  patUsername = pat.user.patientUsername;

  const assignRes = await request
    .post('/api/v1/hospital/select-doctor')
    .set('Authorization', `Bearer ${patToken}`)
    .send({ patientUsername: patUsername, hospital: hospName, doctorEmail: docEmail });
  expect(assignRes.status).toBe(200);

  const cg = await signup(`p22cg${run}`, 'caregiver', { hospital: hospName });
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
    await db.delete(sideEffectReports).where(inArray(sideEffectReports.patientUsername, createdUsernames));
    await db.delete(caregiverAlerts).where(inArray(caregiverAlerts.patientUsername, createdUsernames));
    await db.delete(medications).where(inArray(medications.patientUsername, createdUsernames));
    await db.delete(clinicalEvents).where(inArray(clinicalEvents.patientUsername, createdUsernames));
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

describe('Phase 22 — Emergency Medical ID (ICE Card) & Medication Side-Effect Quick Reporter', () => {
  test('Medical ID PATCH & GET aggregates blood group, ICE contact, allergies, conditions, and critical meds while blocking hospital_admin', async () => {
    const db = getDb();

    // Seed allergy, condition, and a high-risk medication (Warfarin)
    await db.insert(patientAllergies).values({
      patientId: patId,
      allergen: 'Sulfa',
      reaction: 'Rash',
      severity: 'Severe',
    });
    await db.insert(patientDiseases).values({
      patientId: patId,
      diseaseName: 'Atrial Fibrillation',
      severity: 'Chronic' as const,
      diagnosedByDoctor: 'Dr. Phase22',
    });
    await db.insert(medications).values({
      patientUsername: patUsername,
      name: 'Warfarin',
      dosage: '5mg',
      category: 'Anticoagulant',
      criticality: 'critical' as const,
      prescribedByDoctor: 'Dr. Phase22',
      nfcCode: `P22-WARF-${run}`,
    });

    // Hospital admin blocked on both GET and PATCH
    expect(
      (await request.get(`/api/v1/records/medical-id?patientUsername=${patUsername}`).set('Authorization', `Bearer ${adminToken}`)).status,
    ).toBe(403);
    expect(
      (await request.patch('/api/v1/records/medical-id').set('Authorization', `Bearer ${adminToken}`).send({ patientUsername: patUsername, bloodGroup: 'O+' })).status,
    ).toBe(403);

    // Patient updates Medical ID
    const patchRes = await request
      .patch('/api/v1/records/medical-id')
      .set('Authorization', `Bearer ${patToken}`)
      .send({
        bloodGroup: 'O+',
        emergencyContactName: 'Priya Menon',
        emergencyContactPhone: '+91 9876543210',
        emergencyContactRelation: 'Daughter',
        medicalIdNotes: 'On blood thinner — check INR before procedures',
      });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.medicalId.bloodGroup).toBe('O+');

    // Linked caregiver fetches complete Medical ID card
    const getRes = await request
      .get(`/api/v1/records/medical-id?patientUsername=${patUsername}`)
      .set('Authorization', `Bearer ${cgToken}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.patient.bloodGroup).toBe('O+');
    expect(getRes.body.patient.emergencyContactName).toBe('Priya Menon');
    expect(getRes.body.allergies).toHaveLength(1);
    expect(getRes.body.conditions).toHaveLength(1);
    expect(getRes.body.criticalMedications.some((m: { name: string }) => m.name === 'Warfarin')).toBe(true);
  });

  test('Side-effect reporter auto-links recent (<14d) medication, alerts on Severe, surfaces in Doctor Safety Queue, and clears on review', async () => {
    // Report Severe side effect without passing medicationId -> auto-links recent Warfarin 5mg and raises HIGH alert
    const repRes = await request
      .post('/api/v1/medications/side-effects')
      .set('Authorization', `Bearer ${patToken}`)
      .send({
        symptom: 'Dizziness',
        severity: 'Severe',
        notes: 'Felt lightheaded after morning dose',
      });
    expect(repRes.status).toBe(201);
    expect(repRes.body.report.linkedMedicationName).toMatch(/Warfarin/i);
    expect(repRes.body.report.isRecentMedChange).toBe(true);
    expect(repRes.body.alert).toBeTruthy();
    expect(repRes.body.alert.severity).toBe('HIGH');

    const reportId = repRes.body.report.id as string;

    // Doctor Safety Queue surfaces the unreviewed Severe side effect
    const q1 = await request
      .get('/api/v1/hospital/safety-queue')
      .set('Authorization', `Bearer ${docToken}`);
    expect(q1.status).toBe(200);
    const patEntry1 = q1.body.items.find((i: { patientUsername: string }) => i.patientUsername === patUsername);
    expect(patEntry1).toBeDefined();
    expect(patEntry1.unreviewedSideEffects.some((s: { id: string }) => s.id === reportId)).toBe(true);
    expect(patEntry1.flags.some((f: string) => /SEVERE side effect/i.test(f))).toBe(true);

    // Caregiver cannot mark reviewed (403)
    const cgRev = await request
      .post(`/api/v1/medications/side-effects/${reportId}/review`)
      .set('Authorization', `Bearer ${cgToken}`);
    expect(cgRev.status).toBe(403);

    // Doctor marks side-effect report reviewed
    const docRev = await request
      .post(`/api/v1/medications/side-effects/${reportId}/review`)
      .set('Authorization', `Bearer ${docToken}`);
    expect(docRev.status).toBe(200);
    expect(docRev.body.report.reviewedAt).toBeTruthy();

    // Doctor Safety Queue no longer lists it as unreviewed
    const q2 = await request
      .get('/api/v1/hospital/safety-queue')
      .set('Authorization', `Bearer ${docToken}`);
    const patEntry2 = q2.body.items.find((i: { patientUsername: string }) => i.patientUsername === patUsername);
    expect(patEntry2?.unreviewedSideEffects ?? []).toHaveLength(0);

    // Hospital admin blocked from listing side effects
    const admList = await request
      .get(`/api/v1/medications/side-effects?patientUsername=${patUsername}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(admList.status).toBe(403);
  });
});
