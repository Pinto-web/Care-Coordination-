import { getDb } from '../../db';
import { adherenceLogs, medications, medicationTimeSlots, wellnessCheckins, riskAssessments, caregiverAlerts, users } from '../../db/schema';
import { eq, and, gte, lte, asc, inArray } from 'drizzle-orm';
import { evaluateRisk } from '@medcare/care-engine';
import type { AdherenceLogInput, MedicationInput } from '@medcare/care-engine';
import { env } from '../../config/env';
import { getLocalClock, shiftDateStr, weekdayShort } from '../../shared/timezone';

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

  /**
   * Phase 20: Daily 7–30 day adherence & vitals time-series for trend charts.
   */
  async getTrends(patientUsername: string, rawDays = 14) {
    const days = Math.max(7, Math.min(30, Math.floor(Number(rawDays) || 14)));
    const targetPatient = patientUsername.trim().toLowerCase();
    const db = getDb();

    const [patientRow] = await db
      .select({ timezone: users.timezone })
      .from(users)
      .where(eq(users.patientUsername, targetPatient))
      .limit(1);

    const clock = getLocalClock(new Date(), patientRow?.timezone);
    const today = clock.dateStr;
    const startDate = shiftDateStr(today, -(days - 1));

    const [logs, checkins] = await Promise.all([
      db
        .select({
          date: adherenceLogs.date,
          status: adherenceLogs.status,
        })
        .from(adherenceLogs)
        .where(and(
          eq(adherenceLogs.patientUsername, targetPatient),
          gte(adherenceLogs.date, startDate),
          lte(adherenceLogs.date, today),
        )),
      db
        .select({
          date: wellnessCheckins.date,
          mood: wellnessCheckins.mood,
          painLevel: wellnessCheckins.painLevel,
          bpSystolic: wellnessCheckins.bpSystolic,
          bpDiastolic: wellnessCheckins.bpDiastolic,
          bloodGlucose: wellnessCheckins.bloodGlucose,
          spo2: wellnessCheckins.spo2,
          heartRate: wellnessCheckins.heartRate,
        })
        .from(wellnessCheckins)
        .where(and(
          eq(wellnessCheckins.patientUsername, targetPatient),
          gte(wellnessCheckins.date, startDate),
          lte(wellnessCheckins.date, today),
        ))
        .orderBy(asc(wellnessCheckins.date)),
    ]);

    const logByDate = new Map<string, { taken: number; missed: number; skipped: number }>();
    for (const l of logs) {
      const bucket = logByDate.get(l.date) ?? { taken: 0, missed: 0, skipped: 0 };
      if (l.status === 'taken') bucket.taken += 1;
      else if (l.status === 'missed') bucket.missed += 1;
      else if (l.status === 'skipped') bucket.skipped += 1;
      logByDate.set(l.date, bucket);
    }

    const checkinByDate = new Map<string, typeof checkins[number]>();
    for (const c of checkins) {
      checkinByDate.set(c.date, c);
    }

    const points = [] as Array<{
      date: string;
      label: string;
      taken: number;
      missed: number;
      skipped: number;
      adherencePct: number | null;
      mood: string | null;
      painLevel: number | null;
      bpSystolic: number | null;
      bpDiastolic: number | null;
      bloodGlucose: number | null;
      spo2: number | null;
      heartRate: number | null;
    }>;

    let totalTaken = 0;
    let totalMissed = 0;
    let painSum = 0;
    let painCount = 0;
    let latestVitals: {
      date: string;
      bpSystolic: number | null;
      bpDiastolic: number | null;
      bloodGlucose: number | null;
      spo2: number | null;
      heartRate: number | null;
      painLevel: number | null;
    } | null = null;

    for (let offset = -(days - 1); offset <= 0; offset++) {
      const d = shiftDateStr(today, offset);
      const lb = logByDate.get(d);
      const taken = lb?.taken ?? 0;
      const missed = lb?.missed ?? 0;
      const skipped = lb?.skipped ?? 0;
      totalTaken += taken;
      totalMissed += missed;
      const adherencePct = taken + missed > 0 ? Math.round((taken / (taken + missed)) * 100) : null;

      const c = checkinByDate.get(d);
      const painLevel = c?.painLevel ?? null;
      if (painLevel !== null) {
        painSum += painLevel;
        painCount += 1;
      }
      if (c && (c.bpSystolic !== null || c.bloodGlucose !== null || c.spo2 !== null || c.heartRate !== null || c.painLevel !== null)) {
        latestVitals = {
          date: d,
          bpSystolic: c.bpSystolic ?? null,
          bpDiastolic: c.bpDiastolic ?? null,
          bloodGlucose: c.bloodGlucose ?? null,
          spo2: c.spo2 ?? null,
          heartRate: c.heartRate ?? null,
          painLevel: c.painLevel ?? null,
        };
      }

      points.push({
        date: d,
        label: d.slice(5), // MM-DD
        taken,
        missed,
        skipped,
        adherencePct,
        mood: c?.mood ?? null,
        painLevel,
        bpSystolic: c?.bpSystolic ?? null,
        bpDiastolic: c?.bpDiastolic ?? null,
        bloodGlucose: c?.bloodGlucose ?? null,
        spo2: c?.spo2 ?? null,
        heartRate: c?.heartRate ?? null,
      });
    }

    return {
      patientUsername: targetPatient,
      days,
      startDate,
      endDate: today,
      summary: {
        avgAdherencePct: totalTaken + totalMissed > 0 ? Math.round((totalTaken / (totalTaken + totalMissed)) * 100) : null,
        totalTaken,
        totalMissed,
        checkinDays: checkinByDate.size,
        avgPainLevel: painCount > 0 ? Number((painSum / painCount).toFixed(1)) : null,
        latestVitals,
      },
      points,
    };
  },

  /**
   * Phase 21: Proactive Refill Run-Out & 48-Hour Non-Adherence Forecast.
   */
  async getForecast(patientUsername: string) {
    const targetPatient = patientUsername.trim().toLowerCase();
    const db = getDb();

    const [patientRow] = await db
      .select({ timezone: users.timezone })
      .from(users)
      .where(eq(users.patientUsername, targetPatient))
      .limit(1);

    const clock = getLocalClock(new Date(), patientRow?.timezone);
    const today = clock.dateStr;
    const cutoff7d = shiftDateStr(today, -6);
    const cutoff30d = shiftDateStr(today, -29);
    const cutoff72h = shiftDateStr(today, -2);
    const dayShort = weekdayShort(today);
    const isWeekend = dayShort === 'Sat' || dayShort === 'Sun';

    const [activeMeds, logs30d, checkins7d] = await Promise.all([
      db
        .select()
        .from(medications)
        .where(and(eq(medications.patientUsername, targetPatient), eq(medications.active, true))),
      db
        .select({ date: adherenceLogs.date, status: adherenceLogs.status })
        .from(adherenceLogs)
        .where(and(
          eq(adherenceLogs.patientUsername, targetPatient),
          gte(adherenceLogs.date, cutoff30d),
          lte(adherenceLogs.date, today),
        )),
      db
        .select()
        .from(wellnessCheckins)
        .where(and(
          eq(wellnessCheckins.patientUsername, targetPatient),
          gte(wellnessCheckins.date, cutoff7d),
          lte(wellnessCheckins.date, today),
        )),
    ]);

    const medIds = activeMeds.map((m) => m.id);
    const slots = medIds.length > 0
      ? await db.select().from(medicationTimeSlots).where(inArray(medicationTimeSlots.medicationId, medIds))
      : [];
    const slotCounts = new Map<string, number>();
    for (const s of slots) slotCounts.set(s.medicationId, (slotCounts.get(s.medicationId) ?? 0) + 1);

    const refillForecast = activeMeds
      .map((m) => {
        const pillsRemaining = m.pillsRemaining ?? 0;
        const dailyDoses = Math.max(1, slotCounts.get(m.id) ?? 1);
        const daysUntilRunOut = Math.floor(pillsRemaining / dailyDoses);
        const urgency: 'CRITICAL' | 'SOON' | 'OK' =
          daysUntilRunOut <= 3 ? 'CRITICAL' : daysUntilRunOut <= 7 ? 'SOON' : 'OK';
        return {
          medicationId: m.id,
          name: m.name,
          dosage: m.dosage,
          pillsRemaining,
          dailyDoses,
          daysUntilRunOut,
          estimatedRunOutDate: shiftDateStr(today, daysUntilRunOut),
          urgency,
        };
      })
      .sort((a, b) => a.daysUntilRunOut - b.daysUntilRunOut);

    const logs7d = logs30d.filter((l) => l.date >= cutoff7d);
    const taken7 = logs7d.filter((l) => l.status === 'taken').length;
    const missed7 = logs7d.filter((l) => l.status === 'missed').length;
    const adherenceRate7Day = taken7 + missed7 > 0 ? Math.round((taken7 / (taken7 + missed7)) * 100) : 100;

    const taken30 = logs30d.filter((l) => l.status === 'taken').length;
    const missed30 = logs30d.filter((l) => l.status === 'missed').length;
    const adherenceRate30Day = taken30 + missed30 > 0 ? Math.round((taken30 / (taken30 + missed30)) * 100) : adherenceRate7Day;
    const adherenceDelta = adherenceRate7Day - adherenceRate30Day;
    const missedDosesLast72h = logs7d.filter((l) => l.status === 'missed' && l.date >= cutoff72h).length;

    const sortedCheckins = [...checkins7d].sort((a, b) => b.date.localeCompare(a.date));
    const recentPainLevel = sortedCheckins[0]?.painLevel ?? 0;
    const poorSleepDays7d = checkins7d.filter((c) => c.sleepQuality === 'Poor').length;
    const poorMoodDays7d = checkins7d.filter((c) => c.mood === 'Poor').length;
    const minDaysUntilRefill = refillForecast.length > 0 ? refillForecast[0]!.daysUntilRunOut : null;

    // Local calibrated fallback (identical formula to ml-service /v1/forecast-adherence)
    const computeLocalForecast = () => {
      const drivers: Array<{ factor: string; label: string; weight: number }> = [];
      const adhGap = Math.max(0, (90 - adherenceRate7Day) / 100) * 3.1;
      if (adhGap > 0.05) drivers.push({ factor: 'adherence_7d', label: `7-day adherence at ${adherenceRate7Day}%`, weight: Number(adhGap.toFixed(3)) });
      const trendDrop = Math.max(0, -adherenceDelta / 100) * 2.4;
      if (trendDrop > 0.05) drivers.push({ factor: 'adherence_delta', label: `Declining adherence (${adherenceDelta >= 0 ? '+' : ''}${adherenceDelta}% vs 30d)`, weight: Number(trendDrop.toFixed(3)) });
      const missed72 = Math.min(missedDosesLast72h, 6) * 0.55;
      if (missed72 > 0) drivers.push({ factor: 'missed_72h', label: `${missedDosesLast72h} missed dose(s) in last 72h`, weight: Number(missed72.toFixed(3)) });
      const painTerm = Math.max(0, (recentPainLevel - 3) / 7) * 1.15;
      if (painTerm > 0.05) drivers.push({ factor: 'pain', label: `Recent elevated pain (${recentPainLevel}/10)`, weight: Number(painTerm.toFixed(3)) });
      const sleepMood = Math.min(poorSleepDays7d, 5) * 0.22 + Math.min(poorMoodDays7d, 5) * 0.25;
      if (sleepMood > 0.05) drivers.push({ factor: 'wellness', label: `Poor sleep/mood days (${poorSleepDays7d + poorMoodDays7d} in 7d)`, weight: Number(sleepMood.toFixed(3)) });
      const polyTerm = Math.max(0, activeMeds.length - 4) * 0.16;
      if (polyTerm > 0.05) drivers.push({ factor: 'polypharmacy', label: `Polypharmacy (${activeMeds.length} active meds)`, weight: Number(polyTerm.toFixed(3)) });
      let refillTerm = 0;
      if (minDaysUntilRefill !== null) {
        if (minDaysUntilRefill <= 2) {
          refillTerm = 1.65;
          drivers.push({ factor: 'refill', label: `Supply runs out in ${minDaysUntilRefill} day(s)`, weight: 1.65 });
        } else if (minDaysUntilRefill <= 5) {
          refillTerm = 0.7;
          drivers.push({ factor: 'refill', label: `Low pill supply (${minDaysUntilRefill} days left)`, weight: 0.7 });
        }
      }
      const weekendTerm = isWeekend ? 0.25 : 0;
      if (weekendTerm > 0) drivers.push({ factor: 'weekend', label: 'Weekend routine disruption risk', weight: 0.25 });

      const logit = -2.15 + adhGap + trendDrop + missed72 + painTerm + sleepMood + polyTerm + refillTerm + weekendTerm;
      const prob = Number((1 / (1 + Math.exp(-Math.max(-20, Math.min(20, logit))))).toFixed(4));
      const riskLevel: 'LOW' | 'MODERATE' | 'HIGH' = prob >= 0.65 ? 'HIGH' : prob >= 0.35 ? 'MODERATE' : 'LOW';
      const recommendedAction =
        riskLevel === 'HIGH'
          ? 'Proactively check in with patient today, confirm pill organizer supply, and verify upcoming doses.'
          : riskLevel === 'MODERATE'
            ? 'Send a gentle check-in reminder and review low-supply medications before the next 48 hours.'
            : 'Routine adherence trajectory looks stable — no extra caregiver intervention needed.';
      drivers.sort((a, b) => b.weight - a.weight);
      return {
        riskProbability: prob,
        riskLevel,
        horizonHours: 48,
        source: 'local-fallback' as const,
        topDrivers: drivers.slice(0, 3),
        recommendedAction,
      };
    };

    let adherenceRisk48h: {
      riskProbability: number;
      riskLevel: 'LOW' | 'MODERATE' | 'HIGH';
      horizonHours: number;
      source: 'ml-service' | 'local-fallback';
      topDrivers: Array<{ factor: string; label: string; weight: number }>;
      recommendedAction: string;
    } = computeLocalForecast();

    if (env.ML_SERVICE_URL && env.NODE_ENV !== 'test') {
      try {
        const res = await fetch(`${env.ML_SERVICE_URL}/v1/forecast-adherence`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(env.ML_API_KEY ? { 'X-ML-Api-Key': env.ML_API_KEY } : {}),
          },
          signal: AbortSignal.timeout(env.ML_SERVICE_TIMEOUT_MS),
          body: JSON.stringify({
            patientUsername: targetPatient,
            adherenceRate7Day,
            adherenceDelta,
            missedDosesLast72h,
            recentPainLevel,
            poorSleepDays7d,
            poorMoodDays7d,
            isWeekend,
            activeMedicationCount: activeMeds.length,
            minDaysUntilRefill,
          }),
        });
        if (res.ok) {
          const ml = (await res.json()) as {
            risk_probability: number;
            risk_level: 'LOW' | 'MODERATE' | 'HIGH';
            horizon_hours?: number;
            top_drivers?: Array<{ factor: string; label: string; weight: number }>;
            recommended_action: string;
          };
          adherenceRisk48h = {
            riskProbability: ml.risk_probability,
            riskLevel: ml.risk_level,
            horizonHours: ml.horizon_hours ?? 48,
            source: 'ml-service',
            topDrivers: ml.top_drivers ?? [],
            recommendedAction: ml.recommended_action,
          };
        }
      } catch {
        // Keep calibrated local fallback
      }
    }

    return {
      patientUsername: targetPatient,
      asOfDate: today,
      refillForecast,
      urgentRefillsCount: refillForecast.filter((r) => r.urgency !== 'OK').length,
      adherenceRisk48h,
    };
  },
};
