import { getDb } from '../../db';
import { caregiverAlerts, users } from '../../db/schema';
import { and, asc, inArray, isNull, sql } from 'drizzle-orm';
import { env } from '../../config/env';
import { getLocalClock } from '../../shared/timezone';
import { notificationsService } from './notifications.service';
import { recordClinicalEvent } from '../coordinator/coordinator.service';

export function isWithinQuietHours(hour: number, start: number, end: number): boolean {
  if (start === end) return false;
  return start > end ? (hour >= start || hour < end) : (hour >= start && hour < end);
}

export interface DigestFlushResult {
  patientsFlushed: number;
  alertsFlushed: number;
}

/**
 * Alert Digest & Grouping Service (Phase 6A).
 *
 * Holds GROUP and DEFER caregiver alerts (never HIGH/CRITICAL/SOS) and flushes them as a single
 * low-importance summary notification on the `digest` channel when:
 *   - 2+ GROUP alerts accumulate for the same patient, OR
 *   - the oldest GROUP alert exceeds DIGEST_WINDOW_MINUTES, OR
 *   - the oldest DEFER alert exceeds DIGEST_MAX_DEFER_MINUTES (max deferral cap), OR
 *   - force=true is requested via manual flush.
 */
export const digestService = {
  async flushPendingDigests(now = new Date(), options: { force?: boolean } = {}): Promise<DigestFlushResult> {
    const db = getDb();
    // Compute alert age inside PostgreSQL so TIMESTAMP WITHOUT TIME ZONE never skews against JS Date.
    const pending = await db
      .select({
        alert: caregiverAlerts,
        ageSeconds: sql<number>`EXTRACT(EPOCH FROM (now() - ${caregiverAlerts.createdAt}))::double precision`,
      })
      .from(caregiverAlerts)
      .where(and(
        inArray(caregiverAlerts.alertStrategy, ['GROUP', 'DEFER']),
        isNull(caregiverAlerts.digestSentAt),
        isNull(caregiverAlerts.resolvedAt),
      ))
      .orderBy(asc(caregiverAlerts.createdAt));

    if (pending.length === 0) return { patientsFlushed: 0, alertsFlushed: 0 };

    const callerOffsetSec = (now.getTime() - Date.now()) / 1000;

    // Group pending alerts by patient
    const byPatient = new Map<string, typeof pending>();
    for (const entry of pending) {
      const key = entry.alert.patientUsername.toLowerCase();
      const list = byPatient.get(key) ?? [];
      list.push(entry);
      byPatient.set(key, list);
    }

    const groupWindowSec = env.DIGEST_WINDOW_MINUTES * 60;
    const deferMaxSec = env.DIGEST_MAX_DEFER_MINUTES * 60;

    let patientsFlushed = 0;
    let alertsFlushed = 0;

    for (const [patient, entries] of byPatient.entries()) {
      const groupEntries = entries.filter((e) => e.alert.alertStrategy === 'GROUP');
      const deferEntries = entries.filter((e) => e.alert.alertStrategy === 'DEFER');

      const { caregivers } = await notificationsService.recipientsForPatient(patient);

      // Load per-caregiver quiet hours & digest window preferences (HIGH/CRITICAL/SOS never enter digestService)
      let activeCaregivers = caregivers;
      let effectiveGroupWindowSec = groupWindowSec;
      if (!options.force && caregivers.length > 0) {
        const prefRows = await db
          .select({
            id: users.id,
            quietHoursEnabled: users.quietHoursEnabled,
            quietHoursStart: users.quietHoursStart,
            quietHoursEnd: users.quietHoursEnd,
            digestIntervalMinutes: users.digestIntervalMinutes,
            timezone: users.timezone,
          })
          .from(users)
          .where(inArray(users.id, caregivers));

        const intervals = prefRows.map((p) => p.digestIntervalMinutes).filter((m) => m >= 15);
        if (intervals.length > 0) {
          effectiveGroupWindowSec = Math.min(...intervals) * 60;
        }

        const awakeIds = prefRows
          .filter((p) => {
            if (!p.quietHoursEnabled) return true;
            const localHour = getLocalClock(now, p.timezone).hour;
            return !isWithinQuietHours(localHour, p.quietHoursStart, p.quietHoursEnd);
          })
          .map((p) => p.id);

        if (prefRows.length > 0 && awakeIds.length === 0) {
          // All caregivers are currently in personal quiet hours — hold LOW/MEDIUM digest until morning
          continue;
        }
        activeCaregivers = awakeIds.length > 0 ? awakeIds : caregivers;
      }

      const ready =
        !!options.force ||
        groupEntries.length >= 2 ||
        groupEntries.some((e) => Number(e.ageSeconds) + callerOffsetSec >= effectiveGroupWindowSec) ||
        deferEntries.some((e) => Number(e.ageSeconds) + callerOffsetSec >= deferMaxSec);

      if (!ready) continue;

      const items = entries.map((e) => e.alert);
      const count = items.length;
      const summaryLines = items.slice(0, 4).map((a) => `• ${a.title}`);
      if (count > 4) summaryLines.push(`• +${count - 4} more`);

      const title =
        count === 1
          ? `Care Digest: ${items[0]!.title}`
          : `Care Digest for ${patient} (${count} updates)`;
      const body = summaryLines.join('\n');
      const alertIds = items.map((a) => a.id);

      await notificationsService.sendToUsers(activeCaregivers, {
        title,
        body,
        channel: 'digest',
        alertId: alertIds[0],
        data: { type: 'DIGEST', patient, alertIds, count },
      });

      await db
        .update(caregiverAlerts)
        .set({ digestSentAt: now, lastNotifiedAt: now })
        .where(inArray(caregiverAlerts.id, alertIds));

      await recordClinicalEvent(
        patient,
        'DIGEST_FLUSHED',
        { role: 'system' },
        { alertIds, count, caregiverCount: caregivers.length },
      );

      patientsFlushed++;
      alertsFlushed += count;
    }

    return { patientsFlushed, alertsFlushed };
  },
};
