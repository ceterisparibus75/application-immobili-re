-- Suivi de l'envoi des invitations de contacts (audit Codex du 16/12/2026, A165 et A166).
--
-- À EXÉCUTER DANS LE SQL EDITOR DE SUPABASE AVANT LE DÉPLOIEMENT du commit
-- « Contacts : invitation confirmée par la messagerie, reprise et renvoi » :
-- le code lit et écrit ces colonnes (invitation d'un contact, fiche contact,
-- et toute lecture Prisma de "UserSociety", dont la connexion) et échouerait
-- sans elles.
--
-- Additif et idempotent (IF NOT EXISTS) : peut être relancé sans effet.
-- Aucun index, aucune reprise : les rattachements existants gardent
-- "invitationSentAt" à NULL. Un compte déjà connecté n'est pas concerné ; un
-- compte jamais connecté apparaît « invitation à renvoyer » sur la fiche du
-- contact. Production au 16/12/2026 : aucune invitation de contact au journal
-- d'audit ; 2 comptes jamais connectés, sans société, créés par
-- l'administration des utilisateurs (pas par un contact).

-- 1. Colonnes
ALTER TABLE "UserSociety" ADD COLUMN IF NOT EXISTS "invitationSentAt" TIMESTAMP(3);
ALTER TABLE "UserSociety" ADD COLUMN IF NOT EXISTS "invitationError" TEXT;

-- 2. Vérification : les deux colonnes attendues, puis les rattachements de
--    comptes jamais connectés (invitations à renvoyer).
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'UserSociety'
  AND column_name IN ('invitationSentAt', 'invitationError')
ORDER BY column_name;

SELECT COUNT(*) AS rattachements_comptes_jamais_connectes
FROM "UserSociety" us
JOIN "User" u ON u.id = us."userId"
WHERE u."lastLoginAt" IS NULL;
