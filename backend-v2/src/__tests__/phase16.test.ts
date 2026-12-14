import supertest from 'supertest';
import { inArray } from 'drizzle-orm';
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
const domain = '@phase16test.dev';
const hospName = `Phase16 Pharmacology Clinic ${run}`;

const createdUserIds: string[] = [];
const createdUsernames: string[] = [];
const createdCodes: string[] = [];
const mockBrandName = `Zoraxil${run}`;
const cacheKeysToCleanup: string[] = [];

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
let externalFetchCount = 0;

beforeAll(async () => {
  // Inject RxNormOpenFdaProvider with deterministic mocked RxNorm + OpenFDA responses
  const mockFetcher = async (url: string): Promise<unknown> => {
    externalFetchCount++;
    const lowerUrl = decodeURIComponent(url).toLowerCase();
    if (lowerUrl.includes('approximateterm.json') && lowerUrl.includes(mockBrandName.toLowerCase())) {
      return {
        approximateGroup: {
          candidate: [{ rxcui: '999123', name: `${mockBrandName} 500 MG Oral Tablet` }],
        },
      };
    }
    if (lowerUrl.includes('/rxcui/999123/related.json')) {
      return {
        relatedGroup: {
          conceptGroup: [{ conceptProperties: [{ rxcui: '2551', name: 'Ciprofloxacin' }] }],
        },
      };
    }
    if (lowerUrl.includes('api.fda.gov/drug/label.json') && lowerUrl.includes(mockBrandName.toLowerCase())) {
      return {
        results: [
          {
            openfda: {
              brand_name: [mockBrandName],
              generic_name: ['CIPROFLOXACIN HYDROCHLORIDE'],
              substance_name: ['CIPROFLOXACIN'],
              rxcui: ['999123'],
            },
            drug_interactions: [
              'Serious and fatal reactions have been reported in patients receiving ciprofloxacin concurrently with theophylline, including cardiac arrest and seizures.',
            ],
            contraindications: ['Concomitant administration with tizanidine is contraindicated.'],
            boxed_warning: ['Fluoroquinolones are associated with tendinitis and tendon rupture in older adults.'],
          },
        ],
      };
    }
    return null;
  };

  setPharmacologyProvider(new RxNormOpenFdaProvider({ fetcher: mockFetcher, allowExternalCalls: true }));

  const admin = await signup(`p16adm${run}`, 'hospital_admin', { hospital: hospName });
  adminToken = admin.accessToken;

  const codeRes = await request
    .post('/api/v1/hospital/generate-code')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ hospitalName: hospName });
  expect(codeRes.status).toBe(201);
  const code = codeRes.body.doctorCode?.code ?? codeRes.body.code;
  if (code) createdCodes.push(code);

  const doc = await signup(`p16doc${run}`, 'doctor', { hospital: hospName, doctorCode: code });
  docToken = doc.accessToken;

  const pat = await signup(`p16pat${run}`, 'patient', { hospital: hospName, timezone: 'UTC' });
  patToken = pat.accessToken;
  patUsername = pat.user.patientUsername;

  await request
    .post('/api/v1/hospital/select-doctor')
    .set('Authorization', `Bearer ${patToken}`)
    .send({ patientUsername: patUsername, hospital: hospName, doctorEmail: doc.user.email, doctorName: doc.user.name });

  const cg = await signup(`p16cg${run}`, 'caregiver', { timezone: 'UTC' });
  cgToken = cg.accessToken;

  const stranger = await signup(`p16str${run}`, 'caregiver', { timezone: 'UTC' });
  strangerToken = stranger.accessToken;

  const lc = await request.get('/api/v1/care-circle/link-code').set('Authorization', `Bearer ${patToken}`);
  const linkRes = await request
    .post('/api/v1/care-circle/link')
    .set('Authorization', `Bearer ${cgToken}`)
    .send({ code: lc.body.linkCode, relationship: 'Son' });
  expect(linkRes.status).toBe(200);

  // Baseline brand prescriptions: Eliquis (apixaban), Theo-Dur (theophylline), Dolo 650 (acetaminophen 1,300 mg/day)
  for (const med of [
    { name: 'Eliquis 5mg', dosage: '5 mg', nfcCode: 'ELQ-16', timeSlots: [{ slot: 'Morning', time: '08:00 AM' }] },
    { name: 'Theo-Dur 300mg', dosage: '300 mg', nfcCode: 'THE-16', timeSlots: [{ slot: 'Morning', time: '08:00 AM' }] },
    {
      name: 'Dolo 650',
      dosage: '650 mg',
      nfcCode: 'DOL-16',
      timeSlots: [
        { slot: 'Morning', time: '08:00 AM' },
        { slot: 'Night', time: '09:00 PM' },
      ],
    },
  ]) {
    const r = await request
      .post('/api/v1/medications')
      .set('Authorization', `Bearer ${docToken}`)
      .send({ patientUsername: patUsername, criticality: 'high', ...med });
    expect(r.status).toBe(201);
    cacheKeysToCleanup.push(normalizeDrugQueryKey(med.name));
  }
  cacheKeysToCleanup.push(
    normalizeDrugQueryKey(`${mockBrandName} 500mg`),
    normalizeDrugQueryKey('Combiflam'),
    normalizeDrugQueryKey('Crocin 650'),
  );
});

afterAll(async () => {
  resetPharmacologyProvider();
  const db = getDb();
  if (cacheKeysToCleanup.length > 0) {
    await db.delete(drugCatalogCache).where(inArray(drugCatalogCache.queryKey, cacheKeysToCleanup));
  }
  if (createdUsernames.length > 0) {
    await db.delete(caregiverAlerts).where(inArray(caregiverAlerts.patientUsername, createdUsernames));
    await db.delete(clinicalEvents).where(inArray(clinicalEvents.patientUsername, createdUsernames));
    await db.delete(adherenceLogs).where(inArray(adherenceLogs.patientUsername, createdUsernames));
    await db.delete(medications).where(inArray(medications.patientUsername, createdUsernames));
  }
  if (createdUserIds.length > 0) {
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

describe('Phase 16 — Pharmacology Intelligence, Caching, Dose Ceilings & Renal Guardrails', () => {
  test('RxNorm + OpenFDA lookup resolves unknown brand to generic ingredients and caches in Postgres', async () => {
    const beforeCalls = externalFetchCount;
    const first = await request
      .get(`/api/v1/medical-info/normalize-drug?name=${encodeURIComponent(`${mockBrandName} 500mg`)}`)
      .set('Authorization', `Bearer ${docToken}`);
    expect(first.status).toBe(200);
    expect(first.body.fromCache).toBe(false);
    expect(first.body.rxcui).toBe('999123');
    expect(first.body.genericIngredients).toContain('ciprofloxacin');
    expect(first.body.drugInteractionsText).toContain('theophylline');
    expect(externalFetchCount).toBeGreaterThan(beforeCalls);

    const afterFirstCalls = externalFetchCount;
    const second = await request
      .get(`/api/v1/medical-info/normalize-drug?name=${encodeURIComponent(`${mockBrandName} 500mg`)}`)
      .set('Authorization', `Bearer ${docToken}`);
    expect(second.status).toBe(200);
    expect(second.body.fromCache).toBe(true);
    expect(second.body.rxcui).toBe('999123');
    expect(second.body.genericIngredients).toContain('ciprofloxacin');
    expect(externalFetchCount).toBe(afterFirstCalls); // zero external calls on cache hit
  });

  test('OpenFDA label cross-check surfaces FDA_LABEL_CAUTION excerpt against active Theo-Dur (theophylline)', async () => {
    const res = await request
      .post('/api/v1/medications/check-interactions')
      .set('Authorization', `Bearer ${docToken}`)
      .send({
        patientUsername: patUsername,
        medicationName: `${mockBrandName} 500mg`,
        dosage: '500 mg',
        timeSlots: [{ slot: 'Morning', time: '08:00 AM' }],
      });
    expect(res.status).toBe(200);
    expect(res.body.normalizedDrug.genericIngredients).toContain('ciprofloxacin');
    expect(res.body.summaryCounts.fdaLabel).toBeGreaterThanOrEqual(1);
    const fdaWarn = res.body.warnings.find((w: { type: string }) => w.type === 'FDA_LABEL_CAUTION');
    expect(fdaWarn).toBeDefined();
    expect(fdaWarn.labelExcerpt).toContain('theophylline');
  });

  test('Brand combo resolution (Combiflam) catches hidden NSAID+Apixaban interaction AND cumulative Paracetamol dose ceiling', async () => {
    const check = await request
      .post('/api/v1/medications/check-interactions')
      .set('Authorization', `Bearer ${cgToken}`)
      .send({
        patientUsername: patUsername,
        medicationName: 'Combiflam',
        dosage: '650 mg',
        timeSlots: [
          { slot: 'Morning', time: '08:00 AM' },
          { slot: 'Afternoon', time: '01:00 PM' },
          { slot: 'Evening', time: '06:00 PM' },
        ],
      });
    expect(check.status).toBe(200);
    expect(check.body.normalizedDrug.genericIngredients).toEqual(
      expect.arrayContaining(['ibuprofen', 'acetaminophen']),
    );
    expect(check.body.hasHighSeverity).toBe(true);
    expect(check.body.caregiverBlocked).toBe(true);
    expect(check.body.summaryCounts.drugInteraction).toBeGreaterThanOrEqual(1);
    expect(check.body.summaryCounts.doseCeiling).toBeGreaterThanOrEqual(1);

    // Caregiver trying to add Crocin 650 x 3/day on top of Dolo 650 x 2/day (= 3,250 mg/day) is hard-blocked (422)
    const blockedOtc = await request
      .post('/api/v1/medications')
      .set('Authorization', `Bearer ${cgToken}`)
      .send({
        patientUsername: patUsername,
        name: 'Crocin 650',
        dosage: '650 mg',
        category: 'OTC / Supplement',
        nfcCode: 'CRC-16',
        timeSlots: [
          { slot: 'Morning', time: '08:00 AM' },
          { slot: 'Afternoon', time: '01:00 PM' },
          { slot: 'Evening', time: '06:00 PM' },
        ],
      });
    expect(blockedOtc.status).toBe(422);
    expect(blockedOtc.body.code).toBe('DOCTOR_APPROVAL_REQUIRED');
    expect(blockedOtc.body.warnings.some((w: { type: string }) => w.type === 'DOSE_CEILING')).toBe(true);
  });

  test('Clinical profile (age, weightKg, eGFR) updates dossier/report and activates Metformin eGFR < 30 guardrail', async () => {
    const denied = await request
      .patch(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/clinical-profile`)
      .set('Authorization', `Bearer ${strangerToken}`)
      .send({ age: 74, egfr: 24 });
    expect(denied.status).toBe(403);

    const upd = await request
      .patch(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/clinical-profile`)
      .set('Authorization', `Bearer ${docToken}`)
      .send({ age: 74, weightKg: 64.5, egfr: 24 });
    expect(upd.status).toBe(200);
    expect(upd.body.clinicalProfile.age).toBe(74);
    expect(upd.body.clinicalProfile.egfr).toBe(24);

    // Verify clinical profile appears in clinical report
    const report = await request
      .get(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/clinical-report`)
      .set('Authorization', `Bearer ${docToken}`);
    expect(report.status).toBe(200);
    expect(report.body.summaryText).toContain('eGFR 24 mL/min');

    // Prescribing Metformin with eGFR 24 must trigger HIGH RENAL_AGE_GUARDRAIL and require doctor overrideReason
    const rejected = await request
      .post('/api/v1/medications')
      .set('Authorization', `Bearer ${docToken}`)
      .send({
        patientUsername: patUsername,
        name: 'Metformin 500mg',
        dosage: '500 mg',
        nfcCode: 'MET-16',
        timeSlots: [{ slot: 'Morning', time: '08:00 AM' }],
      });
    expect(rejected.status).toBe(422);
    expect(rejected.body.code).toBe('OVERRIDE_REASON_REQUIRED');
    expect(rejected.body.warnings.some((w: { type: string; severity: string }) => w.type === 'RENAL_AGE_GUARDRAIL' && w.severity === 'HIGH')).toBe(true);
  });
});
