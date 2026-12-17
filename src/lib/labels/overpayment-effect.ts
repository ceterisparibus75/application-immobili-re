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
  AUTRE_LOCATAIRE: "Crédit désigné : la suppression le reporterait sur un autre locataire",
  VIREMENT_INTROUVABLE: "Virement introuvable : effet impossible à vérifier",
  PAIEMENT_LIE: "Paiement manuel lié au virement : à vérifier",
};
