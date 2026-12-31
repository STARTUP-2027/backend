BEGIN;
CREATE TABLE IF NOT EXISTS certificate_issuer (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  issuer text NOT NULL,
  signatory text NOT NULL,
  designation text NOT NULL
);
INSERT INTO certificate_issuer (issuer, signatory, designation)
VALUES ('Astra Academy', 'Academic Office', 'Course Administration')
ON CONFLICT DO NOTHING;

ALTER TABLE certificates
  ADD COLUMN IF NOT EXISTS issuer text NOT NULL DEFAULT 'Astra Academy',
  ADD COLUMN IF NOT EXISTS signatory text NOT NULL DEFAULT 'Academic Office',
  ADD COLUMN IF NOT EXISTS designation text NOT NULL DEFAULT 'Course Administration',
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz,
  ADD COLUMN IF NOT EXISTS revoked_by uuid,
  ADD COLUMN IF NOT EXISTS revocation_reason text;
CREATE INDEX IF NOT EXISTS certificates_lookup ON certificates (lower(credential_id));
CREATE INDEX IF NOT EXISTS certificates_recent ON certificates (issued_at DESC, credential_id);
COMMIT;
