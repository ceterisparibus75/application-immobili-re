// Taux de TVA saisis dans les formulaires de bail (audit Codex A208, 16/12/2026).
//
// Règle unique : un taux saisi, même 0, est conservé tel quel ; seule une
// valeur ABSENTE (champ vide, null) prend la valeur par défaut. Jamais de
// `|| 20`, qui transformait une TVA de 0 % en 20 % (1 000 € HT devenaient
// 1 200 € TTC). La valeur par défaut du loyer dépend du type de bail
// (`getDefaultVat` : aucune TVA sur un bail d'habitation) ; celle des
// honoraires de gestion est le taux normal de 20 %.

import { getDefaultVat, type LeaseType } from "@/validations/lease";
import { parseNumberInput } from "@/lib/number-input";

/** Taux par défaut des honoraires de gestion déléguée (prestation de service). */
export const DEFAULT_MANAGEMENT_FEE_VAT_RATE = 20;

/** Taux de TVA du loyer : saisie conservée (0 compris), sinon défaut du type de bail. */
export function resolveLeaseVatRate(raw: string | number | null | undefined, leaseType: LeaseType): number {
  const parsed = parseNumberInput(raw ?? null);
  return parsed === null || Number.isNaN(parsed) ? getDefaultVat(leaseType).rate : parsed;
}

/** TVA applicable : choix explicite conservé, sinon défaut du type de bail. */
export function resolveLeaseVatApplicable(raw: boolean | null | undefined, leaseType: LeaseType): boolean {
  return typeof raw === "boolean" ? raw : getDefaultVat(leaseType).applicable;
}

/** Taux de TVA des honoraires de gestion : saisie conservée (0 compris), sinon 20 %. */
export function resolveManagementFeeVatRate(raw: string | number | null | undefined): number {
  const parsed = parseNumberInput(raw ?? null);
  return parsed === null || Number.isNaN(parsed) ? DEFAULT_MANAGEMENT_FEE_VAT_RATE : parsed;
}
