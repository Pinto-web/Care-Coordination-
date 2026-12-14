import supertest from 'supertest';
import { eq, inArray } from 'drizzle-orm';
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
  careLinks,
  patientDiseases,
  patientAllergies,
  patientDocuments,
  patientDoctorAssignments,
} from '../db/schema';

const request = supertest(app);
const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const domain = '@phase18test.dev';
const hospName = `Phase18 Hardening Clinic ${run}`;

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
let patToken = '';
let patUsername = '';
let medId = '';

beforeAll(async () => {
  const admin = await signup(`p18adm${run}`, 'hospital_admin', { hospital: hospName });
  adminToken = admin.accessToken;

  const codeRes = await request
    .post('/api/v1/hospital/generate-code')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ hospitalName: hospName });
  expect(codeRes.status).toBe(201);
  const code = codeRes.body.doctorCode?.code ?? codeRes.body.code;
  if (code) createdCodes.push(code);

  const doc = await signup(`p18doc${run}`, 'doctor', { hospital: hospName, doctorCode: code });
  docToken = doc.accessToken;
  docEmail = doc.user.email;

  const pat = await signup(`p18pat${run}`, 'patient', { hospital: hospName, timezone: 'Asia/Kolkata' });
  patToken = pat.accessToken;
  patUsername = pat.user.patientUsername;

  // M10: select-doctor works with doctorEmail alone (no doctorName needed)
  const assignRes = await request
    .post('/api/v1/hospital/select-doctor')
    .set('Authorization', `Bearer ${patToken}`)
    .send({ patientUsername: patUsername, hospital: hospName, doctorEmail: docEmail });
  expect(assignRes.status).toBe(200);

  const medRes = await request
    .post('/api/v1/medications')
    .set('Authorization', `Bearer ${docToken}`)
    .send({
      patientUsername: patUsername,
      name: 'Metformin 500mg',
      dosage: '500 mg',
      nfcCode: 'MET-18',
      timeSlots: [{ slot: 'Morning', time: '08:00 AM' }],
    });
  expect(medRes.status).toBe(201);
  medId = medRes.body.id;
});

afterAll(async () => {
  const db = getDb();
  if (createdUsernames.length > 0) {
    await db.delete(patientDocuments).where(inArray(patientDocuments.patientUsername, createdUsernames));
    await db.delete(caregiverAlerts).where(inArray(caregiverAlerts.patientUsername, createdUsernames));
    await db.delete(clinicalEvents).where(inArray(clinicalEvents.patientUsername, createdUsernames));
    await db.delete(wellnessCheckins).where(inArray(wellnessCheckins.patientUsername, createdUsernames));
    await db.delete(riskAssessments).where(inArray(riskAssessments.patientUsername, createdUsernames));
    await db.delete(adherenceLogs).where(inArray(adherenceLogs.patientUsername, createdUsernames));
    await db.delete(medications).where(inArray(medications.patientUsername, createdUsernames));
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

describe('Phase 18 — Medium & Low Hardening Regression Tests', () => {
  test('M1: Duplicate timeSlots in POST /medications rejected with 400 cleanly', async () => {
    const dup = await request
      .post('/api/v1/medications')
      .set('Authorization', `Bearer ${docToken}`)
      .send({
        patientUsername: patUsername,
        name: 'Vitamin C',
        dosage: '500 mg',
        nfcCode: 'VITC-18',
        timeSlots: [
          { slot: 'Morning', time: '08:00 AM' },
          { slot: 'Morning', time: '09:00 AM' },
        ],
      });
    expect(dup.status).toBe(400);
  });

  test('M2: Unscheduled slot rejected on snooze/skip; snooze cannot revert skipped dose back to pending', async () => {
    const badSnooze = await request
      .post(`/api/v1/medications/${medId}/snooze`)
      .set('Authorization', `Bearer ${patToken}`)
      .send({ slot: 'Night', minutes: 30 });
    expect(badSnooze.status).toBe(400);

    const badSkip = await request
      .post(`/api/v1/medications/${medId}/skip`)
      .set('Authorization', `Bearer ${patToken}`)
      .send({ slot: 'Evening', reason: 'Not scheduled' });
    expect(badSkip.status).toBe(400);

    // Skip scheduled Morning slot -> succeeds and triggers coordinator
    const okSkip = await request
      .post(`/api/v1/medications/${medId}/skip`)
      .set('Authorization', `Bearer ${patToken}`)
      .send({ slot: 'Morning', reason: 'Fasting for blood test' });
    expect(okSkip.status).toBe(200);

    // Snoozing the now-skipped slot must fail with 400 (cannot revert skipped -> pending)
    const revertSnooze = await request
      .post(`/api/v1/medications/${medId}/snooze`)
      .set('Authorization', `Bearer ${patToken}`)
      .send({ slot: 'Morning', minutes: 30 });
    expect(revertSnooze.status).toBe(400);
  });

  test('M6: Document creation blocks non-http URLs & disallowed MIME types; list returns SQL hasInlineContent', async () => {
    const badUrl = await request
      .post('/api/v1/records/documents')
      .set('Authorization', `Bearer ${docToken}`)
      .send({ patientUsername: patUsername, title: 'XSS Link', fileUrl: 'javascript:alert(1)' });
    expect(badUrl.status).toBe(400);

    const badMime = await request
      .post('/api/v1/records/documents')
      .set('Authorization', `Bearer ${docToken}`)
      .send({ patientUsername: patUsername, title: 'HTML File', mimeType: 'text/html' });
    expect(badMime.status).toBe(400);

    const okDoc = await request
      .post('/api/v1/records/documents')
      .set('Authorization', `Bearer ${docToken}`)
      .send({
        patientUsername: patUsername,
        title: 'Lab Panel',
        mimeType: 'application/pdf',
        fileUrl: 'https://example.org/lab.pdf',
        contentBase64: 'JVBERi0xLjQ=',
      });
    expect(okDoc.status).toBe(201);

    const listRes = await request
      .get(`/api/v1/records/documents?patientUsername=${encodeURIComponent(patUsername)}`)
      .set('Authorization', `Bearer ${docToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body[0].hasInlineContent).toBe(true);
    expect(listRes.body[0].contentBase64).toBeUndefined();
  });

  test('M7 & M8: Wellness validates YYYY-MM-DD date, emits CHECKIN_RESET on delete, and disease validates diagnosisDate', async () => {
    const badDate = await request
      .post('/api/v1/wellness')
      .set('Authorization', `Bearer ${patToken}`)
      .send({ patientUsername: patUsername, mood: 'Good', date: 'not-a-date' });
    expect(badDate.status).toBe(400);

    const badDiagDate = await request
      .post('/api/v1/hospital/patient-disease')
      .set('Authorization', `Bearer ${docToken}`)
      .send({ patientUsername: patUsername, diseaseName: 'Hypertension', diagnosisDate: 'invalid-date' });
    expect(badDiagDate.status).toBe(400);

    const okWell = await request
      .post('/api/v1/wellness')
      .set('Authorization', `Bearer ${patToken}`)
      .send({ patientUsername: patUsername, mood: 'Good' });
    expect(okWell.status).toBe(201);

    const resetRes = await request
      .delete(`/api/v1/wellness?patientUsername=${encodeURIComponent(patUsername)}`)
      .set('Authorization', `Bearer ${patToken}`);
    expect(resetRes.status).toBe(200);

    const db = getDb();
    const events = await db
      .select()
      .from(clinicalEvents)
      .where(eq(clinicalEvents.patientUsername, patUsername));
    expect(events.some((e) => e.eventType === 'CHECKIN_RESET')).toBe(true);
    expect(events.some((e) => e.eventType === 'CHECKIN_MISSED')).toBe(false);
  });

  test('M13 & L1: /adherence returns patient-local today and clinical-report printableHtml includes allergies & clinical profile', async () => {
    await request
      .post(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/allergies`)
      .set('Authorization', `Bearer ${docToken}`)
      .send({ allergen: 'Penicillin', severity: 'Severe', reaction: 'Hives' });
    await request
      .patch(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/clinical-profile`)
      .set('Authorization', `Bearer ${docToken}`)
      .send({ age: 72, egfr: 58 });

    const adh = await request
      .get(`/api/v1/adherence?patientUsername=${encodeURIComponent(patUsername)}`)
      .set('Authorization', `Bearer ${patToken}`);
    expect(adh.status).toBe(200);
    expect(adh.body.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const report = await request
      .get(`/api/v1/hospital/patients/${encodeURIComponent(patUsername)}/clinical-report`)
      .set('Authorization', `Bearer ${docToken}`);
    expect(report.status).toBe(200);
    expect(report.body.printableHtml).toContain('Known Drug Allergies');
    expect(report.body.printableHtml).toContain('Penicillin');
    expect(report.body.printableHtml).toContain('eGFR');
  });
});
