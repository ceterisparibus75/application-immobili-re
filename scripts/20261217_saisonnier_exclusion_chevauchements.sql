-- Location saisonnière : contrainte d'exclusion contre les réservations qui se
-- chevauchent (audit Codex, A113 — complément facultatif, 17/12/2026).
--
-- Le code empêche déjà le chevauchement (verrou de ligne sur le logement puis
-- contrôle sous verrou, src/actions/seasonal.ts) et NE DÉPEND PAS de ce
-- script. La contrainte est un second rempart, en base, contre toute écriture
-- qui contournerait l'application (import, script, requête manuelle).
--
-- Portée : réservations non annulées (hors CANCELLED et NO_SHOW) d'un même
-- logement. Intervalles semi-ouverts [arrivée, départ[ : le jour de départ
-- peut être le jour d'arrivée suivant. Les indisponibilités (table
-- "SeasonalBlockedDate") restent contrôlées par l'application seule : une
-- contrainte d'exclusion ne porte que sur une table.
--
-- Plage en `tsrange` (horodatages exacts, comme le contrôle de l'application)
-- plutôt qu'en `daterange` : les colonnes sont des timestamp(3) ; une heure
-- autre que minuit tronquée au jour pourrait créer un faux conflit.
--
-- Idempotent : extension et contrainte créées seulement si absentes. Sans
-- CONCURRENTLY (le SQL Editor de Supabase exécute dans une transaction).
-- Contrôle préalable : le script s'ARRÊTE, sans rien créer, si des
-- réservations se chevauchent déjà (à traiter d'abord).
-- Production au 17/12/2026 (lecture seule) : 0 réservation, 0 chevauchement.

CREATE EXTENSION IF NOT EXISTS btree_gist;

DO $$
DECLARE
  nb_chevauchements integer;
BEGIN
  SELECT count(*) INTO nb_chevauchements
  FROM "SeasonalBooking" a
  JOIN "SeasonalBooking" b
    ON a."propertyId" = b."propertyId"
   AND a.id < b.id
   AND a."checkIn" < b."checkOut"
   AND b."checkIn" < a."checkOut"
  WHERE a.status NOT IN ('CANCELLED', 'NO_SHOW')
    AND b.status NOT IN ('CANCELLED', 'NO_SHOW');

  IF nb_chevauchements > 0 THEN
    RAISE EXCEPTION 'Contrainte non créée : % paire(s) de réservations se chevauchent déjà. Les traiter avant de relancer le script.', nb_chevauchements;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'SeasonalBooking_no_overlap'
  ) THEN
    ALTER TABLE "SeasonalBooking"
      ADD CONSTRAINT "SeasonalBooking_no_overlap"
      EXCLUDE USING gist (
        "propertyId" WITH =,
        tsrange("checkIn", "checkOut", '[)') WITH &&
      )
      WHERE (status NOT IN ('CANCELLED', 'NO_SHOW'));
  END IF;
END $$;

-- Contrôle après exécution :
-- SELECT conname FROM pg_constraint WHERE conname = 'SeasonalBooking_no_overlap';
