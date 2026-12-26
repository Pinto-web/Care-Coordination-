-- Phase 20: Explainable ML Alert Metadata on caregiver_alerts
-- Persists calibrated confidence, human-readable reasoning, and top local attribution factors
-- returned by ml-service POST /v1/prioritize (or deterministic rule notice for HIGH/CRITICAL).

ALTER TABLE caregiver_alerts ADD COLUMN IF NOT EXISTS ml_confidence real;
ALTER TABLE caregiver_alerts ADD COLUMN IF NOT EXISTS ml_reasoning text;
ALTER TABLE caregiver_alerts ADD COLUMN IF NOT EXISTS ml_top_factors_json text;
