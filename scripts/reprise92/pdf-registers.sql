-- Migration permanente, une seule transaction. Arrêt sur schéma préexistant.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '20s';
SELECT pg_advisory_xact_lock(30122026, 1501);
DO $check$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='mygestia_pra_reader'
    AND rolcanlogin AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
    OR pg_has_role('mygestia_pra_reader',current_user,'MEMBER')
 THEN RAISE EXCEPTION 'Lecteur PRA non conforme'; END IF;
 IF (SELECT count(*) FROM pg_class WHERE oid IN ('public."Invoice"'::regclass,'public."AuditLog"'::regclass)
    AND relowner=current_user::regrole AND relrowsecurity) <> 2
 THEN RAISE EXCEPTION 'Propriétaire ou isolation incompatible'; END IF;
 PERFORM id,"societyId","tenantId","leaseId","fileUrl","invoiceType","invoiceNumber" FROM public."Invoice" LIMIT 0;
 PERFORM id,"societyId","entityId",entity,action,details FROM public."AuditLog" WHERE action='GENERATE_PDF' LIMIT 0;
END $check$;
CREATE SCHEMA lct_private;
REVOKE ALL ON SCHEMA lct_private FROM PUBLIC;
CREATE TABLE lct_private.pdf_pending (
  society_id text NOT NULL,
  invoice_id text NOT NULL,
  reservation_id uuid NOT NULL UNIQUE,
  object_bucket text NOT NULL CHECK (object_bucket ~ '^[A-Za-z0-9._-]+$'),
  object_path text NOT NULL CHECK (
    society_id ~ '^[A-Za-z0-9_-]+$' AND split_part(object_path,'/',2)=society_id
    AND object_path ~ '^(invoices|quittances)/[A-Za-z0-9_-]+/[0-9]{4}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]pdf$'),
  digest_sha256 text NOT NULL CHECK (digest_sha256 ~ '^[0-9a-f]{64}$'),
  purpose text NOT NULL CHECK (purpose IN ('generation','envoi')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (society_id,invoice_id),
  UNIQUE (object_bucket,object_path)
);
REVOKE ALL ON lct_private.pdf_pending FROM PUBLIC;
CREATE FUNCTION lct_private.verifier_cloture() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE nb integer; ok boolean;
BEGIN
  SELECT count(*),bool_and(
    v.id IS DISTINCT FROM p.id AND v.details->>'format'='pdf-version'
    AND p.details ? 'previous'
    AND ((i."invoiceType"::text='QUITTANCE')=(split_part(OLD.object_path,'/',1)='quittances'))
    AND v.details->>'reservationId'=OLD.reservation_id::text
    AND v.details - 'format' - 'reservationId' = p.details - 'format'
    AND p.details @> jsonb_build_object('format','pdf-reservation',
        'bucket',OLD.object_bucket,'storagePath',OLD.object_path,
        'sha256',OLD.digest_sha256,'purpose',OLD.purpose)
    AND p.details->>'tenantId'=i."tenantId"
    AND p.details ? 'leaseId'
    AND (p.details->>'leaseId') IS NOT DISTINCT FROM i."leaseId"
    AND (OLD.purpose <> 'generation' OR i."fileUrl"=OLD.object_path)
  ) INTO nb,ok
  FROM public."AuditLog" p
  JOIN public."AuditLog" v ON v."societyId"=p."societyId" AND v."entityId"=p."entityId"
    AND v.entity='Invoice' AND v.action='GENERATE_PDF'
    AND v.details->>'reservationId'=OLD.reservation_id::text
  JOIN public."Invoice" i ON i.id=p."entityId" AND i."societyId"=p."societyId"
  WHERE p.id=OLD.reservation_id::text AND p."societyId"=OLD.society_id
    AND p."entityId"=OLD.invoice_id AND p.entity='InvoicePdfReservation' AND p.action='GENERATE_PDF';
  IF nb<>1 OR ok IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Réservation non rapprochée' USING ERRCODE='23514';
  END IF;
  RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION lct_private.verifier_cloture() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER controle_cloture AFTER DELETE ON lct_private.pdf_pending DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION lct_private.verifier_cloture();
CREATE TABLE lct_private.pdf_closed (
  reservation_id uuid PRIMARY KEY,
  society_id text NOT NULL,
  invoice_id text NOT NULL,
  tenant_id text NOT NULL,
  lease_id text,
  invoice_type text NOT NULL,
  invoice_number text NOT NULL CHECK (invoice_number <> ''),
  object_bucket text NOT NULL CHECK (object_bucket ~ '^[A-Za-z0-9._-]+$'),
  object_path text NOT NULL CHECK (
    society_id ~ '^[A-Za-z0-9_-]+$' AND split_part(object_path,'/',2)=society_id
    AND object_path ~ '^(invoices|quittances)/[A-Za-z0-9_-]+/[0-9]{4}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]pdf$'),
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

ALTER TABLE lct_private.pdf_pending ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION lct_private.refuser_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 RAISE EXCEPTION 'Registre PDF immuable' USING ERRCODE='23514';
END $$;
CREATE TRIGGER sceller_versions BEFORE UPDATE OR DELETE OR TRUNCATE ON lct_private.pdf_closed
FOR EACH STATEMENT EXECUTE FUNCTION lct_private.refuser_mutation();
CREATE TRIGGER sceller_reservations BEFORE UPDATE OR TRUNCATE ON lct_private.pdf_pending
FOR EACH STATEMENT EXECUTE FUNCTION lct_private.refuser_mutation();
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA lct_private FROM PUBLIC;
DO $priv$
DECLARE r text;
BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role','mygestia_pra_reader') LOOP
  EXECUTE format('REVOKE ALL ON SCHEMA lct_private FROM %I',r);
  EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA lct_private FROM %I',r);
  EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA lct_private FROM %I',r);
 END LOOP;
END $priv$;
DO $$
BEGIN
 IF (SELECT count(*) FROM pg_tables WHERE schemaname='lct_private'
    AND tablename IN ('pdf_pending','pdf_closed') AND rowsecurity) <> 2
 THEN RAISE EXCEPTION 'Deux registres PDF protégés requis'; END IF;
END $$;
GRANT USAGE ON SCHEMA lct_private TO mygestia_pra_reader;
GRANT SELECT ON lct_private.pdf_pending,lct_private.pdf_closed TO mygestia_pra_reader;
CREATE POLICY pra_snapshot ON lct_private.pdf_pending FOR SELECT TO mygestia_pra_reader USING (true);
CREATE POLICY pra_snapshot ON lct_private.pdf_closed FOR SELECT TO mygestia_pra_reader USING (true);

DO $post$
BEGIN
 IF EXISTS (SELECT FROM pg_roles r WHERE rolname IN ('anon','authenticated','service_role')
   AND has_schema_privilege(r.oid,'lct_private','USAGE'))
 OR EXISTS (SELECT FROM pg_class c WHERE relnamespace='lct_private'::regnamespace AND relkind='r'
   AND (NOT relrowsecurity OR NOT has_table_privilege('mygestia_pra_reader',c.oid,'SELECT')
   OR has_table_privilege('mygestia_pra_reader',c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')))
 THEN RAISE EXCEPTION 'Accès inattendu'; END IF;
END $post$;
COMMIT;
