#!/bin/bash
# Scénario « base déjà complète » (audit A293, 16/12/2026) : simule la
# production — structure complète issue de prisma/schema.prisma, index au nom
# tronqué (migration 20260506182000), RLS activée sur toutes les tables,
# _prisma_migrations pré-rempli des migrations antérieures au rattrapage — puis
# lance scripts/prisma-migrate-safe.sh (chemin du build Vercel) et exige que le
# catalogue ne change pas, hormis le renommage conditionnel de l'index tronqué.
#
# Usage : DATABASE_URL=<base PostgreSQL LOCALE et vide> [DIRECT_URL=<idem>] bash .github/scripts/base-comme-production.sh
# Ne jamais pointer vers une base distante : le script écrit dans la base.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL requis (base locale vide)}"
export DIRECT_URL="${DIRECT_URL:-$DATABASE_URL}"
case "$DATABASE_URL" in
  *localhost*|*127.0.0.1*) ;;
  *) echo "Refus : DATABASE_URL doit désigner une base locale." >&2; exit 1 ;;
esac

PSQL="psql $DATABASE_URL -q -v ON_ERROR_STOP=1"
TMP="$(mktemp -d)"
DERNIERE_ANTERIEURE="20261216119999"   # migrations antérieures au rattrapage
sha() { if command -v sha256sum >/dev/null; then sha256sum | cut -c1-64; else shasum -a 256 | cut -c1-64; fi; }

# La production a l’extension pg_trgm (schéma public) : l’index de recherche plein texte
# des documents (Document_fullText_trgm_idx, gin_trgm_ops) en dépend.
$PSQL -c "CREATE EXTENSION IF NOT EXISTS pg_trgm"

echo "1. Structure complète depuis prisma/schema.prisma"
npx prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script -o "$TMP/schema.sql"
$PSQL -f "$TMP/schema.sql"
# Prisma ne décrit pas l’index partiel FEC. Une base déjà complète
# le possède après le script comptable. Le contrôle de catalogue doit
# conserver sa définition exacte et détecter tout changement inattendu.
$PSQL -c 'CREATE UNIQUE INDEX "JournalEntry_fiscalYearId_fecEcritureNum_key"
  ON "JournalEntry" ("fiscalYearId", "fecEcritureNum")
  WHERE "fecEcritureNum" IS NOT NULL'

# La base complète possède aussi les deux index partiels d'arbitrage.
# Les définir indépendamment de la migration pour détecter toute dérive.
$PSQL <<'SQL'
CREATE UNIQUE INDEX "TreasuryArbitrage_pending"
  ON public."TreasuryArbitrage" ("sourceId", "targetId")
  WHERE "state" = 'PROPOSED';
CREATE UNIQUE INDEX "TreasuryArbitrage_active"
  ON public."TreasuryArbitrage" ("targetId")
  WHERE "state" IN ('APPROVED', 'PARTIAL', 'REVIEW');
SQL

# La file « À traiter » utilise deux index partiels absents du schéma Prisma.
$PSQL <<'SQL'
CREATE UNIQUE INDEX "WorkItemState_one_assigned_per_item"
  ON public."WorkItemState" ("societyId", "itemKey")
  WHERE "status" = 'ASSIGNED';
CREATE UNIQUE INDEX "WorkItemState_one_personal_state_per_user"
  ON public."WorkItemState" ("societyId", "itemKey", "userId")
  WHERE "status" IN ('DONE', 'IGNORED');
SQL

echo "2. État de la production : index tronqué, RLS sur toutes les tables"
$PSQL -c 'ALTER INDEX "InvoiceGenerationExclusion_societyId_leaseId_periodStart_pe_key" RENAME TO "InvoiceGenerationExclusion_societyId_leaseId_periodStart_period"'
$PSQL -c "DO \$\$ DECLARE t text; BEGIN FOR t IN SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' LOOP EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t); END LOOP; END \$\$"

echo "3. _prisma_migrations pré-rempli (migrations antérieures au rattrapage)"
$PSQL <<'SQL'
CREATE TABLE _prisma_migrations (
    id                      VARCHAR(36) PRIMARY KEY NOT NULL,
    checksum                VARCHAR(64) NOT NULL,
    finished_at             TIMESTAMPTZ,
    migration_name          VARCHAR(255) NOT NULL,
    logs                    TEXT,
    rolled_back_at          TIMESTAMPTZ,
    started_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    applied_steps_count     INTEGER NOT NULL DEFAULT 0
);
SQL
n=0
for f in prisma/migrations/*/migration.sql; do
  m="$(basename "$(dirname "$f")")"
  [[ "$m" > "$DERNIERE_ANTERIEURE" ]] && continue
  c="$(sha < "$f")"
  $PSQL -c "INSERT INTO _prisma_migrations VALUES (gen_random_uuid()::text, '$c', now(), '$m', NULL, NULL, now(), 1)"
  n=$((n + 1))
done
echo "   $n migrations enregistrées comme appliquées"

echo "4. Catalogue avant, build (prisma-migrate-safe.sh), catalogue après"
psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 -f .github/scripts/instantane-catalogue.sql > "$TMP/avant.txt"
SKIP_PRISMA_MIGRATE= bash scripts/prisma-migrate-safe.sh
psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 -f .github/scripts/instantane-catalogue.sql > "$TMP/apres.txt"

test -s "$TMP/avant.txt" && test -s "$TMP/apres.txt"
echo "5. Différences (seul le renommage de l'index InvoiceGenerationExclusion est admis)"
diff "$TMP/avant.txt" "$TMP/apres.txt" > "$TMP/diff.txt" || true
cat "$TMP/diff.txt"
if grep -E '^[<>]' "$TMP/diff.txt" | grep -v 'InvoiceGenerationExclusion_societyId_leaseId_periodStart_' ; then
  echo "ÉCHEC : la migration a modifié une base déjà complète." >&2
  exit 1
fi
echo "OK : $(wc -l < "$TMP/apres.txt") objets comparés, aucun autre changement."
