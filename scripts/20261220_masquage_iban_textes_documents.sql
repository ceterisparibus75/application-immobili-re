-- Masquage des IBAN déjà présents dans le texte extrait des documents et dans les
-- lectures de l'IA (revue de sécurité du 20/12/2026).
--
-- Contexte : le texte extrait des PDF (`Document.fullText`, recherche dans le
-- contenu) et la lecture de l'IA (`aiSummary`, `aiTags`, `aiMetadata`) contenaient
-- les IBAN en clair (RIB, relevés, baux). Le code déployé les masque désormais
-- (`maskIbansInText`, src/lib/iban-text-mask.ts : « FR76 •••• 0189 »). Ce script
-- traite les lignes déjà enregistrées. Les fichiers eux-mêmes ne sont pas touchés.
--
-- Différences avec le code (PostgreSQL ne vérifie ni la clé modulo 97 ni la longueur
-- par pays) : toute suite « 2 lettres + 2 chiffres + au moins 12 caractères en groupes
-- de 4 » (séparés ou non par une espace, un point, un tiret ou un saut de ligne,
-- majuscules ou minuscules) devient « FR76 •••• » ; un numéro de TVA (13 caractères)
-- n'est pas touché. Limites acceptées : une référence de cette forme serait masquée
-- aussi, et un mot de 4 caractères collé à l'IBAN peut être englobé ; seul le texte de
-- recherche et la lecture de l'IA changent.
--
-- À EXÉCUTER DANS LE SQL EDITOR DE SUPABASE APRÈS LE DÉPLOIEMENT (sinon un dépôt
-- fait entre-temps garderait son IBAN en clair). Aucun changement de schéma, aucune
-- migration Prisma. Idempotent : relancé, il ne trouve plus rien.
--
-- CONTRÔLE (lecture seule, avant puis après ; 0 partout attendu après) :
--   SELECT count(*) FILTER (WHERE "fullText" ~ '\m[A-Za-z]{2}[0-9]{2}([ .\n-]?[A-Za-z0-9]{4}){3,7}([ .\n-]?[A-Za-z0-9]{1,4})?\M') AS textes,
--          count(*) FILTER (WHERE "aiSummary" ~ '\m[A-Za-z]{2}[0-9]{2}([ .\n-]?[A-Za-z0-9]{4}){3,7}([ .\n-]?[A-Za-z0-9]{1,4})?\M') AS resumes,
--          count(*) FILTER (WHERE array_to_string("aiTags", ' ') ~ '\m[A-Za-z]{2}[0-9]{2}([ .\n-]?[A-Za-z0-9]{4}){3,7}([ .\n-]?[A-Za-z0-9]{1,4})?\M') AS etiquettes,
--          count(*) FILTER (WHERE "aiMetadata"::text ~ '\m[A-Za-z]{2}[0-9]{2}([ .\n-]?[A-Za-z0-9]{4}){3,7}([ .\n-]?[A-Za-z0-9]{1,4})?\M') AS metadonnees
--     FROM "Document";
--
-- VERROU : verrous de ligne sur les documents modifiés seulement.

SET lock_timeout = '5s';

UPDATE "Document"
   SET "fullText" = regexp_replace("fullText", '\m([A-Za-z]{2}[0-9]{2})([ .\n-]?[A-Za-z0-9]{4}){3,7}([ .\n-]?[A-Za-z0-9]{1,4})?\M', '\1 ••••', 'g')
 WHERE "fullText" ~ '\m[A-Za-z]{2}[0-9]{2}([ .\n-]?[A-Za-z0-9]{4}){3,7}([ .\n-]?[A-Za-z0-9]{1,4})?\M';

UPDATE "Document"
   SET "aiSummary" = regexp_replace("aiSummary", '\m([A-Za-z]{2}[0-9]{2})([ .\n-]?[A-Za-z0-9]{4}){3,7}([ .\n-]?[A-Za-z0-9]{1,4})?\M', '\1 ••••', 'g')
 WHERE "aiSummary" ~ '\m[A-Za-z]{2}[0-9]{2}([ .\n-]?[A-Za-z0-9]{4}){3,7}([ .\n-]?[A-Za-z0-9]{1,4})?\M';

UPDATE "Document"
   SET "aiTags" = ARRAY(SELECT regexp_replace(t, '\m([A-Za-z]{2}[0-9]{2})([ .\n-]?[A-Za-z0-9]{4}){3,7}([ .\n-]?[A-Za-z0-9]{1,4})?\M', '\1 ••••', 'g') FROM unnest("aiTags") AS t)
 WHERE array_to_string("aiTags", ' ') ~ '\m[A-Za-z]{2}[0-9]{2}([ .\n-]?[A-Za-z0-9]{4}){3,7}([ .\n-]?[A-Za-z0-9]{1,4})?\M';

UPDATE "Document"
   SET "aiMetadata" = regexp_replace("aiMetadata"::text, '\m([A-Za-z]{2}[0-9]{2})([ .\n-]?[A-Za-z0-9]{4}){3,7}([ .\n-]?[A-Za-z0-9]{1,4})?\M', '\1 ••••', 'g')::jsonb
 WHERE "aiMetadata"::text ~ '\m[A-Za-z]{2}[0-9]{2}([ .\n-]?[A-Za-z0-9]{4}){3,7}([ .\n-]?[A-Za-z0-9]{1,4})?\M';

RESET lock_timeout;
