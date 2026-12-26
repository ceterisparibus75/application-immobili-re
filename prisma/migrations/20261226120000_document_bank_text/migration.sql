-- Complément au classement initial. Un IBAN seul est aussi fréquent sur les factures.
CREATE OR REPLACE FUNCTION public.mygestia_bank_text(body text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT body ~* '(relev[ée][[:space:]]+d[’'' ]?identit[ée][[:space:]]+bancaire|bank[[:space:]]+account[[:space:]]+statement)'
      OR (body ~* '(solde[[:space:]]+(initial|pr[ée]c[ée]dent|cr[ée]diteur|d[ée]biteur)|ancien[[:space:]]+solde)'
          AND body ~* '(nouveau[[:space:]]+solde|solde[[:space:]]+final)'
          AND body ~* '(date[[:space:]]+(de[[:space:]]+)?valeur|iban|bic)')
$$;

CREATE OR REPLACE FUNCTION public.mygestia_classify_bank_text() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NOT NEW."bankRestricted" AND public.mygestia_bank_text(NEW."fullText") THEN
    NEW."bankRestricted" := true;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE TRIGGER mygestia_bank_text_flag BEFORE INSERT OR UPDATE OF "fullText"
ON "Document" FOR EACH ROW EXECUTE FUNCTION public.mygestia_classify_bank_text();

UPDATE "Document" SET "bankRestricted" = true
WHERE NOT "bankRestricted" AND "fullText" IS NOT NULL AND public.mygestia_bank_text("fullText");
