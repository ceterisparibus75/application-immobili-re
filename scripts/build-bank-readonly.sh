#!/bin/bash
# Livraison bancaire. Un écart arrête la construction sans repli sur migrate.
set -euo pipefail
if [[ "${VERCEL_ENV:-}" == preview && "${MG92_PRIVATE:-}" == 1 ]]; then
  node scripts/reprise92/verification-preview.mjs
fi
node scripts/check-migrations-readonly.mjs
node scripts/check-api-rls.mjs
# Variables éphémères du processus de construction uniquement. Ne pas injecter
# de connexion opérationnelle dans la génération des pages.
export DATABASE_URL='postgresql://localhost:1/build_offline' DIRECT_URL='postgresql://localhost:1/build_offline'
unset PGHOST PGUSER PGPASSWORD PGDATABASE POSTGRES_URL POSTGRES_PRISMA_URL SUPABASE_SERVICE_ROLE_KEY
./node_modules/.bin/prisma generate
./node_modules/.bin/next build
