-- Phase 23: Non-Emergency "Share Safe Location" Check-Ins

CREATE TABLE IF NOT EXISTS safe_checkins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  patient_username text NOT NULL,
  shared_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  label text NOT NULL,
  latitude double precision,
  longitude double precision,
  accuracy_meters real,
  note text,
  created_at timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS safe_checkins_patient_created_idx
  ON safe_checkins (patient_username, created_at DESC);
