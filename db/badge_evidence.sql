BEGIN;
ALTER TABLE badges ADD COLUMN IF NOT EXISTS archived boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS symbol text;
ALTER TABLE issued_credentials ADD COLUMN IF NOT EXISTS evidence_summary text,
  ADD COLUMN IF NOT EXISTS issued_by uuid REFERENCES users(id) ON DELETE SET NULL;
COMMIT;
