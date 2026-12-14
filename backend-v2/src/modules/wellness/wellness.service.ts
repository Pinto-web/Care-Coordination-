import { getDb } from '../../db';
import { wellnessCheckins, users } from '../../db/schema';
import { eq, and, desc } from 'drizzle-orm';
import { getLocalClock, shiftDateStr } from '../../shared/timezone';
import type { WellnessCheckinInput } from '../../shared/schemas/wellness.schema';

async function getPatientTodayStr(patientUsername: string, dateOverride?: string): Promise<string> {
  if (dateOverride) return dateOverride;
  const db = getDb();
  const [patient] = await db
    .select({ timezone: users.timezone })
    .from(users)
    .where(eq(users.patientUsername, patientUsername))
    .limit(1);
  return getLocalClock(new Date(), patient?.timezone).dateStr;
}

export const wellnessService = {
  async getWellness(patientUsername: string, dateOverride?: string) {
    if (!patientUsername?.trim()) {
      return { isCheckedInToday: false, todayCheckin: null, history: [], streakDays: 0 };
    }

    const db = getDb();
    const cleanUsername = patientUsername.trim().toLowerCase();
    const today = await getPatientTodayStr(cleanUsername, dateOverride);

    const [todayCheckinResult, recentHistory] = await Promise.all([
      db.select().from(wellnessCheckins).where(and(eq(wellnessCheckins.patientUsername, cleanUsername), eq(wellnessCheckins.date, today))).limit(1),
      db.select().from(wellnessCheckins).where(eq(wellnessCheckins.patientUsername, cleanUsername)).orderBy(desc(wellnessCheckins.date)).limit(31),
    ]);

    const todayCheckin = todayCheckinResult[0] ?? null;

    // Calculate consecutive-day streak (up to 30 days) using DST-safe calendar math
    const historyDates = new Set(recentHistory.map(h => h.date));
    let streakDays = 0;
    let cursor = historyDates.has(today) ? today : shiftDateStr(today, -1);
    for (let i = 0; i < 30; i++) {
      if (historyDates.has(cursor)) {
        streakDays++;
        cursor = shiftDateStr(cursor, -1);
      } else {
        break;
      }
    }

    return { patientUsername: cleanUsername, isCheckedInToday: !!todayCheckin, todayCheckin, history: recentHistory.slice(0, 14), streakDays };
  },

  async submitWellness(input: WellnessCheckinInput) {
    const db = getDb();
    const cleanUsername = input.patientUsername.trim().toLowerCase();
    const today = await getPatientTodayStr(cleanUsername, input.date);

    const cleanSymptoms = (input.symptoms ?? []).filter(s => s?.trim());

    const hasHighPain = Number(input.painLevel) >= 7;
    const hasAcuteSymptom = cleanSymptoms.some(s => /shortness|chest|dizziness|faint|fall|severe/i.test(s));
    const isVeryUnwell = input.mood === 'Poor';
    const hasVitalConcern =
      (input.spo2 != null && input.spo2 <= 94) ||
      (input.bpSystolic != null && (input.bpSystolic >= 150 || input.bpSystolic < 90)) ||
      (input.bpDiastolic != null && input.bpDiastolic >= 95) ||
      (input.bloodGlucose != null && (input.bloodGlucose < 70 || input.bloodGlucose >= 200)) ||
      (input.heartRate != null && (input.heartRate < 50 || input.heartRate > 110));
    // Alert creation & push delivery are owned by coordinator.handleEvent('CHECKIN_SUBMITTED') via Rules R4 / R9 / R10.
    const alertGenerated = hasHighPain || hasAcuteSymptom || isVeryUnwell || hasVitalConcern;

    const vitalsPayload = {
      bpSystolic: input.bpSystolic ?? null,
      bpDiastolic: input.bpDiastolic ?? null,
      bloodGlucose: input.bloodGlucose ?? null,
      spo2: input.spo2 ?? null,
      heartRate: input.heartRate ?? null,
    };

    // Atomic upsert wellness check-in (one per patient per day)
    const [checkin] = await db
      .insert(wellnessCheckins)
      .values({
        patientUsername: cleanUsername,
        date: today,
        checkinTime: new Date(),
        mood: input.mood,
        symptoms: cleanSymptoms,
        sleepQuality: input.sleepQuality,
        appetite: input.appetite,
        painLevel: Number(input.painLevel) || 0,
        ...vitalsPayload,
        notes: input.notes?.trim() ?? '',
        alertGenerated,
      })
      .onConflictDoUpdate({
        target: [wellnessCheckins.patientUsername, wellnessCheckins.date],
        set: {
          checkinTime: new Date(),
          mood: input.mood,
          symptoms: cleanSymptoms,
          sleepQuality: input.sleepQuality,
          appetite: input.appetite,
          painLevel: Number(input.painLevel) || 0,
          ...vitalsPayload,
          notes: input.notes?.trim() ?? '',
          alertGenerated,
          updatedAt: new Date(),
        },
      })
      .returning();

    return { success: true, message: 'Daily wellness check-in recorded successfully!', checkin };
  },

  async resetWellness(patientUsername: string, dateOverride?: string) {
    const db = getDb();
    const cleanUsername = patientUsername.trim().toLowerCase();
    const today = await getPatientTodayStr(cleanUsername, dateOverride);
    await db.delete(wellnessCheckins).where(and(eq(wellnessCheckins.patientUsername, cleanUsername), eq(wellnessCheckins.date, today)));
    return { success: true, message: `Daily wellness check-in for ${today} reset successfully.` };
  },
};
