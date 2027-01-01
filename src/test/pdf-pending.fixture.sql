-- Prototype pour base jetable uniquement. Aucune migration commune.
CREATE SCHEMA lct_private;
REVOKE ALL ON SCHEMA lct_private FROM PUBLIC;
CREATE TABLE lct_private.pdf_pending (
  society_id text NOT NULL,
  invoice_id text NOT NULL,
  reservation_id uuid NOT NULL UNIQUE,
  object_bucket text NOT NULL,
  object_path text NOT NULL,
  digest_sha256 text NOT NULL CHECK (digest_sha256 ~ '^[0-9a-f]{64}$'),
  purpose text NOT NULL CHECK (purpose IN ('generation','envoi')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (society_id,invoice_id),
  UNIQUE (object_bucket,object_path)
);
REVOKE ALL ON lct_private.pdf_pending FROM PUBLIC;
