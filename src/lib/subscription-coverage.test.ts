/**
 * Modèle « un abonnement par propriétaire, sans prêt » (décision du 16/12/2026).
 * Calcul pur (`computeOwnerCoverage`) puis décisions réelles de `plan-limits`
 * (accès en écriture, création de société, rétrogradation, résiliation) sur une base
 * simulée en mémoire. Aucun appel Stripe.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/stripe", () => ({
  getStripe: vi.fn(() => ({ subscriptions: { retrieve: vi.fn().mockRejectedValue(new Error("hors ligne")) } })),
  PLANS: {
    STARTER: { name: "Starter", maxLots: 20, maxSocieties: 1, maxUsers: 2, features: [] },
    PRO: { name: "Pro", maxLots: 50, maxSocieties: 3, maxUsers: 5, features: [] },
    ENTERPRISE: { name: "Enterprise", maxLots: -1, maxSocieties: -1, maxUsers: -1, features: [] },
  },
  planIdFromPriceId: vi.fn(() => null),
}));
vi.mock("@/lib/proprietaire-access", () => ({
  isMandataireSiret: vi.fn((siret: string | null | undefined) => siret === "MANDATAIRE"),
  isUserSuperAdmin: vi.fn(async () => true),
  normalizeSiret: vi.fn((siret: string | null | undefined) => siret ?? null),
}));
// Le vrai module (le setup global le simule).
vi.mock("@/lib/plan-limits", async (importOriginal) => await importOriginal());

import { prismaMock } from "@/test/mocks/prisma";
import { computeOwnerCoverage, type CoverageSociety } from "./subscription-coverage";
import { isMandataireSiret, isUserSuperAdmin } from "@/lib/proprietaire-access";
import {
  checkSocietyLimit,
  checkSubscriptionActive,
  computeClaimImpact,
  computeNewSubscriptionImpact,
  computePlanChangeImpact,
  getEffectivePlan,
  getLotQuota,
  requiresTwoFactor,
} from "./plan-limits";
import { getStripe } from "@/lib/stripe";
import { resetStripeRefreshThrottle as resetStripeRefreshThrottleForTests } from "./plan-limits";
// Relectures Stripe limitées par intervalle (relecture R13) : remises à zéro entre les tests.
beforeEach(() => resetStripeRefreshThrottleForTests());

// ─── Calcul pur ─────────────────────────────────────────────────────────────

function soc(id: string, day: number, subscription: CoverageSociety["subscription"] = null): CoverageSociety {
  return { id, name: `SCI ${id}`, createdAt: new Date(Date.UTC(2026, 0, day)), subscription };
}
const active = (planId: string, stripe = true) => ({ planId, status: "ACTIVE", stripeSubscriptionId: stripe ? `sub_${planId}` : null, trialEnd: null });

describe("computeOwnerCoverage — quota par formule", () => {
  const four = (planId: string) => [soc("A", 1, active(planId)), soc("B", 2), soc("C", 3), soc("D", 4)];

  it("Starter couvre 1 société, Pro 3, Enterprise toutes", () => {
    expect([...computeOwnerCoverage(four("STARTER")).coveredIds]).toEqual(["A"]);
    expect([...computeOwnerCoverage(four("PRO")).coveredIds]).toEqual(["A", "B", "C"]);
    expect(computeOwnerCoverage(four("ENTERPRISE")).coveredIds.size).toBe(4);
    expect(computeOwnerCoverage(four("ENTERPRISE")).quota).toBe(-1);
  });

  it("sans abonnement en cours : aucune société couverte, quota 0", () => {
    const c = computeOwnerCoverage([soc("A", 1, { planId: "STARTER", status: "TRIALING", stripeSubscriptionId: null, trialEnd: null })]);
    expect(c.planId).toBeNull();
    expect(c.quota).toBe(0);
    expect(c.coveredIds.size).toBe(0);
  });

  it("une période d'essai Stripe (carte enregistrée) couvre comme la formule choisie", () => {
    const c = computeOwnerCoverage([soc("A", 1, { planId: "PRO", status: "TRIALING", stripeSubscriptionId: "sub_1", trialEnd: null }), soc("B", 2)]);
    expect([...c.coveredIds]).toEqual(["A", "B"]);
  });

  it.each(["PAST_DUE", "CANCELED", "UNPAID", "INCOMPLETE"])("abonnement %s : ne couvre rien (lecture seule)", (status) => {
    const c = computeOwnerCoverage([soc("A", 1, { planId: "ENTERPRISE", status, stripeSubscriptionId: "sub_1", trialEnd: null }), soc("B", 2)]);
    expect(c.coveredIds.size).toBe(0);
  });
});

describe("computeOwnerCoverage — ordre de couverture", () => {
  it("la société de facturation d'abord, même créée après les autres, puis par date de création", () => {
    const c = computeOwnerCoverage([soc("C", 3), soc("A", 1), soc("PAYE", 9, active("PRO")), soc("B", 2), soc("D", 4)]);
    expect(c.billingSocietyId).toBe("PAYE");
    expect(c.societies.map((s) => s.societyId)).toEqual(["PAYE", "A", "B", "C", "D"]);
    expect([...c.coveredIds]).toEqual(["PAYE", "A", "B"]);
  });
});

describe("computeOwnerCoverage — cas hérité : plusieurs abonnements en cours", () => {
  it("2 Enterprise sur 2 des 4 sociétés : les 4 restent couvertes, formule Enterprise", () => {
    const c = computeOwnerCoverage([soc("A", 1, active("ENTERPRISE")), soc("B", 2), soc("C", 3, active("ENTERPRISE")), soc("D", 4)]);
    expect(c.coveredIds.size).toBe(4);
    expect(c.planId).toBe("ENTERPRISE");
    expect(c.liveSubscriptionCount).toBe(2);
  });

  it("2 Starter : les quotas s'additionnent, chaque société qui paie reste couverte", () => {
    const c = computeOwnerCoverage([soc("A", 1), soc("B", 2, active("STARTER")), soc("C", 3, active("STARTER"))]);
    expect(c.quota).toBe(2);
    expect([...c.coveredIds].sort()).toEqual(["B", "C"]);
  });

  it("Pro + Starter : la meilleure formule s'applique, quota 4", () => {
    const c = computeOwnerCoverage([soc("A", 1, active("STARTER")), soc("B", 2, active("PRO")), soc("C", 3), soc("D", 4), soc("E", 5)]);
    expect(c.planId).toBe("PRO");
    expect(c.billingSocietyId).toBe("B");
    expect(c.quota).toBe(4);
    expect([...c.coveredIds]).toEqual(["B", "A", "C", "D"]);
  });
});

describe("computeOwnerCoverage — société rattachée « Toujours en dernier » (16/12/2026)", () => {
  it("une société rattachée (date de rattachement) passe après les autres, même plus ancienne", () => {
    const societies = [
      soc("A", 3, active("PRO")),
      soc("B", 4),
      soc("C", 5),
      { ...soc("O", 1), ownerAttachedAt: new Date(Date.UTC(2026, 5, 1)) },
    ];
    const c = computeOwnerCoverage(societies);
    expect([...c.coveredIds]).toEqual(["A", "B", "C"]);
    expect(c.societies.map((l) => l.societyId)).toEqual(["A", "B", "C", "O"]);
  });

  it("sans date de rattachement (NULL) : date de création", () => {
    const c = computeOwnerCoverage([soc("A", 3, active("STARTER")), soc("B", 1), { ...soc("C", 2), ownerAttachedAt: null }]);
    expect(c.societies.map((l) => l.societyId)).toEqual(["A", "B", "C"]);
  });
});

describe("computeOwnerCoverage — simulation", () => {
  it("rétrogradation Pro → Starter : seules les sociétés hors quota perdent la couverture", () => {
    const societies = [soc("A", 1, active("PRO")), soc("B", 2), soc("C", 3)];
    const after = computeOwnerCoverage(societies, { societyId: "A", planId: "STARTER" });
    expect([...after.coveredIds]).toEqual(["A"]);
  });

  it("résiliation : plus aucune société couverte", () => {
    const societies = [soc("A", 1, active("PRO")), soc("B", 2)];
    expect(computeOwnerCoverage(societies, { societyId: "A", planId: null }).coveredIds.size).toBe(0);
  });
});

// ─── Décisions réelles sur une base simulée ────────────────────────────────

type FakeSociety = { id: string; name: string; ownerId: string | null; createdAt: Date; ownerAttachedAt?: Date | null; isDemo?: boolean; siret?: string; superAdmin?: boolean };
type FakeSub = { id: string; societyId: string; planId: string; status: string; stripeSubscriptionId: string | null; trialEnd: Date | null; stripePriceId: string | null; currentPeriodEnd: Date | null; cancelAt: Date | null; trialUsed: boolean };

let societies: FakeSociety[] = [];
let subs: FakeSub[] = [];
let lots: Record<string, number> = {};
let members: Record<string, number> = {};
let memberships: { userId: string; societyId: string }[] = [];

function sub(societyId: string, planId: string, status: string, extra: Partial<FakeSub> = {}): FakeSub {
  return { id: `row-${societyId}`, societyId, planId, status, stripeSubscriptionId: null, trialEnd: null, stripePriceId: null, currentPeriodEnd: null, cancelAt: null, trialUsed: true, ...extra };
}
const day = (n: number) => new Date(Date.UTC(2026, 0, n));

beforeEach(() => {
  societies = [];
  subs = [];
  lots = {};
  members = {};
  memberships = [];
  prismaMock.society.findUnique.mockImplementation((async (args: { where: { id: string } }) => {
    const s = societies.find((x) => x.id === args.where.id);
    return s ? { id: s.id, ownerId: s.ownerId, isDemo: s.isDemo ?? false, proprietaire: null } : null;
  }) as never);
  prismaMock.society.findMany.mockImplementation((async (args: { where: { ownerId?: string; id?: string; isDemo?: boolean } }) =>
    societies
      .filter((s) => (args.where.ownerId !== undefined ? s.ownerId === args.where.ownerId : s.id === args.where.id))
      .filter((s) => !(args.where.isDemo === false && s.isDemo))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((s) => ({
        id: s.id,
        name: s.name,
        createdAt: s.createdAt,
        ownerAttachedAt: s.ownerAttachedAt ?? null,
        proprietaire: s.siret ? { siret: s.siret, userId: s.ownerId, user: { userSocieties: s.superAdmin === false ? [] : [{ id: `us-${s.id}` }] } } : null,
        subscription: subs.find((x) => x.societyId === s.id) ?? null,
      }))) as never);
  prismaMock.subscription.findUnique.mockImplementation((async (args: { where: { societyId: string } }) =>
    subs.find((x) => x.societyId === args.where.societyId) ?? null) as never);
  prismaMock.subscription.updateMany.mockImplementation((async (args: { where: { id: string }; data: Partial<FakeSub> }) => {
    const row = subs.find((x) => x.id === args.where.id);
    if (row) Object.assign(row, args.data);
    return { count: row ? 1 : 0 };
  }) as never);
  prismaMock.lot.count.mockImplementation((async (args: { where: { building: { societyId: string } } }) => lots[args.where.building.societyId] ?? 0) as never);
  prismaMock.userSociety.count.mockImplementation((async (args: { where: { societyId: string } }) => members[args.where.societyId] ?? 1) as never);
  prismaMock.userSociety.findMany.mockImplementation((async (args: { where: { userId: string; societyId: { in: string[] } } }) =>
    memberships.filter((m) => m.userId === args.where.userId && args.where.societyId.in.includes(m.societyId))) as never);
});

describe("accès en écriture (checkSubscriptionActive)", () => {
  it("une société d'un AUTRE propriétaire n'est jamais couverte, même par un Enterprise", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "X", name: "SCI X", ownerId: "u2", createdAt: day(2) },
    ];
    subs = [sub("A", "ENTERPRISE", "ACTIVE", { stripeSubscriptionId: "sub_A" }), sub("X", "STARTER", "CANCELED")];
    expect((await checkSubscriptionActive("A")).active).toBe(true);
    const x = await checkSubscriptionActive("X");
    expect(x.active).toBe(false);
    expect(x.status).toBe("CANCELED");
  });

  it("Pro : 3 sociétés actives, la 4e (la plus récente) hors quota en lecture seule", async () => {
    societies = ["A", "B", "C", "D"].map((id, i) => ({ id, name: `SCI ${id}`, ownerId: "u1", createdAt: day(i + 1) }));
    subs = [sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A" }), sub("B", "STARTER", "CANCELED"), sub("C", "STARTER", "CANCELED"), sub("D", "STARTER", "CANCELED")];
    for (const id of ["A", "B", "C"]) expect((await checkSubscriptionActive(id)).active).toBe(true);
    const d = await checkSubscriptionActive("D");
    expect(d).toMatchObject({ active: false, status: "OVER_LIMIT" });
    expect(d.message).toContain("Pro couvre 3 sociétés");
    expect(d.message).toContain("lecture seule");
    // Formule effective : celle du propriétaire pour les sociétés couvertes.
    expect(await getEffectivePlan("B")).toBe("PRO");
    expect(await getLotQuota("B")).toMatchObject({ limited: true, maxLots: 50 });
  });

  it("paiement en échec (PAST_DUE) : lecture seule dès le premier échec, pour toutes les sociétés du propriétaire", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "B", name: "SCI B", ownerId: "u1", createdAt: day(2) },
    ];
    subs = [sub("A", "PRO", "PAST_DUE", { stripeSubscriptionId: "sub_A" }), sub("B", "STARTER", "CANCELED")];
    const a = await checkSubscriptionActive("A");
    const b = await checkSubscriptionActive("B");
    expect(a).toMatchObject({ active: false, status: "PAST_DUE" });
    expect(b).toMatchObject({ active: false, status: "PAST_DUE" });
    expect(a.message).toContain("paiement a échoué");
  });

  it("résiliation effective (fin de période) : lecture seule, données conservées", async () => {
    societies = [{ id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) }];
    subs = [sub("A", "PRO", "CANCELED", { stripeSubscriptionId: "sub_A" })];
    const a = await checkSubscriptionActive("A");
    expect(a.active).toBe(false);
    expect(a.message).toContain("lecture seule");
  });

  it("essai de 14 jours en cours : actif ; essai terminé : lecture seule (TRIAL_EXPIRED)", async () => {
    societies = [{ id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) }];
    subs = [sub("A", "STARTER", "TRIALING", { trialEnd: new Date(Date.now() + 3 * 86_400_000) })];
    expect(await checkSubscriptionActive("A")).toMatchObject({ active: true, status: "TRIALING" });
    subs[0].trialEnd = new Date(Date.now() - 1000);
    expect(await checkSubscriptionActive("A")).toMatchObject({ active: false, status: "TRIAL_EXPIRED" });
    expect(subs[0].status).toBe("CANCELED");
  });

  it("cas hérité en production : 2 Enterprise sur 2 des 4 sociétés — aucune perte d'accès", async () => {
    societies = ["A", "B", "C", "D"].map((id, i) => ({ id, name: `SCI ${id}`, ownerId: "u1", createdAt: day(i + 1) }));
    subs = [
      sub("A", "ENTERPRISE", "ACTIVE", { stripeSubscriptionId: "sub_A" }),
      sub("B", "STARTER", "CANCELED"),
      sub("C", "ENTERPRISE", "ACTIVE", { stripeSubscriptionId: "sub_C" }),
      sub("D", "STARTER", "TRIALING", { trialEnd: new Date(Date.now() - 86_400_000) }),
    ];
    for (const id of ["A", "B", "C", "D"]) {
      expect((await checkSubscriptionActive(id)).active).toBe(true);
      expect(await getEffectivePlan(id)).toBe("ENTERPRISE");
    }
  });
});

describe("création de société (checkSocietyLimit)", () => {
  it("sans abonnement : une seule société, à l'essai", async () => {
    expect(await checkSocietyLimit("u1")).toMatchObject({ allowed: true, coveredBySubscription: false });
    societies = [{ id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) }];
    subs = [sub("A", "STARTER", "TRIALING", { trialEnd: new Date(Date.now() + 86_400_000) })];
    const refused = await checkSocietyLimit("u1");
    expect(refused.allowed).toBe(false);
    expect(refused.message).toContain("une seule société");
  });

  it("place restante dans la formule : couverte tout de suite ; quota atteint : refus avec invitation à changer de formule", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "B", name: "SCI B", ownerId: "u1", createdAt: day(2) },
    ];
    subs = [sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A" })];
    expect(await checkSocietyLimit("u1")).toMatchObject({ allowed: true, coveredBySubscription: true });
    societies.push({ id: "C", name: "SCI C", ownerId: "u1", createdAt: day(3) });
    const refused = await checkSocietyLimit("u1");
    expect(refused.allowed).toBe(false);
    expect(refused.message).toContain("Pro couvre 3 sociétés");
    expect(refused.message).toContain("formule supérieure");
  });

  it("les sociétés d'un autre propriétaire et les démonstrations ne comptent pas", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "DEMO", name: "Démo", ownerId: "u1", createdAt: day(2), isDemo: true },
      { id: "X", name: "SCI X", ownerId: "u2", createdAt: day(3) },
    ];
    subs = [sub("A", "STARTER", "ACTIVE", { stripeSubscriptionId: "sub_A" })];
    expect((await checkSocietyLimit("u1")).allowed).toBe(false);
    expect((await checkSocietyLimit("u2")).allowed).toBe(false); // u2 : sa société, sans abonnement
    expect((await checkSocietyLimit("u3")).allowed).toBe(true);
  });

  it("Enterprise : illimité", async () => {
    societies = ["A", "B", "C", "D", "E"].map((id, i) => ({ id, name: id, ownerId: "u1", createdAt: day(i + 1) }));
    subs = [sub("A", "ENTERPRISE", "ACTIVE", { stripeSubscriptionId: "sub_A" })];
    expect(await checkSocietyLimit("u1")).toEqual({ allowed: true, coveredBySubscription: true });
  });
});

describe("rétrogradation et résiliation (computePlanChangeImpact)", () => {
  beforeEach(() => {
    societies = ["A", "B", "C"].map((id, i) => ({ id, name: `SCI ${id}`, ownerId: "u1", createdAt: day(i + 1) }));
    subs = [sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A" })];
    memberships = [{ userId: "u1", societyId: "A" }, { userId: "u1", societyId: "B" }];
  });

  it("Pro → Starter avec 3 sociétés : refusée, le message dit lesquelles (non membre : comptée, jamais nommée)", async () => {
    const impact = await computePlanChangeImpact("A", "STARTER", "u1");
    expect(impact.blocked).toBe(true);
    expect(impact.messages[0]).toContain("La formule Starter couvre 1 société");
    expect(impact.messages[0]).toContain("« SCI B »");
    expect(impact.messages[0]).toContain("1 autre société dont vous n'êtes pas membre");
    expect(impact.messages.join(" ")).not.toContain("SCI C");
  });

  it("rétrogradation refusée si une société couverte dépasse les lots ou utilisateurs de la formule visée", async () => {
    societies = [{ id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) }];
    lots = { A: 25 };
    members = { A: 3 };
    const impact = await computePlanChangeImpact("A", "STARTER", "u1");
    expect(impact.blocked).toBe(true);
    expect(impact.messages).toEqual([
      "« SCI A » : 25 lots (limite de la formule Starter : 20).",
      "« SCI A » : 3 utilisateurs (limite de la formule Starter : 2).",
    ]);
  });

  it("dans les limites : rétrogradation possible", async () => {
    societies = [{ id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) }];
    expect((await computePlanChangeImpact("A", "STARTER", "u1")).blocked).toBe(false);
  });

  it.each(["PAST_DUE", "UNPAID", "INCOMPLETE"])("abonnement impayé (%s) : Pro avec 3 sociétés, passage à Starter refusé quand même", async (status) => {
    subs = [sub("A", "PRO", status, { stripeSubscriptionId: "sub_A" })];
    const impact = await computePlanChangeImpact("A", "STARTER", "u1");
    expect(impact.blocked).toBe(true);
    expect(impact.messages[0]).toContain("La formule Starter couvre 1 société");
    expect(impact.messages[0]).toContain("« SCI B »");
  });

  it("abonnement impayé (PAST_DUE) : société de 25 lots, passage à Starter refusé", async () => {
    societies = [{ id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) }];
    subs = [sub("A", "PRO", "PAST_DUE", { stripeSubscriptionId: "sub_A" })];
    lots = { A: 25 };
    const impact = await computePlanChangeImpact("A", "STARTER", "u1");
    expect(impact.blocked).toBe(true);
    expect(impact.messages).toEqual(["« SCI A » : 25 lots (limite de la formule Starter : 20)."]);
  });

  it("résiliation : liste les sociétés qui passeront en lecture seule, sans bloquer", async () => {
    const impact = await computePlanChangeImpact("A", null, "u1");
    expect(impact).toEqual({ blocked: false, messages: [], readOnlySocieties: ["SCI A", "SCI B"], otherReadOnlyCount: 1, stillCoveredCount: 0 });
  });
});

describe("propriétaire mandataire : quota normal (décision du 16/12/2026)", () => {
  beforeEach(() => {
    vi.mocked(isMandataireSiret).mockClear();
    vi.mocked(isUserSuperAdmin).mockClear();
  });

  it("la société exemptée est gratuite et ne compte pas ; sans abonnement, une seule autre société, à l'essai", async () => {
    societies = [{ id: "MTG", name: "MTG Holding", ownerId: "u1", createdAt: day(1), siret: "MANDATAIRE" }];
    // Aucune autre société : création d'une société à l'essai, plafond recompté = 1 + la société exemptée.
    expect(await checkSocietyLimit("u1")).toMatchObject({ allowed: true, coveredBySubscription: false });
    societies.push({ id: "A", name: "SCI A", ownerId: "u1", createdAt: day(2) });
    subs = [sub("A", "STARTER", "TRIALING", { trialEnd: new Date(Date.now() + 86_400_000) })];
    const refused = await checkSocietyLimit("u1");
    expect(refused.allowed).toBe(false);
    expect(refused.message).toContain("une seule société");
  });

  it("SIRET du mandataire sans titulaire SUPER_ADMIN : société non exemptée, rôle lu dans la même requête (relecture R14, point 3)", async () => {
    societies = [{ id: "MTG", name: "MTG Holding", ownerId: "u1", createdAt: day(1), siret: "MANDATAIRE", superAdmin: false }];
    subs = [sub("MTG", "STARTER", "TRIALING", { trialEnd: new Date(Date.now() + 86_400_000) })];
    const refused = await checkSocietyLimit("u1");
    expect(refused.allowed).toBe(false);
    // Aucune lecture du rôle par une autre requête (autre connexion du pool sous verrou).
    expect(isUserSuperAdmin).not.toHaveBeenCalled();
  });

  it("avec un abonnement Pro : les autres sociétés suivent le quota de 3, la société exemptée en plus", async () => {
    societies = [
      { id: "MTG", name: "MTG Holding", ownerId: "u1", createdAt: day(1), siret: "MANDATAIRE" },
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(2) },
      { id: "B", name: "SCI B", ownerId: "u1", createdAt: day(3) },
    ];
    subs = [sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A" })];
    expect(await checkSocietyLimit("u1")).toMatchObject({ allowed: true, coveredBySubscription: true });
    societies.push({ id: "C", name: "SCI C", ownerId: "u1", createdAt: day(4) });
    expect((await checkSocietyLimit("u1")).allowed).toBe(false);
  });
});

describe("nouvelle souscription d'une formule trop petite : autorisée, sociétés non couvertes annoncées (décision du 16/12/2026)", () => {
  it("Starter souscrit depuis A avec 3 sociétés : non bloquant, B et C resteront en lecture seule", async () => {
    societies = ["A", "B", "C"].map((id, i) => ({ id, name: `SCI ${id}`, ownerId: "u1", createdAt: day(i + 1) }));
    subs = [sub("A", "STARTER", "CANCELED"), sub("B", "STARTER", "CANCELED"), sub("C", "STARTER", "CANCELED")];
    memberships = [{ userId: "u1", societyId: "A" }, { userId: "u1", societyId: "B" }];
    const impact = await computeNewSubscriptionImpact("A", "STARTER", "u1");
    expect(impact).toEqual({ blocked: false, messages: [], readOnlySocieties: ["SCI B"], otherReadOnlyCount: 1 });
  });

  it("formule suffisante : aucune société en lecture seule", async () => {
    societies = ["A", "B"].map((id, i) => ({ id, name: `SCI ${id}`, ownerId: "u1", createdAt: day(i + 1) }));
    subs = [sub("A", "STARTER", "CANCELED")];
    expect((await computeNewSubscriptionImpact("B", "PRO", "u1")).readOnlySocieties).toEqual([]);
  });
});

// ─── Relecture R12 (16/12/2026) ─────────────────────────────────────────────

describe("relecture Stripe avant décision (relecture R12, points 8 et 9)", () => {
  afterEach(() => {
    vi.mocked(getStripe).mockImplementation(() => ({ subscriptions: { retrieve: vi.fn().mockRejectedValue(new Error("hors ligne")) } }) as never);
  });
  function stripeSpy(status = "active") {
    const retrieve = vi.fn().mockResolvedValue({ id: "sub_A", status, items: { data: [] }, metadata: {} });
    vi.mocked(getStripe).mockReturnValue({ subscriptions: { retrieve } } as never);
    return retrieve;
  }

  it("fiche résiliée (CANCELED) liée à Stripe : aucune relecture", async () => {
    const retrieve = stripeSpy();
    societies = [{ id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) }];
    subs = [sub("A", "PRO", "CANCELED", { stripeSubscriptionId: "sub_A" })];
    expect((await checkSubscriptionActive("A")).active).toBe(false);
    expect(retrieve).not.toHaveBeenCalled();
  });

  it("société couverte d'un abonnement ACTIVE : décision sans appel Stripe", async () => {
    const retrieve = stripeSpy();
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "B", name: "SCI B", ownerId: "u1", createdAt: day(2) },
    ];
    subs = [sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A" }), sub("B", "STARTER", "CANCELED")];
    expect((await checkSubscriptionActive("B")).active).toBe(true);
    expect(retrieve).not.toHaveBeenCalled();
  });

  it("paiement régularisé sans webhook : c'est le contrat de la société de facturation qui est relu, et la société couverte redevient active", async () => {
    const retrieve = stripeSpy("active");
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "B", name: "SCI B", ownerId: "u1", createdAt: day(2) },
    ];
    subs = [sub("A", "PRO", "PAST_DUE", { stripeSubscriptionId: "sub_A" }), sub("B", "STARTER", "CANCELED")];
    expect(await checkSubscriptionActive("B")).toMatchObject({ active: true, status: "ACTIVE" });
    expect(retrieve).toHaveBeenCalledWith("sub_A");
    expect(subs[0].status).toBe("ACTIVE");
  });

  it("relecture Stripe en échec : non notée, le contrôle suivant relit sans attendre (relecture R14, point 5)", async () => {
    const retrieve = vi.fn()
      .mockRejectedValueOnce(new Error("Stripe injoignable"))
      .mockResolvedValue({ id: "sub_A", status: "active", items: { data: [] }, metadata: {} });
    vi.mocked(getStripe).mockReturnValue({ subscriptions: { retrieve } } as never);
    societies = [{ id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) }];
    subs = [sub("A", "PRO", "PAST_DUE", { stripeSubscriptionId: "sub_A" })];
    expect((await checkSubscriptionActive("A")).active).toBe(false);
    expect(await checkSubscriptionActive("A")).toMatchObject({ active: true, status: "ACTIVE" });
    expect(retrieve).toHaveBeenCalledTimes(2);
  });

  it("relecture réussie : notée, le contrôle suivant ne relit pas dans l'intervalle", async () => {
    const retrieve = stripeSpy("past_due");
    societies = [{ id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) }];
    subs = [sub("A", "PRO", "PAST_DUE", { stripeSubscriptionId: "sub_A" })];
    await checkSubscriptionActive("A");
    await checkSubscriptionActive("A");
    expect(retrieve).toHaveBeenCalledTimes(1);
  });
});

describe("cas hérité : deux Enterprise dont un impayé (décision « Reste couverte » du 16/12/2026)", () => {
  it("la société qui porte l'Enterprise impayé reste modifiable, couverte par l'autre", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "B", name: "SCI B", ownerId: "u1", createdAt: day(2) },
    ];
    subs = [
      sub("A", "ENTERPRISE", "ACTIVE", { stripeSubscriptionId: "sub_A" }),
      sub("B", "ENTERPRISE", "PAST_DUE", { stripeSubscriptionId: "sub_B" }),
    ];
    expect(await checkSubscriptionActive("B")).toMatchObject({ active: true, status: "ACTIVE" });
    expect(await getEffectivePlan("B")).toBe("ENTERPRISE");
  });
});

describe("2FA obligatoire selon la formule effective (relecture R12, point 10)", () => {
  function memberOf(ids: string[], role = "ADMIN_SOCIETE") {
    prismaMock.userSociety.findMany.mockResolvedValueOnce(ids.map((id) => {
      const s = societies.find((x) => x.id === id)!;
      return { role, societyId: id, society: { ownerId: s.ownerId, isDemo: false, subscription: subs.find((x) => x.societyId === id) ?? null } };
    }) as never);
  }

  it("société couverte par l'Enterprise de son propriétaire (fiche propre résiliée) : 2FA obligatoire", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "B", name: "SCI B", ownerId: "u1", createdAt: day(2) },
    ];
    subs = [sub("A", "ENTERPRISE", "ACTIVE", { stripeSubscriptionId: "sub_A" }), sub("B", "STARTER", "CANCELED")];
    memberOf(["B"]);
    expect(await requiresTwoFactor("u2")).toBe(true);
  });

  it("fiche propre Enterprise mais impayée et non couverte : maintien d'obligation", async () => {
    societies = [{ id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) }];
    subs = [sub("A", "ENTERPRISE", "PAST_DUE", { stripeSubscriptionId: "sub_A" })];
    memberOf(["A"]);
    expect(await requiresTwoFactor("u1")).toBe(true);
  });

  it("rôle non administrateur : pas d'obligation, même couvert par un Enterprise", async () => {
    societies = [{ id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) }];
    subs = [sub("A", "ENTERPRISE", "ACTIVE", { stripeSubscriptionId: "sub_A" })];
    memberOf(["A"], "COMPTABLE");
    expect(await requiresTwoFactor("u1")).toBe(false);
  });
});

describe("rattachement d'une société (computeClaimImpact, relecture R12 point 6)", () => {
  beforeEach(() => {
    const base = prismaMock.society.findUnique.getMockImplementation();
    prismaMock.society.findUnique.mockImplementation((async (args: { where: { id: string } }) => {
      const s = societies.find((x) => x.id === args.where.id);
      if (!s) return null;
      const row = await (base as (a: unknown) => Promise<Record<string, unknown>>)(args);
      return { ...row, name: s.name, createdAt: s.createdAt, subscription: subs.find((x) => x.societyId === s.id) ?? null };
    }) as never);
  });

  it("quota plein, société plus récente : rattachée en lecture seule, message avant validation", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "N", name: "SCI N", ownerId: null, createdAt: day(5) },
    ];
    subs = [sub("A", "STARTER", "ACTIVE", { stripeSubscriptionId: "sub_A" })];
    const impact = await computeClaimImpact("u1", "N");
    expect(impact).toMatchObject({ allowed: true, covered: false });
    expect(impact.message).toContain("rattachée en lecture seule");
  });

  it("quota plein, société plus ancienne : « Toujours en dernier » — rattachée en lecture seule, ne déloge personne", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(3) },
      { id: "B", name: "SCI B", ownerId: "u1", createdAt: day(4) },
      { id: "C", name: "SCI C", ownerId: "u1", createdAt: day(5) },
      { id: "O", name: "SCI O", ownerId: null, createdAt: day(1) },
    ];
    subs = [sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A" })];
    const impact = await computeClaimImpact("u1", "O");
    expect(impact).toMatchObject({ allowed: true, covered: false });
    expect(impact.message).toContain("« SCI O » sera rattachée en lecture seule");
    // Une fois rattachée (date de rattachement enregistrée), B et C restent couvertes.
    Object.assign(societies[3], { ownerId: "u1", ownerAttachedAt: new Date() });
    for (const id of ["A", "B", "C"]) expect((await checkSubscriptionActive(id)).active).toBe(true);
    expect(await checkSubscriptionActive("O")).toMatchObject({ active: false, status: "OVER_LIMIT" });
  });

  it("société qui porte son propre contrat en cours, propriétaire déjà abonné : refus (second abonnement, relecture R13)", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "X", name: "SCI X", ownerId: null, createdAt: day(5) },
    ];
    subs = [sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A" }), sub("X", "STARTER", "ACTIVE", { stripeSubscriptionId: "sub_X" })];
    const impact = await computeClaimImpact("u1", "X");
    expect(impact.allowed).toBe(false);
    expect(impact.message).toContain("un seul abonnement par propriétaire");
    // Le conseil de résilier est gardé, avec la précision du 17/12/2026.
    expect(impact.message).toContain("Résiliez l'abonnement de « SCI X »");
    expect(impact.message).toContain("le rattachement est possible dès que la résiliation est programmée");
  });

  it("« Autoriser dès résiliation » (17/12/2026) : contrat propre à résiliation programmée, rattachement accepté ; quotas additionnés jusqu'à la fin, puis place dans l'ordre de rattachement", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "B", name: "SCI B", ownerId: "u1", createdAt: day(2) },
      { id: "C", name: "SCI C", ownerId: "u1", createdAt: day(3) },
      { id: "D", name: "SCI D", ownerId: "u1", createdAt: day(4) },
      { id: "X", name: "SCI X", ownerId: null, createdAt: day(5) },
    ];
    const end = new Date(Date.now() + 25 * 86_400_000);
    subs = [
      sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A" }),
      sub("X", "STARTER", "ACTIVE", { stripeSubscriptionId: "sub_X", cancelAt: end, currentPeriodEnd: end }),
    ];
    // Couverte pendant la période, pas dans l'état final (Pro, 3 places, X en dernier) :
    // avertissement à accepter (relecture R15, I1).
    const claim = await computeClaimImpact("u1", "X");
    expect(claim).toMatchObject({ allowed: true, covered: true, requiresAcceptance: true });
    expect(claim.message).toContain("« SCI X » sera couverte jusqu'au");
    expect(claim.message).toContain("puis en lecture seule");

    // Rattachée : les deux contrats coexistent, quota Pro 3 + Starter 1 = 4.
    Object.assign(societies[4], { ownerId: "u1", ownerAttachedAt: new Date() });
    for (const id of ["A", "B", "C", "X"]) expect((await checkSubscriptionActive(id)).active).toBe(true);
    expect(await checkSubscriptionActive("D")).toMatchObject({ active: false, status: "OVER_LIMIT" });

    // Fin de période : la fiche de X passe à CANCELED (webhook) ; X prend sa place, en
    // dernier (date de rattachement) — A, B, C restent couvertes, X et D en lecture seule.
    Object.assign(subs[1], { status: "CANCELED", cancelAt: null });
    for (const id of ["A", "B", "C"]) expect((await checkSubscriptionActive(id)).active).toBe(true);
    expect(await checkSubscriptionActive("X")).toMatchObject({ active: false, status: "OVER_LIMIT" });
  });

  it("résiliation dont la date est déjà passée : n'est plus « programmée », refus tant que la fiche n'est pas à jour", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "X", name: "SCI X", ownerId: null, createdAt: day(5) },
    ];
    subs = [
      sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A" }),
      sub("X", "STARTER", "ACTIVE", { stripeSubscriptionId: "sub_X", cancelAt: new Date(Date.now() - 1000) }),
    ];
    expect((await computeClaimImpact("u1", "X")).allowed).toBe(false);
  });

  it("sans abonnement : la société rattachée compte dans « une seule société à l'essai » (relecture R13)", async () => {
    societies = [
      { id: "T", name: "SCI T", ownerId: "u1", createdAt: day(1) },
      { id: "Z", name: "SCI Z", ownerId: null, createdAt: day(2) },
    ];
    subs = [
      sub("T", "STARTER", "TRIALING", { trialEnd: new Date(Date.now() + 7 * 86_400_000) }),
      sub("Z", "ENTERPRISE", "TRIALING", { trialEnd: new Date(Date.now() + 9 * 86_400_000) }),
    ];
    const impact = await computeClaimImpact("u1", "Z");
    expect(impact.allowed).toBe(false);
    expect(impact.message).toContain("une seule société");
  });

  it("place libre : couverte", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(3) },
      { id: "O", name: "SCI O", ownerId: null, createdAt: day(1) },
    ];
    subs = [sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A" })];
    expect(await computeClaimImpact("u1", "O")).toEqual({ allowed: true, covered: true });
  });
});

// ─── Relecture R15 : état final de la coexistence (« Additionner, prévenir », 17/12/2026) ───

describe("état final de la coexistence (relecture R15)", () => {
  beforeEach(() => {
    const base = prismaMock.society.findUnique.getMockImplementation();
    prismaMock.society.findUnique.mockImplementation((async (args: { where: { id: string } }) => {
      const s = societies.find((x) => x.id === args.where.id);
      if (!s) return null;
      const row = await (base as (a: unknown) => Promise<Record<string, unknown>>)(args);
      return { ...row, name: s.name, createdAt: s.createdAt, subscription: subs.find((x) => x.societyId === s.id) ?? null };
    }) as never);
  });
  const end = () => new Date(Date.now() + 25 * 86_400_000);

  it("D1 : rattachement couvert pendant la période mais pas après : avertissement « couverte jusqu'au … » à accepter", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "B", name: "SCI B", ownerId: "u1", createdAt: day(2) },
      { id: "C", name: "SCI C", ownerId: "u1", createdAt: day(3) },
      { id: "X", name: "SCI X", ownerId: null, createdAt: day(5) },
    ];
    subs = [sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A" }), sub("X", "STARTER", "ACTIVE", { stripeSubscriptionId: "sub_X", cancelAt: end(), currentPeriodEnd: end() })];
    const impact = await computeClaimImpact("u1", "X");
    expect(impact).toMatchObject({ allowed: true, covered: true, requiresAcceptance: true });
    expect(impact.message).toMatch(/« SCI X » sera couverte jusqu'au \d{2}\/\d{2}\/\d{4}, puis en lecture seule/);
  });

  it("D1 bis : place libre dans l'état final : couverte sans avertissement", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "X", name: "SCI X", ownerId: null, createdAt: day(5) },
    ];
    subs = [sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A" }), sub("X", "STARTER", "ACTIVE", { stripeSubscriptionId: "sub_X", cancelAt: end() })];
    expect(await computeClaimImpact("u1", "X")).toEqual({ allowed: true, covered: true });
  });

  it("D2 : baisse de formule pendant la coexistence : quota et plafonds contrôlés sur l'état final, refus détaillé", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "B", name: "SCI B", ownerId: "u1", createdAt: day(2) },
      { id: "C", name: "SCI C", ownerId: "u1", createdAt: day(3) },
      { id: "X", name: "SCI X", ownerId: "u1", createdAt: day(5), ownerAttachedAt: day(9) },
    ];
    subs = [sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A" }), sub("X", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_X", cancelAt: end(), currentPeriodEnd: end() })];
    lots = { A: 45 };
    memberships = ["A", "B", "C", "X"].map((societyId) => ({ userId: "u1", societyId }));
    const impact = await computePlanChangeImpact("A", "STARTER", "u1");
    expect(impact.blocked).toBe(true);
    expect(impact.messages.join(" ")).toMatch(/Après le \d{2}\/\d{2}\/\d{4} .*la formule Starter couvrirait 1 société ; ne seraient plus couvertes : « SCI B », « SCI C »/);
    expect(impact.messages.join(" ")).toContain("« SCI A » : 45 lots (limite de la formule Starter : 20)");
    expect(impact.readOnlySocieties).toEqual(expect.arrayContaining(["SCI B", "SCI C"]));
  });

  it("D2 bis : changement sans conséquence propre (fin programmée de X non imputée) : non bloqué", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "B", name: "SCI B", ownerId: "u1", createdAt: day(2) },
      { id: "X", name: "SCI X", ownerId: "u1", createdAt: day(5), ownerAttachedAt: day(9) },
    ];
    // Pro → Enterprise : rien n'est perdu, ni pendant ni après la période.
    subs = [sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A" }), sub("X", "STARTER", "ACTIVE", { stripeSubscriptionId: "sub_X", cancelAt: end() })];
    memberships = ["A", "B", "X"].map((societyId) => ({ userId: "u1", societyId }));
    expect((await computePlanChangeImpact("A", "ENTERPRISE", "u1")).blocked).toBe(false);
  });

  it("D3 : création pendant la coexistence au-delà de l'état final : autorisée avec avertissement (« passe après X »)", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "X", name: "SCI X", ownerId: "u1", createdAt: day(5), ownerAttachedAt: day(9) },
    ];
    subs = [sub("A", "STARTER", "ACTIVE", { stripeSubscriptionId: "sub_A" }), sub("X", "ENTERPRISE", "ACTIVE", { stripeSubscriptionId: "sub_X", cancelAt: end(), currentPeriodEnd: end() })];
    // Quotas additionnés : formule effective Enterprise pendant la période (décision).
    expect(await getEffectivePlan("A")).toBe("ENTERPRISE");
    const check = await checkSocietyLimit("u1");
    expect(check).toMatchObject({ allowed: true, coveredBySubscription: true });
    expect(check.endOfPeriodWarning).toMatch(/^Au-delà de votre formule après le \d{2}\/\d{2}\/\d{4}/);
    expect(check.endOfPeriodWarning).toContain("passe après vos autres sociétés, dont « SCI X »");
  });

  it("D3 bis : lots au-delà de la formule de l'état final : avertissement ; dans la formule : aucun", async () => {
    societies = [{ id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) }, { id: "X", name: "SCI X", ownerId: "u1", createdAt: day(5), ownerAttachedAt: day(9) }];
    subs = [sub("A", "STARTER", "ACTIVE", { stripeSubscriptionId: "sub_A" }), sub("X", "ENTERPRISE", "ACTIVE", { stripeSubscriptionId: "sub_X", cancelAt: end() })];
    const { lotEndOfPeriodWarning, userEndOfPeriodWarning } = await import("./plan-limits");
    lots = { A: 20 };
    expect(await lotEndOfPeriodWarning("A")).toContain("la formule Starter autorise 20 lots par société et « SCI A » en comptera 21");
    lots = { A: 5 };
    expect(await lotEndOfPeriodWarning("A")).toBeNull();
    members = { A: 2 };
    expect(await userEndOfPeriodWarning("A")).toContain("la formule Starter autorise 2 utilisateurs");
  });

  it("sans coexistence : aucun avertissement de fin de période", async () => {
    societies = [{ id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) }];
    subs = [sub("A", "STARTER", "ACTIVE", { stripeSubscriptionId: "sub_A" })];
    const { lotEndOfPeriodWarning } = await import("./plan-limits");
    lots = { A: 19 };
    expect(await lotEndOfPeriodWarning("A")).toBeNull();
  });

  it("R19 décision « Refuser » : rattachement au-delà des plafonds de la formule finale (Pro, 80 lots, 9 utilisateurs) : refusé", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "X", name: "SCI X", ownerId: null, createdAt: day(5) },
    ];
    subs = [sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A" }), sub("X", "ENTERPRISE", "ACTIVE", { stripeSubscriptionId: "sub_X", cancelAt: end(), currentPeriodEnd: end() })];
    lots = { X: 80 };
    members = { X: 9 };
    const impact = await computeClaimImpact("u1", "X");
    expect(impact).toMatchObject({ allowed: false });
    expect(impact.requiresAcceptance).toBeUndefined();
    expect(impact.message).toMatch(/^« SCI X » compte 80 lots \(limite : 50\) et 9 utilisateurs \(limite : 5\), au-delà des plafonds de la formule Pro qui s'appliquera à elle après le \d{2}\/\d{2}\/\d{4} : il faut la formule Enterprise\. Changez de formule avant de la rattacher\.$/);
    // Dans les plafonds : couverte, sans avertissement.
    lots = { X: 40 };
    members = { X: 3 };
    expect(await computeClaimImpact("u1", "X")).toEqual({ allowed: true, covered: true });
  });

  it("R19 décision « Refuser » hors coexistence : Pro, société sans abonnement de 60 lots : refusé", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "X", name: "SCI X", ownerId: null, createdAt: day(5) },
    ];
    subs = [sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A" })];
    lots = { X: 60 };
    const impact = await computeClaimImpact("u1", "X");
    expect(impact.allowed).toBe(false);
    expect(impact.message).toBe("« SCI X » compte 60 lots (limite : 50), au-delà des plafonds de la formule Pro qui s'appliquera à elle : il faut la formule Enterprise. Changez de formule avant de la rattacher.");
  });

  it("R20 E1 (« Contrôler comme payé ») : abonnement du propriétaire impayé, société de 60 lots : refusée comme si le contrat était payé", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "X", name: "SCI X", ownerId: null, createdAt: day(5) },
    ];
    for (const status of ["PAST_DUE", "UNPAID", "INCOMPLETE"]) {
      subs = [sub("A", "PRO", status, { stripeSubscriptionId: "sub_A" })];
      lots = { X: 60 };
      const impact = await computeClaimImpact("u1", "X");
      expect(impact.allowed, status).toBe(false);
      expect(impact.message).toContain("« SCI X » compte 60 lots (limite : 50)");
    }
  });

  it("R20 E1 bis : impayé et formule complète : avertissement de lecture seule à accepter (plus de rattachement muet)", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "X", name: "SCI X", ownerId: null, createdAt: day(5) },
    ];
    subs = [sub("A", "STARTER", "PAST_DUE", { stripeSubscriptionId: "sub_A" })];
    const impact = await computeClaimImpact("u1", "X");
    expect(impact).toMatchObject({ allowed: true, covered: false, requiresAcceptance: true, warning: "readOnly" });
  });

  it("R20 E2 (« Accepter, formule requise ») : lecture seule faute de place, plafonds dépassés et formule nécessaire nommés", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "X", name: "SCI X", ownerId: null, createdAt: day(5) },
    ];
    subs = [sub("A", "STARTER", "ACTIVE", { stripeSubscriptionId: "sub_A" })];
    lots = { X: 60 };
    const impact = await computeClaimImpact("u1", "X");
    expect(impact).toMatchObject({ allowed: true, covered: false, requiresAcceptance: true, warning: "readOnly" });
    expect(impact.message).toContain("« SCI X » compte 60 lots (limite : 20) : il faut la formule Enterprise pour la rendre modifiable.");
    expect(impact.message).not.toContain("formule supérieure");
    // Dans les plafonds de Pro : la formule nécessaire est Pro (2 sociétés).
    lots = { X: 10 };
    expect((await computeClaimImpact("u1", "X")).message).toContain("Pour la rendre modifiable, il faut la formule Pro.");
  });

  it("R21 « Question au dépassement » : 30 lots, série de 30, plafond 50 : question au 21ᵉ lot, total recalculé « en comptera 60 »", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "X", name: "SCI X", ownerId: "u1", createdAt: day(5), ownerAttachedAt: day(9) },
    ];
    subs = [sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A" }), sub("X", "ENTERPRISE", "ACTIVE", { stripeSubscriptionId: "sub_X", cancelAt: end() })];
    const { lotEndOfPeriodWarning } = await import("./plan-limits");
    const series = 30;
    let askedAt = -1;
    let text: string | null = null;
    for (let i = 0; i < series; i++) {
      lots = { A: 30 + i }; // lots déjà créés gardés
      text = await lotEndOfPeriodWarning("A", 1, series - i);
      if (text) {
        askedAt = i + 1;
        break;
      }
    }
    expect(askedAt).toBe(21);
    expect(text).toContain("la formule Pro autorise 50 lots par société et « SCI A » en comptera 60");
  });

  it("R21 m-2 : formule nécessaire calculée sur toutes les sociétés, y compris celles en lecture seule (F2)", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "B", name: "SCI B", ownerId: "u1", createdAt: day(2) },
      { id: "X", name: "SCI X", ownerId: null, createdAt: day(5) },
    ];
    subs = [sub("A", "STARTER", "ACTIVE", { stripeSubscriptionId: "sub_A" })];
    lots = { B: 60 };
    const impact = await computeClaimImpact("u1", "X");
    expect(impact).toMatchObject({ allowed: true, covered: false, warning: "readOnly" });
    expect(impact.message).toContain("Pour la rendre modifiable, il faut la formule Enterprise.");
  });

  it("R20 E3 (« Refuser ») : société seule au-delà de sa propre formule : refus qui nomme sa formule, pas « votre formule »", async () => {
    societies = [{ id: "X", name: "SCI X", ownerId: null, createdAt: day(5) }];
    subs = [sub("X", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_X" })];
    lots = { X: 60 };
    const impact = await computeClaimImpact("u1", "X");
    expect(impact.allowed).toBe(false);
    expect(impact.message).toBe("« SCI X » compte 60 lots (limite : 50), au-delà des plafonds de sa propre formule Pro (son abonnement) : il faut la formule Enterprise. Changez de formule avant de la rattacher.");
  });

  it("R19 : avertissements typés (readOnly, coveredUntil) pour l'accord renvoyé par l'écran", async () => {
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "B", name: "SCI B", ownerId: "u1", createdAt: day(2) },
      { id: "C", name: "SCI C", ownerId: "u1", createdAt: day(3) },
      { id: "X", name: "SCI X", ownerId: null, createdAt: day(5) },
    ];
    subs = [sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A" }), sub("X", "STARTER", "ACTIVE", { stripeSubscriptionId: "sub_X", cancelAt: end(), currentPeriodEnd: end() })];
    expect((await computeClaimImpact("u1", "X")).warning).toBe("coveredUntil");
    subs = [sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A" })];
    expect((await computeClaimImpact("u1", "X")).warning).toBe("readOnly");
  });

  it("R17-2 : seul abonnement en résiliation programmée : texte exact (aucune coexistence, fin pour toutes les sociétés)", async () => {
    societies = [{ id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) }];
    subs = [sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A", cancelAt: end(), currentPeriodEnd: end() })];
    const check = await checkSocietyLimit("u1");
    expect(check).toMatchObject({ allowed: true, coveredBySubscription: true });
    expect(check.endOfPeriodWarning).toMatch(/^Votre abonnement \(celui de « SCI A »\) est résilié et prend fin le \d{2}\/\d{2}\/\d{4}/);
    expect(check.endOfPeriodWarning).not.toContain("grâce à l'abonnement");
    expect(check.endOfPeriodWarning).not.toContain("Au-delà de votre formule");
  });

  it("D4 : aperçu de résiliation : le contrat de X à résiliation programmée PLUS TARD n'est pas une couverture durable", async () => {
    const aEnd = new Date(Date.now() + 10 * 86_400_000);
    societies = [
      { id: "A", name: "SCI A", ownerId: "u1", createdAt: day(1) },
      { id: "B", name: "SCI B", ownerId: "u1", createdAt: day(2) },
      { id: "X", name: "SCI X", ownerId: "u1", createdAt: day(5), ownerAttachedAt: day(9) },
    ];
    subs = [sub("A", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_A", currentPeriodEnd: aEnd }), sub("X", "PRO", "ACTIVE", { stripeSubscriptionId: "sub_X", cancelAt: end(), currentPeriodEnd: end() })];
    memberships = ["A", "B", "X"].map((societyId) => ({ userId: "u1", societyId }));
    const impact = await computePlanChangeImpact("A", null, "u1");
    expect(impact.stillCoveredCount).toBe(0);
    expect(impact.readOnlySocieties.sort()).toEqual(["SCI A", "SCI B", "SCI X"]);
  });
});
