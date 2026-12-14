import { getDb } from '../../db';
import { pushTokens, alertDeliveries, users, careLinks, patientDoctorAssignments } from '../../db/schema';
import { eq, inArray, and, isNull, lt, sql } from 'drizzle-orm';
import { env } from '../../config/env';

const EXPO_SEND_URL = 'https://exp.host/--/api/v2/push/send';
const EXPO_RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';
const EXPO_BATCH_SIZE = 100;
const EXPO_TIMEOUT_MS = 5_000;

function expoHeaders(): Record<string, string> {
  return {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    ...(env.EXPO_ACCESS_TOKEN ? { Authorization: `Bearer ${env.EXPO_ACCESS_TOKEN}` } : {}),
  };
}

export type PushChannel = 'sos' | 'clinical' | 'caregiver' | 'digest';

export interface PushMessage {
  title: string;
  body: string;
  channel: PushChannel;
  alertId?: string;
  data?: Record<string, unknown>;
}

export const notificationsService = {
  async registerToken(userId: string, expoToken: string, platform?: string) {
    const db = getDb();
    await db
      .insert(pushTokens)
      .values({ userId, expoToken, platform })
      .onConflictDoUpdate({ target: pushTokens.expoToken, set: { userId, platform, updatedAt: new Date() } });
    return { success: true };
  },

  async unregisterToken(userId: string, expoToken?: string) {
    const db = getDb();
    if (expoToken) {
      await db.delete(pushTokens).where(and(eq(pushTokens.userId, userId), eq(pushTokens.expoToken, expoToken)));
    } else {
      await db.delete(pushTokens).where(eq(pushTokens.userId, userId));
    }
    return { success: true };
  },

  /** Caregivers linked to the patient + every doctor on their care team. */
  async recipientsForPatient(patientUsername: string): Promise<{ caregivers: string[]; doctors: string[] }> {
    const db = getDb();
    const [patient] = await db.select().from(users).where(eq(users.patientUsername, patientUsername.toLowerCase())).limit(1);
    if (!patient) return { caregivers: [], doctors: [] };

    const links = await db.select({ id: careLinks.caregiverId }).from(careLinks).where(eq(careLinks.patientId, patient.id));
    const assignments = await db
      .select({ email: patientDoctorAssignments.doctorEmail })
      .from(patientDoctorAssignments)
      .where(eq(patientDoctorAssignments.patientId, patient.id));

    const emails = new Set<string>(assignments.map((a) => a.email.toLowerCase()));
    if (patient.assignedDoctorEmail) emails.add(patient.assignedDoctorEmail.toLowerCase());
    let doctorIds: string[] = [];
    if (emails.size > 0) {
      const docs = await db.select({ id: users.id }).from(users).where(and(eq(users.role, 'doctor'), inArray(sql`lower(${users.email})`, [...emails])));
      doctorIds = docs.map((d) => d.id);
    }
    return { caregivers: links.map((l) => l.id), doctors: doctorIds };
  },

  /** Send a push to the given users' devices. Never throws: failures are recorded in alert_deliveries. */
  async sendToUsers(userIds: string[], msg: PushMessage) {
    if (userIds.length === 0) return { sent: 0 };
    const db = getDb();
    const tokens = await db.select().from(pushTokens).where(inArray(pushTokens.userId, userIds));

    // Users without a registered device still get a delivery row so gaps are visible.
    const tokenUsers = new Set(tokens.map((t) => t.userId));
    for (const uid of userIds.filter((u) => !tokenUsers.has(u))) {
      await db.insert(alertDeliveries).values({
        alertId: msg.alertId, recipientUserId: uid, channel: msg.channel, status: 'failed', error: 'NoRegisteredDevice',
      });
    }
    if (tokens.length === 0 || !env.EXPO_PUSH_ENABLED || env.NODE_ENV === 'test') return { sent: 0 };

    let sent = 0;
    for (let offset = 0; offset < tokens.length; offset += EXPO_BATCH_SIZE) {
      const chunk = tokens.slice(offset, offset + EXPO_BATCH_SIZE);
      const payload = chunk.map((t) => ({
        to: t.expoToken,
        title: msg.title,
        body: msg.body,
        sound: msg.channel === 'digest' ? undefined : 'default',
        priority: msg.channel === 'digest' ? 'default' : 'high',
        channelId: msg.channel,
        data: { ...msg.data, alertId: msg.alertId, channel: msg.channel },
      }));

      try {
        const res = await fetch(EXPO_SEND_URL, {
          method: 'POST',
          headers: expoHeaders(),
          signal: AbortSignal.timeout(EXPO_TIMEOUT_MS),
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as { data?: Array<{ status: string; id?: string; message?: string; details?: { error?: string } }> };
        const tickets = json.data ?? [];
        for (let i = 0; i < chunk.length; i++) {
          const t = tickets[i];
          const ok = t?.status === 'ok';
          if (ok) sent++;
          await db.insert(alertDeliveries).values({
            alertId: msg.alertId,
            recipientUserId: chunk[i]!.userId,
            channel: msg.channel,
            expoToken: chunk[i]!.expoToken,
            expoTicketId: t?.id,
            status: ok ? 'sent' : 'failed',
            error: ok ? null : (t?.details?.error ?? t?.message ?? 'NoTicket'),
          });
          if (t?.details?.error === 'DeviceNotRegistered') {
            await db.delete(pushTokens).where(eq(pushTokens.expoToken, chunk[i]!.expoToken));
          }
        }
      } catch (err) {
        console.error('Expo push send failed:', (err as Error).message);
        for (const t of chunk) {
          await db.insert(alertDeliveries).values({
            alertId: msg.alertId, recipientUserId: t.userId, channel: msg.channel, expoToken: t.expoToken,
            status: 'failed', error: `SendError: ${(err as Error).message}`,
          });
        }
      }
    }
    return { sent };
  },

  /** Poll Expo receipts (≥15 min old tickets) and mark delivered/failed; prune dead tokens. */
  async checkReceipts() {
    if (!env.EXPO_PUSH_ENABLED || env.NODE_ENV === 'test') return;
    const db = getDb();
    const cutoff = new Date(Date.now() - 15 * 60 * 1000);
    const pending = await db
      .select()
      .from(alertDeliveries)
      .where(and(eq(alertDeliveries.status, 'sent'), isNull(alertDeliveries.receiptCheckedAt), lt(alertDeliveries.createdAt, cutoff)))
      .limit(300);
    const withTicket = pending.filter((p) => p.expoTicketId);
    if (withTicket.length === 0) return;
    try {
      const res = await fetch(EXPO_RECEIPTS_URL, {
        method: 'POST',
        headers: expoHeaders(),
        signal: AbortSignal.timeout(EXPO_TIMEOUT_MS),
        body: JSON.stringify({ ids: withTicket.map((p) => p.expoTicketId) }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { data?: Record<string, { status: string; message?: string; details?: { error?: string } }> };
      for (const row of withTicket) {
        const r = json.data?.[row.expoTicketId!];
        if (!r) continue;
        const ok = r.status === 'ok';
        await db.update(alertDeliveries)
          .set({ status: ok ? 'delivered' : 'failed', error: ok ? null : (r.details?.error ?? r.message ?? 'ReceiptError'), receiptCheckedAt: new Date() })
          .where(eq(alertDeliveries.id, row.id));
        if (r.details?.error === 'DeviceNotRegistered' && row.expoToken) {
          await db.delete(pushTokens).where(eq(pushTokens.expoToken, row.expoToken));
        }
      }
    } catch (err) {
      console.error('Expo receipt check failed:', (err as Error).message);
    }
  },
};
