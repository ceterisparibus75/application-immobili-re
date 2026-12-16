-- Notification « Document transmis par un locataire » (audit A217, 17/12/2026).
--
-- À EXÉCUTER DANS LE SQL EDITOR DE SUPABASE AVANT LE DÉPLOIEMENT du commit
-- « Portail : dépôt de document enregistré dans la GED (A216, A217) » :
-- `POST /api/portal/upload-document` notifie les gestionnaires avec le type
-- DOCUMENT_RECEIVED. Sans cette valeur, le dépôt et sa fiche Document sont bien
-- enregistrés, mais la notification échoue (erreur signalée, aucune perte).
--
-- Additif et idempotent : peut être relancé sans effet.
-- ⚠️ ALTER TYPE … ADD VALUE s'exécute SEUL (ligne sélectionnée, hors transaction).
-- Il n'y a pas de base de développement : production seulement.

ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'DOCUMENT_RECEIVED';

-- Contrôle : doit renvoyer une ligne.
-- SELECT enumlabel FROM pg_enum
-- WHERE enumtypid = '"NotificationType"'::regtype AND enumlabel = 'DOCUMENT_RECEIVED';
