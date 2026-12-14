import { eq } from 'drizzle-orm';
import { getDb } from '../../db';
import { users } from '../../db/schema';
import { getLocalClock, shiftDateStr, weekdayShort } from '../../shared/timezone';
import { adherenceRepository } from './adherence.repository';

export const adherenceService = {
  async getAdherence(patientUsername: string) {
    if (!patientUsername?.trim()) {
      return { logs: [], stats: { totalLogs: 0, takenLogs: 0, missedLogs: 0, pendingLogs: 0, adherenceRate: 100, streakDays: 0 }, last7Days: [] };
    }

    const pKey = patientUsername.trim().toLowerCase();
    const db = getDb();
    const [patient] = await db
      .select({ timezone: users.timezone })
      .from(users)
      .where(eq(users.patientUsername, pKey))
      .limit(1);

    const { dateStr: today } = getLocalClock(new Date(), patient?.timezone);
    const cutoffStr = shiftDateStr(today, -30);

    const [logs, streakLogs] = await Promise.all([
      adherenceRepository.findByPatient(pKey, 100),
      adherenceRepository.findByPatientSince(pKey, cutoffStr),
    ]);

    const totalLogs = logs.length;
    const takenLogs = logs.filter(l => l.status === 'taken').length;
    const missedLogs = logs.filter(l => l.status === 'missed').length;
    const pendingLogs = logs.filter(l => l.status === 'pending').length;

    const adherenceRate =
      takenLogs + missedLogs > 0
        ? Math.round((takenLogs / (takenLogs + missedLogs)) * 100)
        : 100;

    // Consecutive day streak (full 30-day window in patient's local timezone, no 100-row truncation)
    let streakDays = 0;
    for (let i = 0; i < 30; i++) {
      const dateStr = shiftDateStr(today, -i);
      const dayLogs = streakLogs.filter(l => l.date === dateStr);
      if (dayLogs.length > 0) {
        const dayTaken = dayLogs.filter(l => l.status === 'taken').length;
        if (dayTaken > 0 && dayTaken >= dayLogs.length) {
          streakDays++;
        } else if (i > 0 || dayLogs.some(l => l.status === 'missed')) {
          break;
        }
      } else if (i > 0) {
        break;
      }
    }

    // Last 7 days breakdown (patient-local calendar dates)
    const last7Days = [];
    for (let i = 6; i >= 0; i--) {
      const dateStr = shiftDateStr(today, -i);
      const dayLogs = streakLogs.filter(l => l.date === dateStr);
      const dayTaken = dayLogs.filter(l => l.status === 'taken').length;
      const dayTotal = dayLogs.length;
      last7Days.push({
        date: dateStr,
        dayName: weekdayShort(dateStr),
        taken: dayTaken,
        total: dayTotal,
        rate: dayTotal > 0 ? Math.round((dayTaken / dayTotal) * 100) : 0,
        hasDoses: dayTotal > 0,
      });
    }

    return {
      today,
      logs,
      stats: { totalLogs, takenLogs, missedLogs, pendingLogs, adherenceRate, streakDays },
      last7Days,
    };
  },
};
