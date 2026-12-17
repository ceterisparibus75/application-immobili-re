// Nouvelle demande datée (habitation) — décision B du 17/12/2026. Module PUR.
//
// Révision d'habitation VALIDÉE dont la date d'effet est passée sans aucune demande
// enregistrée : le courriel envoyé par l'application vaut demande de révision, datée du jour
// de l'envoi, et la révision prend effet à cette date. Texte vérifié sur Légifrance le
// 17/12/2026, art. 17-1, I de la loi n° 89-462 du 6 juillet 1989 : « A défaut de manifester
// sa volonté d'appliquer la révision du loyer dans un délai d'un an suivant sa date de prise
// d'effet, le bailleur est réputé avoir renoncé au bénéfice de cette clause pour l'année
// écoulée. Si le bailleur manifeste sa volonté de réviser le loyer dans le délai d'un an,
// cette révision de loyer prend effet à compter de sa demande. »
//
// Le loyer révisé ne dépend pas de la date de la demande : l'indice de référence est celui
// de la date convenue au bail (« A défaut de clause contractuelle fixant la date de
// référence, cette date est celle du dernier indice publié à la date de signature du
// contrat de location », même article). Seul le gel des logements F et G (art. 17-1, III),
// apprécié à la date d'effet, peut changer avec elle : il est contrôlé côté serveur.

import type { IndexationRegime } from "@/generated/prisma/client";
import { addMonthsClamped, isEffectWithoutDemand } from "@/lib/rent-revision-proposal";
import { formatDateFr, toParisDay } from "@/lib/paris-date";

/** Révision d'habitation validée, effet passé sans demande : l'envoi vaudra nouvelle demande datée. */
export function isDatedDemandCase(
  input: { regime: IndexationRegime; status: string; effectiveDate: Date; notifiedAt: Date | null },
  now: Date,
): boolean {
  return input.regime === "LOI_1989" && isEffectWithoutDemand(input, now);
}

/** Date anniversaire retenue : l'échéance convenue (`scheduledDate`), à défaut la date d'effet enregistrée. */
export function datedDemandAnniversary(revision: { scheduledDate: Date | null; effectiveDate: Date }): Date {
  return toParisDay(revision.scheduledDate ?? revision.effectiveDate);
}

/**
 * Dernier jour où la demande peut être faite : un an après la date anniversaire, le même
 * quantième (délai exprimé en années : il expire le jour de la dernière année qui porte le
 * même quantième que le point de départ ; 29 février ramené au 28).
 */
export function datedDemandDeadline(anniversary: Date): Date {
  return toParisDay(addMonthsClamped(toParisDay(anniversary), 12));
}

/** Refus si la demande vient plus d'un an après la date anniversaire, sinon null. */
export function datedDemandLateRefusal(anniversary: Date, demandDate: Date): string | null {
  const deadline = datedDemandDeadline(anniversary);
  if (toParisDay(demandDate).getTime() <= deadline.getTime()) return null;
  return (
    `Demande impossible : la révision devait prendre effet le ${formatDateFr(anniversary)} et le délai d'un an ` +
    `pour la demander a expiré le ${formatDateFr(deadline)}. Le bailleur est réputé avoir renoncé à cette révision ` +
    `pour l'année écoulée (art. 17-1, I de la loi du 6 juillet 1989). Rien n'a été envoyé ni modifié.`
  );
}

/** Palier de loyer lu pour le déplacement (champs utiles de `LeaseRentStep`). */
export type RentStepForShift = {
  id: string;
  label: string;
  startDate: Date;
  endDate: Date | null;
  rentHT: number;
};

export type RentStepShift =
  | { ok: true; updates: Array<{ id: string; data: { startDate?: Date; endDate?: Date; label?: string } }> }
  | { ok: false; reason: string };

const DAY_MS = 86_400_000;

/**
 * Déplacement des paliers de loyer créés à la validation (`rotateRentStepsForRevision`) :
 * le palier révisé démarre à la nouvelle date d'effet et le palier précédent s'arrête la
 * veille. Bail sans palier : rien à faire. Tout autre agencement (palier révisé introuvable,
 * autre palier dans l'intervalle, palier révisé déjà clos avant la nouvelle date) : refus,
 * la régularisation reste manuelle (aucune correction devinée).
 */
export function planRentStepShift(
  steps: RentStepForShift[],
  input: { previousEffectiveDate: Date; effectiveDate: Date; newRentHT: number },
): RentStepShift {
  if (steps.length === 0) return { ok: true, updates: [] };
  const previous = input.previousEffectiveDate.getTime();
  const next = input.effectiveDate.getTime();
  const refusal = (detail: string): RentStepShift => ({
    ok: false,
    reason: `Le bail comporte des paliers de loyer ${detail} : la nouvelle date d'effet ne peut pas y être reportée automatiquement. Rien n'a été envoyé ni modifié ; corrigez les paliers du bail, puis renvoyez.`,
  });
  const revised = steps.find((s) => s.startDate.getTime() === previous && Math.abs(s.rentHT - input.newRentHT) < 0.005);
  if (!revised) return refusal("sans palier révisé démarrant à la date d'effet actuelle");
  if (steps.some((s) => s.id !== revised.id && s.startDate.getTime() > previous && s.startDate.getTime() <= next)) {
    return refusal("dont un autre palier commence avant la nouvelle date d'effet");
  }
  if (revised.endDate && revised.endDate.getTime() < next) {
    return refusal("dont le palier révisé se termine avant la nouvelle date d'effet");
  }
  const updates: Array<{ id: string; data: { startDate?: Date; endDate?: Date; label?: string } }> = [
    {
      id: revised.id,
      data: {
        startDate: input.effectiveDate,
        ...(revised.label.startsWith("Révision du ")
          ? { label: `Révision du ${input.effectiveDate.toLocaleDateString("fr-FR")}` }
          : {}),
      },
    },
  ];
  const closed = steps.find((s) => s.id !== revised.id && s.endDate && s.endDate.getTime() === previous - DAY_MS);
  if (closed) updates.push({ id: closed.id, data: { endDate: new Date(next - DAY_MS) } });
  return { ok: true, updates };
}
