/**
 * Formules proposées sur l'écran Compte › Abonnement (A304 ; modèle « un abonnement
 * par propriétaire » du 16/12/2026).
 */
import { describe, expect, it } from "vitest";
import { planChoices, usageExceedsPlan } from "./subscription-plan-choices";

describe("planChoices", () => {
  it("sans contrat payant : les trois formules se souscrivent, y compris celle de l'essai", () => {
    expect(planChoices({ currentPlanId: "STARTER", hasLivePaidSubscription: false }).map((c) => c.planId)).toEqual([
      "STARTER",
      "PRO",
      "ENTERPRISE",
    ]);
  });

  it("le propriétaire a déjà un abonnement sur une autre société : aucune souscription proposée ici", () => {
    expect(planChoices({ currentPlanId: "STARTER", hasLivePaidSubscription: false, ownerHasOtherSubscription: true })).toEqual([]);
  });

  it("contrat en cours : les autres formules, montée ou rétrogradation", () => {
    expect(planChoices({ currentPlanId: "PRO", hasLivePaidSubscription: true })).toEqual([
      { planId: "STARTER", kind: "retrograder" },
      { planId: "ENTERPRISE", kind: "monter" },
    ]);
  });
});

describe("usageExceedsPlan", () => {
  it("liste les dépassements de lots et d'utilisateurs", () => {
    expect(usageExceedsPlan({ lots: 20, users: 2 }, { lots: 25, users: 3 })).toEqual([
      "3 utilisateurs (limite : 2)",
      "25 lots (limite : 20)",
    ]);
    expect(usageExceedsPlan({ lots: -1, users: -1 }, { lots: 999, users: 99 })).toEqual([]);
  });
});
