-- Phase 21: Caregiver Alert Claiming, Escalation Ladder, Care Circle Handoffs & Doctor Safety Review

ALTER TABLE caregiver_alerts ADD COLUMN IF NOT EXISTS claimed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE caregiver_alerts ADD COLUMN IF NOT EXISTS claimed_by_name text;
ALTER TABLE caregiver_alerts ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
ALTER TABLE caregiver_alerts ADD COLUMN IF NOT EXISTS handoff_note text;
ALTER TABLE caregiver_alerts ADD COLUMN IF NOT EXISTS escalation_tier integer DEFAULT 0 NOT NULL;

ALTER TABLE medications ADD COLUMN IF NOT EXISTS doctor_reviewed_at timestamptz;
ALTER TABLE medications ADD COLUMN IF NOT EXISTS doctor_reviewed_by text;

CREATE TABLE IF NOT EXISTS care_handoffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  patient_username text NOT NULL,
  author_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  author_name text NOT NULL,
  author_role text NOT NULL,
  message text NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS care_handoffs_patient_created_idx
  ON care_handoffs (patient_username, created_at DESC);
