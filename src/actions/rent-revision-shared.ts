// Helpers de révision de loyer — pas de "use server".
//
// Le calcul d'une révision (calendrier, indice, plafonds, blocages) est
// centralisé dans le service pur src/lib/rent-revision-proposal.ts
// (`computeRevisionProposal`) et le contrôle de cohérence dans
// src/lib/rent-revision-integrity.ts. Ce module ne garde que le type de la
// vue d'indexation de la fiche bail, le libellé d'échéance et la rotation des
// paliers à la validation.

import type { IndexType, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import type { RevisionAlert, RevisionBlockCode } from "@/lib/rent-revision-proposal";

/** Client Prisma, soit global soit un client de transaction. */
type PrismaLike = typeof prisma | Prisma.TransactionClient;

export interface LeaseIndexationOverview {
  isIndexed: boolean;
  indexType: IndexType | null;
  /** Régime d'indexation effectif (explicite ou déduit du type de bail) */
  regime: string | null;
  regimeIsExplicit: boolean;
  currentRentHT: number;
  baseIndexValue: number | null;
  baseIndexQuarter: string | null;
  initialIndexValue: number | null;
  initialIndexQuarter: string | null;
  revisionFrequency: number | null;
  /** Date d'effet de la révision à préparer (ou de la prochaine échéance) */
  nextRevisionDate: string | null;
  /** Échéance contractuelle couverte par la révision à préparer */
  scheduledDate: string | null;
  statusLabel: string;
  statusVariant: "destructive" | "warning" | "default" | "secondary" | "outline";
  missedRevisions: number;
  pendingRevision: {
    id: string;
    effectiveDate: string;
    scheduledDate: string | null;
    newRentHT: number;
    formula: string | null;
    /** Loyer du bail modifié depuis la proposition (validation refusée) */
    isStale: boolean;
  } | null;
  lastValidatedRevisionDate: string | null;
  referenceIndexValue: number | null;
  referenceIndexQuarter: string | null;
  referenceIndexYear: number | null;
  estimatedNewRentHT: number | null;
  formula: string | null;
  canGenerateRevision: boolean;
  /** Message du motif de blocage (null si la révision peut être préparée) */
  blockReason: string | null;
  blockCode: RevisionBlockCode | null;
  alerts: RevisionAlert[];
  legalNote: string | null;
  lastRevisionCheckAt: string | null;
  lastRevisionCheckError: string | null;
}

/** Libellé et variante de badge d'une échéance (retard / proximité). */
export function getRevisionStatus(nextDate: Date, now: Date = new Date()): {
  label: string;
  variant: "destructive" | "warning" | "default" | "secondary";
} {
  const diffDays = Math.ceil((nextDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

  if (diffDays < 0) return { label: `En retard de ${Math.abs(diffDays)} j`, variant: "destructive" };
  if (diffDays <= 30) return { label: `Dans ${diffDays} j`, variant: "warning" };
  if (diffDays <= 90) return { label: `Dans ${diffDays} j`, variant: "secondary" };
  return { label: `Dans ${diffDays} j`, variant: "default" };
}

/**
 * Lors de la validation d'une révision de loyer, rote les paliers (RentStep)
 * du bail pour que l'historique reste cohérent avec le `currentRentHT` mis
 * à jour :
 *  - clôture le palier actif (celui qui couvre `effectiveDate`) en lui
 *    posant un `endDate = effectiveDate - 1 jour`
 *  - crée un nouveau palier `startDate = effectiveDate, rentHT = newRentHT`,
 *    borné à la veille du prochain palier contractuel futur s'il en existe
 *    un (ouvert sinon) ;
 *  - indexe les paliers futurs (startDate >= effectiveDate) par le même
 *    coefficient que la révision.
 *
 * Choix d'indexation des paliers futurs : un palier contractuel (loyer
 * progressif, fin de franchise partielle…) est exprimé dans la valeur de
 * l'indice de base du bail. La clause d'indexation s'applique au loyer
 * quel que soit le palier : quand le palier futur démarrera, son montant
 * doit donc intégrer les révisions intervenues entre-temps. On applique le
 * coefficient de la révision (`newRentHT / loyer avant révision`) plutôt
 * que d'écraser ces paliers par un palier ouvert, ce qui effaçait les
 * hausses / baisses prévues au bail. Les révisions suivantes, calculées sur
 * le loyer alors en vigueur, cumulent naturellement les coefficients.
 * Le coefficient n'est pas appliqué si le loyer avant révision est nul ou
 * inconnu (palier de franchise à 0 € notamment) : les paliers futurs sont
 * alors conservés tels quels.
 *
 * `previousRentHT` (optionnel) est le loyer de base de la révision ; à
 * défaut on prend le montant du palier actif.
 *
 * Sans cette rotation, `computeRentForPeriod` (src/lib/rent-period.ts) lit
 * d'abord les paliers et retourne leur montant obsolète.
 *
 * Idempotent : si aucun palier n'existe sur le bail, ne fait rien
 * (la chaîne des révisions dans `computeRentForPeriod` suffit).
 * Si un palier commence déjà exactement à `effectiveDate` avec le même
 * `rentHT`, ne fait rien non plus (évite les doublons sur double-validation).
 */
export async function rotateRentStepsForRevision(
  tx: PrismaLike,
  leaseId: string,
  effectiveDate: Date,
  newRentHT: number,
  revisionLabel: string,
  previousRentHT?: number
): Promise<void> {
  const existingSteps = await tx.leaseRentStep.findMany({
    where: { leaseId },
    orderBy: [{ startDate: "asc" }],
  });

  if (existingSteps.length === 0) return;

  // Tri défensif par startDate (l'ordre `position` n'est qu'un ordre
  // d'affichage et ne doit jamais servir au calcul).
  const steps = [...existingSteps].sort((a, b) => a.startDate.getTime() - b.startDate.getTime());
  const effectiveTime = effectiveDate.getTime();

  // Doublon ? Un palier démarre déjà à cette date avec ce montant.
  const already = steps.find(
    (s) =>
      s.startDate.getTime() === effectiveTime &&
      Math.abs(s.rentHT - newRentHT) < 0.005,
  );
  if (already) return;

  const dayBefore = new Date(effectiveTime - 86_400_000);

  // Palier actif : celui dont [startDate, endDate ou null] contient la veille
  // de la révision. S'il court au-delà, il est clôturé à cette veille.
  const activeStep = steps.find(
    (s) =>
      s.startDate.getTime() < effectiveTime &&
      (s.endDate === null || s.endDate.getTime() >= dayBefore.getTime()),
  );

  // Paliers contractuels futurs : démarrent à la date d'effet ou après.
  const futureSteps = steps.filter((s) => s.startDate.getTime() >= effectiveTime);
  const nextFutureStep = futureSteps[0] ?? null;

  const baseRent = previousRentHT ?? activeStep?.rentHT ?? null;
  const coefficient = baseRent && baseRent > 0 ? newRentHT / baseRent : null;

  if (activeStep && (activeStep.endDate === null || activeStep.endDate.getTime() > dayBefore.getTime())) {
    await tx.leaseRentStep.update({
      where: { id: activeStep.id },
      data: { endDate: dayBefore },
    });
  }

  // Un palier futur démarre exactement à la date d'effet : il porte déjà la
  // période révisée, son indexation ci-dessous suffit (pas de palier vide).
  if (!nextFutureStep || nextFutureStep.startDate.getTime() > effectiveTime) {
    const nextPosition = steps.reduce((max, s) => Math.max(max, s.position), 0) + 1;
    await tx.leaseRentStep.create({
      data: {
        leaseId,
        label: revisionLabel,
        startDate: effectiveDate,
        endDate: nextFutureStep
          ? new Date(nextFutureStep.startDate.getTime() - 86_400_000)
          : null,
        rentHT: newRentHT,
        position: nextPosition,
      },
    });
  }

  if (coefficient !== null) {
    for (const step of futureSteps) {
      await tx.leaseRentStep.update({
        where: { id: step.id },
        data: { rentHT: Math.round(step.rentHT * coefficient * 100) / 100 },
      });
    }
  }
}
