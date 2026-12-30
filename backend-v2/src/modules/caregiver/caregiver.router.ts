import { Router, Request, Response, NextFunction } from 'express';
import { getDb } from '../../db';
import {
  caregiverAlerts, alertFeedback, careHandoffs, safeCheckins, users, careLinks,
  patientDoctorAssignments, medications, medicationTimeSlots, adherenceLogs,
  wellnessCheckins, riskAssessments, clinicalEvents,
} from '../../db/schema';
import { eq, and, desc, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { careCircleService } from '../care-circle/care-circle.service';
import { recordClinicalEvent } from '../coordinator/coordinator.service';
import { notificationsService } from '../notifications/notifications.service';
import { authenticate, authorize } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { validateUuidParam } from '../../middleware/validateUuid';
import { getLocalClock, shiftDateStr } from '../../shared/timezone';
import { env } from '../../config/env';
import { recordAuditLog } from '../../shared/audit';
import { acknowledgeAlertSchema, resolveAlertSchema, alertFeedbackSchema } from '../../shared/schemas/wellness.schema';

const router = Router();

type FeedbackLabel = 'acted' | 'not_acted' | 'not_relevant';

async function upsertAlertFeedback(
  alert: typeof caregiverAlerts.$inferSelect,
  actor: { userId: string; role: string },
  label: FeedbackLabel,
  note?: string,
) {
  const db = getDb();
  const refEnd = alert.resolvedAt ?? alert.acknowledgedAt ?? new Date();
  const responseTimeMins = Math.max(0, Math.round((refEnd.getTime() - alert.createdAt.getTime()) / 60_000));

  const [feedback] = await db
    .insert(alertFeedback)
    .values({
      alertId: alert.id,
      patientUsername: alert.patientUsername,
      caregiverId: actor.userId,
      label,
      note: note?.trim() || null,
      alertSeverity: alert.severity,
      alertStrategy: alert.alertStrategy ?? 'SEND',
      triggerType: alert.triggerType,
      responseTimeMins,
      mlContextJson: alert.mlContextJson ?? null,
    })
    .onConflictDoUpdate({
      target: alertFeedback.alertId,
      set: {
        caregiverId: actor.userId,
        label,
        note: note?.trim() || null,
        responseTimeMins,
        mlContextJson: alert.mlContextJson ?? null,
      },
    })
    .returning();

  await db
    .update(caregiverAlerts)
    .set({ feedbackLabel: label })
    .where(eq(caregiverAlerts.id, alert.id));

  await recordClinicalEvent(
    alert.patientUsername,
    'ALERT_FEEDBACK_RECORDED',
    { role: actor.role, id: actor.userId },
    { alertId: alert.id, label, responseTimeMins },
  );

  return feedback;
}

// GET /api/v1/caregiver/alerts?patientUsername=john
router.get('/alerts', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { patientUsername } = req.query as { patientUsername?: string };
    if (!patientUsername?.trim()) { res.json([]); return; }
    await careCircleService.assertCanAccessPatient(req.user!, patientUsername);
    const db = getDb();
    const alerts = await db
      .select()
      .from(caregiverAlerts)
      .where(eq(caregiverAlerts.patientUsername, patientUsername.trim().toLowerCase()))
      .orderBy(desc(caregiverAlerts.createdAt));
    res.json(alerts);
  } catch (err) { next(err); }
});

const claimAlertSchema = z.object({
  note: z.string().trim().max(300).optional(),
});

const createHandoffSchema = z.object({
  patientUsername: z.string().trim().min(1).toLowerCase(),
  message: z.string().trim().min(2, 'Handoff message is required').max(500),
});

const safeLocationSchema = z.object({
  patientUsername: z.string().trim().min(1).toLowerCase().optional(),
  label: z.string().trim().min(2, 'Location label is required').max(120),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  accuracyMeters: z.number().min(0).max(50_000).nullable().optional(),
  note: z.string().trim().max(300).optional(),
});

// GET /api/v1/caregiver/refill-list — Phase 23 Unified Refill Shopping List across all linked patients
router.get('/refill-list', authenticate, authorize('caregiver', 'doctor'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    let linkedPatients: Array<{ id: string; name: string; patientUsername: string | null; timezone: string }> = [];

    if (req.user!.role === 'caregiver') {
      const links = await db
        .select({ patientId: careLinks.patientId })
        .from(careLinks)
        .where(eq(careLinks.caregiverId, req.user!.userId));
      const ids = links.map((l) => l.patientId);
      if (ids.length > 0) {
        linkedPatients = await db
          .select({ id: users.id, name: users.name, patientUsername: users.patientUsername, timezone: users.timezone })
          .from(users)
          .where(inArray(users.id, ids));
      }
    } else {
      const docEmail = req.user!.email.toLowerCase();
      const [allPats, assignments] = await Promise.all([
        db
          .select({ id: users.id, name: users.name, patientUsername: users.patientUsername, timezone: users.timezone, assignedDoctorEmail: users.assignedDoctorEmail })
          .from(users)
          .where(eq(users.role, 'patient')),
        db
          .select({ patientId: patientDoctorAssignments.patientId })
          .from(patientDoctorAssignments)
          .where(sql`lower(${patientDoctorAssignments.doctorEmail}) = ${docEmail}`),
      ]);
      const assignedSet = new Set(assignments.map((a) => a.patientId));
      linkedPatients = allPats.filter(
        (p) => assignedSet.has(p.id) || (p.assignedDoctorEmail ?? '').toLowerCase() === docEmail,
      );
    }

    const validPatients = linkedPatients.filter((p) => !!p.patientUsername);
    if (validPatients.length === 0) {
      res.json({ totalItems: 0, criticalCount: 0, items: [] });
      return;
    }

    const patByUsername = new Map(validPatients.map((p) => [p.patientUsername!.toLowerCase(), p]));
    const usernames = [...patByUsername.keys()];

    const activeMeds = await db
      .select()
      .from(medications)
      .where(and(inArray(medications.patientUsername, usernames), eq(medications.active, true)));

    const medIds = activeMeds.map((m) => m.id);
    const allSlots = medIds.length > 0
      ? await db.select().from(medicationTimeSlots).where(inArray(medicationTimeSlots.medicationId, medIds))
      : [];
    const slotCounts = new Map<string, number>();
    for (const s of allSlots) slotCounts.set(s.medicationId, (slotCounts.get(s.medicationId) ?? 0) + 1);

    const items = [];
    for (const med of activeMeds) {
      const pat = patByUsername.get(med.patientUsername.toLowerCase());
      if (!pat) continue;
      const pillsRemaining = med.pillsRemaining ?? 0;
      const dailyDoses = Math.max(1, slotCounts.get(med.id) ?? 1);
      const daysUntilRunOut = Math.floor(pillsRemaining / dailyDoses);
      const threshold = med.refillThreshold ?? 7;

      if (daysUntilRunOut > 10 && pillsRemaining > threshold) continue;

      const urgency: 'CRITICAL' | 'SOON' | 'UPCOMING' =
        daysUntilRunOut <= 3 ? 'CRITICAL' : daysUntilRunOut <= 7 ? 'SOON' : 'UPCOMING';
      const today = getLocalClock(new Date(), pat.timezone).dateStr;

      items.push({
        medicationId: med.id,
        patientUsername: med.patientUsername,
        patientName: pat.name,
        medicationName: med.name,
        dosage: med.dosage,
        pillsRemaining,
        dailyDoses,
        daysUntilRunOut,
        estimatedRunOutDate: shiftDateStr(today, daysUntilRunOut),
        suggestedRestockQty: Math.max(30, dailyDoses * 30),
        urgency,
      });
    }

    items.sort((a, b) => a.daysUntilRunOut - b.daysUntilRunOut || a.pillsRemaining - b.pillsRemaining);
    res.json({
      totalItems: items.length,
      criticalCount: items.filter((i) => i.urgency === 'CRITICAL').length,
      items,
    });
  } catch (err) { next(err); }
});

// GET /api/v1/caregiver/safe-location?patientUsername=john — Phase 23 non-emergency safe arrival history
router.get('/safe-location', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role === 'hospital_admin') {
      res.status(403).json({ error: 'Hospital admins do not have access to individual patient location check-ins.' });
      return;
    }
    const { patientUsername } = req.query as { patientUsername?: string };
    const target = (patientUsername || req.user!.patientUsername || '').trim().toLowerCase();
    if (!target) { res.json([]); return; }
    await careCircleService.assertCanAccessPatient(req.user!, target);

    const db = getDb();
    const rows = await db
      .select()
      .from(safeCheckins)
      .where(eq(safeCheckins.patientUsername, target))
      .orderBy(desc(safeCheckins.createdAt))
      .limit(20);
    res.json(rows);
  } catch (err) { next(err); }
});

// POST /api/v1/caregiver/safe-location — Phase 23 1-tap calm "I'm Safe Here" check-in (never red SOS)
router.post('/safe-location', authenticate, authorize('patient', 'caregiver'), validate(safeLocationSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = req.body as z.infer<typeof safeLocationSchema>;
    const target = (body.patientUsername || req.user!.patientUsername || '').trim().toLowerCase();
    await careCircleService.assertCanAccessPatient(req.user!, target);

    const db = getDb();
    const [checkin] = await db
      .insert(safeCheckins)
      .values({
        patientUsername: target,
        sharedByUserId: req.user!.userId,
        label: body.label,
        latitude: body.latitude ?? null,
        longitude: body.longitude ?? null,
        accuracyMeters: body.accuracyMeters ?? null,
        note: body.note ?? null,
      })
      .returning();

    await recordClinicalEvent(
      target,
      'SAFE_LOCATION_SHARED',
      { role: req.user!.role, id: req.user!.userId },
      { checkinId: checkin!.id, label: body.label, hasCoords: body.latitude != null && body.longitude != null },
    );

    const { caregivers } = await notificationsService.recipientsForPatient(target);
    if (caregivers.length > 0) {
      await notificationsService.sendToUsers(caregivers, {
        title: `📍 Safe check-in: ${target}`,
        body: `${body.label}${body.note ? ` — ${body.note}` : ''}`,
        channel: 'caregiver',
        data: { type: 'SAFE_LOCATION', patient: target, checkinId: checkin!.id },
      });
    }

    res.status(201).json({ success: true, checkin });
  } catch (err) { next(err); }
});

// POST /api/v1/caregiver/alerts/:id/claim — Phase 21: Caregiver claims an alert ("I've got this")
router.post('/alerts/:id/claim', authenticate, authorize('caregiver', 'doctor', 'hospital_admin'), validateUuidParam(), validate(claimAlertSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const [target] = await db.select().from(caregiverAlerts).where(eq(caregiverAlerts.id, req.params['id'] as string)).limit(1);
    if (!target) { res.status(404).json({ error: 'Alert not found.' }); return; }
    if (target.resolvedAt) { res.status(400).json({ error: 'Cannot claim an already-resolved alert.' }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, target.patientUsername);

    const [actor] = await db.select({ name: users.name }).from(users).where(eq(users.id, req.user!.userId)).limit(1);
    const claimerName = actor?.name ?? req.user!.email;
    const handoffNote = (req.body.note as string | undefined)?.trim() || `${claimerName} is handling this alert`;

    const [alert] = await db
      .update(caregiverAlerts)
      .set({
        claimedByUserId: req.user!.userId,
        claimedByName: claimerName,
        claimedAt: new Date(),
        handoffNote,
      })
      .where(eq(caregiverAlerts.id, target.id))
      .returning();

    await recordClinicalEvent(
      target.patientUsername,
      'ALERT_CLAIMED',
      { role: req.user!.role, id: req.user!.userId },
      { alertId: target.id, claimedByName: claimerName, handoffNote },
    );

    res.json({ success: true, alert });
  } catch (err) { next(err); }
});

// GET /api/v1/caregiver/handoffs?patientUsername=john — Phase 21 shared Care Circle handoff log
router.get('/handoffs', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role === 'hospital_admin') {
      res.status(403).json({ error: 'Hospital admins do not have access to individual Care Circle handoff logs.' });
      return;
    }
    const { patientUsername } = req.query as { patientUsername?: string };
    const target = (patientUsername || req.user!.patientUsername || '').trim().toLowerCase();
    if (!target) { res.json([]); return; }
    await careCircleService.assertCanAccessPatient(req.user!, target);

    const db = getDb();
    const rows = await db
      .select()
      .from(careHandoffs)
      .where(eq(careHandoffs.patientUsername, target))
      .orderBy(desc(careHandoffs.createdAt))
      .limit(30);
    res.json(rows);
  } catch (err) { next(err); }
});

// POST /api/v1/caregiver/handoffs — Phase 21 post a shared shift/care handoff note
router.post('/handoffs', authenticate, validate(createHandoffSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role === 'hospital_admin') {
      res.status(403).json({ error: 'Hospital admins cannot post to individual Care Circle handoff logs.' });
      return;
    }
    const { patientUsername, message } = req.body as { patientUsername: string; message: string };
    await careCircleService.assertCanAccessPatient(req.user!, patientUsername);

    const db = getDb();
    const [actor] = await db.select({ name: users.name }).from(users).where(eq(users.id, req.user!.userId)).limit(1);
    const authorName = actor?.name ?? req.user!.email;

    const [handoff] = await db
      .insert(careHandoffs)
      .values({
        patientUsername,
        authorUserId: req.user!.userId,
        authorName,
        authorRole: req.user!.role,
        message,
      })
      .returning();

    await recordClinicalEvent(
      patientUsername,
      'CARE_HANDOFF_POSTED',
      { role: req.user!.role, id: req.user!.userId },
      { handoffId: handoff!.id, authorName },
    );

    res.status(201).json({ success: true, handoff });
  } catch (err) { next(err); }
});

// POST /api/v1/caregiver/alerts/:id/acknowledge
router.post('/alerts/:id/acknowledge', authenticate, authorize('caregiver', 'doctor', 'hospital_admin'), validateUuidParam(), validate(acknowledgeAlertSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const [target] = await db.select().from(caregiverAlerts).where(eq(caregiverAlerts.id, req.params['id'] as string)).limit(1);
    if (!target) { res.status(404).json({ error: 'Alert not found.' }); return; }
    if (target.triggerType === 'SOS') { res.status(400).json({ error: 'Use /api/v1/sos/:id/acknowledge for SOS alerts.' }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, target.patientUsername);
    const [alert] = await db
      .update(caregiverAlerts)
      .set({
        acknowledged: true,
        acknowledgedAt: target.acknowledgedAt ?? new Date(),
        caregiverAction: req.body.action ?? 'Acknowledged & Contacted Resident',
      })
      .where(eq(caregiverAlerts.id, target.id))
      .returning();
    await recordClinicalEvent(target.patientUsername, 'ALERT_ACKNOWLEDGED', { role: req.user!.role, id: req.user!.userId }, { alertId: target.id });
    res.json({ success: true, alert });
  } catch (err) { next(err); }
});

// POST /api/v1/caregiver/alerts/:id/resolve
router.post('/alerts/:id/resolve', authenticate, authorize('caregiver', 'doctor', 'hospital_admin'), validateUuidParam(), validate(resolveAlertSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const [target] = await db.select().from(caregiverAlerts).where(eq(caregiverAlerts.id, req.params['id'] as string)).limit(1);
    if (!target) { res.status(404).json({ error: 'Alert not found.' }); return; }
    if (target.triggerType === 'SOS') { res.status(400).json({ error: 'Use /api/v1/sos/:id/resolve for SOS alerts.' }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, target.patientUsername);
    const note = (req.body.note as string | undefined)?.trim();
    const feedbackLabel = req.body.feedbackLabel as FeedbackLabel | undefined;

    const [alert] = await db
      .update(caregiverAlerts)
      .set({
        acknowledged: true,
        acknowledgedAt: target.acknowledgedAt ?? new Date(),
        resolvedAt: new Date(),
        resolvedBy: `${req.user!.role}:${req.user!.email}`,
        caregiverAction: note || target.caregiverAction || 'Resolved by caregiver',
        ...(feedbackLabel ? { feedbackLabel } : {}),
      })
      .where(eq(caregiverAlerts.id, target.id))
      .returning();

    await recordClinicalEvent(target.patientUsername, 'ALERT_RESOLVED', { role: req.user!.role, id: req.user!.userId }, { alertId: target.id, note });

    let feedback = null;
    if (feedbackLabel && alert) {
      feedback = await upsertAlertFeedback(alert, { userId: req.user!.userId, role: req.user!.role }, feedbackLabel, note);
    }

    res.json({ success: true, alert, feedback });
  } catch (err) { next(err); }
});

// POST /api/v1/caregiver/alerts/:id/feedback — record/update ML training label for a resolved alert
router.post('/alerts/:id/feedback', authenticate, authorize('caregiver', 'doctor', 'hospital_admin'), validateUuidParam(), validate(alertFeedbackSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const [target] = await db.select().from(caregiverAlerts).where(eq(caregiverAlerts.id, req.params['id'] as string)).limit(1);
    if (!target) { res.status(404).json({ error: 'Alert not found.' }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, target.patientUsername);
    if (!target.resolvedAt) {
      res.status(400).json({ error: 'Resolve the alert before recording caregiver feedback.' });
      return;
    }

    const label = req.body.label as FeedbackLabel;
    const note = req.body.note as string | undefined;
    const feedback = await upsertAlertFeedback(target, { userId: req.user!.userId, role: req.user!.role }, label, note);
    res.json({ success: true, feedback });
  } catch (err) { next(err); }
});

// GET /api/v1/caregiver/feedback-labels — export ML training labels for retraining
router.get('/feedback-labels', authenticate, authorize('doctor', 'hospital_admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const { patientUsername } = req.query as { patientUsername?: string };
    if (patientUsername?.trim()) {
      await careCircleService.assertCanAccessPatient(req.user!, patientUsername);
    } else if (req.user!.role !== 'hospital_admin') {
      res.status(403).json({ error: 'Specify a patientUsername you have access to, or use a hospital_admin account for global export.' });
      return;
    }

    const rows = patientUsername?.trim()
      ? await db
          .select()
          .from(alertFeedback)
          .where(eq(alertFeedback.patientUsername, patientUsername.trim().toLowerCase()))
          .orderBy(desc(alertFeedback.createdAt))
      : await db.select().from(alertFeedback).orderBy(desc(alertFeedback.createdAt)).limit(500);

    const counts = {
      acted: rows.filter((r) => r.label === 'acted').length,
      not_acted: rows.filter((r) => r.label === 'not_acted').length,
      not_relevant: rows.filter((r) => r.label === 'not_relevant').length,
    };
    res.json({ total: rows.length, counts, labels: rows });
  } catch (err) { next(err); }
});

// GET /api/v1/caregiver/ml/metrics — Admin-only proxy to ML service live model metrics & telemetry
router.get('/ml/metrics', authenticate, authorize('hospital_admin'), async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const feedbackRows = await db
      .select({ alertSeverity: alertFeedback.alertSeverity, label: alertFeedback.label })
      .from(alertFeedback);
    const eligibleFeedbackCount = feedbackRows.filter(
      (r) => r.alertSeverity === 'LOW' || r.alertSeverity === 'MEDIUM',
    ).length;

    if (!env.ML_SERVICE_URL) {
      res.json({
        status: 'ml_service_not_configured',
        eligibleFeedbackCount,
        ml: null,
      });
      return;
    }

    try {
      const mlRes = await fetch(`${env.ML_SERVICE_URL}/v1/metrics`, {
        method: 'GET',
        headers: {
          ...(env.ML_API_KEY ? { 'X-ML-Api-Key': env.ML_API_KEY } : {}),
        },
        signal: AbortSignal.timeout(Math.max(env.ML_SERVICE_TIMEOUT_MS, 8_000)),
      });
      if (!mlRes.ok) {
        res.json({
          status: 'offline',
          eligibleFeedbackCount,
          error: `ML metrics returned HTTP ${mlRes.status}`,
          ml: null,
        });
        return;
      }
      const mlJson = await mlRes.json();
      res.json({
        status: 'online',
        eligibleFeedbackCount,
        ml: mlJson,
      });
    } catch (fetchErr) {
      res.json({
        status: 'offline',
        eligibleFeedbackCount,
        error: (fetchErr as Error).message,
        ml: null,
      });
    }
  } catch (err) { next(err); }
});

// POST /api/v1/caregiver/ml/retrain — Admin-triggered closed-loop ML retraining from real caregiver feedback
router.post('/ml/retrain', authenticate, authorize('hospital_admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const feedbackRows = await db
      .select()
      .from(alertFeedback)
      .orderBy(desc(alertFeedback.createdAt))
      .limit(1000);

    // Only LOW/MEDIUM feedback is sent to ML (HIGH/CRITICAL never pass through ML)
    const eligible = feedbackRows.filter((r) => r.alertSeverity === 'LOW' || r.alertSeverity === 'MEDIUM');

    if (!env.ML_SERVICE_URL) {
      await recordAuditLog({ action: 'ML_MODEL_RETRAIN_SKIPPED', resourceType: 'ml_model', req });
      res.json({
        success: true,
        status: 'ml_service_not_configured',
        feedbackCount: eligible.length,
        message: 'ML_SERVICE_URL is not configured; feedback labels remain stored for the next retraining cycle.',
      });
      return;
    }

    const nowMs = Date.now();
    const payload = {
      feedback_samples: eligible.map((r) => {
        let ctx: Record<string, unknown> = {};
        if (r.mlContextJson) {
          try {
            ctx = JSON.parse(r.mlContextJson) as Record<string, unknown>;
          } catch {
            ctx = {};
          }
        }
        const ageDays = Math.max(0, Number(((nowMs - r.createdAt.getTime()) / 86_400_000).toFixed(2)));
        return {
          alertSeverity: r.alertSeverity,
          triggerType: typeof ctx.triggerType === 'string' ? ctx.triggerType : r.triggerType,
          label: r.label,
          responseTimeMins: r.responseTimeMins ?? null,
          ageDays,
          ...(typeof ctx.totalAlertsLast24h === 'number' ? { totalAlertsLast24h: ctx.totalAlertsLast24h } : {}),
          ...(typeof ctx.unacknowledgedAlerts === 'number' ? { unacknowledgedAlerts: ctx.unacknowledgedAlerts } : {}),
          ...(typeof ctx.lastAcknowledgedMinsAgo === 'number' ? { lastAcknowledgedMinsAgo: ctx.lastAcknowledgedMinsAgo } : {}),
          ...(typeof ctx.adherenceRate7Day === 'number' ? { adherenceRate7Day: ctx.adherenceRate7Day } : {}),
          ...(typeof ctx.adherenceRate30Day === 'number' ? { adherenceRate30Day: ctx.adherenceRate30Day } : {}),
          ...(typeof ctx.adherenceDelta === 'number' ? { adherenceDelta: ctx.adherenceDelta } : {}),
          ...(typeof ctx.missedDosesToday === 'number' ? { missedDosesToday: ctx.missedDosesToday } : {}),
          ...(typeof ctx.hourOfDay === 'number' ? { hourOfDay: ctx.hourOfDay } : {}),
          ...(typeof ctx.isQuietHours === 'boolean' ? { isQuietHours: ctx.isQuietHours } : {}),
          ...(typeof ctx.isWeekend === 'boolean' ? { isWeekend: ctx.isWeekend } : {}),
          ...(typeof ctx.caregiverActedRate30d === 'number' ? { caregiverActedRate30d: ctx.caregiverActedRate30d } : {}),
        };
      }),
    };

    try {
      const mlRes = await fetch(`${env.ML_SERVICE_URL}/v1/retrain`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(env.ML_API_KEY ? { 'X-ML-Api-Key': env.ML_API_KEY } : {}),
        },
        signal: AbortSignal.timeout(Math.max(env.ML_SERVICE_TIMEOUT_MS, 60_000)),
        body: JSON.stringify(payload),
      });
      const rawText = await mlRes.text();
      let mlJson: unknown = null;
      try {
        mlJson = rawText ? JSON.parse(rawText) : null;
      } catch {
        mlJson = { raw: rawText.slice(0, 400) };
      }
      if (!mlRes.ok) {
        res.status(502).json({ error: `ML retraining failed (HTTP ${mlRes.status})`, detail: mlJson });
        return;
      }
      await recordAuditLog({ action: 'ML_MODEL_RETRAINED', resourceType: 'ml_model', req });
      res.json({ success: true, status: 'retrained', feedbackCount: eligible.length, ml: mlJson });
    } catch (fetchErr) {
      res.status(503).json({
        error: 'ML service unreachable for retraining.',
        feedbackCount: eligible.length,
        detail: (fetchErr as Error).message,
      });
    }
  } catch (err) { next(err); }
});

// GET /api/v1/caregiver/patients/:patientUsername/detail — open care situation + timeline + alert history (Phase 6B)
router.get('/patients/:patientUsername/detail', authenticate, authorize('caregiver', 'doctor', 'hospital_admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const target = decodeURIComponent(req.params['patientUsername'] as string).trim().toLowerCase();
    await careCircleService.assertCanAccessPatient(req.user!, target);

    const [patient] = await db
      .select({
        id: users.id,
        name: users.name,
        patientUsername: users.patientUsername,
        phone: users.phone,
        assignedDoctorName: users.assignedDoctorName,
        timezone: users.timezone,
        age: users.age,
        weightKg: users.weightKg,
        egfr: users.egfr,
      })
      .from(users)
      .where(and(eq(users.role, 'patient'), eq(users.patientUsername, target)))
      .limit(1);

    if (!patient) { res.status(404).json({ error: `Patient "${target}" not found.` }); return; }

    const { dateStr: today } = getLocalClock(new Date(), patient.timezone);

    const [todayLogs, todayCheckinRows, riskRows, alerts, timeline] = await Promise.all([
      db.select().from(adherenceLogs).where(and(eq(adherenceLogs.patientUsername, target), eq(adherenceLogs.date, today))),
      db.select().from(wellnessCheckins).where(and(eq(wellnessCheckins.patientUsername, target), eq(wellnessCheckins.date, today))).limit(1),
      db.select().from(riskAssessments).where(eq(riskAssessments.patientUsername, target)).orderBy(desc(riskAssessments.evaluatedAt)).limit(1),
      db.select().from(caregiverAlerts).where(eq(caregiverAlerts.patientUsername, target)).orderBy(desc(caregiverAlerts.createdAt)).limit(30),
      db.select().from(clinicalEvents).where(eq(clinicalEvents.patientUsername, target)).orderBy(desc(clinicalEvents.createdAt)).limit(40),
    ]);

    const activeSos = alerts.find((a) => a.triggerType === 'SOS' && !a.resolvedAt) ?? null;
    const openConcern = alerts.find((a) => a.triggerType !== 'SOS' && !a.resolvedAt) ?? null;

    res.json({
      patient,
      openSituation: {
        activeSos,
        openConcern,
        riskAssessment: riskRows[0] ?? null,
      },
      today: {
        date: today,
        taken: todayLogs.filter((l) => l.status === 'taken').length,
        missed: todayLogs.filter((l) => l.status === 'missed').length,
        pending: todayLogs.filter((l) => l.status === 'pending').length,
        checkin: todayCheckinRows[0] ?? null,
      },
      alerts,
      timeline,
    });
  } catch (err) { next(err); }
});

export default router;
