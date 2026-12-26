import { getDb } from '../../db';
import { adherenceLogs, alertFeedback, caregiverAlerts, clinicalEvents, careLinks, users } from '../../db/schema';
import { and, desc, eq, gt, gte, inArray, isNotNull, isNull, lte } from 'drizzle-orm';
import { env } from '../../config/env';
import { getLocalClock, shiftDateStr, weekdayShort } from '../../shared/timezone';
import { riskService } from '../risk/risk.service';
import { notificationsService } from '../notifications/notifications.service';
import { isWithinQuietHours } from '../notifications/digest.service';

export type CoordinatorEvent =
  | 'DOSE_CONFIRMED'
  | 'DOSE_MISSED'
  | 'DOSE_SKIPPED'
  | 'CHECKIN_SUBMITTED'
  | 'CHECKIN_MISSED'
  | 'CHECKIN_RESET'
  | 'SCHEDULER_TICK';

export type MlTriggerType =
  | 'MISSED_MEDICATION'
  | 'REFILL_NEEDED'
  | 'CHECKIN_MISSED'
  | 'HIGH_RISK_COMBINATION'
  | 'WELLNESS_SYMPTOM_ALERT';

export interface MlContextSnapshot {
  triggerType: MlTriggerType;
  totalAlertsLast24h: number;
  unacknowledgedAlerts: number;
  lastAcknowledgedMinsAgo: number | null;
  adherenceRate7Day: number;
  adherenceRate30Day: number;
  adherenceDelta: number;
  missedDosesToday: number;
  hourOfDay: number;
  isQuietHours: boolean;
  isWeekend: boolean;
  caregiverActedRate30d: number;
}

export interface MlTopFactor {
  factor: string;
  label: string;
  impact: number;
  direction: 'supports' | 'opposes';
}

export interface MlDecisionResult {
  strategy: 'SEND' | 'GROUP' | 'DEFER';
  confidence: number | null;
  reasoning: string | null;
  topFactorsJson: string | null;
}

const RANK: Record<string, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };

/**
 * Infer the specific clinical trigger category for ML prioritization while keeping the
 * persisted open-concern row's DB triggerType='HIGH_RISK_COMBINATION' for reconciliation uniqueness.
 */
export function inferMlTriggerType(event?: CoordinatorEvent, riskFactors?: string[] | null): MlTriggerType {
  const joined = (riskFactors ?? []).join(' ').toLowerCase();
  const hasMissedDose = /missed.*dose|adherence|medication/.test(joined);
  const hasRefill = /refill|pill.*remaining|low supply/.test(joined);
  const hasCheckinMissed = /missed.*check-?in|no.*check-?in|check-?in.*overdue/.test(joined);
  const hasSymptoms = /pain|mood|sleep|symptom|blood pressure|glucose|spo2|heart rate|vital/.test(joined);

  const activeCategories = [hasMissedDose, hasRefill, hasCheckinMissed, hasSymptoms].filter(Boolean).length;
  if (activeCategories >= 2) return 'HIGH_RISK_COMBINATION';
  if (hasCheckinMissed || event === 'CHECKIN_MISSED') return 'CHECKIN_MISSED';
  if (hasSymptoms || event === 'CHECKIN_SUBMITTED') return 'WELLNESS_SYMPTOM_ALERT';
  if (hasRefill) return 'REFILL_NEEDED';
  if (hasMissedDose || event === 'DOSE_MISSED' || event === 'DOSE_SKIPPED') return 'MISSED_MEDICATION';
  return 'HIGH_RISK_COMBINATION';
}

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
      return await coordinator.reconcile(patient, assessment, event);
    } catch (err) {
      // The coordinator must never break the originating request (dose confirm, check-in, …).
      console.error(`Coordinator failed for ${patient}/${event}:`, (err as Error).message);
      return null;
    }
  },

  async reconcile(
    patient: string,
    assessment: { riskLevel: string; riskScore: number; missedDosesCount?: number | null; adherencePct7Days?: number | null; riskFactors: string[] | null; recommendation: string | null },
    event?: CoordinatorEvent,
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
    const inferredTrigger = inferMlTriggerType(event, assessment.riskFactors);
    const mlContext = await coordinator.captureMlContext(
      patient,
      assessment.missedDosesCount ?? 0,
      assessment.adherencePct7Days ?? 100,
      inferredTrigger,
    );
    const mlContextJson = JSON.stringify(mlContext);
    const decision = await coordinator.decideStrategyWithExplanation(
      patient,
      severity,
      assessment.missedDosesCount ?? 0,
      assessment.adherencePct7Days ?? 100,
      mlContext,
    );
    const strategy = decision.strategy;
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
        mlConfidence: decision.confidence,
        mlReasoning: decision.reasoning,
        mlTopFactorsJson: decision.topFactorsJson,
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
        mlConfidence: decision.confidence ?? open.mlConfidence,
        mlReasoning: decision.reasoning ?? open.mlReasoning,
        mlTopFactorsJson: decision.topFactorsJson ?? open.mlTopFactorsJson,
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

  async captureMlContext(
    patient: string,
    missedDosesToday: number,
    adherenceRate7Day = 100,
    triggerType: MlTriggerType = 'HIGH_RISK_COMBINATION',
  ): Promise<MlContextSnapshot> {
    const db = getDb();
    const now = new Date();
    const since24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const since30d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const [patientRow] = await db
      .select({ id: users.id, timezone: users.timezone })
      .from(users)
      .where(eq(users.patientUsername, patient))
      .limit(1);

    const localClock = getLocalClock(now, patientRow?.timezone);
    const cutoff30dStr = shiftDateStr(localClock.dateStr, -29);
    const dayShort = weekdayShort(localClock.dateStr);
    const isWeekend = dayShort === 'Sat' || dayShort === 'Sun';

    // Aggregate caregiver alert fatigue, quiet hours, and 30d feedback action rate across linked caregiver(s)
    let fatigueScopeUsernames: string[] = [patient];
    let cgIds: string[] = [];
    if (patientRow?.id) {
      const linksForPatient = await db
        .select({ caregiverId: careLinks.caregiverId })
        .from(careLinks)
        .where(eq(careLinks.patientId, patientRow.id));
      cgIds = linksForPatient.map((l) => l.caregiverId);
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

    const [recent, lastAckRow, logs30d, caregiverPrefs, feedback30d] = await Promise.all([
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
      db
        .select({ status: adherenceLogs.status })
        .from(adherenceLogs)
        .where(and(
          eq(adherenceLogs.patientUsername, patient),
          gte(adherenceLogs.date, cutoff30dStr),
          lte(adherenceLogs.date, localClock.dateStr),
        )),
      cgIds.length > 0
        ? db
            .select({
              quietHoursEnabled: users.quietHoursEnabled,
              quietHoursStart: users.quietHoursStart,
              quietHoursEnd: users.quietHoursEnd,
              timezone: users.timezone,
            })
            .from(users)
            .where(inArray(users.id, cgIds))
        : Promise.resolve([]),
      cgIds.length > 0
        ? db
            .select({ label: alertFeedback.label })
            .from(alertFeedback)
            .where(and(inArray(alertFeedback.caregiverId, cgIds), gt(alertFeedback.createdAt, since30d)))
        : db
            .select({ label: alertFeedback.label })
            .from(alertFeedback)
            .where(and(eq(alertFeedback.patientUsername, patient), gt(alertFeedback.createdAt, since30d))),
    ]);

    const hourOfDay = localClock.hour;
    const lastAckAt = lastAckRow[0]?.acknowledgedAt;
    const lastAcknowledgedMinsAgo = lastAckAt
      ? Math.max(0, Math.round((now.getTime() - lastAckAt.getTime()) / 60_000))
      : null;

    // 30-day adherence trend (matches 7-day calculation: taken / (taken + missed))
    const taken30 = logs30d.filter((l) => l.status === 'taken').length;
    const missed30 = logs30d.filter((l) => l.status === 'missed').length;
    const adherenceRate30Day = taken30 + missed30 > 0
      ? Math.round((taken30 / (taken30 + missed30)) * 100)
      : adherenceRate7Day;
    const adherenceDelta = Math.max(-50, Math.min(50, Math.round((adherenceRate7Day - adherenceRate30Day) * 10) / 10));

    // Caregiver quiet hours: respect configured caregiver quiet windows; if multiple caregivers and one is awake, do not treat as quiet
    const enabledQuietPrefs = caregiverPrefs.filter((p) => p.quietHoursEnabled);
    const isQuietHours = enabledQuietPrefs.length > 0
      ? enabledQuietPrefs.every((p) => {
          const cgHour = getLocalClock(now, p.timezone).hour;
          return isWithinQuietHours(cgHour, p.quietHoursStart, p.quietHoursEnd);
        })
      : (hourOfDay < 7 || hourOfDay >= 22);

    // Bayesian-smoothed 30d caregiver action rate: Beta(alpha=2.75, beta=2.25) prior -> 0.55 cold-start
    const acted30d = feedback30d.filter((f) => f.label === 'acted').length;
    const caregiverActedRate30d = Number(((acted30d + 2.75) / (feedback30d.length + 5.0)).toFixed(4));

    return {
      triggerType,
      totalAlertsLast24h: recent.length,
      unacknowledgedAlerts: recent.filter((r) => !r.acknowledged).length,
      lastAcknowledgedMinsAgo,
      adherenceRate7Day,
      adherenceRate30Day,
      adherenceDelta,
      missedDosesToday,
      hourOfDay,
      isQuietHours,
      isWeekend,
      caregiverActedRate30d,
    };
  },

  /**
   * Safety invariant: HIGH and CRITICAL concerns ALWAYS use 'SEND' and never consult ML.
   * For LOW and MEDIUM alerts, consult ML service (/v1/prioritize) and return strategy + explainability.
   */
  async decideStrategyWithExplanation(
    patient: string,
    severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL',
    missedDosesToday: number,
    adherenceRate7Day = 100,
    precomputedContext?: MlContextSnapshot,
  ): Promise<MlDecisionResult> {
    if (severity === 'HIGH' || severity === 'CRITICAL') {
      return {
        strategy: 'SEND',
        confidence: 1.0,
        reasoning: `Deterministic clinical rule engine: ${severity} alerts always send immediately (ML bypassed).`,
        topFactorsJson: null,
      };
    }
    if (!env.ML_SERVICE_URL || env.NODE_ENV === 'test') {
      return {
        strategy: 'GROUP',
        confidence: null,
        reasoning: 'Safe default: batched into caregiver digest while ML prioritization is offline.',
        topFactorsJson: null,
      };
    }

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
          triggerType: ctx.triggerType,
          totalAlertsLast24h: ctx.totalAlertsLast24h,
          unacknowledgedAlerts: ctx.unacknowledgedAlerts,
          lastAcknowledgedMinsAgo: ctx.lastAcknowledgedMinsAgo,
          adherenceRate7Day: ctx.adherenceRate7Day,
          adherenceRate30Day: ctx.adherenceRate30Day,
          adherenceDelta: ctx.adherenceDelta,
          missedDosesToday: ctx.missedDosesToday,
          hourOfDay: ctx.hourOfDay,
          isQuietHours: ctx.isQuietHours,
          isWeekend: ctx.isWeekend,
          caregiverActedRate30d: ctx.caregiverActedRate30d,
        }),
      });
      if (!res.ok) {
        return {
          strategy: 'GROUP',
          confidence: null,
          reasoning: 'Safe fallback: batched into caregiver digest (ML service unavailable).',
          topFactorsJson: null,
        };
      }
      const json = (await res.json()) as {
        recommendation?: 'SEND' | 'GROUP' | 'DEFER';
        confidence?: number;
        reasoning?: string;
        top_factors?: MlTopFactor[];
      };
      const strategy: 'SEND' | 'GROUP' | 'DEFER' =
        json.recommendation === 'SEND' || json.recommendation === 'DEFER' ? json.recommendation : 'GROUP';
      return {
        strategy,
        confidence: typeof json.confidence === 'number' ? json.confidence : null,
        reasoning: typeof json.reasoning === 'string' ? json.reasoning : null,
        topFactorsJson: Array.isArray(json.top_factors) && json.top_factors.length > 0
          ? JSON.stringify(json.top_factors)
          : null,
      };
    } catch {
      return {
        strategy: 'GROUP',
        confidence: null,
        reasoning: 'Safe fallback: batched into caregiver digest (ML service timeout).',
        topFactorsJson: null,
      };
    }
  },

  async decideStrategy(
    patient: string,
    severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL',
    missedDosesToday: number,
    adherenceRate7Day = 100,
    precomputedContext?: MlContextSnapshot,
  ): Promise<'SEND' | 'GROUP' | 'DEFER'> {
    const decision = await coordinator.decideStrategyWithExplanation(
      patient,
      severity,
      missedDosesToday,
      adherenceRate7Day,
      precomputedContext,
    );
    return decision.strategy;
  },
};
