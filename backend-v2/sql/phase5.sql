-- Phase 5 + Batch 3: SOS, push notifications, care links, offline-queue dedup, unique constraints & indexes (idempotent)
ALTER TYPE alert_trigger_type ADD VALUE IF NOT EXISTS 'SOS';

ALTER TABLE users ADD COLUMN IF NOT EXISTS link_code text UNIQUE;
CREATE TABLE IF NOT EXISTS care_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  caregiver_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT care_links_pair_unique UNIQUE (patient_id, caregiver_id)
);
ALTER TABLE caregiver_alerts
  ADD COLUMN IF NOT EXISTS resolved_at timestamp,
  ADD COLUMN IF NOT EXISTS resolved_by text,
  ADD COLUMN IF NOT EXISTS client_uuid text UNIQUE,
  ADD COLUMN IF NOT EXISTS location_lat double precision,
  ADD COLUMN IF NOT EXISTS location_lng double precision,
  ADD COLUMN IF NOT EXISTS last_notified_at timestamp,
  ADD COLUMN IF NOT EXISTS notify_count integer NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS push_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expo_token text NOT NULL UNIQUE,
  platform text,
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS alert_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_id uuid REFERENCES caregiver_alerts(id) ON DELETE SET NULL,
  recipient_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel text NOT NULL,
  expo_token text,
  expo_ticket_id text,
  status text NOT NULL DEFAULT 'sent',
  error text,
  receipt_checked_at timestamp,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS client_actions (
  client_uuid text PRIMARY KEY,
  action_type text NOT NULL,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now()
);

-- ─── Uniqueness invariants for upserts & single-open-concern reconciliation ───
CREATE UNIQUE INDEX IF NOT EXISTS wellness_checkins_patient_date_uidx
  ON wellness_checkins (patient_username, date);
CREATE UNIQUE INDEX IF NOT EXISTS adherence_logs_med_date_slot_uidx
  ON adherence_logs (medication_id, date, slot)
  WHERE medication_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS risk_assessments_patient_uidx
  ON risk_assessments (patient_username);
CREATE UNIQUE INDEX IF NOT EXISTS patient_doctor_assignments_pair_uidx
  ON patient_doctor_assignments (patient_id, doctor_email);
CREATE UNIQUE INDEX IF NOT EXISTS caregiver_alerts_open_concern_uidx
  ON caregiver_alerts (patient_username)
  WHERE trigger_type = 'HIGH_RISK_COMBINATION' AND resolved_at IS NULL;

-- ─── Secondary indexes for scheduler, notifications, and clinical queries ─────
CREATE INDEX IF NOT EXISTS caregiver_alerts_patient_created_idx
  ON caregiver_alerts (patient_username, created_at DESC);
CREATE INDEX IF NOT EXISTS caregiver_alerts_sos_pending_idx
  ON caregiver_alerts (trigger_type, acknowledged, resolved_at, last_notified_at);
CREATE INDEX IF NOT EXISTS adherence_logs_patient_date_idx
  ON adherence_logs (patient_username, date);
CREATE INDEX IF NOT EXISTS medications_patient_active_idx
  ON medications (patient_username, active);
CREATE INDEX IF NOT EXISTS medication_time_slots_med_idx
  ON medication_time_slots (medication_id);
CREATE INDEX IF NOT EXISTS push_tokens_user_idx
  ON push_tokens (user_id);
CREATE INDEX IF NOT EXISTS alert_deliveries_pending_receipt_idx
  ON alert_deliveries (status, receipt_checked_at, created_at);
