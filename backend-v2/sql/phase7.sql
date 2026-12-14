-- Phase 7 schema extensions (idempotent):
--   1. Patient IANA timezone column on users
--   2. Revocable, rotatable refresh_tokens table
--   3. Migrate TIMESTAMP WITHOUT TIME ZONE columns to TIMESTAMPTZ
--   4. Audit log query indexes

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'Asia/Kolkata';

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  jti         text NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS refresh_tokens_user_idx
  ON refresh_tokens (user_id, revoked_at);

CREATE INDEX IF NOT EXISTS audit_logs_actor_idx
  ON audit_logs (actor_id, created_at DESC);

CREATE INDEX IF NOT EXISTS audit_logs_created_idx
  ON audit_logs (created_at DESC);

-- Migrate existing timestamp columns to TIMESTAMPTZ (idempotent in PostgreSQL)
ALTER TABLE users
  ALTER COLUMN created_at TYPE timestamptz,
  ALTER COLUMN updated_at TYPE timestamptz;

ALTER TABLE patient_doctor_assignments
  ALTER COLUMN assigned_at TYPE timestamptz;

ALTER TABLE care_links
  ALTER COLUMN created_at TYPE timestamptz;

ALTER TABLE patient_diseases
  ALTER COLUMN diagnosis_date TYPE timestamptz,
  ALTER COLUMN created_at TYPE timestamptz;

ALTER TABLE doctor_codes
  ALTER COLUMN created_at TYPE timestamptz;

ALTER TABLE admin_invitations
  ALTER COLUMN used_at TYPE timestamptz,
  ALTER COLUMN expires_at TYPE timestamptz,
  ALTER COLUMN created_at TYPE timestamptz;

ALTER TABLE hospitals
  ALTER COLUMN created_at TYPE timestamptz;

ALTER TABLE medications
  ALTER COLUMN created_at TYPE timestamptz,
  ALTER COLUMN updated_at TYPE timestamptz;

ALTER TABLE adherence_logs
  ALTER COLUMN confirmed_at TYPE timestamptz,
  ALTER COLUMN created_at TYPE timestamptz,
  ALTER COLUMN updated_at TYPE timestamptz;

ALTER TABLE caregiver_alerts
  ALTER COLUMN acknowledged_at TYPE timestamptz,
  ALTER COLUMN resolved_at TYPE timestamptz,
  ALTER COLUMN last_notified_at TYPE timestamptz,
  ALTER COLUMN digest_sent_at TYPE timestamptz,
  ALTER COLUMN created_at TYPE timestamptz;

ALTER TABLE alert_feedback
  ALTER COLUMN created_at TYPE timestamptz;

ALTER TABLE push_tokens
  ALTER COLUMN updated_at TYPE timestamptz;

ALTER TABLE alert_deliveries
  ALTER COLUMN receipt_checked_at TYPE timestamptz,
  ALTER COLUMN created_at TYPE timestamptz;

ALTER TABLE client_actions
  ALTER COLUMN created_at TYPE timestamptz;

ALTER TABLE risk_assessments
  ALTER COLUMN evaluated_at TYPE timestamptz;

ALTER TABLE wellness_checkins
  ALTER COLUMN checkin_time TYPE timestamptz,
  ALTER COLUMN created_at TYPE timestamptz,
  ALTER COLUMN updated_at TYPE timestamptz;

ALTER TABLE clinical_events
  ALTER COLUMN created_at TYPE timestamptz;

ALTER TABLE clinical_notes
  ALTER COLUMN created_at TYPE timestamptz;

ALTER TABLE audit_logs
  ALTER COLUMN created_at TYPE timestamptz;
