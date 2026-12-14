import { getDb } from '../../db';
import { caregiverAlerts, clinicalEvents, careLinks, users } from '../../db/schema';
import { and, desc, eq, gt, inArray, isNotNull, isNull } from 'drizzle-orm';
import { env } from '../../config/env';
import { getLocalClock } from '../../shared/timezone';
import { riskService } from '../risk/risk.service';
import { notificationsService } from '../notifications/notifications.service';

export type CoordinatorEvent =
  | 'DOSE_CONFIRMED'
  | 'DOSE_MISSED'
  | 'DOSE_SKIPPED'
  | 'CHECKIN_SUBMITTED'
  | 'CHECKIN_MISSED'
  | 'CHECKIN_RESET'
  | 'SCHEDULER_TICK';

const RANK: Record<string, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };

export async function recordClinicalEvent(
  patientUsername: string,
  eventType: string,
  actor?: { role?: string; id?: string },
  payload?: unknown,
) {
  const db = getDb();
  await db.insert(clinicalEvents).values({
    patientUsername: patientUsername.toLowerCase(),
    eventType,
    actorRole: actor?.role,
    actorId: actor?.id,
    payload: payload === undefined ? null : JSON.stringify(payload),
  });
}

/**
 * Central coordinator. Runs after every clinical state change:
 *   record event → run deterministic rules → persist risk → reconcile the ONE open concern → decide delivery.
 *
 * Reconciliation of the open concern (a HIGH_RISK_COMBINATION alert):
 *   risk LOW/none      → auto-resolve the concern
 *   risk rose          → update + escalate (push again)
 *   same level         → quiet update (no push unless promoted from held GROUP/DEFER to SEND)
 *   MEDIUM / LOW       → consult ML service (SEND to caregivers only, GROUP into digest, or DEFER); safe fallback GROUP
 * SOS alerts are never touched here — they only resolve via a caregiver.
 */
export const coordinator = {
  async handleEvent(patientUsername: string, event: CoordinatorEvent, actor?: { role?: string; id?: string }, payload?: unknown) {
    const patient = patientUsername.trim().toLowerCase();
    try {
      await recordClinicalEvent(patient, event, actor, payload);
      const { assessment } = (await riskService.assess(patient)) as { assessment: { riskLevel: string; riskScore: number; missedDosesCount?: number | null; adherencePct7Days?: number | null; riskFactors: string[] | null; recommendation: string | null } };
      return await coordinator.reconcile(patient, assessment);
    } catch (err) {
      // The coordinator must never break the originating request (dose confirm, check-in, …).
      console.error(`Coordinator failed for ${patient}/${event}:`, (err as Error).message);
      return null;
    }
  },

  async reconcile(
    patient: string,
    assessment: { riskLevel: string; riskScore: number; missedDosesCount?: number | null; adherencePct7Days?: number | null; riskFactors: string[] | null; recommendation: string | null },
  ) {
    const db = getDb();
    const level = assessment.riskLevel;

    const [open] = await db
      .select()
      .from(caregiverAlerts)
      .where(and(
        eq(caregiverAlerts.patientUsername, patient),
        eq(caregiverAlerts.triggerType, 'HIGH_RISK_COMBINATION'),
        isNull(caregiverAlerts.resolvedAt),
      ))
      .limit(1);

    // 1) Back to normal → auto-resolve.
    if (level === 'LOW') {
      if (open) {
        await db.update(caregiverAlerts)
          .set({ resolvedAt: new Date(), resolvedBy: 'system:auto-resolved', acknowledged: true })
          .where(eq(caregiverAlerts.id, open.id));
        await recordClinicalEvent(patient, 'ALERT_AUTO_RESOLVED', { role: 'system' }, { alertId: open.id });
        return { action: 'auto_resolved' as const, alertId: open.id };
      }
      return { action: 'none' as const };
    }

    const severity = level as 'MEDIUM' | 'HIGH' | 'CRITICAL';
    const mlContext = await coordinator.captureMlContext(
      patient,
      assessment.missedDosesCount ?? 0,
      assessment.adherencePct7Days ?? 100,
    );
    const mlContextJson = JSON.stringify(mlContext);
    const strategy = await coordinator.decideStrategy(patient, severity, assessment.missedDosesCount ?? 0, assessment.adherencePct7Days ?? 100, mlContext);
    const factors = (assessment.riskFactors ?? []).join('; ') || 'Risk factors detected';
    const message = `${factors}. ${assessment.recommendation ?? ''}`.trim();
    const title = `${severity} care concern for ${patient}`;

    // 2) No open concern → raise one (conflict-safe against concurrent coordinator calls).
    if (!open) {
      const inserted = await db.insert(caregiverAlerts).values({
        patientUsername: patient,
        title,
        message,
        severity,
        alertStrategy: strategy,
        triggerType: 'HIGH_RISK_COMBINATION',
        elderlyName: patient,
        mlContextJson,
      }).onConflictDoNothing().returning();

      if (inserted[0]) {
        await recordClinicalEvent(patient, 'ALERT_RAISED', { role: 'system' }, { alertId: inserted[0].id, severity });
        if (strategy === 'SEND') await coordinator.deliver(inserted[0].id, patient, title, message, severity);
        return { action: 'raised' as const, alertId: inserted[0].id };
      }

      // Concurrent request won the insert; re-read and quietly update.
      const [concurrentOpen] = await db
        .select()
        .from(caregiverAlerts)
        .where(and(
          eq(caregiverAlerts.patientUsername, patient),
          eq(caregiverAlerts.triggerType, 'HIGH_RISK_COMBINATION'),
          isNull(caregiverAlerts.resolvedAt),
        ))
        .limit(1);
      if (concurrentOpen) {
        await db.update(caregiverAlerts)
          .set({ title, message, severity, alertStrategy: strategy })
          .where(eq(caregiverAlerts.id, concurrentOpen.id));
        return { action: 'quiet_update' as const, alertId: concurrentOpen.id };
      }
      return { action: 'none' as const };
    }

    // 3) Risen → escalate; promoted from held GROUP/DEFER to SEND → deliver; otherwise quiet update.
    const rose = (RANK[severity] ?? 0) > (RANK[open.severity] ?? 0);
    const promotedToSend = strategy === 'SEND' && open.alertStrategy !== 'SEND' && !open.lastNotifiedAt;
    await db.update(caregiverAlerts)
      .set({
        title,
        message,
        severity,
        alertStrategy: strategy,
        mlContextJson: open.mlContextJson ?? mlContextJson,
        ...(rose ? { acknowledged: false, acknowledgedAt: null } : {}),
      })
      .where(eq(caregiverAlerts.id, open.id));
    if (rose) {
      await recordClinicalEvent(patient, 'ALERT_ESCALATED', { role: 'system' }, { alertId: open.id, from: open.severity, to: severity });
      if (strategy === 'SEND') await coordinator.deliver(open.id, patient, title, message, severity);
      return { action: 'escalated' as const, alertId: open.id };
    }
    if (promotedToSend) {
      await coordinator.deliver(open.id, patient, title, message, severity);
    }
    return { action: 'quiet_update' as const, alertId: open.id };
  },

  /** HIGH/CRITICAL go to caregivers (caregiver channel) and doctors (clinical channel); MEDIUM SEND goes to caregivers only. */
  async deliver(alertId: string, patient: string, title: string, body: string, severity: string) {
    const { caregivers, doctors } = await notificationsService.recipientsForPatient(patient);
    await notificationsService.sendToUsers(caregivers, { title, body, channel: 'caregiver', alertId, data: { patient, severity } });
    if (severity === 'HIGH' || severity === 'CRITICAL') {
      await notificationsService.sendToUsers(doctors, { title, body, channel: 'clinical', alertId, data: { patient, severity } });
    }
    const db = getDb();
    await db.update(caregiverAlerts).set({ lastNotifiedAt: new Date() }).where(inArray(caregiverAlerts.id, [alertId]));
  },

  async captureMlContext(patient: string, missedDosesToday: number, adherenceRate7Day = 100) {
    const db = getDb();
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const [patientRow] = await db
      .select({ id: users.id, timezone: users.timezone })
      .from(users)
      .where(eq(users.patientUsername, patient))
      .limit(1);

    // Aggregate caregiver alert fatigue across ALL patients monitored by this patient's linked caregiver(s)
    let fatigueScopeUsernames: string[] = [patient];
    if (patientRow?.id) {
      const linksForPatient = await db
        .select({ caregiverId: careLinks.caregiverId })
        .from(careLinks)
        .where(eq(careLinks.patientId, patientRow.id));
      const cgIds = linksForPatient.map((l) => l.caregiverId);
      if (cgIds.length > 0) {
        const peerLinks = await db
          .select({ patientId: careLinks.patientId })
          .from(careLinks)
          .where(inArray(careLinks.caregiverId, cgIds));
        const peerIds = Array.from(new Set(peerLinks.map((l) => l.patientId)));
        if (peerIds.length > 0) {
          const peerPatients = await db
            .select({ patientUsername: users.patientUsername })
            .from(users)
            .where(inArray(users.id, peerIds));
          const names = peerPatients
            .map((p) => p.patientUsername?.toLowerCase())
            .filter((u): u is string => !!u);
          if (names.length > 0) fatigueScopeUsernames = Array.from(new Set([patient, ...names]));
        }
      }
    }

    const [recent, lastAckRow] = await Promise.all([
      db
        .select({ acknowledged: caregiverAlerts.acknowledged })
        .from(caregiverAlerts)
        .where(and(inArray(caregiverAlerts.patientUsername, fatigueScopeUsernames), gt(caregiverAlerts.createdAt, since24h))),
      db
        .select({ acknowledgedAt: caregiverAlerts.acknowledgedAt })
        .from(caregiverAlerts)
        .where(and(
          inArray(caregiverAlerts.patientUsername, fatigueScopeUsernames),
          eq(caregiverAlerts.acknowledged, true),
          isNotNull(caregiverAlerts.acknowledgedAt),
        ))
        .orderBy(desc(caregiverAlerts.acknowledgedAt))
        .limit(1),
    ]);

    const hourOfDay = getLocalClock(new Date(), patientRow?.timezone).hour;
    const lastAckAt = lastAckRow[0]?.acknowledgedAt;
    const lastAcknowledgedMinsAgo = lastAckAt
      ? Math.max(0, Math.round((Date.now() - lastAckAt.getTime()) / 60_000))
      : null;

    return {
      totalAlertsLast24h: recent.length,
      unacknowledgedAlerts: recent.filter((r) => !r.acknowledged).length,
      lastAcknowledgedMinsAgo,
      adherenceRate7Day,
      missedDosesToday,
      hourOfDay,
    };
  },

  /**
   * Safety invariant: HIGH and CRITICAL concerns ALWAYS use 'SEND' and never consult ML.
   * For LOW and MEDIUM alerts, consult ML service (/v1/prioritize) with safe fallback to 'GROUP'.
   */
  async decideStrategy(
    patient: string,
    severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL',
    missedDosesToday: number,
    adherenceRate7Day = 100,
    precomputedContext?: {
      totalAlertsLast24h: number;
      unacknowledgedAlerts: number;
      lastAcknowledgedMinsAgo: number | null;
      adherenceRate7Day: number;
      missedDosesToday: number;
      hourOfDay: number;
    },
  ): Promise<'SEND' | 'GROUP' | 'DEFER'> {
    if (severity === 'HIGH' || severity === 'CRITICAL') return 'SEND';
    if (!env.ML_SERVICE_URL || env.NODE_ENV === 'test') return 'GROUP';

    try {
      const ctx = precomputedContext ?? await coordinator.captureMlContext(patient, missedDosesToday, adherenceRate7Day);

      const res = await fetch(`${env.ML_SERVICE_URL}/v1/prioritize`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(env.ML_API_KEY ? { 'X-ML-Api-Key': env.ML_API_KEY } : {}),
        },
        signal: AbortSignal.timeout(env.ML_SERVICE_TIMEOUT_MS),
        body: JSON.stringify({
          patientUsername: patient,
          alertSeverity: severity,
          triggerType: 'HIGH_RISK_COMBINATION',
          totalAlertsLast24h: ctx.totalAlertsLast24h,
          unacknowledgedAlerts: ctx.unacknowledgedAlerts,
          lastAcknowledgedMinsAgo: ctx.lastAcknowledgedMinsAgo,
          adherenceRate7Day: ctx.adherenceRate7Day,
          missedDosesToday: ctx.missedDosesToday,
          hourOfDay: ctx.hourOfDay,
        }),
      });
      if (!res.ok) return 'GROUP';
      const json = (await res.json()) as { recommendation?: 'SEND' | 'GROUP' | 'DEFER' };
      return json.recommendation === 'SEND' || json.recommendation === 'DEFER' ? json.recommendation : 'GROUP';
    } catch {
      return 'GROUP';
    }
  },
};
