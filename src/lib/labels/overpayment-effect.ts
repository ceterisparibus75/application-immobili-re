/**
 * Effet de la suppression d'une ancienne reprise « Avoir — trop-perçu sur
 * virement » (nettoyage des trop-perçus, `src/lib/overpayment-effect.ts`).
 * Fichier sans dépendance serveur : importable par l'écran.
 */
export type OverpaymentEffectStatus =
  | "DOUBLON"
  | "SANS_EFFET"
  | "CREDIT_REEL"
  | "AUTRE_LOCATAIRE"
  | "VIREMENT_INTROUVABLE"
  | "PAIEMENT_LIE";

export const OVERPAYMENT_EFFECT_LABELS: Record<OverpaymentEffectStatus, string> = {
  DOUBLON: "Doublon : la suppression corrige le solde",
  SANS_EFFET: "Sans effet sur le solde",
  CREDIT_REEL: "Crédit réel : la suppression le ferait perdre",
  AUTRE_LOCATAIRE: "Crédit désigné : un autre locataire est concerné par ce virement",
  VIREMENT_INTROUVABLE: "Virement introuvable : impossible de vérifier s'il s'agit d'un doublon",
  PAIEMENT_LIE: "Paiement manuel lié : la suppression fera de nouveau compter un paiement manuel",
};

/**
 * Motifs supprimables seulement par une confirmation spécifique (décision du
 * 17/12/2026 « Confirmation spécifique ») : jamais par « Tout supprimer » ni par
 * la sélection ordinaire ; le serveur exige le paramètre `confirm` égal au motif.
 */
export type OverpaymentConfirmableStatus = "VIREMENT_INTROUVABLE" | "PAIEMENT_LIE";
export const OVERPAYMENT_CONFIRMABLE_STATUSES: readonly OverpaymentConfirmableStatus[] = ["VIREMENT_INTROUVABLE", "PAIEMENT_LIE"];
export function isOverpaymentConfirmable(status: string): status is OverpaymentConfirmableStatus {
  return (OVERPAYMENT_CONFIRMABLE_STATUSES as readonly string[]).includes(status);
}

/** Risque affiché dans la confirmation spécifique. */
export const OVERPAYMENT_CONFIRMATION_RISKS: Record<OverpaymentConfirmableStatus, string> = {
  VIREMENT_INTROUVABLE: "si l'argent a réellement été reçu, ce crédit sera perdu",
  PAIEMENT_LIE: "le paiement manuel de même référence sera de nouveau compté",
};

/** Libellés courts des motifs de refus (message et en-tête). */
export const OVERPAYMENT_REFUSAL_SHORT_LABELS: Partial<Record<OverpaymentEffectStatus, [string, string]>> = {
  DOUBLON: ["doublon (à supprimer sans confirmation spécifique)", "doublons (à supprimer sans confirmation spécifique)"],
  SANS_EFFET: ["ligne sans effet (à supprimer sans confirmation spécifique)", "lignes sans effet (à supprimer sans confirmation spécifique)"],
  CREDIT_REEL: ["crédit réel", "crédits réels"],
  AUTRE_LOCATAIRE: ["crédit désigné (autre locataire concerné)", "crédits désignés (autre locataire concerné)"],
  VIREMENT_INTROUVABLE: ["virement introuvable (confirmation spécifique requise)", "virements introuvables (confirmation spécifique requise)"],
  PAIEMENT_LIE: ["paiement manuel lié (confirmation spécifique requise)", "paiements manuels liés (confirmation spécifique requise)"],
};

/** « 2 crédits réels, 1 virement introuvable » ; vide si aucun refus. */
export function formatOverpaymentRefusals(byReason: Partial<Record<OverpaymentEffectStatus, number>>): string {
  return (Object.entries(byReason) as Array<[OverpaymentEffectStatus, number]>)
    .filter(([, n]) => n > 0)
    .map(([status, n]) => {
      const labels = OVERPAYMENT_REFUSAL_SHORT_LABELS[status] ?? [status, status];
      return `${n} ${n > 1 ? labels[1] : labels[0]}`;
    })
    .join(", ");
}
