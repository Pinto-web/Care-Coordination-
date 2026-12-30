import supertest from 'supertest';
import { inArray } from 'drizzle-orm';
import app from '../server';
import { getDb, closeDb } from '../db';
import {
  users,
  careLinks,
  careHandoffs,
  safeCheckins,
  medications,
  medicationTimeSlots,
  clinicalEvents,
  auditLogs,
} from '../db/schema';

const request = supertest(app);
const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const domain = '@phase23test.dev';
const hospName = `Phase23 Clinic ${run}`;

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
let pat1Token = '';
let pat1Username = '';
let pat2Token = '';
let pat2Username = '';

beforeAll(async () => {
  const admin = await signup(`p23adm${run}`, 'hospital_admin', { hospital: hospName });
  adminToken = admin.accessToken;

  const pat1 = await signup(`p23mom${run}`, 'patient', { hospital: hospName });
  pat1Token = pat1.accessToken;
  pat1Username = pat1.user.patientUsername;

  const pat2 = await signup(`p23dad${run}`, 'patient', { hospital: hospName });
  pat2Token = pat2.accessToken;
  pat2Username = pat2.user.patientUsername;

  const cg = await signup(`p23cg${run}`, 'caregiver', { hospital: hospName });
  cgToken = cg.accessToken;

  const unlinked = await signup(`p23unl${run}`, 'caregiver', { hospital: hospName });
  unlinkedCgToken = unlinked.accessToken;

  // Link caregiver to BOTH parents
  for (const token of [pat1Token, pat2Token]) {
    const codeRes = await request.get('/api/v1/care-circle/link-code').set('Authorization', `Bearer ${token}`);
    expect(codeRes.status).toBe(200);
    const linkRes = await request
      .post('/api/v1/care-circle/link')
      .set('Authorization', `Bearer ${cgToken}`)
      .send({ code: codeRes.body.linkCode });
    expect(linkRes.status).toBe(200);
  }
});

afterAll(async () => {
  const db = getDb();
  if (createdUsernames.length > 0) {
    await db.delete(safeCheckins).where(inArray(safeCheckins.patientUsername, createdUsernames));
    await db.delete(careHandoffs).where(inArray(careHandoffs.patientUsername, createdUsernames));
    await db.delete(medications).where(inArray(medications.patientUsername, createdUsernames));
    await db.delete(clinicalEvents).where(inArray(clinicalEvents.patientUsername, createdUsernames));
  }
  if (createdUserIds.length > 0) {
    await db.delete(careLinks).where(inArray(careLinks.patientId, createdUserIds));
    await db.delete(auditLogs).where(inArray(auditLogs.actorId, createdUserIds));
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
  await closeDb();
});

describe('Phase 23 — Unified Refill Shopping List & 1-Tap Share Safe Location', () => {
  test('GET /api/v1/caregiver/refill-list aggregates low-stock meds across ALL linked parents and 1-tap refill posts auto-handoff', async () => {
    const db = getDb();

    // Mom: 5 pills left at 1/day (5d SOON) + 40 pills left at 1/day (OK -> excluded)
    // Dad: 4 pills left at 2/day (2d CRITICAL)
    const [momLow, momOk, dadCrit] = await db
      .insert(medications)
      .values([
        { patientUsername: pat1Username, name: 'Amlodipine', dosage: '5mg', pillsRemaining: 5, refillThreshold: 7, nfcCode: `P23-A-${run}` },
        { patientUsername: pat1Username, name: 'Vitamin B12', dosage: '500mcg', pillsRemaining: 40, refillThreshold: 7, nfcCode: `P23-B-${run}` },
        { patientUsername: pat2Username, name: 'Metformin', dosage: '500mg', pillsRemaining: 4, refillThreshold: 7, nfcCode: `P23-C-${run}` },
      ])
      .returning();

    await db.insert(medicationTimeSlots).values([
      { medicationId: momLow!.id, slot: 'Morning' as const, time: '08:00 AM' },
      { medicationId: momOk!.id, slot: 'Morning' as const, time: '08:00 AM' },
      { medicationId: dadCrit!.id, slot: 'Morning' as const, time: '08:00 AM' },
      { medicationId: dadCrit!.id, slot: 'Night' as const, time: '09:00 PM' },
    ]);

    const res1 = await request
      .get('/api/v1/caregiver/refill-list')
      .set('Authorization', `Bearer ${cgToken}`);
    expect(res1.status).toBe(200);
    expect(res1.body.totalItems).toBe(2);
    expect(res1.body.criticalCount).toBe(1);
    // Most urgent (Dad's Metformin 2d left) sorted first
    expect(res1.body.items[0].medicationId).toBe(dadCrit!.id);
    expect(res1.body.items[0].urgency).toBe('CRITICAL');
    expect(res1.body.items[0].daysUntilRunOut).toBe(2);
    expect(res1.body.items[1].medicationId).toBe(momLow!.id);
    expect(res1.body.items[1].urgency).toBe('SOON');

    // 1-tap restock Dad's Metformin (+60 pills) -> disappears from shopping list + posts automatic Care Circle handoff
    const refillRes = await request
      .post(`/api/v1/medications/${dadCrit!.id}/refill`)
      .set('Authorization', `Bearer ${cgToken}`)
      .send({ amount: 60 });
    expect(refillRes.status).toBe(200);

    const res2 = await request
      .get('/api/v1/caregiver/refill-list')
      .set('Authorization', `Bearer ${cgToken}`);
    expect(res2.body.totalItems).toBe(1);
    expect(res2.body.criticalCount).toBe(0);

    const handoffsRes = await request
      .get(`/api/v1/caregiver/handoffs?patientUsername=${pat2Username}`)
      .set('Authorization', `Bearer ${cgToken}`);
    expect(handoffsRes.status).toBe(200);
    expect(handoffsRes.body.some((h: { message: string }) => /Restocked Metformin/i.test(h.message))).toBe(true);
  });

  test('POST & GET /api/v1/caregiver/safe-location records calm arrival check-ins and enforces Care Circle + admin privacy RBAC', async () => {
    const shareRes = await request
      .post('/api/v1/caregiver/safe-location')
      .set('Authorization', `Bearer ${pat1Token}`)
      .send({
        label: 'Arrived Home Safely',
        latitude: 10.0159,
        longitude: 76.3419,
        accuracyMeters: 18,
        note: 'Back from morning walk',
      });
    expect(shareRes.status).toBe(201);
    expect(shareRes.body.checkin.label).toBe('Arrived Home Safely');
    expect(shareRes.body.checkin.latitude).toBeCloseTo(10.0159, 4);

    // Linked caregiver sees the check-in
    const cgGet = await request
      .get(`/api/v1/caregiver/safe-location?patientUsername=${pat1Username}`)
      .set('Authorization', `Bearer ${cgToken}`);
    expect(cgGet.status).toBe(200);
    expect(cgGet.body).toHaveLength(1);
    expect(cgGet.body[0].label).toBe('Arrived Home Safely');

    // Unlinked caregiver blocked (403)
    const unlGet = await request
      .get(`/api/v1/caregiver/safe-location?patientUsername=${pat1Username}`)
      .set('Authorization', `Bearer ${unlinkedCgToken}`);
    expect(unlGet.status).toBe(403);

    // Hospital admin blocked (403)
    const admGet = await request
      .get(`/api/v1/caregiver/safe-location?patientUsername=${pat1Username}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(admGet.status).toBe(403);
  });
});
