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
  | "PAIEMENT_LIE"
  | "RESTE_REVENDIQUE";

export const OVERPAYMENT_EFFECT_LABELS: Record<OverpaymentEffectStatus, string> = {
  DOUBLON: "Doublon : la suppression corrige le solde",
  SANS_EFFET: "Sans effet sur le solde",
  CREDIT_REEL: "Crédit réel : la suppression le ferait perdre",
  AUTRE_LOCATAIRE: "Crédit désigné : un autre locataire reçoit une part non affectée de ce virement, ou son solde changerait avec la suppression",
  VIREMENT_INTROUVABLE: "Virement introuvable : impossible de vérifier s'il s'agit d'un doublon",
  PAIEMENT_LIE: "Paiement manuel lié : la suppression fera de nouveau compter un paiement manuel",
  RESTE_REVENDIQUE: "Reste revendiqué : ce locataire reçoit déjà le reste du virement, qu'un autre locataire revendique aussi par sa propre reprise",
};

/**
 * Motifs supprimables seulement par une confirmation spécifique (décision du
 * 17/12/2026 « Confirmation spécifique ») : jamais par « Tout supprimer » ni par
 * la sélection ordinaire ; le serveur exige le paramètre `confirm` égal au motif.
 */
export type OverpaymentConfirmableStatus = "VIREMENT_INTROUVABLE" | "PAIEMENT_LIE" | "RESTE_REVENDIQUE";
export const OVERPAYMENT_CONFIRMABLE_STATUSES: readonly OverpaymentConfirmableStatus[] = [
  "VIREMENT_INTROUVABLE",
  "PAIEMENT_LIE",
  "RESTE_REVENDIQUE",
];
export function isOverpaymentConfirmable(status: string): status is OverpaymentConfirmableStatus {
  return (OVERPAYMENT_CONFIRMABLE_STATUSES as readonly string[]).includes(status);
}

/** Risque affiché dans la confirmation spécifique. */
export const OVERPAYMENT_CONFIRMATION_RISKS: Record<OverpaymentConfirmableStatus, string> = {
  VIREMENT_INTROUVABLE: "si l'argent a réellement été reçu, ce crédit sera perdu",
  PAIEMENT_LIE: "le paiement manuel de même référence sera de nouveau compté",
  RESTE_REVENDIQUE: "l'autre locataire garde sa reprise sur ce virement ; si le reste lui revenait en réalité, il faudra régulariser son compte à la main",
};

/**
 * Situation expliquée dans la confirmation (conséquences pratiques), quand le
 * motif le demande (décision du 17/12/2026 « Motif à part »).
 */
export const OVERPAYMENT_CONFIRMATION_EXPLANATIONS: Partial<Record<OverpaymentConfirmableStatus, string>> = {
  RESTE_REVENDIQUE:
    "Le virement n'est pas entièrement affecté aux factures : son reste est déjà compté au crédit de ce locataire, seul bénéficiaire. Un autre locataire porte aussi une ancienne reprise sur ce reste. La suppression retire la reprise de ce locataire, avec l'effet sur son solde indiqué ci-dessous ; l'autre locataire garde sa reprise et son solde ne change pas.",
};

/** Risque affiché dans la confirmation d'un groupe de lignes du même motif. */
export const OVERPAYMENT_CONFIRMATION_RISKS_GROUP: Record<OverpaymentConfirmableStatus, string> = {
  VIREMENT_INTROUVABLE: "si l'argent a réellement été reçu, ces crédits seront perdus",
  PAIEMENT_LIE: "les paiements manuels de même référence seront de nouveau comptés",
  RESTE_REVENDIQUE: "les autres locataires gardent leur reprise sur ces virements ; si le reste leur revenait en réalité, il faudra régulariser leur compte à la main",
};

/** Libellés courts des motifs (messages et en-têtes), sans parenthèses. */
export const OVERPAYMENT_REFUSAL_SHORT_LABELS: Partial<Record<OverpaymentEffectStatus, [string, string]>> = {
  DOUBLON: ["doublon", "doublons"],
  SANS_EFFET: ["ligne sans effet", "lignes sans effet"],
  CREDIT_REEL: ["crédit réel", "crédits réels"],
  AUTRE_LOCATAIRE: ["crédit désigné", "crédits désignés"],
  VIREMENT_INTROUVABLE: ["virement introuvable", "virements introuvables"],
  PAIEMENT_LIE: ["paiement manuel lié", "paiements manuels liés"],
  RESTE_REVENDIQUE: ["reste revendiqué", "restes revendiqués"],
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

/**
 * Message des lignes écartées par une suppression (relecture R19) : une ligne
 * redevenue doublon reste supprimable par la voie ordinaire, une ligne à
 * confirmer par sa confirmation spécifique, les autres ne sont plus
 * supprimables.
 */
export function describeOverpaymentRefusals(byReason: Partial<Record<OverpaymentEffectStatus, number>>): string[] {
  const pick = (statuses: OverpaymentEffectStatus[]) =>
    Object.fromEntries(statuses.filter((s) => (byReason[s] ?? 0) > 0).map((s) => [s, byReason[s]!])) as Partial<Record<OverpaymentEffectStatus, number>>;
  const count = (part: Partial<Record<OverpaymentEffectStatus, number>>) => Object.values(part).reduce((s, n) => s + (n ?? 0), 0);
  const parts: string[] = [];
  const ordinary = pick(["DOUBLON", "SANS_EFFET"]);
  const nOrdinary = count(ordinary);
  if (nOrdinary > 0) {
    parts.push(`${nOrdinary > 1 ? `${nOrdinary} lignes écartées` : "1 ligne écartée"} : ${formatOverpaymentRefusals(ordinary)}, ${nOrdinary > 1 ? "qui restent supprimables" : "qui reste supprimable"} par la sélection ordinaire`);
  }
  const confirmable = pick([...OVERPAYMENT_CONFIRMABLE_STATUSES]);
  const nConfirmable = count(confirmable);
  if (nConfirmable > 0) {
    parts.push(`${nConfirmable > 1 ? `${nConfirmable} lignes écartées` : "1 ligne écartée"} : ${formatOverpaymentRefusals(confirmable)}, ${nConfirmable > 1 ? "qui restent supprimables par la confirmation spécifique de leur motif" : "qui reste supprimable par la confirmation spécifique de son motif"}`);
  }
  const blocked = pick(["CREDIT_REEL", "AUTRE_LOCATAIRE"]);
  const nBlocked = count(blocked);
  if (nBlocked > 0) {
    parts.push(`${nBlocked} ${nBlocked > 1 ? "lignes écartées, devenues non supprimables" : "ligne écartée, devenue non supprimable"} : ${formatOverpaymentRefusals(blocked)}`);
  }
  return parts;
}
