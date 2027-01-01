#!/bin/sh
set -eu
cd "$(dirname "$0")"
# Émet uniquement du SQL sur la sortie standard. Aucun raccordement à une base.
echo 'BEGIN;'
for f in pdf-registers.sql pdf-role.sql pdf-application.sql pdf-evidence.sql pdf-delivery.sql comptes.sql; do
  test -s "$f"
  sed -e '/^BEGIN;$/d' -e '/^COMMIT;$/d' "$f"
done
echo 'COMMIT;'
