import { pgTable, uuid, text, timestamp, pgEnum, boolean, integer, real, doublePrecision, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { users } from './users';

// ─── Enums ───────────────────────────────────────────────────────────────────

export const alertSeverityEnum = pgEnum('alert_severity', [
  'LOW',
  'MEDIUM',
  'HIGH',
  'CRITICAL',
]);

export const alertStrategyEnum = pgEnum('alert_strategy', [
  'SEND',
  'GROUP',
  'DEFER',
]);

export const alertTriggerTypeEnum = pgEnum('alert_trigger_type', [
  'MISSED_MEDICATION',
  'REFILL_NEEDED',
  'HIGH_RISK_COMBINATION',
  'CHECKIN_MISSED',
  'WELLNESS_SYMPTOM_ALERT',
  'SOS',
]);

export const riskLevelEnum = pgEnum('risk_level', [
  'LOW',
  'MEDIUM',
  'HIGH',
  'CRITICAL',
]);

export const moodEnum = pgEnum('mood', [
  'Great',
  'Good',
  'Fair',
  'Poor',
]);

export const sleepQualityEnum = pgEnum('sleep_quality', [
  'Good',
  'Fair',
  'Poor',
]);

export const appetiteEnum = pgEnum('appetite', [
  'Normal',
  'Low',
  'Poor',
]);

// ─── Caregiver Alerts ─────────────────────────────────────────────────────────

export const caregiverAlerts = pgTable('caregiver_alerts', {
  id: uuid('id').primaryKey().defaultRandom(),
  patientUsername: text('patient_username').notNull(),
  title: text('title').notNull(),
  message: text('message').notNull(),
  severity: alertSeverityEnum('severity').notNull(),
  alertStrategy: alertStrategyEnum('alert_strategy').default('SEND'),
  triggerType: alertTriggerTypeEnum('trigger_type').notNull(),
  medicationName: text('medication_name'),
  elderlyName: text('elderly_name'),
  acknowledged: boolean('acknowledged').default(false).notNull(),
  acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
  caregiverAction: text('caregiver_action'),
  // Phase 5 — SOS lifecycle & re-notification
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  resolvedBy: text('resolved_by'),
  clientUuid: text('client_uuid').unique(), // offline-queue dedup for SOS
  locationLat: doublePrecision('location_lat'),
  locationLng: doublePrecision('location_lng'),
  lastNotifiedAt: timestamp('last_notified_at', { withTimezone: true }),
  notifyCount: integer('notify_count').default(0).notNull(),
  // Phase 6A — Alert digest & ML feedback label
  digestSentAt: timestamp('digest_sent_at', { withTimezone: true }),
  feedbackLabel: text('feedback_label'), // 'acted' | 'not_acted' | 'not_relevant'
  mlContextJson: text('ml_context_json'), // Phase 17 (H13) — exact inference feature vector snapshot for closed-loop retraining
  // Phase 20 — Explainable ML decision metadata
  mlConfidence: real('ml_confidence'),
  mlReasoning: text('ml_reasoning'),
  mlTopFactorsJson: text('ml_top_factors_json'),
  // Phase 21 — Caregiver alert claiming ("I've got this") & escalation ladder
  claimedByUserId: uuid('claimed_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  claimedByName: text('claimed_by_name'),
  claimedAt: timestamp('claimed_at', { withTimezone: true }),
  handoffNote: text('handoff_note'),
  escalationTier: integer('escalation_tier').default(0).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  openConcernUidx: uniqueIndex('caregiver_alerts_open_concern_uidx')
    .on(t.patientUsername)
    .where(sql`trigger_type = 'HIGH_RISK_COMBINATION' AND resolved_at IS NULL`),
  patientCreatedIdx: index('caregiver_alerts_patient_created_idx').on(t.patientUsername, t.createdAt),
  sosPendingIdx: index('caregiver_alerts_sos_pending_idx').on(t.triggerType, t.acknowledged, t.resolvedAt, t.lastNotifiedAt),
  digestPendingIdx: index('caregiver_alerts_digest_pending_idx').on(t.alertStrategy, t.digestSentAt, t.resolvedAt, t.createdAt),
}));

// ─── Alert Feedback (ML training labels from caregiver resolution) ───────────

export const alertFeedback = pgTable('alert_feedback', {
  id: uuid('id').primaryKey().defaultRandom(),
  alertId: uuid('alert_id').references(() => caregiverAlerts.id, { onDelete: 'cascade' }).notNull().unique(),
  patientUsername: text('patient_username').notNull(),
  caregiverId: uuid('caregiver_id').references(() => users.id, { onDelete: 'set null' }),
  label: text('label').notNull(), // 'acted' | 'not_acted' | 'not_relevant'
  note: text('note'),
  alertSeverity: text('alert_severity').notNull(),
  alertStrategy: text('alert_strategy').notNull(),
  triggerType: text('trigger_type').notNull(),
  responseTimeMins: integer('response_time_mins'),
  mlContextJson: text('ml_context_json'), // Phase 17 (H13) — snapshotted alert-decision context features
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  patientCreatedIdx: index('alert_feedback_patient_created_idx').on(t.patientUsername, t.createdAt),
}));

// ─── Care Circle Handoffs (Phase 21 shared shift notes) ───────────────────────

export const careHandoffs = pgTable('care_handoffs', {
  id: uuid('id').primaryKey().defaultRandom(),
  patientUsername: text('patient_username').notNull(),
  authorUserId: uuid('author_user_id').references(() => users.id, { onDelete: 'set null' }),
  authorName: text('author_name').notNull(),
  authorRole: text('author_role').notNull(),
  message: text('message').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  patientCreatedIdx: index('care_handoffs_patient_created_idx').on(t.patientUsername, t.createdAt),
}));

// ─── Non-Emergency Safe Location Check-Ins (Phase 23) ─────────────────────────

export const safeCheckins = pgTable('safe_checkins', {
  id: uuid('id').primaryKey().defaultRandom(),
  patientUsername: text('patient_username').notNull(),
  sharedByUserId: uuid('shared_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  label: text('label').notNull(),
  latitude: doublePrecision('latitude'),
  longitude: doublePrecision('longitude'),
  accuracyMeters: real('accuracy_meters'),
  note: text('note'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  patientCreatedIdx: index('safe_checkins_patient_created_idx').on(t.patientUsername, t.createdAt),
}));

// ─── Push Tokens (Expo) ───────────────────────────────────────────────────────

export const pushTokens = pgTable('push_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  expoToken: text('expo_token').notNull().unique(),
  platform: text('platform'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  userIdx: index('push_tokens_user_idx').on(t.userId),
}));

// ─── Alert Deliveries (Expo tickets + receipts) ───────────────────────────────

export const alertDeliveries = pgTable('alert_deliveries', {
  id: uuid('id').primaryKey().defaultRandom(),
  alertId: uuid('alert_id').references(() => caregiverAlerts.id, { onDelete: 'set null' }),
  recipientUserId: uuid('recipient_user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  channel: text('channel').notNull(), // sos | clinical | caregiver
  expoToken: text('expo_token'),
  expoTicketId: text('expo_ticket_id'),
  status: text('status').notNull().default('sent'), // sent | delivered | failed
  error: text('error'),
  receiptCheckedAt: timestamp('receipt_checked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  pendingReceiptIdx: index('alert_deliveries_pending_receipt_idx').on(t.status, t.receiptCheckedAt, t.createdAt),
}));

// ─── Client Actions (idempotency for the offline retry queue) ─────────────────

export const clientActions = pgTable('client_actions', {
  clientUuid: text('client_uuid').primaryKey(),
  actionType: text('action_type').notNull(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// ─── Risk Assessments ─────────────────────────────────────────────────────────

export const riskAssessments = pgTable('risk_assessments', {
  id: uuid('id').primaryKey().defaultRandom(),
  patientUsername: text('patient_username').notNull(),
  riskLevel: riskLevelEnum('risk_level').default('LOW').notNull(),
  riskScore: integer('risk_score').default(15),
  missedDosesCount: integer('missed_doses_count').default(0),
  criticalMedicationMissed: boolean('critical_medication_missed').default(false),
  missedCheckin: boolean('missed_checkin').default(false),
  adherencePct7Days: real('adherence_pct_7_days').default(100),
  riskFactors: text('risk_factors').array(),
  recommendation: text('recommendation'),
  evaluatedAt: timestamp('evaluated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  patientUidx: uniqueIndex('risk_assessments_patient_uidx').on(t.patientUsername),
}));

// ─── Wellness Checkins ────────────────────────────────────────────────────────

export const wellnessCheckins = pgTable('wellness_checkins', {
  id: uuid('id').primaryKey().defaultRandom(),
  patientUsername: text('patient_username').notNull(),
  date: text('date').notNull(), // YYYY-MM-DD
  checkinTime: timestamp('checkin_time', { withTimezone: true }).defaultNow(),
  mood: moodEnum('mood').default('Good'),
  symptoms: text('symptoms').array(),
  sleepQuality: sleepQualityEnum('sleep_quality').default('Good'),
  appetite: appetiteEnum('appetite').default('Normal'),
  painLevel: integer('pain_level').default(0),
  bpSystolic: integer('bp_systolic'),
  bpDiastolic: integer('bp_diastolic'),
  bloodGlucose: integer('blood_glucose'),
  spo2: integer('spo2'),
  heartRate: integer('heart_rate'),
  notes: text('notes').default(''),
  alertGenerated: boolean('alert_generated').default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  patientDateUidx: uniqueIndex('wellness_checkins_patient_date_uidx').on(t.patientUsername, t.date),
}));

// ─── Clinical Event Log (append-only) ────────────────────────────────────────

export const clinicalEvents = pgTable('clinical_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  patientUsername: text('patient_username').notNull(),
  eventType: text('event_type').notNull(), // e.g. 'DOSE_CONFIRMED', 'CHECKIN_SUBMITTED', 'ALERT_RAISED'
  actorRole: text('actor_role'),
  actorId: text('actor_id'),
  payload: text('payload'), // JSON string
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  patientCreatedIdx: index('clinical_events_patient_created_idx').on(t.patientUsername, t.createdAt),
}));

// ─── Clinical Notes (Phase 6B — Doctor Patient Dossier) ───────────────────────

export const clinicalNotes = pgTable('clinical_notes', {
  id: uuid('id').primaryKey().defaultRandom(),
  patientUsername: text('patient_username').notNull(),
  doctorId: uuid('doctor_id').references(() => users.id, { onDelete: 'set null' }),
  doctorName: text('doctor_name').notNull(),
  doctorEmail: text('doctor_email').notNull(),
  category: text('category').default('General').notNull(),
  note: text('note').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  patientCreatedIdx: index('clinical_notes_patient_created_idx').on(t.patientUsername, t.createdAt),
}));

// ─── Audit Log ────────────────────────────────────────────────────────────────

export const auditLogs = pgTable('audit_logs', {
  id: uuid('id').primaryKey().defaultRandom(),
  actorId: text('actor_id'),
  action: text('action').notNull(),
  resourceType: text('resource_type'),
  resourceId: text('resource_id'),
  ipAddress: text('ip_address'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  actorIdx: index('audit_logs_actor_idx').on(t.actorId, t.createdAt),
  createdIdx: index('audit_logs_created_idx').on(t.createdAt),
}));

// ─── Follow-up Appointments ───────────────────────────────────────────────────

export const appointments = pgTable('appointments', {
  id: uuid('id').primaryKey().defaultRandom(),
  patientUsername: text('patient_username').notNull(),
  title: text('title').notNull(),
  doctorName: text('doctor_name'),
  location: text('location'),
  scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull(),
  notes: text('notes'),
  status: text('status').default('scheduled').notNull(), // scheduled | completed | cancelled
  createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  patientScheduledIdx: index('appointments_patient_scheduled_idx').on(t.patientUsername, t.scheduledAt),
}));

// ─── Patient Documents (Prescription / Lab Report Vault) ──────────────────────

export const patientDocuments = pgTable('patient_documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  patientUsername: text('patient_username').notNull(),
  title: text('title').notNull(),
  category: text('category').default('Lab Report').notNull(),
  mimeType: text('mime_type').default('image/jpeg').notNull(),
  contentBase64: text('content_base64'),
  fileUrl: text('file_url'),
  notes: text('notes'),
  uploadedByUserId: uuid('uploaded_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  uploadedByName: text('uploaded_by_name'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  patientCreatedIdx: index('patient_documents_patient_created_idx').on(t.patientUsername, t.createdAt),
}));

export type CaregiverAlert = typeof caregiverAlerts.$inferSelect;
export type NewCaregiverAlert = typeof caregiverAlerts.$inferInsert;
export type RiskAssessment = typeof riskAssessments.$inferSelect;
export type WellnessCheckin = typeof wellnessCheckins.$inferSelect;
export type NewWellnessCheckin = typeof wellnessCheckins.$inferInsert;
export type Appointment = typeof appointments.$inferSelect;
export type PatientDocument = typeof patientDocuments.$inferSelect;
