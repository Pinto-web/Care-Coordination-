-- Phase 14-16 Schema Extensions (idempotent):
--   1. Daily vitals columns on wellness_checkins (BP, blood glucose, SpO2, heart rate)
--   2. Dose snooze & structured skip_reason on adherence_logs
--   3. Per-caregiver quiet hours & digest interval preferences on users
--   4. Follow-up appointments table
--   5. Patient prescription/lab document vault table

ALTER TABLE wellness_checkins
  ADD COLUMN IF NOT EXISTS bp_systolic integer,
  ADD COLUMN IF NOT EXISTS bp_diastolic integer,
  ADD COLUMN IF NOT EXISTS blood_glucose integer,
  ADD COLUMN IF NOT EXISTS spo2 integer,
  ADD COLUMN IF NOT EXISTS heart_rate integer;

ALTER TABLE adherence_logs
  ADD COLUMN IF NOT EXISTS snoozed_until timestamptz,
  ADD COLUMN IF NOT EXISTS skip_reason text;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS quiet_hours_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS quiet_hours_start integer NOT NULL DEFAULT 22,
  ADD COLUMN IF NOT EXISTS quiet_hours_end integer NOT NULL DEFAULT 7,
  ADD COLUMN IF NOT EXISTS digest_interval_minutes integer NOT NULL DEFAULT 30;

CREATE TABLE IF NOT EXISTS appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  patient_username text NOT NULL,
  title text NOT NULL,
  doctor_name text,
  location text,
  scheduled_at timestamptz NOT NULL,
  notes text,
  status text NOT NULL DEFAULT 'scheduled',
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS appointments_patient_scheduled_idx
  ON appointments (patient_username, scheduled_at);

CREATE TABLE IF NOT EXISTS patient_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  patient_username text NOT NULL,
  title text NOT NULL,
  category text NOT NULL DEFAULT 'Lab Report',
  mime_type text NOT NULL DEFAULT 'image/jpeg',
  content_base64 text,
  file_url text,
  notes text,
  uploaded_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  uploaded_by_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS patient_documents_patient_created_idx
  ON patient_documents (patient_username, created_at DESC);
