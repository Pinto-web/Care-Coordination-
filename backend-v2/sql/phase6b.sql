-- Phase 6B: Clinical Notes & Timeline Indexes (idempotent)
CREATE TABLE IF NOT EXISTS clinical_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_username text NOT NULL,
  doctor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  doctor_name text NOT NULL,
  doctor_email text NOT NULL,
  category text NOT NULL DEFAULT 'General',
  note text NOT NULL,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS clinical_notes_patient_created_idx
  ON clinical_notes (patient_username, created_at DESC);

CREATE INDEX IF NOT EXISTS clinical_events_patient_created_idx
  ON clinical_events (patient_username, created_at DESC);
