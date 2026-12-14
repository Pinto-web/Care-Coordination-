-- Phase 16 Schema Extensions (idempotent):
--   1. Optional clinical profile fields on users (age, weight_kg, egfr) for dosing & renal guardrails
--   2. drug_catalog_cache table for cached RxNorm/OpenFDA brand->generic normalization and FDA label excerpts

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS age integer,
  ADD COLUMN IF NOT EXISTS weight_kg real,
  ADD COLUMN IF NOT EXISTS egfr real;

CREATE TABLE IF NOT EXISTS drug_catalog_cache (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  query_key text NOT NULL UNIQUE,
  display_name text NOT NULL,
  rxcui text,
  generic_ingredients text[] NOT NULL DEFAULT '{}',
  drug_interactions_text text,
  contraindications_text text,
  boxed_warning_text text,
  source text NOT NULL DEFAULT 'local_alias',
  fetched_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS drug_catalog_cache_expires_idx
  ON drug_catalog_cache (expires_at);
