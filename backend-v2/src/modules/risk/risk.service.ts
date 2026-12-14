import { getDb } from '../../db';
import { adherenceLogs, medications, wellnessCheckins, riskAssessments, caregiverAlerts, users } from '../../db/schema';
import { eq, and, gte, lte } from 'drizzle-orm';
import { evaluateRisk } from '@medcare/care-engine';
import type { AdherenceLogInput, MedicationInput } from '@medcare/care-engine';
import { getLocalClock, shiftDateStr } from '../../shared/timezone';

export const riskService = {
  async assess(patientUsername: string, dateOverride?: string) {
    if (!patientUsername?.trim()) {
      return {
        patientUsername: '',
        assessment: {
          riskLevel: 'LOW',
          riskScore: 0,
          riskFactors: ['No patient selected'],
          recommendation: 'Select a patient to assess risk.',
        },
      };
    }

    const db = getDb();
    const targetPatient = patientUsername.trim().toLowerCase();
    const [patientRow] = await db
      .select({ timezone: users.timezone, createdAt: users.createdAt })
      .from(users)
      .where(eq(users.patientUsername, targetPatient))
      .limit(1);

    const clock = getLocalClock(new Date(), patientRow?.timezone);
    const today = dateOverride || clock.dateStr;
    // Historical date assessments represent completed days (23:00), not the live clock hour
    const currentHour = dateOverride && dateOverride < clock.dateStr ? 23 : clock.hour;
    const cutoff7dStr = shiftDateStr(today, -6);
    const cutoff72hStr = shiftDateStr(today, -2);

    const [todayLogsRaw, medsRaw, recentCheckinsRaw, last7Logs] = await Promise.all([
      db.select().from(adherenceLogs).where(and(eq(adherenceLogs.patientUsername, targetPatient), eq(adherenceLogs.date, today))),
      db.select().from(medications).where(and(eq(medications.patientUsername, targetPatient), eq(medications.active, true))),
      db
        .select()
        .from(wellnessCheckins)
        .where(and(
          eq(wellnessCheckins.patientUsername, targetPatient),
          gte(wellnessCheckins.date, cutoff7dStr),
          lte(wellnessCheckins.date, today),
        )),
      db
        .select({ status: adherenceLogs.status, date: adherenceLogs.date })
        .from(adherenceLogs)
        .where(and(
          eq(adherenceLogs.patientUsername, targetPatient),
          gte(adherenceLogs.date, cutoff7dStr),
          lte(adherenceLogs.date, today),
        )),
    ]);

    const todayCheckin = recentCheckinsRaw.filter(c => c.date === today);

    // Multi-day context (Phase 9): rolling 72h missed doses + consecutive missed check-ins
    const missedDosesLast72h = last7Logs.filter(l => l.status === 'missed' && l.date >= cutoff72hStr).length;

    const checkinDates = new Set(recentCheckinsRaw.map(c => c.date));
    const signupDateStr = patientRow?.createdAt
      ? getLocalClock(patientRow.createdAt, patientRow.timezone).dateStr
      : today;
    const earliestCheckinDate = recentCheckinsRaw.reduce<string | null>(
      (min, c) => (!min || c.date < min ? c.date : min),
      null,
    );
    const activeSinceDate = earliestCheckinDate && earliestCheckinDate < signupDateStr
      ? earliestCheckinDate
      : signupDateStr;

    let consecutiveMissedCheckinDays = 0;
    if (!checkinDates.has(today)) {
      const startOffset = currentHour >= 12 ? 0 : -1;
      for (let offset = startOffset; offset >= -6; offset--) {
        const dayStr = shiftDateStr(today, offset);
        if (dayStr < activeSinceDate) break;
        if (checkinDates.has(dayStr)) break;
        consecutiveMissedCheckinDays++;
      }
    }

    // Map to care engine types
    const logsInput: AdherenceLogInput[] = todayLogsRaw.map(l => ({
      medicationId: l.medicationId ?? '',
      medicationName: l.medicationName,
      slot: l.slot,
      date: l.date,
      status: l.status as 'taken' | 'missed' | 'pending' | 'skipped',
      criticality: (medsRaw.find(m => m.id === l.medicationId)?.criticality ?? 'medium') as 'low' | 'medium' | 'high' | 'critical',
    }));

    const medsInput: MedicationInput[] = medsRaw.map(m => ({
      id: m.id,
      name: m.name,
      criticality: m.criticality as 'low' | 'medium' | 'high' | 'critical',
      pillsRemaining: m.pillsRemaining ?? 0,
      refillThreshold: m.refillThreshold ?? 7,
      active: m.active,
    }));

    const checkin = todayCheckin[0] ?? null;
    const checkinInput = checkin
      ? {
          mood: checkin.mood ?? undefined,
          painLevel: checkin.painLevel ?? 0,
          symptoms: checkin.symptoms ?? [],
          bpSystolic: checkin.bpSystolic ?? null,
          bpDiastolic: checkin.bpDiastolic ?? null,
          bloodGlucose: checkin.bloodGlucose ?? null,
          spo2: checkin.spo2 ?? null,
          heartRate: checkin.heartRate ?? null,
        }
      : null;

    // Run deterministic rule engine with multi-day rolling context
    const result = evaluateRisk({
      patientUsername: targetPatient,
      todayLogs: logsInput,
      medications: medsInput,
      todayCheckin: checkinInput,
      currentHour,
      today,
      missedDosesLast72h,
      consecutiveMissedCheckinDays,
    });

    // Compute real 7-day adherence rate (taken / (taken + missed)) in patient's calendar window
    const taken7 = last7Logs.filter(l => l.status === 'taken').length;
    const missed7 = last7Logs.filter(l => l.status === 'missed').length;
    const adherencePct7Days = taken7 + missed7 > 0 ? Math.round((taken7 / (taken7 + missed7)) * 100) : 100;

    // Persist live risk assessment only when not querying a historical dateOverride
    let assessment;
    if (dateOverride) {
      assessment = {
        patientUsername: targetPatient,
        riskLevel: result.riskLevel,
        riskScore: result.riskScore,
        missedDosesCount: result.missedDosesCount,
        criticalMedicationMissed: result.criticalMedicationMissed,
        missedCheckin: result.missedCheckin,
        adherencePct7Days,
        riskFactors: result.riskFactors,
        recommendation: result.recommendation,
        evaluatedAt: new Date(),
      };
    } else {
      const [upserted] = await db
        .insert(riskAssessments)
        .values({
          patientUsername: targetPatient,
          riskLevel: result.riskLevel,
          riskScore: result.riskScore,
          missedDosesCount: result.missedDosesCount,
          criticalMedicationMissed: result.criticalMedicationMissed,
          missedCheckin: result.missedCheckin,
          adherencePct7Days,
          riskFactors: result.riskFactors,
          recommendation: result.recommendation,
          evaluatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: riskAssessments.patientUsername,
          set: {
            riskLevel: result.riskLevel,
            riskScore: result.riskScore,
            missedDosesCount: result.missedDosesCount,
            criticalMedicationMissed: result.criticalMedicationMissed,
            missedCheckin: result.missedCheckin,
            adherencePct7Days,
            riskFactors: result.riskFactors,
            recommendation: result.recommendation,
            evaluatedAt: new Date(),
          },
        })
        .returning();
      assessment = upserted;
    }

    return {
      patientUsername: targetPatient,
      timezone: clock.timeZone,
      assessment,
      ruleEngineExplanation: {
        triggeredRules: result.triggeredRules,
        safetyRule: 'ML does NOT override safety-critical events (SOS & Critical Meds always SEND)',
        mlPrioritizationScope: 'ML may only influence delivery timing of LOW and MEDIUM alerts',
      },
    };
  },

  async simulateMissedEvent(patientUsername: string, dateOverride?: string) {
    const db = getDb();
    if (!patientUsername?.trim()) {
      throw Object.assign(new Error('Patient username is required.'), { statusCode: 400 });
    }
    const targetPatient = patientUsername.trim().toLowerCase();
    const [patientRow] = await db
      .select({ timezone: users.timezone })
      .from(users)
      .where(eq(users.patientUsername, targetPatient))
      .limit(1);
    const today = dateOverride || getLocalClock(new Date(), patientRow?.timezone).dateStr;

    // Find a high-criticality med, or any med
    const medsRaw = await db
      .select()
      .from(medications)
      .where(and(eq(medications.patientUsername, targetPatient), eq(medications.active, true)));

    const highMed = medsRaw.find(m => m.criticality === 'high' || m.criticality === 'critical') ?? medsRaw[0];

    if (!highMed) {
      throw Object.assign(new Error(`No medication found for patient ${targetPatient}`), { statusCode: 400 });
    }

    // Upsert/update safely so simulating on a day that already has a Morning log never crashes with 23505
    const [existingLog] = await db
      .select()
      .from(adherenceLogs)
      .where(and(
        eq(adherenceLogs.medicationId, highMed.id),
        eq(adherenceLogs.date, today),
        eq(adherenceLogs.slot, 'Morning'),
      ))
      .limit(1);

    let log;
    if (existingLog) {
      const [updated] = await db
        .update(adherenceLogs)
        .set({ status: 'missed', notes: 'Simulated missed dose event', updatedAt: new Date() })
        .where(eq(adherenceLogs.id, existingLog.id))
        .returning();
      log = updated;
    } else {
      const inserted = await db
        .insert(adherenceLogs)
        .values({
          patientUsername: targetPatient,
          medicationId: highMed.id,
          medicationName: highMed.name,
          scheduledTime: '08:00 AM',
          slot: 'Morning',
          date: today,
          status: 'missed',
          notes: 'Simulated missed dose event',
        })
        .onConflictDoNothing()
        .returning();
      if (inserted[0]) {
        log = inserted[0];
      } else {
        const [updated] = await db
          .update(adherenceLogs)
          .set({ status: 'missed', notes: 'Simulated missed dose event', updatedAt: new Date() })
          .where(and(
            eq(adherenceLogs.medicationId, highMed.id),
            eq(adherenceLogs.date, today),
            eq(adherenceLogs.slot, 'Morning'),
          ))
          .returning();
        log = updated;
      }
    }

    const [alert] = await db
      .insert(caregiverAlerts)
      .values({
        patientUsername: targetPatient,
        title: `CRITICAL ALERT: Missed ${highMed.name}`,
        message: `Patient (${targetPatient}) missed ${highMed.name} (${highMed.dosage}) scheduled at 08:00 AM. Combined with daily wellness delay.`,
        severity: 'HIGH',
        alertStrategy: 'SEND',
        triggerType: 'MISSED_MEDICATION',
        medicationName: highMed.name,
      })
      .returning();

    return { success: true, alert, log };
  },
};
