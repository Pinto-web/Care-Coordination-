import supertest from 'supertest';
import { eq, and, sql } from 'drizzle-orm';
import app from '../server';
import { getDb, closeDb } from '../db';
import {
  caregiverAlerts, medications, medicationTimeSlots, adherenceLogs, wellnessCheckins, users, clinicalEvents,
} from '../db/schema';
import { sosService } from '../modules/sos/sos.service';
import { schedulerService, parseSlotMinutes } from '../modules/scheduler/scheduler.service';
import { coordinator } from '../modules/coordinator/coordinator.service';

const request = supertest(app);
const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const domain = '@phase5test.dev';

const names = {
  patient: `p5patient${run}`,
  caregiver: `p5care${run}`,
  stranger: `p5stranger${run}`,
};
let patientToken = '';
let caregiverToken = '';
let strangerToken = '';
let doctorToken = '';
const patientUsername = names.patient.toLowerCase();

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function signup(name: string, role: string, extra: Record<string, unknown> = {}) {
  const res = await request.post('/api/v1/auth/signup').send({
    name, email: `${name}${domain}`, password: 'SecurePass123!', role, ...extra,
  });
  expect(res.status).toBe(201);
  return res.body.accessToken as string;
}

beforeAll(async () => {
  patientToken = await signup(names.patient, 'patient');
  caregiverToken = await signup(names.caregiver, 'caregiver');
  strangerToken = await signup(names.stranger, 'caregiver');
  // Doctor signup needs a hospital code; create one via a hospital admin.
  const adminToken = await signup(`p5admin${run}`, 'hospital_admin');
  const code = await request.post('/api/v1/hospital/generate-code').set('Authorization', `Bearer ${adminToken}`).send({});
  doctorToken = await signup(`p5doctor${run}`, 'doctor', { doctorCode: code.body.code ?? code.body.doctorCode?.code });
});

afterAll(async () => {
  const db = getDb();
  await db.delete(caregiverAlerts).where(eq(caregiverAlerts.patientUsername, patientUsername));
  await db.delete(clinicalEvents).where(eq(clinicalEvents.patientUsername, patientUsername));
  await db.delete(adherenceLogs).where(eq(adherenceLogs.patientUsername, patientUsername));
  await db.delete(wellnessCheckins).where(eq(wellnessCheckins.patientUsername, patientUsername));
  await db.delete(medications).where(eq(medications.patientUsername, patientUsername));
  await db.delete(users).where(sql`${users.email} like ${'%' + domain}`);
  await closeDb();
});

describe('Care circle — linking & access control', () => {
  let linkCode = '';

  test('unlinked caregiver cannot read a patient\'s alerts → 403', async () => {
    const res = await request.get(`/api/v1/caregiver/alerts?patientUsername=${patientUsername}`).set('Authorization', `Bearer ${caregiverToken}`);
    expect(res.status).toBe(403);
  });

  test('patient gets a stable link code', async () => {
    const a = await request.get('/api/v1/care-circle/link-code').set('Authorization', `Bearer ${patientToken}`);
    const b = await request.get('/api/v1/care-circle/link-code').set('Authorization', `Bearer ${patientToken}`);
    expect(a.status).toBe(200);
    expect(a.body.linkCode).toMatch(/^[A-Z2-9]{6}$/);
    expect(b.body.linkCode).toBe(a.body.linkCode);
    linkCode = a.body.linkCode;
  });

  test('caregivers cannot fetch a link code', async () => {
    const res = await request.get('/api/v1/care-circle/link-code').set('Authorization', `Bearer ${caregiverToken}`);
    expect(res.status).toBe(403);
  });

  test('invalid code → 404', async () => {
    const res = await request.post('/api/v1/care-circle/link').set('Authorization', `Bearer ${caregiverToken}`).send({ code: 'ZZZZZZ' });
    expect(res.status).toBe(404);
  });

  test('caregiver links with the code, then can read alerts', async () => {
    const link = await request.post('/api/v1/care-circle/link').set('Authorization', `Bearer ${caregiverToken}`).send({ code: linkCode.toLowerCase() });
    expect(link.status).toBe(200);
    expect(link.body.patient.patientUsername).toBe(patientUsername);
    const again = await request.post('/api/v1/care-circle/link').set('Authorization', `Bearer ${caregiverToken}`).send({ code: linkCode });
    expect(again.status).toBe(200); // idempotent
    const alerts = await request.get(`/api/v1/caregiver/alerts?patientUsername=${patientUsername}`).set('Authorization', `Bearer ${caregiverToken}`);
    expect(alerts.status).toBe(200);
    const list = await request.get('/api/v1/care-circle/patients').set('Authorization', `Bearer ${caregiverToken}`);
    expect(list.body).toHaveLength(1);
  });

  test('a different, unlinked caregiver is still blocked', async () => {
    const res = await request.get(`/api/v1/caregiver/alerts?patientUsername=${patientUsername}`).set('Authorization', `Bearer ${strangerToken}`);
    expect(res.status).toBe(403);
  });
});

describe('SOS', () => {
  const clientUuid = `sos-${run}-aaaaaaaa`;
  let alertId = '';

  test('caregiver cannot trigger SOS → 403', async () => {
    const res = await request.post('/api/v1/sos').set('Authorization', `Bearer ${caregiverToken}`).send({ clientUuid: `x-${run}-12345678` });
    expect(res.status).toBe(403);
  });

  test('patient triggers SOS → CRITICAL/SEND alert, bypassing rules and ML', async () => {
    const res = await request.post('/api/v1/sos').set('Authorization', `Bearer ${patientToken}`)
      .send({ clientUuid, deviceTimestamp: new Date().toISOString(), lat: 9.9312, lng: 76.2673 });
    expect(res.status).toBe(201);
    expect(res.body.duplicate).toBe(false);
    expect(res.body.alert.triggerType).toBe('SOS');
    expect(res.body.alert.severity).toBe('CRITICAL');
    expect(res.body.alert.alertStrategy).toBe('SEND');
    expect(res.body.alert.locationLat).toBeCloseTo(9.9312);
    alertId = res.body.alert.id;
    // Dispatch attempted once at trigger time.
    const [row] = await getDb().select().from(caregiverAlerts).where(eq(caregiverAlerts.id, alertId));
    expect(row!.notifyCount).toBe(1);
  });

  test('replaying the same clientUuid (offline retry) does NOT create a second SOS', async () => {
    const res = await request.post('/api/v1/sos').set('Authorization', `Bearer ${patientToken}`).send({ clientUuid });
    expect(res.status).toBe(200);
    expect(res.body.duplicate).toBe(true);
    expect(res.body.alert.id).toBe(alertId);
    const rows = await getDb().select().from(caregiverAlerts).where(and(eq(caregiverAlerts.patientUsername, patientUsername), eq(caregiverAlerts.triggerType, 'SOS')));
    expect(rows).toHaveLength(1);
  });

  test('rejects malformed SOS payload → 400', async () => {
    const res = await request.post('/api/v1/sos').set('Authorization', `Bearer ${patientToken}`).send({ clientUuid: 'x', lat: 500 });
    expect(res.status).toBe(400);
  });

  test('linked caregiver sees it as active; unlinked one does not', async () => {
    const linked = await request.get('/api/v1/sos/active').set('Authorization', `Bearer ${caregiverToken}`);
    expect(linked.body.map((a: { id: string }) => a.id)).toContain(alertId);
    const other = await request.get('/api/v1/sos/active').set('Authorization', `Bearer ${strangerToken}`);
    expect(other.body).toHaveLength(0);
  });

  test('re-notify fires when 60s elapsed and unacknowledged, and stops after acknowledge', async () => {
    const db = getDb();
    // Not yet due (just notified).
    expect(await sosService.renotifyPending()).toBe(0);
    await db.update(caregiverAlerts).set({ lastNotifiedAt: new Date(Date.now() - 61_000) }).where(eq(caregiverAlerts.id, alertId));
    expect(await sosService.renotifyPending()).toBeGreaterThanOrEqual(1);
    const [after] = await db.select().from(caregiverAlerts).where(eq(caregiverAlerts.id, alertId));
    expect(after!.notifyCount).toBe(2);

    const ack = await request.post(`/api/v1/sos/${alertId}/acknowledge`).set('Authorization', `Bearer ${caregiverToken}`);
    expect(ack.status).toBe(200);
    await db.update(caregiverAlerts).set({ lastNotifiedAt: new Date(Date.now() - 120_000) }).where(eq(caregiverAlerts.id, alertId));
    await sosService.renotifyPending();
    const [done] = await db.select().from(caregiverAlerts).where(eq(caregiverAlerts.id, alertId));
    expect(done!.notifyCount).toBe(2); // unchanged: acknowledged SOS is no longer re-notified
  });

  test('unlinked caregiver cannot acknowledge/resolve; patient cannot resolve own SOS', async () => {
    expect((await request.post(`/api/v1/sos/${alertId}/acknowledge`).set('Authorization', `Bearer ${strangerToken}`)).status).toBe(403);
    expect((await request.post(`/api/v1/sos/${alertId}/resolve`).set('Authorization', `Bearer ${patientToken}`).send({})).status).toBe(403);
    expect((await request.post(`/api/v1/sos/${alertId}/resolve`).set('Authorization', `Bearer ${strangerToken}`).send({})).status).toBe(403);
  });

  test('the coordinator / scheduler never auto-resolves an SOS', async () => {
    // A healthy patient → coordinator reconciles to LOW and would auto-resolve concerns.
    await coordinator.handleEvent(patientUsername, 'SCHEDULER_TICK', { role: 'system' });
    await schedulerService.markMissedDoses();
    const [row] = await getDb().select().from(caregiverAlerts).where(eq(caregiverAlerts.id, alertId));
    expect(row!.resolvedAt).toBeNull();
  });

  test('linked caregiver resolves; it leaves the active list', async () => {
    const res = await request.post(`/api/v1/sos/${alertId}/resolve`).set('Authorization', `Bearer ${caregiverToken}`).send({ note: 'Called, patient is fine' });
    expect(res.status).toBe(200);
    expect(res.body.alert.resolvedAt).toBeTruthy();
    expect(res.body.alert.resolvedBy).toContain('caregiver:');
    const active = await request.get('/api/v1/sos/active').set('Authorization', `Bearer ${caregiverToken}`);
    expect(active.body).toHaveLength(0);
    const events = await getDb().select().from(clinicalEvents).where(eq(clinicalEvents.patientUsername, patientUsername));
    expect(events.map((e) => e.eventType)).toEqual(expect.arrayContaining(['SOS_TRIGGERED', 'SOS_ACKNOWLEDGED', 'SOS_RESOLVED']));
  });

  test('doctor role can respond only to the endpoints they are allowed', async () => {
    const res = await request.get('/api/v1/sos/active').set('Authorization', `Bearer ${doctorToken}`);
    expect(res.status).toBe(200);
  });
});

describe('Scheduler — missed dose auto-marking', () => {
  test('parseSlotMinutes handles 12h and 24h formats', () => {
    expect(parseSlotMinutes('08:00 AM')).toBe(480);
    expect(parseSlotMinutes('12:00 AM')).toBe(0);
    expect(parseSlotMinutes('12:30 PM')).toBe(750);
    expect(parseSlotMinutes('8:15 pm')).toBe(20 * 60 + 15);
    expect(parseSlotMinutes('20:15')).toBe(20 * 60 + 15);
    expect(parseSlotMinutes('banana')).toBeNull();
  });

  let medId = '';
  beforeAll(async () => {
    const db = getDb();
    const [m] = await db.insert(medications).values({
      patientUsername, name: 'P5Warfarin', dosage: '5mg', nfcCode: `nfc-${run}`, criticality: 'critical',
    }).returning();
    medId = m!.id;
    await db.insert(medicationTimeSlots).values({ medicationId: medId, slot: 'Morning', time: '08:00 AM' });
  });

  const at = (h: number, m: number) => { const d = new Date(); d.setHours(h, m, 0, 0); return d; };
  const mine = (changed: string[]) => changed.includes(patientUsername);

  test('inside the grace period nothing is marked', async () => {
    expect(mine(await schedulerService.markMissedDoses(at(8, 30)))).toBe(false);
    const logs = await getDb().select().from(adherenceLogs).where(eq(adherenceLogs.medicationId, medId));
    expect(logs).toHaveLength(0);
  });

  test('after the grace period an absent log becomes missed — exactly once (idempotent)', async () => {
    expect(mine(await schedulerService.markMissedDoses(at(9, 1)))).toBe(true);
    const logs = await getDb().select().from(adherenceLogs).where(and(eq(adherenceLogs.medicationId, medId), eq(adherenceLogs.date, today())));
    expect(logs).toHaveLength(1);
    expect(logs[0]!.status).toBe('missed');
    // A later pass must not add another log nor re-flag the patient.
    expect(mine(await schedulerService.markMissedDoses(at(10, 0)))).toBe(false);
    const again = await getDb().select().from(adherenceLogs).where(eq(adherenceLogs.medicationId, medId));
    expect(again).toHaveLength(1);
  });

  test('a dose already taken is never overwritten', async () => {
    const db = getDb();
    await db.update(adherenceLogs).set({ status: 'taken' }).where(eq(adherenceLogs.medicationId, medId));
    expect(mine(await schedulerService.markMissedDoses(at(23, 0)))).toBe(false);
    const [log] = await db.select().from(adherenceLogs).where(eq(adherenceLogs.medicationId, medId));
    expect(log!.status).toBe('taken');
    await db.update(adherenceLogs).set({ status: 'missed' }).where(eq(adherenceLogs.medicationId, medId)); // restore for next block
  });

  describe('Coordinator — one open concern, reconciled', () => {
    const concern = async () => (await getDb().select().from(caregiverAlerts).where(and(
      eq(caregiverAlerts.patientUsername, patientUsername), eq(caregiverAlerts.triggerType, 'HIGH_RISK_COMBINATION'),
    )));

    beforeAll(async () => {
      await getDb().delete(caregiverAlerts).where(and(
        eq(caregiverAlerts.patientUsername, patientUsername), eq(caregiverAlerts.triggerType, 'HIGH_RISK_COMBINATION'),
      ));
    });

    test('a missed critical medication raises, escalates if worsened, and keeps a single open concern', async () => {
      const r1 = await coordinator.handleEvent(patientUsername, 'DOSE_MISSED', { role: 'system' });
      expect(r1?.action).toBe('raised');
      const r2 = await coordinator.handleEvent(patientUsername, 'DOSE_MISSED', { role: 'system' });
      expect(r2?.action).toBe('quiet_update');
      const rows = await concern();
      expect(rows).toHaveLength(1);
      expect(['HIGH', 'CRITICAL']).toContain(rows[0]!.severity);
      expect(rows[0]!.resolvedAt).toBeNull();
    });

    test('once the dose is taken and the patient checks in, the concern auto-resolves', async () => {
      const db = getDb();
      await db.update(adherenceLogs).set({ status: 'taken' }).where(eq(adherenceLogs.medicationId, medId));
      await db.insert(wellnessCheckins).values({ patientUsername, date: today(), mood: 'Good', painLevel: 0, symptoms: [] });
      const r = await coordinator.handleEvent(patientUsername, 'DOSE_CONFIRMED', { role: 'patient' });
      expect(r?.action).toBe('auto_resolved');
      const rows = await concern();
      expect(rows[0]!.resolvedAt).not.toBeNull();
      expect(rows[0]!.resolvedBy).toBe('system:auto-resolved');
    });
  });
});

describe('Offline-queue idempotency (X-Client-Uuid)', () => {
  test('a replayed wellness check-in with the same client UUID is not processed twice', async () => {
    const body = { patientUsername, mood: 'Fair', sleepQuality: 'Good', appetite: 'Normal', painLevel: 8, symptoms: [] };
    const id = `ck-${run}-bbbbbbbb`;
    const first = await request.post('/api/v1/wellness').set('Authorization', `Bearer ${patientToken}`).set('X-Client-Uuid', id).send(body);
    expect(first.status).toBe(201);
    const second = await request.post('/api/v1/wellness').set('Authorization', `Bearer ${patientToken}`).set('X-Client-Uuid', id).send(body);
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBe(true);
    const events = await getDb().select().from(clinicalEvents).where(and(
      eq(clinicalEvents.patientUsername, patientUsername), eq(clinicalEvents.eventType, 'CHECKIN_SUBMITTED'),
    ));
    expect(events).toHaveLength(1); // coordinator ran once, not twice
    const legacyDupes = await getDb().select().from(caregiverAlerts).where(and(
      eq(caregiverAlerts.patientUsername, patientUsername), eq(caregiverAlerts.triggerType, 'WELLNESS_SYMPTOM_ALERT'),
    ));
    expect(legacyDupes).toHaveLength(0);
    const openConcerns = await getDb().select().from(caregiverAlerts).where(and(
      eq(caregiverAlerts.patientUsername, patientUsername), eq(caregiverAlerts.triggerType, 'HIGH_RISK_COMBINATION'),
    ));
    expect(openConcerns.some((c) => c.resolvedAt === null)).toBe(true);
  });
});

describe('Pre-Phase 6 Hardening — RBAC, Alert Resolve & Username Collisions', () => {
  test('unlinked caregiver is blocked (403) across medications, adherence, wellness, and risk; linked caregiver succeeds', async () => {
    for (const path of ['/api/v1/medications', '/api/v1/adherence', '/api/v1/wellness', '/api/v1/risk']) {
      const blocked = await request.get(`${path}?patientUsername=${patientUsername}`).set('Authorization', `Bearer ${strangerToken}`);
      expect(blocked.status).toBe(403);
      const allowed = await request.get(`${path}?patientUsername=${patientUsername}`).set('Authorization', `Bearer ${caregiverToken}`);
      expect(allowed.status).toBe(200);
    }
  });

  test('caregiver alert resolve endpoint enforces role/link and records ALERT_RESOLVED', async () => {
    const [openAlert] = await getDb().select().from(caregiverAlerts).where(and(
      eq(caregiverAlerts.patientUsername, patientUsername), eq(caregiverAlerts.triggerType, 'HIGH_RISK_COMBINATION'),
    ));
    expect(openAlert).toBeDefined();

    // Patient and unlinked caregiver cannot resolve
    expect((await request.post(`/api/v1/caregiver/alerts/${openAlert!.id}/resolve`).set('Authorization', `Bearer ${patientToken}`).send({})).status).toBe(403);
    expect((await request.post(`/api/v1/caregiver/alerts/${openAlert!.id}/resolve`).set('Authorization', `Bearer ${strangerToken}`).send({})).status).toBe(403);

    // Linked caregiver resolves
    const res = await request.post(`/api/v1/caregiver/alerts/${openAlert!.id}/resolve`)
      .set('Authorization', `Bearer ${caregiverToken}`)
      .send({ note: 'Checked on resident, pain subsided' });
    expect(res.status).toBe(200);
    expect(res.body.alert.resolvedAt).toBeTruthy();
    expect(res.body.alert.resolvedBy).toContain('caregiver:');
    expect(res.body.alert.caregiverAction).toBe('Checked on resident, pain subsided');

    const events = await getDb().select().from(clinicalEvents).where(and(
      eq(clinicalEvents.patientUsername, patientUsername), eq(clinicalEvents.eventType, 'ALERT_RESOLVED'),
    ));
    expect(events.length).toBeGreaterThanOrEqual(1);
  });

  test('two patients signing up with the exact same full name receive distinct patientUsernames', async () => {
    const res = await request.post('/api/v1/auth/signup').send({
      name: names.patient,
      email: `${names.patient}_dup${domain}`,
      password: 'SecurePass123!',
      role: 'patient',
    });
    expect(res.status).toBe(201);
    expect(res.body.user.patientUsername).not.toBe(patientUsername);
    expect(res.body.user.patientUsername.startsWith(`${patientUsername}-`)).toBe(true);
  });

  test('confirmIntake rejects mismatched NFC tag and does not double-decrement pills on repeat confirm', async () => {
    const db = getDb();
    const [med] = await db.insert(medications).values({
      patientUsername, name: 'Batch1Med', dosage: '10mg', nfcCode: `NFC-B1-${run}`, pillsRemaining: 30, criticality: 'medium',
    }).returning();
    await db.insert(medicationTimeSlots).values({ medicationId: med!.id, slot: 'Morning', time: '08:00 AM' });

    const wrong = await request.post(`/api/v1/medications/${med!.id}/confirm`)
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ slot: 'Morning', nfcTag: 'WRONG-TAG', confirmationMethod: 'nfc' });
    expect(wrong.status).toBe(400);

    const first = await request.post(`/api/v1/medications/${med!.id}/confirm`)
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ slot: 'Morning', nfcTag: `NFC-B1-${run}`, confirmationMethod: 'nfc' });
    expect(first.status).toBe(200);
    expect(first.body.medication.pillsRemaining).toBe(29);

    const repeat = await request.post(`/api/v1/medications/${med!.id}/confirm`)
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ slot: 'Morning', nfcTag: `NFC-B1-${run}`, confirmationMethod: 'nfc' });
    expect(repeat.status).toBe(200);
    expect(repeat.body.alreadyTaken).toBe(true);
    expect(repeat.body.medication.pillsRemaining).toBe(29);
  });

  test('DELETE /api/v1/notifications/token removes registered device push token', async () => {
    const token = `ExponentPushToken[test-${run}]`;
    const reg = await request.post('/api/v1/notifications/token')
      .set('Authorization', `Bearer ${caregiverToken}`)
      .send({ expoToken: token, platform: 'android' });
    expect(reg.status).toBe(200);

    const del = await request.delete('/api/v1/notifications/token')
      .set('Authorization', `Bearer ${caregiverToken}`)
      .send({ expoToken: token });
    expect(del.status).toBe(200);
    expect(del.body.success).toBe(true);
  });
});

describe('Batch 2 Hardening — Overnight Scheduler, Write IDORs, Directory Leaks & Admin Gating', () => {
  test('scheduler marks late-night dose (11:30 PM) missed after midnight grace wrap', async () => {
    const db = getDb();
    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000);
    const [nightMed] = await db.insert(medications).values({
      patientUsername, name: 'NightMed', dosage: '5mg', nfcCode: `NFC-NIGHT-${run}`, criticality: 'medium',
      createdAt: twoDaysAgo, updatedAt: twoDaysAgo,
    }).returning();
    await db.insert(medicationTimeSlots).values({ medicationId: nightMed!.id, slot: 'Night', time: '11:30 PM' });

    // 00:35 the next day → 11:30 PM + 60m = 00:30, so yesterday's Night dose is past grace
    const afterMidnight = new Date();
    afterMidnight.setHours(0, 35, 0, 0);
    const yesterday = new Date(afterMidnight);
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;

    const changed = await schedulerService.markMissedDoses(afterMidnight);
    expect(changed).toContain(patientUsername);
    const logs = await db.select().from(adherenceLogs).where(and(
      eq(adherenceLogs.medicationId, nightMed!.id), eq(adherenceLogs.date, yesterdayStr),
    ));
    expect(logs).toHaveLength(1);
    expect(logs[0]!.status).toBe('missed');
  });

  test('unlinked caregiver is blocked (403) on write IDORs and patient directories; linkCode is never leaked', async () => {
    expect((await request.get('/api/v1/auth/users?role=patient').set('Authorization', `Bearer ${strangerToken}`)).status).toBe(403);
    expect((await request.get('/api/v1/hospital/my-patients').set('Authorization', `Bearer ${strangerToken}`)).status).toBe(403);
    expect((await request.post('/api/v1/wellness').set('Authorization', `Bearer ${strangerToken}`).send({
      patientUsername, mood: 'Good', painLevel: 0, symptoms: [],
    })).status).toBe(403);
    expect((await request.post('/api/v1/hospital/select-doctor').set('Authorization', `Bearer ${strangerToken}`).send({
      patientUsername, doctorEmail: `p5doctor${run}${domain}`, doctorName: `p5doctor${run}`,
    })).status).toBe(403);

    // Assign patient to p5doctor so doctor is authorized to view this patient in scoped directory
    await request.post('/api/v1/hospital/select-doctor').set('Authorization', `Bearer ${patientToken}`).send({
      patientUsername, doctorEmail: `p5doctor${run}${domain}`, doctorName: `p5doctor${run}`,
    });

    // Doctor can list scoped patients, and linkCode must be stripped
    const dir = await request.get('/api/v1/auth/users?role=patient').set('Authorization', `Bearer ${doctorToken}`);
    expect(dir.status).toBe(200);
    const target = (dir.body as Array<Record<string, unknown>>).find((u) => u.patientUsername === patientUsername);
    expect(target).toBeDefined();
    expect(target!.linkCode).toBeUndefined();
  });

  test('PUT /api/v1/medications/:id rejects unknown internal fields (strict Zod validation)', async () => {
    const [med] = await getDb().select().from(medications).where(eq(medications.patientUsername, patientUsername)).limit(1);
    const bad = await request.put(`/api/v1/medications/${med!.id}`)
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({ patientUsername: 'hijacked' });
    expect(bad.status).toBe(400);
  });

  test('second uninvited hospital_admin signup is blocked → 403', async () => {
    const res = await request.post('/api/v1/auth/signup').send({
      name: `Rogue Admin ${run}`,
      email: `rogue_admin_${run}${domain}`,
      password: 'SecurePass123!',
      role: 'hospital_admin',
    });
    expect(res.status).toBe(403);
  });
});
