-- Phase 22: Emergency Medical ID (ICE Card) & Medication Side-Effect Quick Reporter

ALTER TABLE users ADD COLUMN IF NOT EXISTS blood_group text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS emergency_contact_name text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS emergency_contact_phone text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS emergency_contact_relation text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS medical_id_notes text;

CREATE TABLE IF NOT EXISTS side_effect_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  patient_username text NOT NULL,
  reported_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  reported_by_role text NOT NULL,
  symptom text NOT NULL,
  severity text NOT NULL,
  linked_medication_id uuid REFERENCES medications(id) ON DELETE SET NULL,
  linked_medication_name text,
  is_recent_med_change boolean DEFAULT false NOT NULL,
  notes text,
  reviewed_by_doctor text,
  reviewed_at timestamptz,
  created_at timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS side_effect_reports_patient_created_idx
  ON side_effect_reports (patient_username, created_at DESC);
