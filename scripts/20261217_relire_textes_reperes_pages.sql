-- Relecture des textes de PDF qui contiennent les repères de page de pdf-parse
-- (17/12/2026, décision « Relire la nuit » de l'utilisateur).
--
-- Contexte : pdf-parse 2 ajoutait par défaut, après chaque page, une ligne
-- « -- N of M -- » (par exemple « -- 3 of 12 -- »). Tous les textes extraits au
-- dépôt depuis le passage à pdf-parse 2 en contiennent : un PDF scanné recevait le
-- texte « -- 1 of 1 -- » au lieu d'un texte vide, et une recherche dans le contenu
-- sur « of » ou « 12 » trouvait presque tous les documents. Le code corrigé lit
-- sans repère (`pageJoiner: ""`).
--
-- Ce script remet à NULL le texte des seuls documents que la tâche de nuit
-- `/api/cron/extract-document-text` relira (lots bornés, plusieurs nuits si le
-- volume est grand) : mêmes critères que sa sélection (`textBackfillCandidatesSql`,
-- src/lib/document-text-backfill.ts), sauf le délai d'une heure après le dépôt.
-- Restent intacts, puisque la nuit ne les relirait jamais : documents supprimés,
-- sans fichier en stockage, de plus de 50 Mo (52 428 800 octets), versions
-- remplacées par une version plus récente non supprimée, versions d'un document
-- d'origine supprimé. En attendant leur relecture, les documents remis à NULL ne
-- sont pas trouvés par leur contenu (ils le restent par leur nom, leur
-- description, leurs étiquettes et le résumé de l'IA).
--
-- À EXÉCUTER DANS LE SQL EDITOR DE SUPABASE APRÈS LE DÉPLOIEMENT du code qui lit
-- sans repère (sinon le dépôt continue d'en écrire), et après avoir vérifié sur
-- Vercel que la tâche de nuit analyse bien les PDF (voir CLAUDE.md, « Contrôles
-- sur Vercel après le déploiement »). Aucun changement de schéma, aucune
-- migration Prisma. Idempotent : relancé, il ne trouve plus rien (les textes
-- relus n'ont plus de repère) et ne change rien.
--
-- Motif retenu : une ligne entière « -- N of M -- » (N et M entiers), seule sur sa
-- ligne : précédée du début du texte ou d'un saut de ligne, suivie de la fin du
-- texte ou d'un saut de ligne. Un texte qui contient ces caractères ailleurs dans
-- une ligne n'est pas touché.
--
-- CONTRÔLE (lecture seule, à lancer avant puis après ; mêmes critères que la mise
-- à jour) :
--   SELECT count(*) AS textes_a_relire
--     FROM "Document" d
--    WHERE d."mimeType" = 'application/pdf'
--      AND d."fullText" ~ '(^|\n)-- [0-9]+ of [0-9]+ --(\n|$)'
--      AND d."deletedAt" IS NULL
--      AND d."storagePath" IS NOT NULL
--      AND (d."fileSize" IS NULL OR d."fileSize" <= 52428800)
--      AND (d."versionOf" IS NULL
--           OR EXISTS (SELECT 1 FROM "Document" p WHERE p."id" = d."versionOf" AND p."deletedAt" IS NULL))
--      AND NOT EXISTS (SELECT 1 FROM "Document" n
--                       WHERE n."versionOf" = COALESCE(d."versionOf", d."id") AND n."id" <> d."id"
--                         AND n."deletedAt" IS NULL AND n."versionNumber" > d."versionNumber");
-- Après exécution, le résultat doit être 0.
--
-- VERROU : verrous de ligne sur les documents modifiés seulement, le temps de la
-- mise à jour (quelques secondes pour quelques milliers de lignes).

SET lock_timeout = '5s';

UPDATE "Document" d
   SET "fullText" = NULL
 WHERE d."mimeType" = 'application/pdf'
   AND d."fullText" ~ '(^|\n)-- [0-9]+ of [0-9]+ --(\n|$)'
   AND d."deletedAt" IS NULL
   AND d."storagePath" IS NOT NULL
   AND (d."fileSize" IS NULL OR d."fileSize" <= 52428800)
   AND (d."versionOf" IS NULL
        OR EXISTS (SELECT 1 FROM "Document" p WHERE p."id" = d."versionOf" AND p."deletedAt" IS NULL))
   AND NOT EXISTS (SELECT 1 FROM "Document" n
                    WHERE n."versionOf" = COALESCE(d."versionOf", d."id") AND n."id" <> d."id"
                      AND n."deletedAt" IS NULL AND n."versionNumber" > d."versionNumber");

RESET lock_timeout;
