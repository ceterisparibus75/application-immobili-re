-- Index de recherche dans le texte extrait des documents (17/12/2026, décision
-- « Index sur fragments » de l'utilisateur). Équivalent de la migration
-- prisma/migrations/20261217070000_index_recherche_documents.
--
-- À EXÉCUTER DANS LE SQL EDITOR DE SUPABASE AVANT LE DÉPLOIEMENT du commit
-- « MIGRATION-GATED GED : index trigramme sur le texte extrait » (sinon le build
-- Vercel crée l'index lui-même pendant `prisma migrate deploy`, sous le même
-- verrou). Le code fonctionne sans l'index : il accélère seulement la recherche.
--
-- Additif et idempotent : peut être relancé sans effet. Sans CONCURRENTLY : le
-- SQL Editor exécute le script dans une transaction, où CONCURRENTLY est refusé
-- (erreur 25001).
--
-- VERROU : SHARE sur "Document" pendant toute la construction de l'index. Les
-- lectures continuent ; les écritures sur "Document" (dépôt d'un fichier, d'une
-- version, résultat d'une lecture IA, modification d'une fiche, corbeille)
-- attendent la fin. À passer en dehors des heures d'usage.
--
-- DURÉE : proportionnelle au volume de texte extrait. Mesurer d'abord (lecture
-- seule) :
--   SELECT count(*) AS documents_avec_texte,
--          pg_size_pretty(coalesce(sum(octet_length("fullText")), 0)) AS volume_texte
--     FROM "Document" WHERE "fullText" IS NOT NULL;
-- Ordre de grandeur : quelques secondes pour quelques dizaines de Mo de texte,
-- de l'ordre de la minute au-delà de quelques centaines de Mo (chaque document
-- porte au plus 100 000 caractères).

SET lock_timeout = '5s';

-- Déjà présente en production si scripts/20261215_index_listes_paginees.sql a été passé.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

DO $$
BEGIN
  IF to_regclass('"Document_fullText_trgm_idx"') IS NULL THEN
    EXECUTE 'CREATE INDEX "Document_fullText_trgm_idx" ON "Document" USING gin ("fullText" gin_trgm_ops)';
  END IF;
END $$;

RESET lock_timeout;

-- Contrôle (lecture seule) : index présent et valide.
-- SELECT c.relname, i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
--  WHERE c.relname = 'Document_fullText_trgm_idx';
