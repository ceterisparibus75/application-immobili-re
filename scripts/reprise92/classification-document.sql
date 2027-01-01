-- Correctif à relire avant application par le propriétaire de la fonction.
-- Aucune modification des privilèges, du déclencheur ou du journal Prisma.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '2s';
DO $verify$
DECLARE
  prior text;
  unchanged constant text := $body$
BEGIN
  IF NOT NEW."bankRestricted" AND public.mygestia_bank_text(NEW."fullText") THEN
    NEW."bankRestricted" := true;
  END IF;
  RETURN NEW;
END $body$;
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_proc WHERE oid='public.mygestia_bank_text(text)'::regprocedure
      AND proisstrict AND prorettype='boolean'::regtype
  ) THEN RAISE EXCEPTION 'Classificateur STRICT requis'; END IF;
  SELECT prosrc INTO STRICT prior FROM pg_proc
    WHERE oid='public.mygestia_classify_bank_text()'::regprocedure
      AND NOT prosecdef AND prorettype='trigger'::regtype;
  IF btrim(prior) <> btrim(unchanged) THEN
    RAISE EXCEPTION 'Version inattendue du déclencheur de classement';
  END IF;
END $verify$;

-- STRICT renvoie NULL sur texte NULL. Le branchement séparé évite même de
-- préparer cet appel dans la session sans droit de lecture du texte.
CREATE OR REPLACE FUNCTION public.mygestia_classify_bank_text() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW."fullText" IS NULL THEN
    RETURN NEW;
  END IF;
  IF NOT NEW."bankRestricted" AND public.mygestia_bank_text(NEW."fullText") THEN
    NEW."bankRestricted" := true;
  END IF;
  RETURN NEW;
END $$;
COMMIT;
