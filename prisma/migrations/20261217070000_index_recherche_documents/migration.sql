-- Index de recherche dans le texte extrait des documents (décision « Index sur
-- fragments » de l'utilisateur, 17/12/2026). Équivalent de
-- scripts/20261217_index_recherche_documents.sql.
--
-- Index trigramme GIN sur "Document"."fullText" : la recherche « contient »
-- insensible à la casse (ILIKE '%…%', `contains` + `mode: "insensitive"` de
-- Prisma, requête de src/lib/document-content-search.ts) l'utilise au lieu de
-- relire le texte de chaque document de la société.
--
-- Idempotente : extension et index créés seulement s'ils manquent (catalogue
-- testé d'abord : `CREATE INDEX IF NOT EXISTS` prendrait le verrou avant de
-- constater que l'index existe). Sans CONCURRENTLY (interdit dans un bloc DO).
-- Verrou : SHARE sur "Document" pendant la construction — lectures possibles,
-- écritures (dépôts, lectures IA, modifications de fiche) en attente jusqu'à la
-- fin. lock_timeout ne borne que l'attente du verrou, pas la construction.
SET lock_timeout = '5s';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    EXECUTE 'CREATE EXTENSION IF NOT EXISTS pg_trgm';
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('"Document_fullText_trgm_idx"') IS NULL THEN
    EXECUTE 'CREATE INDEX "Document_fullText_trgm_idx" ON "Document" USING gin ("fullText" gin_trgm_ops)';
  END IF;
END $$;

RESET lock_timeout;
