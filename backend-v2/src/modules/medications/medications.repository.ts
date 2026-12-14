import { getDb } from '../../db';
import { medications, medicationTimeSlots, adherenceLogs, caregiverAlerts } from '../../db/schema';
import { eq, and, inArray } from 'drizzle-orm';
import type { NewMedication, Medication, MedicationTimeSlot, NewAdherenceLog } from '../../db/schema';

export const medicationRepository = {
  async findByPatient(patientUsername: string): Promise<(Medication & { timeSlots: MedicationTimeSlot[] })[]> {
    const db = getDb();
    const meds = await db
      .select()
      .from(medications)
      .where(and(eq(medications.patientUsername, patientUsername.toLowerCase()), eq(medications.active, true)))
      .orderBy(medications.createdAt);

    if (meds.length === 0) return [];

    const medIds = meds.map(m => m.id);
    const slots = await db
      .select()
      .from(medicationTimeSlots)
      .where(inArray(medicationTimeSlots.medicationId, medIds));

    return meds.map(med => ({
      ...med,
      timeSlots: slots.filter(s => s.medicationId === med.id),
    }));
  },

  async findById(id: string): Promise<(Medication & { timeSlots: MedicationTimeSlot[] }) | undefined> {
    const db = getDb();
    const result = await db.select().from(medications).where(eq(medications.id, id)).limit(1);
    if (!result[0]) return undefined;
    const slots = await db.select().from(medicationTimeSlots).where(eq(medicationTimeSlots.medicationId, id));
    return { ...result[0], timeSlots: slots };
  },

  async create(
    data: Omit<NewMedication, 'id' | 'createdAt' | 'updatedAt'>,
    timeSlotData: { slot: string; time: string }[]
  ): Promise<Medication & { timeSlots: MedicationTimeSlot[] }> {
    const db = getDb();
    const [med] = await db.insert(medications).values(data).returning();

    const slotRecords = await db
      .insert(medicationTimeSlots)
      .values(
        timeSlotData.map(ts => ({
          medicationId: med.id,
          slot: ts.slot as MedicationTimeSlot['slot'],
          time: ts.time,
        }))
      )
      .returning();

    return { ...med, timeSlots: slotRecords };
  },

  async update(id: string, data: Partial<NewMedication>): Promise<Medication | undefined> {
    const db = getDb();
    const result = await db
      .update(medications)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(medications.id, id))
      .returning();
    return result[0];
  },

  async softDelete(id: string): Promise<void> {
    const db = getDb();
    await db.update(medications).set({ active: false, updatedAt: new Date() }).where(eq(medications.id, id));
  },

  async findAdherenceLog(medicationId: string, date: string, slot: string) {
    const db = getDb();
    const result = await db
      .select()
      .from(adherenceLogs)
      .where(
        and(
          eq(adherenceLogs.medicationId, medicationId),
          eq(adherenceLogs.date, date),
          eq(adherenceLogs.slot, slot as 'Morning' | 'Afternoon' | 'Evening' | 'Night')
        )
      )
      .limit(1);
    return result[0];
  },

  async createAdherenceLog(data: Omit<NewAdherenceLog, 'id' | 'createdAt' | 'updatedAt'>) {
    const db = getDb();
    const [log] = await db.insert(adherenceLogs).values(data).returning();
    return log;
  },

  async updateAdherenceLog(id: string, data: Partial<NewAdherenceLog>) {
    const db = getDb();
    const [log] = await db
      .update(adherenceLogs)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(adherenceLogs.id, id))
      .returning();
    return log;
  },

  async createCaregiverAlert(data: {
    patientUsername: string;
    title: string;
    message: string;
    severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
    alertStrategy: 'SEND' | 'GROUP' | 'DEFER';
    triggerType: 'MISSED_MEDICATION' | 'REFILL_NEEDED' | 'HIGH_RISK_COMBINATION' | 'CHECKIN_MISSED' | 'WELLNESS_SYMPTOM_ALERT' | 'SOS';
    medicationName?: string;
  }) {
    const db = getDb();
    const [alert] = await db.insert(caregiverAlerts).values(data).returning();
    return alert;
  },
};
