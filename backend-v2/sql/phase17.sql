-- Phase 17 Schema Extensions (idempotent):
--   Snapshot exact ML inference feature vector on caregiver_alerts & alert_feedback
--   to eliminate train/serve feature skew during closed-loop retraining (H13).

ALTER TABLE caregiver_alerts
  ADD COLUMN IF NOT EXISTS ml_context_json text;

ALTER TABLE alert_feedback
  ADD COLUMN IF NOT EXISTS ml_context_json text;
