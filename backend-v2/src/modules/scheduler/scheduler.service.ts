import { getDb, getPool } from '../../db';
import { adherenceLogs, clinicalEvents, medications, medicationTimeSlots, users, wellnessCheckins } from '../../db/schema';
import { and, eq, like } from 'drizzle-orm';
import { env } from '../../config/env';
import { getLocalClock } from '../../shared/timezone';
import { coordinator } from '../coordinator/coordinator.service';
import { sosService } from '../sos/sos.service';
import { notificationsService } from '../notifications/notifications.service';
import { digestService } from '../notifications/digest.service';

const ADVISORY_LOCK_KEY = 727_001; // single-flight across all API instances
const RECEIPT_INTERVAL_MS = 15 * 60 * 1000;

/** "08:00 AM" / "8:30 pm" / "20:15" → minutes since midnight (null if unparseable). */
export function parseSlotMinutes(time: string): number | null {
  const m = /^\s*(\d{1,2}):(\d{2})\s*(AM|PM)?\s*$/i.exec(time);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const mer = m[3]?.toUpperCase();
  if (mer === 'PM' && h < 12) h += 12;
  if (mer === 'AM' && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

export const schedulerService = {
  /**
   * Mark every dose whose grace period has expired and that is not taken as `missed`,
   * evaluated in each patient's own IANA timezone.
   * Idempotent: only pending/absent logs change, so re-running (or a second instance) is harmless.
   * Returns the patients whose state changed so the coordinator can re-evaluate them.
   */
  async markMissedDoses(now = new Date()): Promise<string[]> {
    const db = getDb();
    const changed = new Set<string>();

    const rows = await db
      .select({ med: medications, slot: medicationTimeSlots, patientTimezone: users.timezone })
      .from(medicationTimeSlots)
      .innerJoin(medications, eq(medications.id, medicationTimeSlots.medicationId))
      .leftJoin(users, eq(users.patientUsername, medications.patientUsername))
      .where(eq(medications.active, true));

    const ensureMissed = async (
      med: typeof medications.$inferSelect,
      slot: typeof medicationTimeSlots.$inferSelect,
      targetDate: string,
    ) => {
      const [log] = await db.select().from(adherenceLogs).where(and(
        eq(adherenceLogs.medicationId, med.id),
        eq(adherenceLogs.date, targetDate),
        eq(adherenceLogs.slot, slot.slot),
      )).limit(1);

      if (log) {
        if (log.status !== 'pending') return; // taken / missed / skipped — nothing to do
        if (log.snoozedUntil && log.snoozedUntil > now) return; // respect active patient snooze window
        const updated = await db.update(adherenceLogs)
          .set({ status: 'missed', notes: 'Auto-marked missed after grace period', updatedAt: new Date() })
          .where(and(eq(adherenceLogs.id, log.id), eq(adherenceLogs.status, 'pending')))
          .returning({ id: adherenceLogs.id });
        if (updated.length > 0) changed.add(med.patientUsername);
      } else {
        const inserted = await db.insert(adherenceLogs).values({
          patientUsername: med.patientUsername,
          medicationId: med.id,
          medicationName: med.name,
          scheduledTime: slot.time,
          slot: slot.slot,
          date: targetDate,
          status: 'missed',
          notes: 'Auto-marked missed after grace period',
        }).onConflictDoNothing().returning({ id: adherenceLogs.id });
        if (inserted.length > 0) changed.add(med.patientUsername);
      }
    };

    const clockCache = new Map<string, ReturnType<typeof getLocalClock>>();
    const clockFor = (tz?: string | null) => {
      const key = tz ?? '';
      let cached = clockCache.get(key);
      if (!cached) {
        cached = getLocalClock(now, tz);
        clockCache.set(key, cached);
      }
      return cached;
    };

    for (const { med, slot, patientTimezone } of rows) {
      const slotMin = parseSlotMinutes(slot.time);
      if (slotMin === null) continue;
      const deadlineMin = slotMin + env.DOSE_GRACE_MINUTES;
      const { dateStr: today, yesterdayStr: yesterday, minutesSinceMidnight: nowMin } = clockFor(patientTimezone);
      const medCreatedClock = med.createdAt ? getLocalClock(med.createdAt, patientTimezone) : null;

      // Normal same-day deadline (skip if med was created after this slot's deadline today)
      if (nowMin >= deadlineMin) {
        const createdAfterTodaySlot =
          Boolean(med.createdAt && med.createdAt <= now) &&
          medCreatedClock &&
          medCreatedClock.dateStr === today &&
          medCreatedClock.minutesSinceMidnight > deadlineMin;
        if (!createdAfterTodaySlot) {
          await ensureMissed(med, slot, today);
        }
      }

      // Overnight wrap: e.g. 11:15 PM + 60m grace = 00:15 next day -> mark yesterday's dose missed
      // Only apply if the medication already existed on yesterday's calendar date
      if (deadlineMin >= 1440 && nowMin + 1440 >= deadlineMin) {
        const existedYesterday = !medCreatedClock || medCreatedClock.dateStr <= yesterday;
        if (existedYesterday) {
          await ensureMissed(med, slot, yesterday);
        }
      }
    }
    return [...changed];
  },

  /**
   * Detect patients whose daily wellness check-in is overdue past 12:00 PM in their local timezone.
   * Idempotent: records at most one `WELLNESS_CHECKIN_MISSED` event per patient per local calendar date.
   * Returns list of `{ patientUsername, date }` for newly detected missed check-ins.
   */
  async markMissedCheckins(now = new Date()): Promise<Array<{ patientUsername: string; date: string }>> {
    const db = getDb();
    const patients = await db
      .select({ patientUsername: users.patientUsername, timezone: users.timezone })
      .from(users)
      .where(eq(users.role, 'patient'));

    const missed: Array<{ patientUsername: string; date: string }> = [];

    for (const p of patients) {
      if (!p.patientUsername) continue;
      const clock = getLocalClock(now, p.timezone);
      if (clock.hour < 12) continue;

      const [checkin] = await db
        .select({ id: wellnessCheckins.id })
        .from(wellnessCheckins)
        .where(and(
          eq(wellnessCheckins.patientUsername, p.patientUsername),
          eq(wellnessCheckins.date, clock.dateStr),
        ))
        .limit(1);
      if (checkin) continue;

      // Idempotency: check if CHECKIN_MISSED was already recorded for this patient + date
      const [alreadyLogged] = await db
        .select({ id: clinicalEvents.id })
        .from(clinicalEvents)
        .where(and(
          eq(clinicalEvents.patientUsername, p.patientUsername),
          eq(clinicalEvents.eventType, 'CHECKIN_MISSED'),
          like(clinicalEvents.payload, `%"date":"${clock.dateStr}"%`),
        ))
        .limit(1);
      if (alreadyLogged) continue;

      missed.push({ patientUsername: p.patientUsername, date: clock.dateStr });
    }
    return missed;
  },

  /** One scheduler pass. Guarded by a Postgres advisory lock so multiple API instances never double-run. */
  async tick() {
    const client = await getPool().connect();
    try {
      const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS locked', [ADVISORY_LOCK_KEY]);
      if (!rows[0]?.locked) return;
      try {
        // Run safety-critical SOS re-notification first and isolate every sub-task
        try {
          await sosService.renotifyPending();
        } catch (err) {
          console.error('⏱️  SOS re-notify failed:', (err as Error).message);
        }
        try {
          const patients = await schedulerService.markMissedDoses();
          for (const p of patients) await coordinator.handleEvent(p, 'DOSE_MISSED', { role: 'system' });
        } catch (err) {
          console.error('⏱️  markMissedDoses failed:', (err as Error).message);
        }
        try {
          const missedCheckins = await schedulerService.markMissedCheckins();
          for (const m of missedCheckins) {
            await coordinator.handleEvent(m.patientUsername, 'CHECKIN_MISSED', { role: 'system' }, { date: m.date });
          }
        } catch (err) {
          console.error('⏱️  markMissedCheckins failed:', (err as Error).message);
        }
        try {
          await digestService.flushPendingDigests();
        } catch (err) {
          console.error('⏱️  flushPendingDigests failed:', (err as Error).message);
        }
      } finally {
        await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]);
      }
    } finally {
      client.release();
    }
  },

  start() {
    if (!env.SCHEDULER_ENABLED || env.NODE_ENV === 'test') return () => undefined;
    const safe = (fn: () => Promise<unknown>, label: string) => () => { fn().catch((e) => console.error(`⏱️  ${label} failed:`, (e as Error).message)); };
    const tick = setInterval(safe(schedulerService.tick, 'scheduler tick'), env.SCHEDULER_TICK_SECONDS * 1000);
    const receipts = setInterval(safe(() => notificationsService.checkReceipts(), 'receipt check'), RECEIPT_INTERVAL_MS);
    safe(schedulerService.tick, 'scheduler tick')(); // run once on boot to catch up after downtime
    console.log(`⏱️  Scheduler started (tick ${env.SCHEDULER_TICK_SECONDS}s, grace ${env.DOSE_GRACE_MINUTES}m, SOS re-notify ${env.SOS_RENOTIFY_SECONDS}s)`);
    return () => { clearInterval(tick); clearInterval(receipts); };
  },
};
