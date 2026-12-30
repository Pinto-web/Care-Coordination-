import { pgTable, uuid, text, timestamp, pgEnum, boolean, integer, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { users } from './users';

// ─── Enums ───────────────────────────────────────────────────────────────────

export const mealRelationEnum = pgEnum('meal_relation', [
  'Before Meal',
  'After Meal',
  'With Meal',
  'Empty Stomach',
  'Anytime',
]);

export const timeSlotEnum = pgEnum('time_slot', [
  'Morning',
  'Afternoon',
  'Evening',
  'Night',
]);

export const criticalityEnum = pgEnum('criticality', [
  'low',
  'medium',
  'high',
  'critical',
]);

export const confirmationMethodEnum = pgEnum('confirmation_method', [
  'nfc',
  'manual',
  'barcode',
  'voice',
  'caregiver_override',
]);

export const adherenceStatusEnum = pgEnum('adherence_status', [
  'taken',
  'missed',
  'pending',
  'skipped',
]);

// ─── Medications ──────────────────────────────────────────────────────────────

export const medications = pgTable('medications', {
  id: uuid('id').primaryKey().defaultRandom(),
  patientUsername: text('patient_username').notNull(),
  prescribedByDoctor: text('prescribed_by_doctor').default('Attending Physician').notNull(),
  name: text('name').notNull(),
  dosage: text('dosage').notNull(),
  category: text('category').default('General'),
  instructions: text('instructions').default('Take with water'),
  mealRelation: mealRelationEnum('meal_relation').default('After Meal'),
  totalPills: integer('total_pills').default(30),
  pillsRemaining: integer('pills_remaining').default(30),
  refillThreshold: integer('refill_threshold').default(7),
  criticality: criticalityEnum('criticality').default('medium'),
  nfcCode: text('nfc_code').notNull(),
  color: text('color').default('#0D9488'),
  shape: text('shape').default('Round Pill'),
  overrideReason: text('override_reason'),
  doctorReviewedAt: timestamp('doctor_reviewed_at', { withTimezone: true }),
  doctorReviewedBy: text('doctor_reviewed_by'),
  active: boolean('active').default(true).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  patientActiveIdx: index('medications_patient_active_idx').on(t.patientUsername, t.active),
}));

// ─── Medication Time Slots ────────────────────────────────────────────────────

export const medicationTimeSlots = pgTable('medication_time_slots', {
  id: uuid('id').primaryKey().defaultRandom(),
  medicationId: uuid('medication_id').references(() => medications.id, { onDelete: 'cascade' }).notNull(),
  slot: timeSlotEnum('slot').notNull(),
  time: text('time').notNull(), // e.g. "08:00 AM"
}, (t) => ({
  medIdx: index('medication_time_slots_med_idx').on(t.medicationId),
}));

// ─── Adherence Logs ───────────────────────────────────────────────────────────

export const adherenceLogs = pgTable('adherence_logs', {
  id: uuid('id').primaryKey().defaultRandom(),
  patientUsername: text('patient_username').notNull(),
  medicationId: uuid('medication_id').references(() => medications.id, { onDelete: 'set null' }),
  medicationName: text('medication_name').notNull(),
  scheduledTime: text('scheduled_time').notNull(),
  slot: timeSlotEnum('slot').notNull(),
  date: text('date').notNull(), // YYYY-MM-DD
  status: adherenceStatusEnum('status').default('pending').notNull(),
  confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
  confirmationMethod: confirmationMethodEnum('confirmation_method').default('nfc'),
  nfcTagUsed: text('nfc_tag_used'),
  snoozedUntil: timestamp('snoozed_until', { withTimezone: true }),
  skipReason: text('skip_reason'),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  medDateSlotUidx: uniqueIndex('adherence_logs_med_date_slot_uidx')
    .on(t.medicationId, t.date, t.slot)
    .where(sql`medication_id IS NOT NULL`),
  patientDateIdx: index('adherence_logs_patient_date_idx').on(t.patientUsername, t.date),
}));

export type Medication = typeof medications.$inferSelect;
export type NewMedication = typeof medications.$inferInsert;
export type MedicationTimeSlot = typeof medicationTimeSlots.$inferSelect;
export type AdherenceLog = typeof adherenceLogs.$inferSelect;
export type NewAdherenceLog = typeof adherenceLogs.$inferInsert;

// ─── Drug Catalog Cache (Phase 16 — RxNorm / OpenFDA Normalized Ingredients & Labels)

export const drugCatalogCache = pgTable('drug_catalog_cache', {
  id: uuid('id').primaryKey().defaultRandom(),
  queryKey: text('query_key').notNull().unique(),
  displayName: text('display_name').notNull(),
  rxcui: text('rxcui'),
  genericIngredients: text('generic_ingredients').array().default(sql`'{}'`).notNull(),
  drugInteractionsText: text('drug_interactions_text'),
  contraindicationsText: text('contraindications_text'),
  boxedWarningText: text('boxed_warning_text'),
  source: text('source').default('local_alias').notNull(),
  fetchedAt: timestamp('fetched_at', { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, (t) => ({
  expiresIdx: index('drug_catalog_cache_expires_idx').on(t.expiresAt),
}));

export type DrugCatalogEntry = typeof drugCatalogCache.$inferSelect;
export type NewDrugCatalogEntry = typeof drugCatalogCache.$inferInsert;

// ─── Side-Effect Reports (Phase 22 — 2-Tap Pharmacovigilance) ────────────────

export const sideEffectReports = pgTable('side_effect_reports', {
  id: uuid('id').primaryKey().defaultRandom(),
  patientUsername: text('patient_username').notNull(),
  reportedByUserId: uuid('reported_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  reportedByRole: text('reported_by_role').notNull(),
  symptom: text('symptom').notNull(),
  severity: text('severity').notNull(), // 'Mild' | 'Moderate' | 'Severe'
  linkedMedicationId: uuid('linked_medication_id').references(() => medications.id, { onDelete: 'set null' }),
  linkedMedicationName: text('linked_medication_name'),
  isRecentMedChange: boolean('is_recent_med_change').default(false).notNull(),
  notes: text('notes'),
  reviewedByDoctor: text('reviewed_by_doctor'),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  patientCreatedIdx: index('side_effect_reports_patient_created_idx').on(t.patientUsername, t.createdAt),
}));

export type SideEffectReport = typeof sideEffectReports.$inferSelect;
export type NewSideEffectReport = typeof sideEffectReports.$inferInsert;
