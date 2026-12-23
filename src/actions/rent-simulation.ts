"use server";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import type { ActionResult } from "@/actions/society";
import type { IndexationRegime } from "@/generated/prisma/client";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import {
  computeProposalForLeaseRecord,
  getIndicesForType,
  loadLeaseRevisionProposal,
  renewalDatesOf,
} from "@/lib/rent-revision-loader";
import {
  computeValidatedEffectiveDate,
  dpeFreezeStartDate,
  isDpeFreezeApplicable,
  isLeaseRevisable,
  parseIndexQuarter,
  resolveCapTerritory,
  resolveDpeClass,
} from "@/lib/rent-revision-proposal";
import {
  annualizedFixedRatePct,
  annualIndexVariationStats,
  isCommercialRegime,
  simulateRentIndexation,
  simulationStartFromProposal,
  type RentSimulationResult,
} from "@/lib/rent-simulation";
import { rentSimulationSchema, type RentSimulationRequest } from "@/validations/rent-simulation";

export type LeaseRentSimulation = {
  regime: IndexationRegime;
  indexType: string;
  isCommercial: boolean;
  startRentHT: number;
  lastFixationRentHT: number | null;
  frequencyMonths: number;
  years: number;
  /**
   * Hypothèse retenue, en % : variation annuelle de l'indice, ou taux fixe
   * appliqué selon `fixedRateMode` (par révision ou par an, A441).
   */
  annualVariationPct: number;
  /** Hypothèse saisie par l'utilisateur (sinon valeur par défaut, A442) */
  customVariation: boolean;
  /** Taux fixe : mode d'application du bail (null hors taux fixe, A441) */
  fixedRateMode: "PAR_REVISION" | "PAR_AN" | null;
  /** Taux fixe : équivalent annuel de l'hypothèse (null hors taux fixe, A441) */
  annualizedVariationPct: number | null;
  /** Hypothèse par défaut et son origine */
  defaultVariationPct: number;
  defaultVariationSource: "INDEX_AVERAGE" | "FIXED_RATE" | "FALLBACK";
  /**
   * Nombre de variations annuelles réellement utilisées pour l'hypothèse
   * `INDEX_AVERAGE` (1 à 3, A544) ; null pour les autres sources.
   */
  defaultVariationCount: number | null;
  /** Sortie du locataire enregistrée (ISO, A543) : projection arrêtée à cette date. */
  exitDate: string | null;
  frozen: boolean;
  /**
   * Début du gel DPE pour ce bail (premier contrat conclu, renouvelé ou reconduit
   * à partir du seuil légal), ISO ; null si le gel ne s'applique pas. Les
   * échéances projetées à partir de cette date sont gelées.
   */
  freezeFrom: string | null;
  /**
   * Proposition de révision en attente périmée (motif RENT_CHANGED : le loyer a changé
   * depuis) : exclue du loyer de départ et du calendrier, à recalculer (A350).
   */
  staleProposal: boolean;
  /**
   * Proposition de révision en attente qui AUGMENTE le loyer d'un logement au
   * loyer gelé (DPE F/G) à sa date d'effet : le gel prime, la simulation part du
   * loyer en vigueur ; proposition à rejeter (A440).
   */
  frozenPendingProposal: boolean;
  result: RentSimulationResult;
};

/** Message affiché à la place du simulateur pour un bail qui n'est plus en cours. */
const LEASE_INACTIVE_SIMULATION_MESSAGE = "Bail inactif : aucune simulation d'indexation.";

/** Variation par défaut sans historique d'indice exploitable. */
const FALLBACK_VARIATION_PCT = 2;

/**
 * Simulation du loyer sur N années pour un bail indexé. Lecture seule ; le
 * calcul est fait côté serveur (règles du service unique de révision).
 */
export async function getLeaseRentSimulation(
  societyId: string,
  input: RentSimulationRequest,
): Promise<ActionResult<LeaseRentSimulation>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "LECTURE", module: "patrimoine", permission: "read" });
    const parsed = rentSimulationSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const now = new Date();
    const loaded = await loadLeaseRevisionProposal(prisma, societyId, parsed.data.leaseId, { now });
    if (!loaded) return { success: false, error: "Bail introuvable" };
    const { lease } = loaded;
    let { proposal } = loaded;
    if (!lease.indexType) return { success: false, error: "Ce bail n'a pas de clause d'indexation" };
    // Bail inactif (motif LEASE_INACTIVE du moteur) : ni simulation ni projection (A196).
    if (proposal.blockReason?.code === "LEASE_INACTIVE" || !isLeaseRevisable(lease.status)) {
      return { success: false, error: LEASE_INACTIVE_SIMULATION_MESSAGE };
    }

    // Proposition périmée (A350) : le moteur la déclare RENT_CHANGED (elle part d'un loyer qui
    // n'est plus en vigueur). Elle n'alimente ni le loyer de départ ni le calendrier : la
    // simulation repart du loyer actuel, comme si la proposition n'existait pas, et l'écran
    // demande de la recalculer.
    const staleProposal = proposal.blockReason?.code === "RENT_CHANGED";
    if (staleProposal) {
      proposal = await computeProposalForLeaseRecord(
        prisma,
        { ...lease, rentRevisions: (lease.rentRevisions ?? []).filter((r) => r.status !== "PROPOSEE") },
        { now },
      );
    }

    const baseQuarter = parseIndexQuarter(lease.baseIndexQuarter)?.quarter ?? null;
    let defaultVariationPct: number;
    let defaultVariationSource: LeaseRentSimulation["defaultVariationSource"];
    let defaultVariationCount: number | null = null;
    if (lease.indexType === "POURCENTAGE_FIXE") {
      defaultVariationPct = lease.fixedAnnualIndexationRate ?? 0;
      defaultVariationSource = "FIXED_RATE";
    } else {
      const indices = await getIndicesForType(prisma, lease.indexType);
      // A544 : nombre réel de variations conservé pour un libellé exact.
      const stats = annualIndexVariationStats(indices, baseQuarter, 3);
      defaultVariationPct = stats?.pct ?? FALLBACK_VARIATION_PCT;
      defaultVariationSource = stats === null ? "FALLBACK" : "INDEX_AVERAGE";
      defaultVariationCount = stats?.count ?? null;
    }

    // Gel DPE (A440) : le moteur renvoie d'abord PENDING_EXISTS quand une proposition est en
    // attente, ce qui masquait DPE_FREEZE. Le gel est évalué à part, avec la règle unique
    // (`isDpeFreezeApplicable` : contrat en cours conclu, renouvelé ou reconduit à partir du
    // 24/08/2022, après le 01/07/2024 outre-mer — art. 17-1, III et 25-9 de la loi du 6 juillet
    // 1989, art. 159, IV de la loi n° 2021-1104), à la date d'effet que retiendrait la
    // validation aujourd'hui (`computeValidatedEffectiveDate`, comme `validateRevision`). Seule
    // une proposition qui AUGMENTE le loyer est gelée : une baisse ou un loyer inchangé reste
    // validable et alimente la simulation.
    const freezeInput = {
      regime: proposal.regime,
      leaseType: lease.leaseType,
      dpeClass: resolveDpeClass(lease.lot?.dpeClass, lease.lot?.building?.diagnostics ?? []).dpeClass,
      startDate: lease.startDate,
      endDate: lease.endDate,
      durationMonths: lease.durationMonths,
      renewalDates: renewalDatesOf(lease.amendments),
      postalCode: lease.lot?.building?.postalCode ?? null,
      naturalPersonLessor: lease.society?.naturalPersonLessor ?? null,
      isFurnished: lease.isFurnished ?? null,
    };
    const freezeFrom = dpeFreezeStartDate(freezeInput);
    const pendingRevision = proposal.pendingRevision;
    const pendingRecord = pendingRevision ? (lease.rentRevisions ?? []).find((r) => r.id === pendingRevision.id) : undefined;
    const frozenPendingProposal =
      pendingRevision !== null &&
      pendingRevision.newRentHT - pendingRevision.previousRentHT > 0.005 &&
      isDpeFreezeApplicable(
        freezeInput,
        computeValidatedEffectiveDate({
          regime: proposal.regime,
          scheduledDate: pendingRevision.scheduledDate,
          proposedEffectiveDate: pendingRevision.effectiveDate,
          notifiedAt: pendingRecord?.notifiedAt ?? null,
          validationDate: now,
        }),
      );
    const frozen = proposal.blockReason?.code === "DPE_FREEZE" || frozenPendingProposal;
    const pending = frozenPendingProposal ? null : pendingRevision;
    const startRentHT = pending ? pending.newRentHT : lease.currentRentHT;
    // Échéances contractuelles du calendrier commun (A193, A195) : une échéance due non
    // préparée est projetée à sa date contractuelle, jamais à la date du jour.
    const start = simulationStartFromProposal(lease, proposal);
    const customVariation = parsed.data.annualVariationPct != null;
    const annualVariationPct = parsed.data.annualVariationPct ?? defaultVariationPct;
    const isFixedRate = lease.indexType === "POURCENTAGE_FIXE";
    const fixedRateMode = isFixedRate ? (lease.fixedRateMode === "PAR_AN" ? "PAR_AN" : "PAR_REVISION") : null;

    const result = simulateRentIndexation({
      regime: proposal.regime,
      indexType: lease.indexType,
      startRentHT,
      lastFixationRentHT: lease.baseRentHT,
      ...start,
      frequencyMonths: proposal.frequencyMonths,
      baseQuarter,
      tenantIsSme: Boolean(lease.tenantIsSme),
      territory: resolveCapTerritory(lease.lot?.building?.postalCode),
      annualVariationPct,
      fixedRateMode: lease.fixedRateMode,
      years: parsed.data.years,
      now,
      frozen,
      freezeFrom,
      exitDate: lease.exitDate ?? null,
      uncappedTargetRentHT: parsed.data.uncappedTargetRentHT ?? null,
      indexationUpOnly: lease.indexationUpOnly,
      indexationFloorPct: lease.indexationFloorPct,
      indexationCapPct: lease.indexationCapPct,
    });

    return {
      success: true,
      data: {
        regime: proposal.regime,
        indexType: lease.indexType,
        isCommercial: isCommercialRegime(proposal.regime),
        startRentHT,
        lastFixationRentHT: lease.baseRentHT,
        frequencyMonths: proposal.frequencyMonths,
        years: parsed.data.years,
        annualVariationPct,
        customVariation,
        fixedRateMode,
        annualizedVariationPct: fixedRateMode
          ? annualizedFixedRatePct(annualVariationPct, proposal.frequencyMonths, fixedRateMode)
          : null,
        defaultVariationPct,
        defaultVariationSource,
        defaultVariationCount,
        exitDate: lease.exitDate ? lease.exitDate.toISOString() : null,
        frozen,
        freezeFrom: freezeFrom ? freezeFrom.toISOString() : null,
        staleProposal,
        frozenPendingProposal,
        result,
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getLeaseRentSimulation]", error);
    return { success: false, error: "Erreur lors de la simulation" };
  }
}
