import supertest from 'supertest';
import { eq, and, sql } from 'drizzle-orm';
import app from '../server';
import { getDb, closeDb } from '../db';
import {
  caregiverAlerts, alertFeedback, alertDeliveries, clinicalEvents, users,
} from '../db/schema';
import { digestService } from '../modules/notifications/digest.service';

const request = supertest(app);
const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const domain = '@phase6atest.dev';

const patientName = `p6apatient${run}`;
const patientUsername = patientName.toLowerCase();
let patientToken = '';
let caregiverToken = '';
let strangerToken = '';
let doctorToken = '';
let adminToken = '';

async function signup(name: string, role: string, extra: Record<string, unknown> = {}) {
  const res = await request.post('/api/v1/auth/signup').send({
    name, email: `${name}${domain}`, password: 'SecurePass123!', role, ...extra,
  });
  expect(res.status).toBe(201);
  return res.body.accessToken as string;
}

beforeAll(async () => {
  patientToken = await signup(patientName, 'patient');
  caregiverToken = await signup(`p6acare${run}`, 'caregiver');
  strangerToken = await signup(`p6astranger${run}`, 'caregiver');
  adminToken = await signup(`p6aadmin${run}`, 'hospital_admin');
  const codeRes = await request.post('/api/v1/hospital/generate-code').set('Authorization', `Bearer ${adminToken}`).send({});
  doctorToken = await signup(`p6adoc${run}`, 'doctor', { doctorCode: codeRes.body.doctorCode?.code });

  // Link caregiver to patient
  const lc = await request.get('/api/v1/care-circle/link-code').set('Authorization', `Bearer ${patientToken}`);
  await request.post('/api/v1/care-circle/link').set('Authorization', `Bearer ${caregiverToken}`).send({ code: lc.body.linkCode });
});

afterAll(async () => {
  const db = getDb();
  await db.delete(alertFeedback).where(eq(alertFeedback.patientUsername, patientUsername));
  await db.delete(caregiverAlerts).where(eq(caregiverAlerts.patientUsername, patientUsername));
  await db.delete(clinicalEvents).where(eq(clinicalEvents.patientUsername, patientUsername));
  await db.delete(users).where(sql`${users.email} like ${'%' + domain}`);
  await closeDb();
});

describe('Phase 6A — Alert Digest / Grouping Scheduler', () => {
  test('holds single fresh GROUP alert, then flushes when 2+ GROUP alerts accumulate (idempotent)', async () => {
    const db = getDb();
    const [a1] = await db.insert(caregiverAlerts).values({
      patientUsername,
      title: 'Refill Reminder: Aspirin',
      message: '5 pills left',
      severity: 'MEDIUM',
      alertStrategy: 'GROUP',
      triggerType: 'REFILL_NEEDED',
    }).returning();

    // Single fresh GROUP alert is held until window expires or a second alert arrives
    const early = await digestService.flushPendingDigests(new Date());
    expect(early.alertsFlushed).toBe(0);

    // Second GROUP alert triggers grouped digest flush
    const [a2] = await db.insert(caregiverAlerts).values({
      patientUsername,
      title: 'Refill Reminder: Vitamin D',
      message: '4 pills left',
      severity: 'MEDIUM',
      alertStrategy: 'GROUP',
      triggerType: 'REFILL_NEEDED',
    }).returning();

    const flushed = await digestService.flushPendingDigests(new Date());
    expect(flushed.patientsFlushed).toBe(1);
    expect(flushed.alertsFlushed).toBe(2);

    // Both alerts now have digestSentAt stamped and won't flush again
    const updated = await db.select().from(caregiverAlerts).where(eq(caregiverAlerts.patientUsername, patientUsername));
    expect(updated.find((r) => r.id === a1!.id)?.digestSentAt).not.toBeNull();
    expect(updated.find((r) => r.id === a2!.id)?.digestSentAt).not.toBeNull();

    const again = await digestService.flushPendingDigests(new Date());
    expect(again.alertsFlushed).toBe(0);

    // Digest delivery + clinical event recorded
    const deliveries = await db.select().from(alertDeliveries).where(and(
      eq(alertDeliveries.alertId, a1!.id), eq(alertDeliveries.channel, 'digest'),
    ));
    expect(deliveries.length).toBeGreaterThanOrEqual(1);

    const events = await db.select().from(clinicalEvents).where(and(
      eq(clinicalEvents.patientUsername, patientUsername), eq(clinicalEvents.eventType, 'DIGEST_FLUSHED'),
    ));
    expect(events.length).toBeGreaterThanOrEqual(1);
  });

  test('DEFER alert is held until max deferral window elapses, then flushed', async () => {
    const db = getDb();
    const [deferred] = await db.insert(caregiverAlerts).values({
      patientUsername,
      title: 'Routine Check-in Reminder',
      message: 'Low priority update',
      severity: 'LOW',
      alertStrategy: 'DEFER',
      triggerType: 'CHECKIN_MISSED',
    }).returning();

    // Within max deferral window (e.g. +40m < 120m default) -> still held
    const within = await digestService.flushPendingDigests(new Date(Date.now() + 40 * 60_000));
    expect(within.alertsFlushed).toBe(0);

    // Past max deferral window (+125m >= 120m) -> flushed
    const past = await digestService.flushPendingDigests(new Date(Date.now() + 125 * 60_000));
    expect(past.alertsFlushed).toBe(1);

    const [row] = await db.select().from(caregiverAlerts).where(eq(caregiverAlerts.id, deferred!.id));
    expect(row!.digestSentAt).not.toBeNull();
  });

  test('POST /api/v1/notifications/digest/flush restricts roles to hospital_admin and force-flushes pending digests', async () => {
    expect((await request.post('/api/v1/notifications/digest/flush').set('Authorization', `Bearer ${caregiverToken}`)).status).toBe(403);
    expect((await request.post('/api/v1/notifications/digest/flush').set('Authorization', `Bearer ${doctorToken}`)).status).toBe(403);
    const db = getDb();
    await db.insert(caregiverAlerts).values({
      patientUsername,
      title: 'Manual Flush Test',
      message: 'Pending digest item',
      severity: 'LOW',
      alertStrategy: 'DEFER',
      triggerType: 'CHECKIN_MISSED',
    });
    const res = await request.post('/api/v1/notifications/digest/flush').set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.alertsFlushed).toBeGreaterThanOrEqual(1);
  });
});

describe('Phase 6A — ML Training Label Collection', () => {
  let alertId = '';

  beforeAll(async () => {
    const [created] = await getDb().insert(caregiverAlerts).values({
      patientUsername,
      title: 'MEDIUM care concern',
      message: '1 scheduled medication missed',
      severity: 'MEDIUM',
      alertStrategy: 'GROUP',
      triggerType: 'HIGH_RISK_COMBINATION',
    }).returning();
    alertId = created!.id;
  });

  test('rejects feedback on an unresolved alert → 400', async () => {
    const res = await request.post(`/api/v1/caregiver/alerts/${alertId}/feedback`)
      .set('Authorization', `Bearer ${caregiverToken}`)
      .send({ label: 'acted' });
    expect(res.status).toBe(400);
  });

  test('resolving an alert with feedbackLabel stores ML training label & clinical event', async () => {
    const res = await request.post(`/api/v1/caregiver/alerts/${alertId}/resolve`)
      .set('Authorization', `Bearer ${caregiverToken}`)
      .send({ note: 'Called resident, dose taken', feedbackLabel: 'acted' });
    expect(res.status).toBe(200);
    expect(res.body.alert.feedbackLabel).toBe('acted');
    expect(res.body.feedback.label).toBe('acted');
    expect(res.body.feedback.alertSeverity).toBe('MEDIUM');
    expect(res.body.feedback.alertStrategy).toBe('GROUP');
    expect(typeof res.body.feedback.responseTimeMins).toBe('number');

    const events = await getDb().select().from(clinicalEvents).where(and(
      eq(clinicalEvents.patientUsername, patientUsername), eq(clinicalEvents.eventType, 'ALERT_FEEDBACK_RECORDED'),
    ));
    expect(events.length).toBeGreaterThanOrEqual(1);
  });

  test('feedback endpoint enforces link auth and allows updating feedback on resolved alert', async () => {
    expect((await request.post(`/api/v1/caregiver/alerts/${alertId}/feedback`)
      .set('Authorization', `Bearer ${strangerToken}`)
      .send({ label: 'not_relevant' })).status).toBe(403);

    const updated = await request.post(`/api/v1/caregiver/alerts/${alertId}/feedback`)
      .set('Authorization', `Bearer ${caregiverToken}`)
      .send({ label: 'not_relevant', note: 'False alarm' });
    expect(updated.status).toBe(200);
    expect(updated.body.feedback.label).toBe('not_relevant');

    // Still exactly 1 training label row (upserted by alertId)
    const rows = await getDb().select().from(alertFeedback).where(eq(alertFeedback.alertId, alertId));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.label).toBe('not_relevant');
  });

  test('GET /api/v1/caregiver/feedback-labels exports ML training dataset for doctors/admins only', async () => {
    expect((await request.get('/api/v1/caregiver/feedback-labels').set('Authorization', `Bearer ${caregiverToken}`)).status).toBe(403);

    const res = await request.get(`/api/v1/caregiver/feedback-labels?patientUsername=${patientUsername}`)
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.counts.not_relevant).toBe(1);
    expect(res.body.labels[0].alertId).toBe(alertId);
  });
});
