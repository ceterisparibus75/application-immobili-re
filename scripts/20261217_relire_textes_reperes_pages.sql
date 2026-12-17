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
-- Ce script remet à NULL le texte des documents concernés : la tâche de nuit
-- `/api/cron/extract-document-text` les relit (dernières versions seulement, lots
-- bornés, plusieurs nuits si le volume est grand). En attendant leur relecture, ces
-- documents ne sont pas trouvés par leur contenu (ils le restent par leur nom,
-- leur description, leurs étiquettes et le résumé de l'IA). Les versions
-- remplacées ne sont pas relues ; la recherche dans le contenu ne porte que sur la
-- dernière version de chaque document.
--
-- À EXÉCUTER DANS LE SQL EDITOR DE SUPABASE APRÈS LE DÉPLOIEMENT du code qui lit
-- sans repère (sinon le dépôt continue d'en écrire). Aucun changement de schéma,
-- aucune migration Prisma. Idempotent : relancé, il ne trouve plus rien (les textes
-- relus n'ont plus de repère) et ne change rien.
--
-- Motif retenu : une ligne entière « -- N of M -- » (N et M entiers), seule sur sa
-- ligne : précédée du début du texte ou d'un saut de ligne, suivie de la fin du
-- texte ou d'un saut de ligne. Un texte qui contient ces caractères ailleurs dans
-- une ligne n'est pas touché.
--
-- CONTRÔLE (lecture seule, à lancer avant puis après) :
--   SELECT count(*) AS textes_avec_reperes,
--          count(*) FILTER (WHERE "deletedAt" IS NULL) AS dont_non_supprimes
--     FROM "Document"
--    WHERE "mimeType" = 'application/pdf'
--      AND "fullText" ~ '(^|\n)-- [0-9]+ of [0-9]+ --(\n|$)';
-- Après exécution, le résultat doit être 0.
--
-- VERROU : verrous de ligne sur les documents modifiés seulement, le temps de la
-- mise à jour (quelques secondes pour quelques milliers de lignes).

SET lock_timeout = '5s';

UPDATE "Document"
   SET "fullText" = NULL
 WHERE "mimeType" = 'application/pdf'
   AND "fullText" ~ '(^|\n)-- [0-9]+ of [0-9]+ --(\n|$)';
