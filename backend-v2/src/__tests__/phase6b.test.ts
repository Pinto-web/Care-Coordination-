import supertest from 'supertest';
import { eq, sql } from 'drizzle-orm';
import app from '../server';
import { getDb, closeDb } from '../db';
import {
  users, medications, adherenceLogs, wellnessCheckins, caregiverAlerts,
  clinicalEvents, clinicalNotes, riskAssessments,
} from '../db/schema';

const request = supertest(app);
const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const domain = '@phase6btest.dev';

const patientName = `p6bpatient${run}`;
const patientUsername = patientName.toLowerCase();
let patientToken = '';
let caregiverToken = '';
let strangerToken = '';
let doctorToken = '';

async function signup(name: string, role: string, extra: Record<string, unknown> = {}) {
  const res = await request.post('/api/v1/auth/signup').send({
    name, email: `${name}${domain}`, password: 'SecurePass123!', role, ...extra,
  });
  expect(res.status).toBe(201);
  return res.body.accessToken as string;
}

beforeAll(async () => {
  patientToken = await signup(patientName, 'patient');
  caregiverToken = await signup(`p6bcare${run}`, 'caregiver');
  strangerToken = await signup(`p6bstranger${run}`, 'caregiver');
  const adminToken = await signup(`p6badmin${run}`, 'hospital_admin');
  const codeRes = await request.post('/api/v1/hospital/generate-code').set('Authorization', `Bearer ${adminToken}`).send({});
  doctorToken = await signup(`p6bdoc${run}`, 'doctor', { doctorCode: codeRes.body.doctorCode?.code });

  // Link caregiver to patient
  const lc = await request.get('/api/v1/care-circle/link-code').set('Authorization', `Bearer ${patientToken}`);
  await request.post('/api/v1/care-circle/link').set('Authorization', `Bearer ${caregiverToken}`).send({ code: lc.body.linkCode });

  // Prescribe a medication and log a check-in so dossier has rich data
  const medRes = await request.post('/api/v1/medications').set('Authorization', `Bearer ${doctorToken}`).send({
    patientUsername,
    name: 'Lisinopril',
    dosage: '10 mg',
    criticality: 'high',
    nfcCode: `NFC-6B-${run}`,
    timeSlots: [{ slot: 'Morning', time: '08:00 AM' }],
  });
  expect(medRes.status).toBe(201);

  await request.post(`/api/v1/medications/${medRes.body.id}/confirm`)
    .set('Authorization', `Bearer ${patientToken}`)
    .send({ slot: 'Morning', confirmationMethod: 'manual' });

  await request.post('/api/v1/wellness')
    .set('Authorization', `Bearer ${patientToken}`)
    .send({ patientUsername, mood: 'Good', painLevel: 1, symptoms: [] });
});

afterAll(async () => {
  const db = getDb();
  await db.delete(clinicalNotes).where(eq(clinicalNotes.patientUsername, patientUsername));
  await db.delete(caregiverAlerts).where(eq(caregiverAlerts.patientUsername, patientUsername));
  await db.delete(clinicalEvents).where(eq(clinicalEvents.patientUsername, patientUsername));
  await db.delete(adherenceLogs).where(eq(adherenceLogs.patientUsername, patientUsername));
  await db.delete(wellnessCheckins).where(eq(wellnessCheckins.patientUsername, patientUsername));
  await db.delete(riskAssessments).where(eq(riskAssessments.patientUsername, patientUsername));
  await db.delete(medications).where(eq(medications.patientUsername, patientUsername));
  await db.delete(users).where(sql`${users.email} like ${'%' + domain}`);
  await closeDb();
});

describe('Phase 6B — Doctor Patient Dossier & Clinical Notes', () => {
  test('caregiver and patient cannot access doctor dossier or post clinical notes → 403', async () => {
    expect((await request.get(`/api/v1/hospital/patients/${patientUsername}/dossier`).set('Authorization', `Bearer ${caregiverToken}`)).status).toBe(403);
    expect((await request.get(`/api/v1/hospital/patients/${patientUsername}/dossier`).set('Authorization', `Bearer ${patientToken}`)).status).toBe(403);
    expect((await request.post(`/api/v1/hospital/patients/${patientUsername}/notes`).set('Authorization', `Bearer ${caregiverToken}`).send({ note: 'Unauthorized' })).status).toBe(403);
  });

  test('doctor can add a clinical note and view the full patient dossier', async () => {
    const noteRes = await request.post(`/api/v1/hospital/patients/${patientUsername}/notes`)
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({ category: 'Medication', note: 'BP well-controlled on 10mg Lisinopril; continue current dose.' });
    expect(noteRes.status).toBe(201);
    expect(noteRes.body.clinicalNote.category).toBe('Medication');

    const dossier = await request.get(`/api/v1/hospital/patients/${patientUsername}/dossier`)
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(dossier.status).toBe(200);
    expect(dossier.body.patient.patientUsername).toBe(patientUsername);
    expect(dossier.body.patient.passwordHash).toBeUndefined();
    expect(dossier.body.patient.linkCode).toBeUndefined();
    expect(dossier.body.medications).toHaveLength(1);
    expect(dossier.body.medications[0].timeSlots).toHaveLength(1);
    expect(dossier.body.adherence.rate7Days).toBe(100);
    expect(dossier.body.adherence.rate30Days).toBe(100);
    expect(dossier.body.adherence.last7Days).toHaveLength(7);
    expect(dossier.body.wellnessCheckins).toHaveLength(1);
    expect(dossier.body.clinicalNotes).toHaveLength(1);
    expect(dossier.body.events.map((e: { eventType: string }) => e.eventType)).toEqual(
      expect.arrayContaining(['DOSE_CONFIRMED', 'CHECKIN_SUBMITTED', 'CLINICAL_NOTE_ADDED']),
    );
  });
});

describe('Phase 6B — Caregiver Patient Detail & Event Timeline', () => {
  test('unlinked caregiver is blocked → 403', async () => {
    const res = await request.get(`/api/v1/caregiver/patients/${patientUsername}/detail`)
      .set('Authorization', `Bearer ${strangerToken}`);
    expect(res.status).toBe(403);
  });

  test('linked caregiver retrieves open care situation, today snapshot, alerts, and event timeline', async () => {
    const res = await request.get(`/api/v1/caregiver/patients/${patientUsername}/detail`)
      .set('Authorization', `Bearer ${caregiverToken}`);
    expect(res.status).toBe(200);
    expect(res.body.patient.patientUsername).toBe(patientUsername);
    expect(res.body.patient.linkCode).toBeUndefined();
    expect(res.body.openSituation).toBeDefined();
    expect(res.body.openSituation.activeSos).toBeNull();
    expect(res.body.today.taken).toBe(1);
    expect(res.body.today.checkin.mood).toBe('Good');
    expect(Array.isArray(res.body.alerts)).toBe(true);
    expect(res.body.timeline.map((e: { eventType: string }) => e.eventType)).toEqual(
      expect.arrayContaining(['DOSE_CONFIRMED', 'CHECKIN_SUBMITTED', 'CLINICAL_NOTE_ADDED']),
    );
  });
});
