#!/bin/sh
# Contexte de construction minimal, local et jetable. Aucun envoi.
set -eu
umask 077
cd "$(dirname "$0")/../.."
stage=$(mktemp -d "${TMPDIR:-/tmp}/mygestia-worker.XXXXXXXX")
mkdir -p "$stage/prisma" "$stage/src/lib" "$stage/ops/transfers"
cp package.json package-lock.json prisma.config.ts tsconfig.json "$stage/"
cp prisma/schema.prisma "$stage/prisma/"
cp src/lib/postgres-tls.mjs "$stage/src/lib/"
cp ops/transfers/mg-supa-ca.crt ops/transfers/fly.toml ops/transfers/Dockerfile "$stage/"
cp ops/transfers/start.sh ops/transfers/worker.ts "$stage/ops/transfers/"
for module in dataroom-health transfer-scan prisma zod-fr number-input env transfer transfer-plans \
  dataroom-entitlements plan-limits stripe proprietaire-access demo-society \
  stripe-subscription-state subscription-coverage dataroom-plans transfer-source \
  document-upload-security storage-paths bank-document society-storage dataroom-policy \
  dataroom-templates dataroom-vision dataroom-closing dataroom-signature-policy \
  dataroom-nda-server dataroom-nda; do
  cp "src/lib/$module.ts" "$stage/src/lib/"
done
printf '%s\n' "$stage"
