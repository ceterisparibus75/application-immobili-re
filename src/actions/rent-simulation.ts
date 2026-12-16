"use server";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import type { ActionResult } from "@/actions/society";
import type { IndexationRegime } from "@/generated/prisma/client";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import { computeProposalForLeaseRecord, getIndicesForType, loadLeaseRevisionProposal } from "@/lib/rent-revision-loader";
import {
  isDpeFreezeApplicable,
  isLeaseRevisable,
  parseIndexQuarter,
  resolveCapTerritory,
  resolveDpeClass,
} from "@/lib/rent-revision-proposal";
import {
  annualizedFixedRatePct,
  averageAnnualIndexVariation,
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
  frozen: boolean;
  /**
   * Proposition de révision en attente périmée (motif RENT_CHANGED : le loyer a changé
   * depuis) : exclue du loyer de départ et du calendrier, à recalculer (A350).
   */
  staleProposal: boolean;
  /**
   * Proposition de révision en attente sur un logement au loyer gelé (DPE F/G) :
   * le gel prime, la simulation part du loyer en vigueur ; proposition à
   * réexaminer (A440).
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
    await requireSocietyActionContext(societyId, "LECTURE");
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
    if (lease.indexType === "POURCENTAGE_FIXE") {
      defaultVariationPct = lease.fixedAnnualIndexationRate ?? 0;
      defaultVariationSource = "FIXED_RATE";
    } else {
      const indices = await getIndicesForType(prisma, lease.indexType);
      const avg = averageAnnualIndexVariation(indices, baseQuarter, 3);
      defaultVariationPct = avg ?? FALLBACK_VARIATION_PCT;
      defaultVariationSource = avg === null ? "FALLBACK" : "INDEX_AVERAGE";
    }

    // Gel DPE (A440) : le moteur renvoie d'abord PENDING_EXISTS quand une proposition est en
    // attente, ce qui masquait DPE_FREEZE. Le gel est évalué à part, avec la même règle
    // (`isDpeFreezeApplicable`) à la date de la proposition : il prime, la simulation part du
    // loyer en vigueur et la proposition est signalée à réexaminer.
    const pendingRevision = proposal.pendingRevision;
    const frozenPendingProposal =
      pendingRevision !== null &&
      isDpeFreezeApplicable(
        proposal.regime,
        resolveDpeClass(lease.lot?.dpeClass, lease.lot?.building?.diagnostics ?? []).dpeClass,
        pendingRevision.scheduledDate ?? proposal.scheduledDate,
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
        frozen,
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
