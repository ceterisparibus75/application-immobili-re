-- Préserver la classification en cas de renommage, de reclassement ou de nouvelle lecture.
ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "bankRestricted" boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.mygestia_document_bank_flag() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  labels text;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."bankRestricted" THEN
    NEW."bankRestricted" := true;
    RETURN NEW;
  END IF;
  labels := translate(lower(concat_ws(' ', NEW."fileName", NEW."storagePath", NEW.category,
    array_to_string(NEW."userTags", ' '), array_to_string(NEW."aiTags", ' '))), 'éèêëàâîïôùûç', 'eeeeaaiiouuc');
  labels := regexp_replace(labels, '[^a-z0-9]+', ' ', 'g');
  IF labels ~ '(^| )(sepa|pain 001|r ?i ?b|mouvements? bancaires?|iban|banque|releves? (de compte|bancaires?)|coordonnees bancaires|justificatif bancaire|releve d identite bancaire|bank statement)( |$|[0-9])'
    OR NEW."fileName" ~* '[.]xml$' OR NEW."storagePath" ~* '[.]xml$'
    OR concat_ws(' ', NEW."aiSummary", NEW."fullText") ~* '(relev[ée] d.identit[ée] bancaire|coordonn[ée]es bancaires|relev[ée] de compte bancaire|<Document[^>]*pain[.]001|bank statement)'
  THEN NEW."bankRestricted" := true;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE TRIGGER mygestia_bank_flag BEFORE INSERT OR UPDATE OF
  "bankRestricted", "fileName", "storagePath", category, "userTags", "aiTags", "aiSummary", "fullText"
ON "Document" FOR EACH ROW EXECUTE FUNCTION public.mygestia_document_bank_flag();

-- Reprise initiale. La deuxième exécution n'a pas à réécrire les pièces ordinaires.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = '"Document"'::regclass
                 AND tgname = 'mygestia_bank_flag' AND obj_description(oid, 'pg_trigger') = 'backfilled') THEN
    UPDATE "Document" SET "bankRestricted" = false WHERE NOT "bankRestricted";
    COMMENT ON TRIGGER mygestia_bank_flag ON "Document" IS 'backfilled';
  END IF;
END $$;
