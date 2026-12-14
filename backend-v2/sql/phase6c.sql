-- Phase 6C: Care Circle relationship labels & Hospital Admin Invitations (idempotent)
ALTER TABLE care_links
  ADD COLUMN IF NOT EXISTS relationship text;

CREATE TABLE IF NOT EXISTS admin_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  hospital_name text NOT NULL DEFAULT 'General Hospital',
  invited_email text,
  invited_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  invited_by_email text,
  is_used boolean NOT NULL DEFAULT false,
  used_by_email text,
  used_by_name text,
  used_at timestamp,
  expires_at timestamp NOT NULL,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS admin_invitations_created_idx
  ON admin_invitations (created_at DESC);
