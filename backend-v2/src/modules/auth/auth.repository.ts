import { getDb } from '../../db';
import { users, doctorCodes, adminInvitations, patientDoctorAssignments, patientDiseases, refreshTokens } from '../../db/schema';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { NewUser, User } from '../../db/schema';

export const authRepository = {
  async findByEmail(email: string): Promise<User | undefined> {
    const db = getDb();
    const result = await db.select().from(users).where(eq(users.email, email.toLowerCase())).limit(1);
    return result[0];
  },

  async findById(id: string): Promise<User | undefined> {
    const db = getDb();
    const result = await db.select().from(users).where(eq(users.id, id)).limit(1);
    return result[0];
  },

  async findByPatientUsername(username: string): Promise<User | undefined> {
    const db = getDb();
    const result = await db
      .select()
      .from(users)
      .where(eq(users.patientUsername, username.toLowerCase()))
      .limit(1);
    return result[0];
  },

  async create(data: NewUser): Promise<User> {
    const db = getDb();
    const result = await db.insert(users).values(data).returning();
    return result[0];
  },

  async findDoctorCode(code: string) {
    const db = getDb();
    const result = await db
      .select()
      .from(doctorCodes)
      .where(eq(doctorCodes.code, code.toUpperCase()))
      .limit(1);
    return result[0];
  },

  async markDoctorCodeUsed(codeId: string, doctorEmail: string, doctorName: string) {
    const db = getDb();
    await db
      .update(doctorCodes)
      .set({ isUsed: true, usedByDoctorEmail: doctorEmail, usedByDoctorName: doctorName })
      .where(eq(doctorCodes.id, codeId));
  },

  /** Atomically claim an unused doctor code (prevents concurrent double-redemption). */
  async claimDoctorCode(codeId: string, doctorEmail: string, doctorName: string) {
    const db = getDb();
    const [row] = await db
      .update(doctorCodes)
      .set({ isUsed: true, usedByDoctorEmail: doctorEmail.toLowerCase(), usedByDoctorName: doctorName })
      .where(and(eq(doctorCodes.id, codeId), eq(doctorCodes.isUsed, false)))
      .returning();
    return row;
  },

  async releaseDoctorCode(codeId: string, priorAssignedEmail: string | null) {
    const db = getDb();
    await db
      .update(doctorCodes)
      .set({ isUsed: false, usedByDoctorEmail: priorAssignedEmail, usedByDoctorName: null })
      .where(eq(doctorCodes.id, codeId));
  },

  async findAdminInvitation(code: string) {
    const db = getDb();
    const [row] = await db
      .select({
        invitation: adminInvitations,
        isExpired: sql<boolean>`${adminInvitations.expiresAt} < now()`,
      })
      .from(adminInvitations)
      .where(eq(adminInvitations.code, code.trim().toUpperCase()))
      .limit(1);
    return row;
  },

  async markAdminInvitationUsed(inviteId: string, email: string, name: string) {
    const db = getDb();
    await db
      .update(adminInvitations)
      .set({ isUsed: true, usedByEmail: email.toLowerCase(), usedByName: name, usedAt: new Date() })
      .where(eq(adminInvitations.id, inviteId));
  },

  /** Atomically claim an unused, unexpired admin invitation (prevents concurrent double-redemption). */
  async claimAdminInvitation(inviteId: string, email: string, name: string) {
    const db = getDb();
    const [row] = await db
      .update(adminInvitations)
      .set({ isUsed: true, usedByEmail: email.toLowerCase(), usedByName: name, usedAt: new Date() })
      .where(and(
        eq(adminInvitations.id, inviteId),
        eq(adminInvitations.isUsed, false),
        sql`${adminInvitations.expiresAt} >= now()`,
      ))
      .returning();
    return row;
  },

  async releaseAdminInvitation(inviteId: string) {
    const db = getDb();
    await db
      .update(adminInvitations)
      .set({ isUsed: false, usedByEmail: null, usedByName: null, usedAt: null })
      .where(eq(adminInvitations.id, inviteId));
  },

  async findByRole(role: string): Promise<User[]> {
    const db = getDb();
    return db
      .select()
      .from(users)
      .where(eq(users.role, role as User['role']));
  },

  async getPatientAssignedDoctors(patientId: string) {
    const db = getDb();
    return db
      .select()
      .from(patientDoctorAssignments)
      .where(eq(patientDoctorAssignments.patientId, patientId));
  },

  async getPatientDiseases(patientId: string) {
    const db = getDb();
    return db
      .select()
      .from(patientDiseases)
      .where(eq(patientDiseases.patientId, patientId));
  },

  async updateTimezone(userId: string, timezone: string): Promise<User | undefined> {
    const db = getDb();
    const [updated] = await db
      .update(users)
      .set({ timezone, updatedAt: new Date() })
      .where(eq(users.id, userId))
      .returning();
    return updated;
  },

  async updatePasswordHash(userId: string, passwordHash: string): Promise<User | undefined> {
    const db = getDb();
    const [updated] = await db
      .update(users)
      .set({ passwordHash, updatedAt: new Date() })
      .where(eq(users.id, userId))
      .returning();
    return updated;
  },

  async storeRefreshToken(data: { userId: string; tokenHash: string; jti: string; expiresAt: Date }) {
    const db = getDb();
    const [row] = await db.insert(refreshTokens).values(data).returning();
    return row;
  },

  async findRefreshTokenByHash(tokenHash: string) {
    const db = getDb();
    const [row] = await db
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, tokenHash))
      .limit(1);
    return row;
  },

  async revokeRefreshTokenById(id: string) {
    const db = getDb();
    await db
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(refreshTokens.id, id), isNull(refreshTokens.revokedAt)));
  },

  /** Atomically revoke a refresh token once; returns true iff this caller won the rotation. */
  async claimRefreshTokenForRotation(id: string): Promise<boolean> {
    const db = getDb();
    const [row] = await db
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(refreshTokens.id, id), isNull(refreshTokens.revokedAt)))
      .returning({ id: refreshTokens.id });
    return Boolean(row);
  },

  async revokeRefreshTokenByHash(userId: string, tokenHash: string) {
    const db = getDb();
    await db
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(and(
        eq(refreshTokens.userId, userId),
        eq(refreshTokens.tokenHash, tokenHash),
        isNull(refreshTokens.revokedAt),
      ));
  },

  async revokeAllUserRefreshTokens(userId: string) {
    const db = getDb();
    await db
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)));
  },
};
