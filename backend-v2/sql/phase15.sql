-- Phase 15 Schema Extensions (idempotent):
--   1. Patient drug allergies table (supports cross-reactivity & role-gated medication safety)
--   2. Clinical override_reason column on medications (permanent audit rationale for HIGH overrides)

CREATE TABLE IF NOT EXISTS patient_allergies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  patient_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  allergen text NOT NULL,
  reaction text,
  severity text NOT NULL DEFAULT 'Moderate',
  notes text,
  recorded_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS patient_allergies_patient_created_idx
  ON patient_allergies (patient_id, created_at DESC);

ALTER TABLE medications
  ADD COLUMN IF NOT EXISTS override_reason text;
