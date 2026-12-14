import { getDb } from '../../db';
import { adherenceLogs } from '../../db/schema';
import { eq, and, desc, gte } from 'drizzle-orm';

export const adherenceRepository = {
  async findByPatient(patientUsername: string, limit = 100) {
    const db = getDb();
    return db
      .select()
      .from(adherenceLogs)
      .where(eq(adherenceLogs.patientUsername, patientUsername.toLowerCase()))
      .orderBy(desc(adherenceLogs.createdAt))
      .limit(limit);
  },

  async findByPatientSince(patientUsername: string, sinceDate: string) {
    const db = getDb();
    return db
      .select()
      .from(adherenceLogs)
      .where(and(
        eq(adherenceLogs.patientUsername, patientUsername.toLowerCase()),
        gte(adherenceLogs.date, sinceDate),
      ))
      .orderBy(desc(adherenceLogs.createdAt));
  },

  async findById(logId: string) {
    const db = getDb();
    const [log] = await db.select().from(adherenceLogs).where(eq(adherenceLogs.id, logId)).limit(1);
    return log;
  },

  async markMissed(logId: string) {
    const db = getDb();
    const [log] = await db
      .update(adherenceLogs)
      .set({ status: 'missed', updatedAt: new Date() })
      .where(eq(adherenceLogs.id, logId))
      .returning();
    return log;
  },
};
