import { getDb } from '../../db';
import { caregiverAlerts, users, careLinks, patientDoctorAssignments } from '../../db/schema';
import { and, eq, isNull, lt, or, desc, inArray, sql } from 'drizzle-orm';
import { env } from '../../config/env';
import { notificationsService } from '../notifications/notifications.service';
import { recordClinicalEvent } from '../coordinator/coordinator.service';
import type { JwtPayload } from '../../middleware/auth';
import { careCircleService } from '../care-circle/care-circle.service';

export interface SosInput {
  clientUuid: string;
  deviceTimestamp?: string;
  lat?: number;
  lng?: number;
}

type AlertRow = typeof caregiverAlerts.$inferSelect;

export const sosService = {
  /**
   * Raise an SOS. Bypasses the rule engine and ML entirely. Idempotent on clientUuid so an
   * offline-queue retry never creates a second emergency.
   */
  async trigger(user: JwtPayload, input: SosInput) {
    const db = getDb();
    if (user.role !== 'patient' || !user.patientUsername) {
      throw Object.assign(new Error('Only patients can trigger SOS.'), { statusCode: 403 });
    }

    const [existing] = await db.select().from(caregiverAlerts).where(eq(caregiverAlerts.clientUuid, input.clientUuid)).limit(1);
    if (existing) {
      if (existing.patientUsername !== user.patientUsername) {
        throw Object.assign(new Error('Invalid or conflicting client request identifier.'), { statusCode: 409 });
      }
      return { duplicate: true, alert: existing };
    }

    const [patient] = await db.select().from(users).where(eq(users.id, user.userId)).limit(1);
    const name = patient?.name ?? user.patientUsername;
    const where = input.lat != null && input.lng != null ? ` Location: ${input.lat.toFixed(5)}, ${input.lng.toFixed(5)}.` : '';
    const at = input.deviceTimestamp ? ` (pressed ${input.deviceTimestamp})` : '';

    let alert: AlertRow;
    try {
      [alert] = (await db.insert(caregiverAlerts).values({
        patientUsername: user.patientUsername,
        title: `EMERGENCY: SOS from ${name}`,
        message: `${name} pressed the SOS button${at}.${where} Call them now.`,
        severity: 'CRITICAL',
        alertStrategy: 'SEND',
        triggerType: 'SOS',
        elderlyName: name,
        clientUuid: input.clientUuid,
        locationLat: input.lat,
        locationLng: input.lng,
      }).returning()) as [AlertRow];
    } catch (err) {
      const pgCode = (err as { code?: string; cause?: { code?: string } })?.code
        ?? (err as { cause?: { code?: string } })?.cause?.code;
      if (pgCode !== '23505') throw err;
      // Lost a race with a concurrent retry carrying the same UUID.
      const [again] = await db.select().from(caregiverAlerts).where(eq(caregiverAlerts.clientUuid, input.clientUuid)).limit(1);
      if (!again) throw err;
      if (again.patientUsername !== user.patientUsername) {
        throw Object.assign(new Error('Invalid or conflicting client request identifier.'), { statusCode: 409 });
      }
      return { duplicate: true, alert: again };
    }

    await recordClinicalEvent(user.patientUsername, 'SOS_TRIGGERED', { role: 'patient', id: user.userId }, { alertId: alert.id, lat: input.lat, lng: input.lng });
    await sosService.dispatch(alert);
    return { duplicate: false, alert };
  },

  /** Push to every linked caregiver + the care-team doctors and stamp the attempt. */
  async dispatch(alert: AlertRow) {
    const db = getDb();
    const { caregivers, doctors } = await notificationsService.recipientsForPatient(alert.patientUsername);
    const msg = {
      title: alert.title,
      body: alert.message,
      channel: 'sos' as const,
      alertId: alert.id,
      data: { type: 'SOS', patient: alert.patientUsername, lat: alert.locationLat, lng: alert.locationLng },
    };
    await notificationsService.sendToUsers([...new Set([...caregivers, ...doctors])], msg);
    await db.update(caregiverAlerts)
      .set({ lastNotifiedAt: new Date(), notifyCount: sql`${caregiverAlerts.notifyCount} + 1` })
      .where(eq(caregiverAlerts.id, alert.id));
  },

  /** Called by the scheduler: re-notify every SOS_RENOTIFY_SECONDS until acknowledged (capped). */
  async renotifyPending() {
    const db = getDb();
    const cutoff = new Date(Date.now() - env.SOS_RENOTIFY_SECONDS * 1000);
    const due = await db.select().from(caregiverAlerts).where(and(
      eq(caregiverAlerts.triggerType, 'SOS'),
      eq(caregiverAlerts.acknowledged, false),
      isNull(caregiverAlerts.resolvedAt),
      lt(caregiverAlerts.notifyCount, env.SOS_MAX_RENOTIFY),
      or(isNull(caregiverAlerts.lastNotifiedAt), lt(caregiverAlerts.lastNotifiedAt, cutoff)),
    ));
    for (const a of due) await sosService.dispatch(a);
    return due.length;
  },

  async requireResponder(user: JwtPayload, alertId: string) {
    if (user.role !== 'caregiver' && user.role !== 'doctor') {
      throw Object.assign(new Error('Only caregivers or doctors can respond to an SOS.'), { statusCode: 403 });
    }
    const db = getDb();
    const [alert] = await db.select().from(caregiverAlerts).where(and(eq(caregiverAlerts.id, alertId), eq(caregiverAlerts.triggerType, 'SOS'))).limit(1);
    if (!alert) throw Object.assign(new Error('SOS not found.'), { statusCode: 404 });
    if (!(await careCircleService.canAccessPatient(user, alert.patientUsername))) {
      throw Object.assign(new Error('You are not linked to this patient.'), { statusCode: 403 });
    }
    return alert;
  },

  async acknowledge(user: JwtPayload, alertId: string) {
    const alert = await sosService.requireResponder(user, alertId);
    const db = getDb();
    const [updated] = await db.update(caregiverAlerts)
      .set({ acknowledged: true, acknowledgedAt: alert.acknowledgedAt ?? new Date(), caregiverAction: 'SOS acknowledged' })
      .where(eq(caregiverAlerts.id, alertId)).returning();
    await recordClinicalEvent(alert.patientUsername, 'SOS_ACKNOWLEDGED', { role: user.role, id: user.userId }, { alertId });
    return updated;
  },

  /** Only a human responder can resolve an SOS — never the scheduler or the coordinator. */
  async resolve(user: JwtPayload, alertId: string, note?: string) {
    const alert = await sosService.requireResponder(user, alertId);
    const db = getDb();
    const [updated] = await db.update(caregiverAlerts)
      .set({
        acknowledged: true,
        acknowledgedAt: alert.acknowledgedAt ?? new Date(),
        resolvedAt: new Date(),
        resolvedBy: `${user.role}:${user.email}`,
        caregiverAction: note?.trim() || 'SOS resolved',
      })
      .where(eq(caregiverAlerts.id, alertId)).returning();
    await recordClinicalEvent(alert.patientUsername, 'SOS_RESOLVED', { role: user.role, id: user.userId }, { alertId, note });
    return updated;
  },

  /** Open (unresolved) SOS alerts visible to this user — drives the emergency banner. */
  async active(user: JwtPayload) {
    const db = getDb();
    const open = and(eq(caregiverAlerts.triggerType, 'SOS'), isNull(caregiverAlerts.resolvedAt));
    if (user.role === 'patient') {
      if (!user.patientUsername) return [];
      return db.select().from(caregiverAlerts).where(and(open, eq(caregiverAlerts.patientUsername, user.patientUsername))).orderBy(desc(caregiverAlerts.createdAt));
    }
    if (user.role === 'caregiver') {
      const linked = await careCircleService.patientsForCaregiver(user.userId);
      const names = linked.map((l) => l.patientUsername!).filter(Boolean);
      if (names.length === 0) return [];
      return db.select().from(caregiverAlerts).where(and(open, inArray(caregiverAlerts.patientUsername, names))).orderBy(desc(caregiverAlerts.createdAt));
    }
    if (user.role === 'doctor') {
      const [doc] = await db.select().from(users).where(eq(users.id, user.userId)).limit(1);
      if (!doc) return [];
      const direct = await db.select({ u: users.patientUsername }).from(users).where(sql`lower(${users.assignedDoctorEmail}) = ${doc.email.toLowerCase()}`);
      const team = await db.select({ u: users.patientUsername }).from(patientDoctorAssignments)
        .innerJoin(users, eq(users.id, patientDoctorAssignments.patientId))
        .where(sql`lower(${patientDoctorAssignments.doctorEmail}) = ${doc.email.toLowerCase()}`);
      const names = [...new Set([...direct, ...team].map((r) => r.u).filter((x): x is string => !!x))];
      if (names.length === 0) return [];
      return db.select().from(caregiverAlerts).where(and(open, inArray(caregiverAlerts.patientUsername, names))).orderBy(desc(caregiverAlerts.createdAt));
    }
    return [];
  },
};
