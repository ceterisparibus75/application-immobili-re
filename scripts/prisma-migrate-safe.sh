#!/bin/bash
# Migration Prisma robuste pour builds Vercel :
# 1) Reset des migrations en état "failed" si présentes (héritage db push)
# 2) Application normale via migrate deploy
#
# Les migrations sont écrites en idempotent (ADD COLUMN IF NOT EXISTS, etc.)
# donc re-appliquer une migration dont les colonnes existent déjà passe
# sans erreur. Ce script débloque juste les états inconsistants.
set -e

# CI (E2E / Build) : base factice, pas de migration à appliquer.
if [ "${SKIP_PRISMA_MIGRATE:-}" = "1" ]; then
  echo "[prisma-migrate-safe] SKIP_PRISMA_MIGRATE=1 — migrations ignorées."
  exit 0
fi

# Liste des migrations connues comme potentiellement en failed state
# (héritage db push antérieur ou builds précédents ayant échoué).
# Ajouter ici toute nouvelle migration qui pourrait tomber dans ce cas.
FAILED_CANDIDATES=(
  "20260625180000_tenant_default_invoice_note"
  "20260628230000_lease_fixed_indexation"
  "20260629000000_lease_billing_anchor"
  "20260724170000_society_sender_domain"
  "20260805170000_user_daily_digest"
  "20260805200000_stripe_connect"
  "20260819180000_user_unified_sender"
  "20260824180000_tenant_display_name"
  "20260916150000_tenant_mandataire_and_magic_link"
  "20260930100000_bank_account_sync_diagnostics"
  "20261005150000_bank_consent_expiry_notice"
  "20261007120000_accounting_integrity_fixes"
  "20261007200000_journal_entry_fiscal_year_backfill"
  "20261007210000_journal_entry_fec_number"
  "20261007220000_accounting_category_mapping"
  "20261007230000_journal_entry_fiscal_year_not_null"
  # Rattrapage A293 (16/12/2026) : entièrement idempotente, un rejeu après
  # échec (ex. lock_timeout de 5 s dépassé) est sûr.
  "20261216120000_rattrapage_scripts_sql"
  "20261216130000_comptabilite_fec_ligne_figee"
  # Préférences de notification (décision du 16/12/2026) : colonnes de "User",
  # blocs DO idempotents.
  "20261216350000_preferences_notifications"
  # Appels de loyer automatiques (audit A520, relecture R13, décision I3 du
  # 16/12/2026) : colonnes nullables de "Invoice" et "Lease", table
  # "RentCallDraftDeletion", blocs DO idempotents.
  "20261216380000_brouillons_notification_a_reprendre"
  # Appels de loyer automatiques (« Colonne dédiée », décision du 17/12/2026) :
  # colonne nullable "Invoice"."draftNotificationFailedAt", bloc DO idempotent.
  "20261217090000_echec_annonce_brouillons"
)

for m in "${FAILED_CANDIDATES[@]}"; do
  # `resolve --rolled-back` échoue silencieusement si la migration n'est pas
  # en failed state — c'est le comportement attendu (idempotent).
  npx prisma migrate resolve --rolled-back "$m" 2>/dev/null || true
done

# Applique toutes les migrations pendantes. Grâce à IF NOT EXISTS, une
# migration dont les colonnes existent déjà se termine sans erreur.
npx prisma migrate deploy
