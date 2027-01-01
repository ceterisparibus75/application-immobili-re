#!/usr/bin/env bash
# Depuis la racine, après prisma generate. PostgreSQL 17, socket privé sans TCP.
set -euo pipefail
umask 077
dir=$(mktemp -d /tmp/archives-pg.XXXXXXXX)
trap 'if [[ -f "$dir/data/postmaster.pid" ]]; then pg_ctl -D "$dir/data" -m fast -w stop || exit 1; fi; rm -rf -- "$dir"' EXIT
unset PGSERVICE PGOPTIONS PGHOSTADDR PGSSLMODE PGPASSWORD PDF_WRITER_POOL
export LC_ALL=C LANG=C PGHOST="$dir" PGPORT=54967 PGUSER=owner_test PGDATABASE=postgres
initdb -U "$PGUSER" -D "$dir/data" --no-locale -E UTF8 -A trust >/dev/null
pg_ctl -D "$dir/data" -o "-h '' -k $dir -p $PGPORT" -l "$dir/log" -w start || { tail "$dir/log"; exit 1; }
sql=(psql -X -q -v ON_ERROR_STOP=1)
migrations=(prisma/migrations/[0-9]*/migration.sql)
[[ ${#migrations[@]} == 92 ]]
for f in "${migrations[@]}"; do cat "$f"; echo; done | "${sql[@]}" > /dev/null
"${sql[@]}" <<'SQL'
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE ROLE mygestia_pra_reader LOGIN;
CREATE ROLE mygestia_app_server NOINHERIT LOGIN BYPASSRLS;
GRANT USAGE ON SCHEMA public TO mygestia_app_server;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO mygestia_app_server;
ALTER TABLE "Invoice" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditLog" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Document" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "EmailDeliveryProof" ENABLE ROW LEVEL SECURITY;
REVOKE EXECUTE ON FUNCTION public.mygestia_bank_text(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mygestia_bank_text(text) TO mygestia_app_server;
SQL
"${sql[@]}" -f scripts/reprise92/classification-document.sql
node --require tsx/cjs scripts/reprise92/archive-pg.mjs
