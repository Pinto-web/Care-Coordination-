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
  alertFeedback,
  clinicalEvents,
  auditLogs,
  careLinks,
  wellnessCheckins,
  riskAssessments,
  patientAllergies,
  drugCatalogCache,
} from '../db/schema';
import {
  RxNormOpenFdaProvider,
  setPharmacologyProvider,
  resetPharmacologyProvider,
  normalizeDrugQueryKey,
} from '../modules/medications/pharmacology.provider';

const request = supertest(app);
const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const domain = '@phase17test.dev';
const hospName = `Phase17 Security Clinic ${run}`;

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
let benignMedId = '';
let allergyId = '';

beforeAll(async () => {
  const admin = await signup(`p17adm${run}`, 'hospital_admin', { hospital: hospName });
  adminToken = admin.accessToken;

  const codeRes = await request
    .post('/api/v1/hospital/generate-code')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ hospitalName: hospName });
  expect(codeRes.status).toBe(201);
  const code = codeRes.body.doctorCode?.code ?? codeRes.body.code;
  if (code) createdCodes.push(code);

  const doc = await signup(`p17doc${run}`, 'doctor', { hospital: hospName, doctorCode: code });
  docToken = doc.accessToken;

  const pat = await signup(`p17pat${run}`, 'patient', { hospital: hospName, timezone: 'UTC' });
  patToken = pat.accessToken;
  patUsername = pat.user.patientUsername;

  await request
    .post('/api/v1/hospital/select-doctor')
    .set('Authorization', `Bearer ${patToken}`)
    .send({ patientUsername: patUsername, hospital: hospName, doctorEmail: doc.user.email, doctorName: doc.user.name });

  const cg = await signup(`p17cg${run}`, 'caregiver', { timezone: 'UTC' });
  cgToken = cg.accessToken;

  const lc = await request.get('/api/v1/care-circle/link-code').set('Authorization', `Bearer ${patToken}`);
  const linkRes = await request
    .post('/api/v1/care-circle/link')
    .set('Authorization', `Bearer ${cgToken}`)
    .send({ code: lc.body.linkCode, relationship: 'Daughter' });
  expect(linkRes.status).toBe(200);

  // Prescribe Warfarin 5mg
  const wRes = await request
    .post('/api/v1/medications')
    .set('Authorization', `Bearer ${docToken}`)
    .send({
      patientUsername: patUsername,
      name: 'Warfarin 5mg',
      dosage: '5 mg',
      criticality: 'critical',
      nfcCode: 'WARF-17',
      timeSlots: [{ slot: 'Morning', time: '08:00 AM' }],
    });
  expect(wRes.status).toBe(201);

  // Caregiver adds a benign Vitamin D3 supplement
  const vRes = await request
    .post('/api/v1/medications')
    .set('Authorization', `Bearer ${cgToken}`)
    .send({
      patientUsername: patUsername,
      name: 'Vitamin D3',
      dosage: '1000 IU',
      category: 'OTC / Supplement',
      nfcCode: 'VITD-17',
      timeSlots: [{ slot: 'Morning', time: '08:00 AM' }],
    });
  expect(vRes.status).toBe(201);
  benignMedId = vRes.body.id;

  // Doctor records Penicillin allergy
  const aRes = await request
    .post(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/allergies`)
    .set('Authorization', `Bearer ${docToken}`)
    .send({ allergen: 'Penicillin', reaction: 'Anaphylaxis', severity: 'Severe' });
  expect(aRes.status).toBe(201);
  allergyId = aRes.body.allergy.id;
});

afterAll(async () => {
  resetPharmacologyProvider();
  const db = getDb();
  await db.delete(drugCatalogCache).where(eq(drugCatalogCache.queryKey, 'advil'));
  if (createdUsernames.length > 0) {
    await db.delete(alertFeedback).where(inArray(alertFeedback.patientUsername, createdUsernames));
    await db.delete(caregiverAlerts).where(inArray(caregiverAlerts.patientUsername, createdUsernames));
    await db.delete(clinicalEvents).where(inArray(clinicalEvents.patientUsername, createdUsernames));
    await db.delete(wellnessCheckins).where(inArray(wellnessCheckins.patientUsername, createdUsernames));
    await db.delete(riskAssessments).where(inArray(riskAssessments.patientUsername, createdUsernames));
    await db.delete(adherenceLogs).where(inArray(adherenceLogs.patientUsername, createdUsernames));
    await db.delete(medications).where(inArray(medications.patientUsername, createdUsernames));
  }
  if (createdUserIds.length > 0) {
    await db.delete(patientAllergies).where(inArray(patientAllergies.patientId, createdUserIds));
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

describe('Phase 17 — Critical & High Security, Safety & Caching Regression Tests', () => {
  test('C1: PUT /medications/:id enforces caregiver hard-block, doctor overrideReason, audit logs, and active guard', async () => {
    // 1. Caregiver trying to rename benign Vitamin D3 -> Ibuprofen 400mg (conflicts with Warfarin) is hard-blocked (422)
    const cgBypass = await request
      .put(`/api/v1/medications/${benignMedId}`)
      .set('Authorization', `Bearer ${cgToken}`)
      .send({ name: 'Ibuprofen 400mg', dosage: '400 mg' });
    expect(cgBypass.status).toBe(422);
    expect(cgBypass.body.code).toBe('DOCTOR_APPROVAL_REQUIRED');

    // 2. Doctor renaming to Ibuprofen WITHOUT overrideReason is rejected (422)
    const docMissingReason = await request
      .put(`/api/v1/medications/${benignMedId}`)
      .set('Authorization', `Bearer ${docToken}`)
      .send({ name: 'Ibuprofen 400mg', dosage: '400 mg' });
    expect(docMissingReason.status).toBe(422);
    expect(docMissingReason.body.code).toBe('OVERRIDE_REASON_REQUIRED');

    // 3. Doctor renaming WITH valid overrideReason succeeds (200) and writes MEDICATION_SAFETY_OVERRIDE audit log
    const docOverride = await request
      .put(`/api/v1/medications/${benignMedId}`)
      .set('Authorization', `Bearer ${docToken}`)
      .send({
        name: 'Ibuprofen 400mg',
        dosage: '400 mg',
        overrideReason: 'Short supervised course with daily INR check & PPI protection.',
      });
    expect(docOverride.status).toBe(200);
    expect(docOverride.body.overrideReason).toContain('Short supervised course');

    const db = getDb();
    const audits = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, benignMedId));
    expect(audits.some((a) => a.action === 'MEDICATION_UPDATED')).toBe(true);
    expect(audits.some((a) => a.action === 'MEDICATION_SAFETY_OVERRIDE')).toBe(true);

    // 4. Soft-deleted medication rejects PUT and refill with 404
    const delRes = await request
      .delete(`/api/v1/medications/${benignMedId}`)
      .set('Authorization', `Bearer ${docToken}`);
    expect(delRes.status).toBe(200);

    const putDeleted = await request
      .put(`/api/v1/medications/${benignMedId}`)
      .set('Authorization', `Bearer ${docToken}`)
      .send({ dosage: '200 mg' });
    expect(putDeleted.status).toBe(404);

    const refillDeleted = await request
      .post(`/api/v1/medications/${benignMedId}/refill`)
      .set('Authorization', `Bearer ${docToken}`)
      .send({ amount: 30 });
    expect(refillDeleted.status).toBe(404);
  });

  test('H1: Caregiver/patient cannot delete doctor allergies or erase clinical eGFR/age guardrails (403)', async () => {
    const cgDelAllergy = await request
      .delete(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/allergies/${allergyId}`)
      .set('Authorization', `Bearer ${cgToken}`);
    expect(cgDelAllergy.status).toBe(403);

    const patDelAllergy = await request
      .delete(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/allergies/${allergyId}`)
      .set('Authorization', `Bearer ${patToken}`);
    expect(patDelAllergy.status).toBe(403);

    const cgWipeProfile = await request
      .patch(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/clinical-profile`)
      .set('Authorization', `Bearer ${cgToken}`)
      .send({ egfr: null, age: 30 });
    expect(cgWipeProfile.status).toBe(403);

    // Doctor can still update clinical profile and delete allergies
    const docProfile = await request
      .patch(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/clinical-profile`)
      .set('Authorization', `Bearer ${docToken}`)
      .send({ age: 78, egfr: 28 });
    expect(docProfile.status).toBe(200);
    expect(docProfile.body.clinicalProfile.egfr).toBe(28);
  });

  test('H6: normalizeDrugQueryKey preserves leading minerals and transient API failures do not poison drug_catalog_cache', async () => {
    expect(normalizeDrugQueryKey('Calcium Carbonate 500mg')).toBe('calcium carbonate');
    expect(normalizeDrugQueryKey('Potassium Chloride 20mEq')).toBe('potassium chloride');
    expect(normalizeDrugQueryKey('Losartan Potassium 50mg')).toBe('losartan');

    const db = getDb();
    await db.delete(drugCatalogCache).where(eq(drugCatalogCache.queryKey, 'advil'));

    // First call simulates transient external API timeout (returns null) -> local alias resolves, must NOT poison 30d cache
    setPharmacologyProvider(new RxNormOpenFdaProvider({ fetcher: async () => null, allowExternalCalls: true }));
    const first = await request
      .get('/api/v1/medical-info/normalize-drug?name=Advil+200mg')
      .set('Authorization', `Bearer ${docToken}`);
    expect(first.status).toBe(200);
    expect(first.body.genericIngredients).toContain('ibuprofen');
    expect(first.body.source).toBe('local_alias');

    const cachedAfterFailure = await db.select().from(drugCatalogCache).where(eq(drugCatalogCache.queryKey, 'advil'));
    expect(cachedAfterFailure.length).toBe(0);

    // Second call succeeds against external OpenFDA -> now gets cached
    setPharmacologyProvider(new RxNormOpenFdaProvider({
      fetcher: async (url) => {
        if (url.includes('api.fda.gov')) {
          return {
            results: [{
              openfda: { brand_name: ['ADVIL'], generic_name: ['IBUPROFEN'], rxcui: ['5640'] },
              drug_interactions: ['Monitor patients taking ibuprofen with warfarin or lithium.'],
            }],
          };
        }
        return null;
      },
      allowExternalCalls: true,
    }));
    const second = await request
      .get('/api/v1/medical-info/normalize-drug?name=Advil+200mg')
      .set('Authorization', `Bearer ${docToken}`);
    expect(second.status).toBe(200);
    expect(second.body.source).toContain('openfda');
    expect(second.body.drugInteractionsText).toContain('lithium');
    resetPharmacologyProvider();
  });

  test('H13: Alert decision snapshots mlContextJson and copies it onto alert_feedback', async () => {
    const db = getDb();
    // Submit an elevated-pain wellness check-in -> invokes coordinator.handleEvent -> raises HIGH_RISK_COMBINATION alert with mlContextJson
    const well = await request
      .post('/api/v1/wellness')
      .set('Authorization', `Bearer ${patToken}`)
      .send({ patientUsername: patUsername, mood: 'Poor', painLevel: 8, symptoms: ['Dizziness'] });
    expect(well.status).toBe(201);

    const alerts = await db
      .select()
      .from(caregiverAlerts)
      .where(eq(caregiverAlerts.patientUsername, patUsername));
    const alert = alerts.find((a) => a.triggerType === 'HIGH_RISK_COMBINATION');
    expect(alert).toBeDefined();
    expect(alert!.mlContextJson).toBeTruthy();
    const parsed = JSON.parse(alert!.mlContextJson!);
    expect(typeof parsed.totalAlertsLast24h).toBe('number');
    expect(typeof parsed.hourOfDay).toBe('number');

    const fbRes = await request
      .post(`/api/v1/caregiver/alerts/${alert!.id}/resolve`)
      .set('Authorization', `Bearer ${cgToken}`)
      .send({ note: 'Checked with patient', feedbackLabel: 'acted' });
    expect(fbRes.status).toBe(200);

    const fbRows = await db.select().from(alertFeedback).where(eq(alertFeedback.alertId, alert!.id));
    expect(fbRows.length).toBe(1);
    expect(fbRows[0]!.mlContextJson).toBe(alert!.mlContextJson);
  });
});
