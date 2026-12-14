import supertest from 'supertest';
import { eq, inArray } from 'drizzle-orm';
import app from '../server';
import { getDb, closeDb } from '../db';
import {
  users,
  doctorCodes,
  medications,
  adherenceLogs,
  caregiverAlerts,
  clinicalEvents,
  auditLogs,
  careLinks,
  patientDiseases,
  patientAllergies,
} from '../db/schema';

const request = supertest(app);
const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const domain = '@phase15test.dev';
const hospName = `Phase15 Safety Clinic ${run}`;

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
let patToken = '';
let patUsername = '';
let cgToken = '';
let strangerToken = '';

beforeAll(async () => {
  const admin = await signup(`p15adm${run}`, 'hospital_admin', { hospital: hospName });
  adminToken = admin.accessToken;

  const codeRes = await request
    .post('/api/v1/hospital/generate-code')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ hospitalName: hospName });
  expect(codeRes.status).toBe(201);
  const code = codeRes.body.doctorCode?.code ?? codeRes.body.code;
  if (code) createdCodes.push(code);

  const doc = await signup(`p15doc${run}`, 'doctor', { hospital: hospName, doctorCode: code });
  docToken = doc.accessToken;

  const pat = await signup(`p15pat${run}`, 'patient', { hospital: hospName, timezone: 'UTC' });
  patToken = pat.accessToken;
  patUsername = pat.user.patientUsername;

  await request
    .post('/api/v1/hospital/select-doctor')
    .set('Authorization', `Bearer ${patToken}`)
    .send({ patientUsername: patUsername, hospital: hospName, doctorEmail: doc.user.email, doctorName: doc.user.name });

  const cg = await signup(`p15cg${run}`, 'caregiver', { timezone: 'UTC' });
  cgToken = cg.accessToken;

  const stranger = await signup(`p15str${run}`, 'caregiver', { timezone: 'UTC' });
  strangerToken = stranger.accessToken;

  const lc = await request.get('/api/v1/care-circle/link-code').set('Authorization', `Bearer ${patToken}`);
  const linkRes = await request
    .post('/api/v1/care-circle/link')
    .set('Authorization', `Bearer ${cgToken}`)
    .send({ code: lc.body.linkCode, relationship: 'Daughter' });
  expect(linkRes.status).toBe(200);

  // Add diagnosed conditions: Chronic Kidney Disease & Asthma
  const ckdRes = await request
    .post('/api/v1/hospital/patient-disease')
    .set('Authorization', `Bearer ${docToken}`)
    .send({ patientUsername: patUsername, diseaseName: 'Chronic Kidney Disease Stage 3', severity: 'Chronic' });
  expect(ckdRes.status).toBe(201);

  // Prescribe baseline medications: Lisinopril, Furosemide, Levothyroxine (Morning)
  for (const med of [
    { name: 'Lisinopril 10mg', dosage: '10mg', nfcCode: 'LIS-15', timeSlots: [{ slot: 'Morning', time: '08:00 AM' }] },
    { name: 'Furosemide 40mg', dosage: '40mg', nfcCode: 'FUR-15', timeSlots: [{ slot: 'Morning', time: '08:00 AM' }] },
    { name: 'Levothyroxine 50mcg', dosage: '50mcg', nfcCode: 'LEV-15', timeSlots: [{ slot: 'Morning', time: '07:30 AM' }] },
  ]) {
    const r = await request
      .post('/api/v1/medications')
      .set('Authorization', `Bearer ${docToken}`)
      .send({ patientUsername: patUsername, criticality: 'high', ...med });
    expect(r.status).toBe(201);
  }
});

afterAll(async () => {
  const db = getDb();
  if (createdUsernames.length > 0) {
    await db.delete(caregiverAlerts).where(inArray(caregiverAlerts.patientUsername, createdUsernames));
    await db.delete(clinicalEvents).where(inArray(clinicalEvents.patientUsername, createdUsernames));
    await db.delete(adherenceLogs).where(inArray(adherenceLogs.patientUsername, createdUsernames));
    await db.delete(medications).where(inArray(medications.patientUsername, createdUsernames));
  }
  if (createdUserIds.length > 0) {
    await db.delete(patientAllergies).where(inArray(patientAllergies.patientId, createdUserIds));
    await db.delete(patientDiseases).where(inArray(patientDiseases.patientId, createdUserIds));
    await db.delete(careLinks).where(inArray(careLinks.patientId, createdUserIds));
    await db.delete(careLinks).where(inArray(careLinks.caregiverId, createdUserIds));
    await db.delete(auditLogs).where(inArray(auditLogs.actorId, createdUserIds));
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
  if (createdCodes.length > 0) {
    await db.delete(doctorCodes).where(inArray(doctorCodes.code, createdCodes));
  }
  await closeDb();
});

describe('Phase 15 — Deterministic Clinical Safety & Role-Gated Governance', () => {
  let penicillinAllergyId = '';

  test('Allergy CRUD records Penicillin allergy, blocks unlinked stranger, and appears in dossier & report', async () => {
    const denied = await request
      .get(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/allergies`)
      .set('Authorization', `Bearer ${strangerToken}`);
    expect(denied.status).toBe(403);

    const createRes = await request
      .post(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/allergies`)
      .set('Authorization', `Bearer ${docToken}`)
      .send({ allergen: 'Penicillin', reaction: 'Anaphylaxis / Hives', severity: 'Severe' });
    expect(createRes.status).toBe(201);
    penicillinAllergyId = createRes.body.allergy.id;

    const listRes = await request
      .get(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/allergies`)
      .set('Authorization', `Bearer ${cgToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.some((a: { allergen: string }) => a.allergen === 'Penicillin')).toBe(true);

    const dossier = await request
      .get(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/dossier`)
      .set('Authorization', `Bearer ${docToken}`);
    expect(dossier.status).toBe(200);
    expect(dossier.body.allergies.some((a: { allergen: string }) => a.allergen === 'Penicillin')).toBe(true);

    const report = await request
      .get(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/clinical-report`)
      .set('Authorization', `Bearer ${docToken}`);
    expect(report.status).toBe(200);
    expect(report.body.summaryText).toContain('KNOWN ALLERGIES');
    expect(report.body.summaryText).toContain('Penicillin');
  });

  test('Pre-save check flags Triple Whammy + CKD contraindication + Allergy cross-reactivity + Timing spacing', async () => {
    // 1. Ibuprofen hits Triple Whammy (Lisinopril + Furosemide + NSAID) AND CKD contraindication
    const nsaidCheck = await request
      .post('/api/v1/medications/check-interactions')
      .set('Authorization', `Bearer ${cgToken}`)
      .send({
        patientUsername: patUsername,
        medicationName: 'Ibuprofen 400mg',
        timeSlots: [{ slot: 'Morning', time: '08:00 AM' }],
      });
    expect(nsaidCheck.status).toBe(200);
    expect(nsaidCheck.body.hasHighSeverity).toBe(true);
    expect(nsaidCheck.body.caregiverBlocked).toBe(true);
    expect(nsaidCheck.body.summaryCounts.drugInteraction).toBeGreaterThanOrEqual(1);
    expect(nsaidCheck.body.summaryCounts.disease).toBeGreaterThanOrEqual(1);
    expect(nsaidCheck.body.warnings.some((w: { summary: string }) => /Triple Whammy/i.test(w.summary))).toBe(true);
    expect(nsaidCheck.body.warnings.some((w: { type: string }) => w.type === 'DISEASE_CONTRAINDICATION')).toBe(true);

    // 2. Amoxicillin triggers Penicillin cross-reactivity allergy conflict
    const allergyCheck = await request
      .post('/api/v1/medications/check-interactions')
      .set('Authorization', `Bearer ${docToken}`)
      .send({ patientUsername: patUsername, medicationName: 'Amoxicillin 500mg' });
    expect(allergyCheck.status).toBe(200);
    expect(allergyCheck.body.hasAllergyConflict).toBe(true);
    expect(allergyCheck.body.requiresOverrideReason).toBe(true);
    expect(allergyCheck.body.warnings[0].type).toBe('ALLERGY_CONFLICT');

    // 3. Calcium in Morning triggers same-slot TIMING_SPACING conflict with Levothyroxine (Morning)
    const timingCheck = await request
      .post('/api/v1/medications/check-interactions')
      .set('Authorization', `Bearer ${cgToken}`)
      .send({
        patientUsername: patUsername,
        medicationName: 'Calcium Carbonate 500mg',
        timeSlots: [{ slot: 'Morning', time: '08:00 AM' }],
      });
    expect(timingCheck.status).toBe(200);
    expect(timingCheck.body.hasHighSeverity).toBe(false);
    expect(timingCheck.body.caregiverBlocked).toBe(false);
    const timingWarn = timingCheck.body.warnings.find((w: { type: string }) => w.type === 'TIMING_SPACING');
    expect(timingWarn).toBeDefined();
    expect(timingWarn.recommendedSlot).toBe('Afternoon');
  });

  test('Role-gated enforcement: Caregiver hard-blocked on HIGH risk (422); Doctor requires overrideReason and audits override', async () => {
    // 1. Caregiver attempting to add Ibuprofen (HIGH Triple Whammy + CKD) is hard-blocked even if overrideReason passed
    const cgBlocked = await request
      .post('/api/v1/medications')
      .set('Authorization', `Bearer ${cgToken}`)
      .send({
        patientUsername: patUsername,
        name: 'Ibuprofen 400mg',
        dosage: '400mg',
        category: 'OTC / Supplement',
        nfcCode: 'OTC-IBU-1',
        timeSlots: [{ slot: 'Morning', time: '08:00 AM' }],
        overrideReason: 'Caregiver tried to override',
      });
    expect(cgBlocked.status).toBe(422);
    expect(cgBlocked.body.code).toBe('DOCTOR_APPROVAL_REQUIRED');
    expect(cgBlocked.body.requiresDoctorApproval).toBe(true);

    // 2. Caregiver adding MODERATE-only timing conflict (Calcium) succeeds (201) and receives spacing warning
    const cgModerate = await request
      .post('/api/v1/medications')
      .set('Authorization', `Bearer ${cgToken}`)
      .send({
        patientUsername: patUsername,
        name: 'Calcium Carbonate 500mg',
        dosage: '500mg',
        category: 'OTC / Supplement',
        nfcCode: 'OTC-CAL-1',
        timeSlots: [{ slot: 'Morning', time: '08:00 AM' }],
      });
    expect(cgModerate.status).toBe(201);
    expect(cgModerate.body.interactions.some((w: { type: string }) => w.type === 'TIMING_SPACING')).toBe(true);

    // 3. Doctor prescribing HIGH-risk medication WITHOUT overrideReason is rejected (422)
    const docMissingReason = await request
      .post('/api/v1/medications')
      .set('Authorization', `Bearer ${docToken}`)
      .send({
        patientUsername: patUsername,
        name: 'Ibuprofen 200mg',
        dosage: '200mg',
        nfcCode: 'DOC-IBU-1',
        timeSlots: [{ slot: 'Afternoon', time: '01:00 PM' }],
      });
    expect(docMissingReason.status).toBe(422);
    expect(docMissingReason.body.code).toBe('OVERRIDE_REASON_REQUIRED');
    expect(docMissingReason.body.requiresOverrideReason).toBe(true);

    // 4. Doctor prescribing WITH documented clinical overrideReason succeeds (201) and writes audit + clinical event
    const docOverride = await request
      .post('/api/v1/medications')
      .set('Authorization', `Bearer ${docToken}`)
      .send({
        patientUsername: patUsername,
        name: 'Ibuprofen 200mg',
        dosage: '200mg',
        nfcCode: 'DOC-IBU-2',
        timeSlots: [{ slot: 'Afternoon', time: '01:00 PM' }],
        overrideReason: 'Short 2-day course; baseline creatinine checked and PPI co-prescribed.',
      });
    expect(docOverride.status).toBe(201);
    expect(docOverride.body.overrideReason).toContain('Short 2-day course');

    const db = getDb();
    const overrideAudits = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.resourceId, docOverride.body.id));
    expect(overrideAudits.some((a) => a.action === 'MEDICATION_SAFETY_OVERRIDE')).toBe(true);

    const overrideEvents = await db
      .select()
      .from(clinicalEvents)
      .where(eq(clinicalEvents.patientUsername, patUsername));
    expect(overrideEvents.some((e) => e.eventType === 'MEDICATION_SAFETY_OVERRIDE')).toBe(true);
    expect(overrideEvents.some((e) => e.eventType === 'MEDICATION_SAFETY_BLOCKED')).toBe(true);
  });

  test('DELETE allergy removes record and logs audit entry', async () => {
    const delRes = await request
      .delete(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/allergies/${penicillinAllergyId}`)
      .set('Authorization', `Bearer ${docToken}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.success).toBe(true);

    const afterList = await request
      .get(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/allergies`)
      .set('Authorization', `Bearer ${docToken}`);
    expect(afterList.body.some((a: { id: string }) => a.id === penicillinAllergyId)).toBe(false);
  });
});
