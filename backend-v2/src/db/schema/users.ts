import { pgTable, uuid, text, timestamp, pgEnum, boolean, integer, real, unique, index, uniqueIndex } from 'drizzle-orm/pg-core';

// ─── Enums ───────────────────────────────────────────────────────────────────

export const userRoleEnum = pgEnum('user_role', [
  'patient',
  'caregiver',
  'doctor',
  'hospital_admin',
]);

export const diseaseSeverityEnum = pgEnum('disease_severity', [
  'Mild',
  'Moderate',
  'Severe',
  'Chronic',
]);

// ─── Users ───────────────────────────────────────────────────────────────────

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: userRoleEnum('role').notNull(),
  patientUsername: text('patient_username').unique(), // unique identifier for patient linking
  phone: text('phone'),
  specialization: text('specialization'),           // doctor
  hospital: text('hospital').default('General Hospital'),
  doctorCode: text('doctor_code'),                  // the code the doctor redeemed on signup
  relationshipToElderly: text('relationship_to_elderly'), // caregiver
  assignedDoctorEmail: text('assigned_doctor_email'), // patient's primary doctor email
  assignedDoctorName: text('assigned_doctor_name'),   // patient's primary doctor name
  linkCode: text('link_code').unique(),               // patient's caregiver link code (Phase 5)
  timezone: text('timezone').default('Asia/Kolkata').notNull(), // Phase 7 — IANA timezone for local dose/risk cutoffs
  quietHoursEnabled: boolean('quiet_hours_enabled').default(false).notNull(),
  quietHoursStart: integer('quiet_hours_start').default(22).notNull(),
  quietHoursEnd: integer('quiet_hours_end').default(7).notNull(),
  digestIntervalMinutes: integer('digest_interval_minutes').default(30).notNull(),
  // Phase 16 — Optional clinical dosing & renal guardrails
  age: integer('age'),
  weightKg: real('weight_kg'),
  egfr: real('egfr'),
  // Phase 22 — Emergency Medical ID (ICE Card)
  bloodGroup: text('blood_group'),
  emergencyContactName: text('emergency_contact_name'),
  emergencyContactPhone: text('emergency_contact_phone'),
  emergencyContactRelation: text('emergency_contact_relation'),
  medicalIdNotes: text('medical_id_notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// ─── Refresh Tokens (Phase 7 — revocable, rotatable sessions) ─────────────────

export const refreshTokens = pgTable('refresh_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  jti: text('jti').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  userIdx: index('refresh_tokens_user_idx').on(t.userId, t.revokedAt),
}));

// ─── Assigned Doctors (many-to-many: patient → care team) ────────────────────

export const patientDoctorAssignments = pgTable('patient_doctor_assignments', {
  id: uuid('id').primaryKey().defaultRandom(),
  patientId: uuid('patient_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  doctorEmail: text('doctor_email').notNull(),
  doctorName: text('doctor_name').notNull(),
  specialization: text('specialization'),
  hospital: text('hospital'),
  isPrimary: boolean('is_primary').default(false),
  assignedAt: timestamp('assigned_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  pairUidx: uniqueIndex('patient_doctor_assignments_pair_uidx').on(t.patientId, t.doctorEmail),
}));

// ─── Care Links (many-to-many: caregiver ↔ patient) ───────────────────────────

export const careLinks = pgTable('care_links', {
  id: uuid('id').primaryKey().defaultRandom(),
  patientId: uuid('patient_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  caregiverId: uuid('caregiver_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  relationship: text('relationship'), // Phase 6C — per-link relationship label
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({ uniqPair: unique('care_links_pair_unique').on(t.patientId, t.caregiverId) }));

// ─── Patient Disease Details ──────────────────────────────────────────────────

export const patientDiseases = pgTable('patient_diseases', {
  id: uuid('id').primaryKey().defaultRandom(),
  patientId: uuid('patient_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  diseaseName: text('disease_name').notNull(),
  diagnosisDate: timestamp('diagnosis_date', { withTimezone: true }).defaultNow(),
  severity: diseaseSeverityEnum('severity').default('Moderate'),
  notes: text('notes'),
  diagnosedByDoctor: text('diagnosed_by_doctor'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// ─── Patient Allergies (Phase 15 — Drug & Class Hypersensitivity) ─────────────

export const patientAllergies = pgTable('patient_allergies', {
  id: uuid('id').primaryKey().defaultRandom(),
  patientId: uuid('patient_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  allergen: text('allergen').notNull(),
  reaction: text('reaction'),
  severity: text('severity').default('Moderate').notNull(), // 'Mild' | 'Moderate' | 'Severe'
  notes: text('notes'),
  recordedBy: text('recorded_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  patientCreatedIdx: index('patient_allergies_patient_created_idx').on(t.patientId, t.createdAt),
}));

// ─── Doctor Codes ─────────────────────────────────────────────────────────────

export const doctorCodes = pgTable('doctor_codes', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  hospitalName: text('hospital_name').notNull().default('General Hospital'),
  specialization: text('specialization').default('Geriatrics & Elderly Care'),
  isUsed: boolean('is_used').default(false).notNull(),
  usedByDoctorEmail: text('used_by_doctor_email'),
  usedByDoctorName: text('used_by_doctor_name'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// ─── Admin Invitations (Phase 6C — separate from doctor codes) ───────────────

export const adminInvitations = pgTable('admin_invitations', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  hospitalName: text('hospital_name').notNull().default('General Hospital'),
  invitedEmail: text('invited_email'),
  invitedByUserId: uuid('invited_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  invitedByEmail: text('invited_by_email'),
  isUsed: boolean('is_used').default(false).notNull(),
  usedByEmail: text('used_by_email'),
  usedByName: text('used_by_name'),
  usedAt: timestamp('used_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  createdIdx: index('admin_invitations_created_idx').on(t.createdAt),
}));

// ─── Hospitals ────────────────────────────────────────────────────────────────

export const hospitals = pgTable('hospitals', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull().unique(),
  city: text('city').default('Central City'),
  address: text('address'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type RefreshToken = typeof refreshTokens.$inferSelect;
export type DoctorCode = typeof doctorCodes.$inferSelect;
export type Hospital = typeof hospitals.$inferSelect;
export type PatientDoctorAssignment = typeof patientDoctorAssignments.$inferSelect;
export type PatientDisease = typeof patientDiseases.$inferSelect;
export type PatientAllergy = typeof patientAllergies.$inferSelect;
export type NewPatientAllergy = typeof patientAllergies.$inferInsert;
