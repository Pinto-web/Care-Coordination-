-- Phase 6A: Alert Digest tracking & ML Training Feedback Labels (idempotent)
ALTER TABLE caregiver_alerts
  ADD COLUMN IF NOT EXISTS digest_sent_at timestamp,
  ADD COLUMN IF NOT EXISTS feedback_label text;

CREATE TABLE IF NOT EXISTS alert_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_id uuid NOT NULL UNIQUE REFERENCES caregiver_alerts(id) ON DELETE CASCADE,
  patient_username text NOT NULL,
  caregiver_id uuid REFERENCES users(id) ON DELETE SET NULL,
  label text NOT NULL,
  note text,
  alert_severity text NOT NULL,
  alert_strategy text NOT NULL,
  trigger_type text NOT NULL,
  response_time_mins integer,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS caregiver_alerts_digest_pending_idx
  ON caregiver_alerts (alert_strategy, digest_sent_at, resolved_at, created_at);

CREATE INDEX IF NOT EXISTS alert_feedback_patient_created_idx
  ON alert_feedback (patient_username, created_at DESC);
