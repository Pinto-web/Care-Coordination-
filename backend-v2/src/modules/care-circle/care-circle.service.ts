import { getDb } from '../../db';
import { users, careLinks, patientDoctorAssignments } from '../../db/schema';
import { and, eq } from 'drizzle-orm';
import { randomInt } from 'crypto';
import type { JwtPayload } from '../../middleware/auth';
import { recordClinicalEvent } from '../coordinator/coordinator.service';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no ambiguous 0/O/1/I

function makeCode(): string {
  return Array.from({ length: 6 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
}

export const careCircleService = {
  /** Patient's code for caregivers to link with; generated lazily and stable afterwards. */
  async getOrCreateLinkCode(userId: string) {
    const db = getDb();
    const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!u || u.role !== 'patient') throw Object.assign(new Error('Only patients have a link code.'), { statusCode: 403 });
    if (u.linkCode) return u.linkCode;
    return careCircleService.rotateLinkCode(userId);
  },

  /** Rotate a patient's link code so an old code can no longer be used; existing links stay intact. */
  async rotateLinkCode(userId: string) {
    const db = getDb();
    const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!u || u.role !== 'patient') throw Object.assign(new Error('Only patients can rotate a link code.'), { statusCode: 403 });
    for (let i = 0; i < 8; i++) {
      const code = makeCode();
      if (code === u.linkCode) continue;
      try {
        await db.update(users).set({ linkCode: code, updatedAt: new Date() }).where(eq(users.id, userId));
        return code;
      } catch { /* unique collision — retry */ }
    }
    throw new Error('Could not generate link code.');
  },

  async linkCaregiver(caregiverId: string, code: string, relationship?: string) {
    const db = getDb();
    const [patient] = await db.select().from(users).where(eq(users.linkCode, code.trim().toUpperCase())).limit(1);
    if (!patient) throw Object.assign(new Error('Invalid link code.'), { statusCode: 404 });
    const [cg] = await db.select({ rel: users.relationshipToElderly }).from(users).where(eq(users.id, caregiverId)).limit(1);
    await db
      .insert(careLinks)
      .values({
        patientId: patient.id,
        caregiverId,
        relationship: relationship?.trim() || cg?.rel || 'Caregiver',
      })
      .onConflictDoNothing();
    if (patient.patientUsername) {
      await recordClinicalEvent(patient.patientUsername, 'CAREGIVER_LINKED', { role: 'caregiver', id: caregiverId });
    }
    return { success: true, patient: { name: patient.name, patientUsername: patient.patientUsername } };
  },

  async unlinkCaregiver(caregiverId: string, patientUsername: string) {
    const db = getDb();
    const [patient] = await db.select().from(users).where(eq(users.patientUsername, patientUsername.toLowerCase())).limit(1);
    if (!patient) return { success: true };
    await db.delete(careLinks).where(and(eq(careLinks.patientId, patient.id), eq(careLinks.caregiverId, caregiverId)));
    return { success: true };
  },

  /** Patient removes a specific caregiver from their care circle. */
  async removeCaregiverByPatient(patientId: string, caregiverId: string) {
    const db = getDb();
    const deleted = await db
      .delete(careLinks)
      .where(and(eq(careLinks.patientId, patientId), eq(careLinks.caregiverId, caregiverId)))
      .returning();
    if (deleted.length === 0) {
      throw Object.assign(new Error('Caregiver link not found.'), { statusCode: 404 });
    }
    const [patient] = await db.select({ patientUsername: users.patientUsername }).from(users).where(eq(users.id, patientId)).limit(1);
    if (patient?.patientUsername) {
      await recordClinicalEvent(patient.patientUsername, 'CAREGIVER_REMOVED', { role: 'patient', id: patientId }, { caregiverId });
    }
    return { success: true };
  },

  /** Patient updates the relationship label on a linked caregiver. */
  async updateCaregiverRelationship(patientId: string, caregiverId: string, relationship: string) {
    const db = getDb();
    const [updated] = await db
      .update(careLinks)
      .set({ relationship: relationship.trim() })
      .where(and(eq(careLinks.patientId, patientId), eq(careLinks.caregiverId, caregiverId)))
      .returning();
    if (!updated) {
      throw Object.assign(new Error('Caregiver link not found.'), { statusCode: 404 });
    }
    return { success: true, relationship: updated.relationship };
  },

  async patientsForCaregiver(caregiverId: string) {
    const db = getDb();
    return db
      .select({
        name: users.name,
        patientUsername: users.patientUsername,
        relationship: careLinks.relationship,
        linkedAt: careLinks.createdAt,
      })
      .from(careLinks)
      .innerJoin(users, eq(users.id, careLinks.patientId))
      .where(eq(careLinks.caregiverId, caregiverId));
  },

  async caregiversForPatient(patientId: string) {
    const db = getDb();
    const rows = await db
      .select({
        caregiverId: users.id,
        name: users.name,
        email: users.email,
        linkRelationship: careLinks.relationship,
        profileRelationship: users.relationshipToElderly,
        linkedAt: careLinks.createdAt,
      })
      .from(careLinks)
      .innerJoin(users, eq(users.id, careLinks.caregiverId))
      .where(eq(careLinks.patientId, patientId));

    return rows.map((r) => ({
      caregiverId: r.caregiverId,
      name: r.name,
      email: r.email,
      relationship: r.linkRelationship ?? r.profileRelationship ?? 'Caregiver',
      linkedAt: r.linkedAt,
    }));
  },

  /**
   * Access control matrix:
   * - hospital_admin → allowed
   * - patient → own data only
   * - caregiver → explicitly linked patients only
   * - doctor → assigned patients OR same-hospital patients (or unaffiliated intake patients at default 'General Hospital')
   */
  async canAccessPatient(user: JwtPayload, patientUsername: string): Promise<boolean> {
    const target = patientUsername.trim().toLowerCase();
    if (user.role === 'hospital_admin') return true;
    if (user.role === 'patient') return (user.patientUsername ?? '').toLowerCase() === target;
    if (user.role === 'caregiver') {
      const db = getDb();
      const rows = await db
        .select({ id: careLinks.id })
        .from(careLinks)
        .innerJoin(users, eq(users.id, careLinks.patientId))
        .where(and(eq(careLinks.caregiverId, user.userId), eq(users.patientUsername, target)))
        .limit(1);
      return rows.length > 0;
    }
    if (user.role === 'doctor') {
      const db = getDb();
      const [patient] = await db
        .select({
          id: users.id,
          hospital: users.hospital,
          assignedDoctorEmail: users.assignedDoctorEmail,
        })
        .from(users)
        .where(and(eq(users.role, 'patient'), eq(users.patientUsername, target)))
        .limit(1);
      if (!patient) return false;

      const docEmailLower = user.email.toLowerCase();
      if ((patient.assignedDoctorEmail ?? '').toLowerCase() === docEmailLower) return true;

      const assignments = await db
        .select({ doctorEmail: patientDoctorAssignments.doctorEmail })
        .from(patientDoctorAssignments)
        .where(eq(patientDoctorAssignments.patientId, patient.id));
      if (assignments.some((a) => a.doctorEmail.toLowerCase() === docEmailLower)) return true;

      const [doctor] = await db
        .select({ hospital: users.hospital })
        .from(users)
        .where(eq(users.id, user.userId))
        .limit(1);
      const patientHospital = (patient.hospital ?? 'General Hospital').trim().toLowerCase();
      const doctorHospital = (doctor?.hospital ?? 'General Hospital').trim().toLowerCase();
      if (doctorHospital === patientHospital) return true;

      // Newly signed-up patient not yet assigned to any doctor or specific hospital
      if (!patient.assignedDoctorEmail && assignments.length === 0 && patientHospital === 'general hospital') {
        return true;
      }
      return false;
    }
    return false;
  },

  async assertCanAccessPatient(user: JwtPayload, patientUsername: string): Promise<void> {
    if (!patientUsername?.trim()) return;
    if (!(await careCircleService.canAccessPatient(user, patientUsername))) {
      const message = user.role === 'doctor'
        ? 'Access denied. You are not assigned to this patient or affiliated with their hospital.'
        : 'You are not linked to this patient. Ask them for their link code.';
      throw Object.assign(new Error(message), { statusCode: 403 });
    }
  },
};
