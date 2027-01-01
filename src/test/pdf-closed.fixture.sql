-- Extension privée de recette uniquement. Prérequis : pdf_pending et sa garde différée.
CREATE TABLE lct_private.pdf_closed (
  reservation_id uuid PRIMARY KEY,
  society_id text NOT NULL,
  invoice_id text NOT NULL,
  tenant_id text NOT NULL,
  lease_id text,
  invoice_type text NOT NULL,
  invoice_number text NOT NULL CHECK (invoice_number <> ''),
  object_bucket text NOT NULL,
  object_path text NOT NULL,
  digest_sha256 text NOT NULL CHECK (digest_sha256 ~ '^[0-9a-f]{64}$'),
  purpose text NOT NULL CHECK (purpose IN ('generation','envoi')),
  previous_path text,
  closed_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
  UNIQUE (object_bucket, object_path)
);
CREATE UNIQUE INDEX pdf_generation_unique ON lct_private.pdf_closed(society_id,invoice_id)
  WHERE purpose='generation';
CREATE INDEX pdf_closed_invoice ON lct_private.pdf_closed(society_id,invoice_id);
ALTER TABLE lct_private.pdf_closed ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON lct_private.pdf_closed FROM PUBLIC;

-- La clôture d'essai utilise ce même chemin puis revient au point de sauvegarde.
CREATE FUNCTION lct_private.enregistrer_version() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO lct_private.pdf_closed
    (reservation_id,society_id,invoice_id,tenant_id,lease_id,invoice_type,invoice_number,
     object_bucket,object_path,digest_sha256,purpose,previous_path)
  SELECT OLD.reservation_id,OLD.society_id,OLD.invoice_id,i."tenantId",i."leaseId",
         i."invoiceType"::text,i."invoiceNumber",OLD.object_bucket,OLD.object_path,
         OLD.digest_sha256,OLD.purpose,
         CASE WHEN i."fileUrl" IS DISTINCT FROM OLD.object_path AND i."fileUrl" NOT LIKE 'http%'
              THEN i."fileUrl" END
    FROM public."Invoice" i WHERE i.id=OLD.invoice_id AND i."societyId"=OLD.society_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Dossier non vérifiable'; END IF;
  RETURN OLD;
END $$;
CREATE FUNCTION lct_private.controler_version() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF pg_trigger_depth()<>2 OR NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgrelid='lct_private.pdf_pending'::regclass
      AND tgname='controle_cloture' AND tgenabled IN ('O','A')
      AND tgdeferrable AND tginitdeferred
      AND tgfoid='lct_private.verifier_cloture()'::regprocedure
  ) THEN RAISE EXCEPTION 'Clôture non attestée'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION lct_private.controler_version(),lct_private.enregistrer_version() FROM PUBLIC;
CREATE TRIGGER controle_version BEFORE INSERT ON lct_private.pdf_closed
FOR EACH ROW EXECUTE FUNCTION lct_private.controler_version();
CREATE TRIGGER version_cloturee AFTER DELETE ON lct_private.pdf_pending
FOR EACH ROW EXECUTE FUNCTION lct_private.enregistrer_version();
