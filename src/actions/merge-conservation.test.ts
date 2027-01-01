// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { installFakeDb, type FakeDb } from "@/test/fake-merge-db";
import { UserRole } from "@/generated/prisma/client";
import { computeTenantBalances } from "@/lib/tenant-balances";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/revalidate-analytics", () => ({ revalidateSocietyAnalytics: vi.fn() }));

import { mergeBuildings, mergeLots, mergeTenants } from "./merge";

const SOCIETY_ID = "cm8m6m6m6000008l2a1bcdefg";
const SOURCE = "source";
const TARGET = "cible";

/**
 * Scénarios de l'audit des fusions (A100 à A103) rejoués sur une base en
 * mémoire : on vérifie l'état des données après la fusion, pas seulement
 * les appels Prisma.
 */
describe("fusions — conservation des données (audit A100-A103)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("A100 — la fusion d'immeubles transfère acquisitions complémentaires, valorisations et relevés de tiers", async () => {
    const db: FakeDb = installFakeDb({
      building: [
        { id: SOURCE, societyId: SOCIETY_ID, name: "Résidence Atlas (doublon)" },
        { id: TARGET, societyId: SOCIETY_ID, name: "Résidence Atlas" },
      ],
      additionalAcquisition: [{ id: "acq-1", buildingId: SOURCE, amount: 25_000 }],
      propertyValuation: [{ id: "val-1", buildingId: SOURCE, value: 410_000 }],
      thirdPartyStatement: [{ id: "rel-1", buildingId: SOURCE, totalAmount: 1_250 }],
      fixedAsset: [{ id: "immo-1", buildingId: SOURCE }],
      invoice: [{ id: "fac-1", buildingId: SOURCE, tenantId: "t-1" }],
    });

    const result = await mergeBuildings(SOCIETY_ID, SOURCE, TARGET);

    expect(result).toEqual({ success: true });
    expect(db.building.map((b) => b.id)).toEqual([TARGET]);
    expect(db.additionalAcquisition).toEqual([{ id: "acq-1", buildingId: TARGET, amount: 25_000 }]);
    expect(db.propertyValuation).toEqual([{ id: "val-1", buildingId: TARGET, value: 410_000 }]);
    expect(db.thirdPartyStatement).toEqual([{ id: "rel-1", buildingId: TARGET, totalAmount: 1_250 }]);
    expect(db.fixedAsset[0].buildingId).toBe(TARGET);
    expect(db.invoice[0].buildingId).toBe(TARGET);
  });

  it("A100 — une catégorie de charges de même nom est fusionnée (charges et clés rattachées à la cible)", async () => {
    const db = installFakeDb({
      building: [
        { id: SOURCE, societyId: SOCIETY_ID, name: "Source" },
        { id: TARGET, societyId: SOCIETY_ID, name: "Cible" },
      ],
      chargeCategory: [
        { id: "cat-src-eau", buildingId: SOURCE, name: "Eau" },
        { id: "cat-src-asc", buildingId: SOURCE, name: "Ascenseur" },
        { id: "cat-cib-eau", buildingId: TARGET, name: "Eau" },
      ],
      charge: [{ id: "ch-1", buildingId: SOURCE, categoryId: "cat-src-eau", amount: 300 }],
      allocationKey: [{ id: "cle-1", categoryId: "cat-src-eau" }],
    });

    expect(await mergeBuildings(SOCIETY_ID, SOURCE, TARGET)).toEqual({ success: true });
    expect(db.chargeCategory.map((c) => [c.id, c.buildingId]).sort()).toEqual([
      ["cat-cib-eau", TARGET],
      ["cat-src-asc", TARGET],
    ]);
    expect(db.charge).toEqual([{ id: "ch-1", buildingId: TARGET, categoryId: "cat-cib-eau", amount: 300 }]);
    expect(db.allocationKey).toEqual([{ id: "cle-1", categoryId: "cat-cib-eau" }]);
  });

  it("A100 — refuse la fusion d'immeubles si un même numéro de lot existe des deux côtés, sans rien modifier", async () => {
    const db = installFakeDb({
      building: [
        { id: SOURCE, societyId: SOCIETY_ID, name: "Source" },
        { id: TARGET, societyId: SOCIETY_ID, name: "Cible" },
      ],
      lot: [
        { id: "lot-s", buildingId: SOURCE, number: "A01" },
        { id: "lot-c", buildingId: TARGET, number: "A01" },
      ],
      propertyValuation: [{ id: "val-1", buildingId: SOURCE }],
    });

    const result = await mergeBuildings(SOCIETY_ID, SOURCE, TARGET);

    expect(result.success).toBe(false);
    expect(result.error).toContain("A01");
    expect(db.building).toHaveLength(2);
    expect(db.propertyValuation[0].buildingId).toBe(SOURCE);
  });

  it("A101 — la fusion de lots transfère les propriétaires (quotes-parts, démembrement)", async () => {
    const db = installFakeDb({
      lot: [
        { id: SOURCE, buildingId: "bld-1", number: "A01" },
        { id: TARGET, buildingId: "bld-1", number: "A01 bis" },
      ],
      transfer: [
        { id: "local", societyId: SOCIETY_ID, unitId: SOURCE },
        { id: "autre", societyId: "autre", unitId: SOURCE },
      ],
      lotOwnership: [
        { id: "own-nu", lotId: SOURCE, proprietaireId: "p-1", type: "NUE_PROPRIETE", share: 1 },
        { id: "own-usu", lotId: SOURCE, proprietaireId: "p-2", type: "USUFRUIT", share: 1, isViager: true },
      ],
    });

    expect(await mergeLots(SOCIETY_ID, SOURCE, TARGET)).toEqual({ success: true });
    expect(db.lot.map((l) => l.id)).toEqual([TARGET]);
    expect(db.transfer.map(t => t.unitId)).toEqual([TARGET, SOURCE]);
    expect(db.lotOwnership).toEqual([
      { id: "own-nu", lotId: TARGET, proprietaireId: "p-1", type: "NUE_PROPRIETE", share: 1 },
      { id: "own-usu", lotId: TARGET, proprietaireId: "p-2", type: "USUFRUIT", share: 1, isViager: true },
    ]);
  });

  it("A101 — refuse la fusion si les deux lots ont des propriétaires, sans rien écraser", async () => {
    const db = installFakeDb({
      lot: [
        { id: SOURCE, buildingId: "bld-1", number: "A01" },
        { id: TARGET, buildingId: "bld-1", number: "B02" },
      ],
      lotOwnership: [
        { id: "own-s", lotId: SOURCE, proprietaireId: "p-1", share: 0.5 },
        { id: "own-c", lotId: TARGET, proprietaireId: "p-2", share: 1 },
      ],
    });

    const result = await mergeLots(SOCIETY_ID, SOURCE, TARGET);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/A01 et B02 ont chacun des propriétaires/);
    expect(db.lot).toHaveLength(2);
    expect(db.lotOwnership.find((o) => o.id === "own-s")?.lotId).toBe(SOURCE);
  });

  it("A101 — doublons de bail multi-lots et de clé de répartition fusionnés sans perte", async () => {
    const db = installFakeDb({
      lot: [
        { id: SOURCE, buildingId: "bld-1", number: "A01" },
        { id: TARGET, buildingId: "bld-1", number: "B02" },
      ],
      leaseLot: [
        { id: "ll-s", leaseId: "bail-1", lotId: SOURCE, isPrimary: true },
        { id: "ll-c", leaseId: "bail-1", lotId: TARGET, isPrimary: false },
        { id: "ll-s2", leaseId: "bail-2", lotId: SOURCE, isPrimary: true },
      ],
      allocationKeyEntry: [
        { id: "e-s", allocationKeyId: "cle-1", lotId: SOURCE, percentage: 12.5 },
        { id: "e-c", allocationKeyId: "cle-1", lotId: TARGET, percentage: 20 },
      ],
    });

    expect(await mergeLots(SOCIETY_ID, SOURCE, TARGET)).toEqual({ success: true });
    expect(db.leaseLot.map((l) => [l.id, l.leaseId, l.lotId, l.isPrimary]).sort()).toEqual([
      ["ll-c", "bail-1", TARGET, true],
      ["ll-s2", "bail-2", TARGET, true],
    ]);
    expect(db.allocationKeyEntry).toEqual([{ id: "e-c", allocationKeyId: "cle-1", lotId: TARGET, percentage: 32.5 }]);
  });

  it("A102 — la fusion de locataires conserve les ajustements de solde (1 000 € − 400 € = 600 €)", async () => {
    installFakeDb({
      tenant: [
        { id: SOURCE, societyId: SOCIETY_ID, entityType: "PERSONNE_PHYSIQUE", firstName: "Alice", lastName: "Durand" },
        { id: TARGET, societyId: SOCIETY_ID, entityType: "PERSONNE_PHYSIQUE", firstName: "Alice", lastName: "Durand" },
      ],
      invoice: [
        { id: "fac-1", societyId: SOCIETY_ID, tenantId: SOURCE, totalTTC: 1_000, invoiceType: "APPEL_LOYER", status: "EN_ATTENTE", payments: [] },
      ],
      tenantBalanceAdjustment: [
        { id: "adj-1", societyId: SOCIETY_ID, tenantId: SOURCE, amount: -400, reconciledBankTransactionId: null },
      ],
    });

    const before = await computeTenantBalances(SOCIETY_ID, [SOURCE]);
    expect(before.get(SOURCE)).toBe(600);

    expect(await mergeTenants(SOCIETY_ID, SOURCE, TARGET)).toEqual({ success: true });
    for (const model of [prismaMock.portalDocumentGrant, prismaMock.tenantPurposeDecision]) {
      expect(model.updateMany).toHaveBeenCalledWith({ where: { societyId: SOCIETY_ID, tenantId: SOURCE, revokedAt: null },
        data: { revokedAt: expect.any(Date) } });
    }

    const after = await computeTenantBalances(SOCIETY_ID, [TARGET]);
    expect(after.get(TARGET)).toBe(600);
  });

  it("A103 — un échec de la fusion de locataires ne retire pas l'accès au portail de la source", async () => {
    const db = installFakeDb({
      tenant: [
        { id: SOURCE, societyId: SOCIETY_ID, entityType: "PERSONNE_PHYSIQUE", firstName: "Alice", lastName: "Durand" },
        { id: TARGET, societyId: SOCIETY_ID, entityType: "PERSONNE_PHYSIQUE", firstName: "Alice", lastName: "Durand" },
      ],
      tenantPortalAccess: [{ id: "portail-s", tenantId: SOURCE, isActive: true }],
      invoice: [{ id: "fac-1", societyId: SOCIETY_ID, tenantId: SOURCE }],
    });
    // Panne au dernier moment de la transaction (archivage de la source).
    prismaMock.tenant.update.mockImplementation((async () => {
      throw new Error("connexion perdue");
    }) as never);

    const result = await mergeTenants(SOCIETY_ID, SOURCE, TARGET);

    expect(result).toEqual({ success: false, error: "Erreur lors de la fusion des locataires" });
    expect(db.tenantPortalAccess).toEqual([{ id: "portail-s", tenantId: SOURCE, isActive: true }]);
    expect(db.invoice[0].tenantId).toBe(SOURCE);
    expect(prismaMock.tenantPortalAccess.deleteMany).not.toHaveBeenCalled();
  });

  it("A103 — l'accès au portail est transféré si la cible n'en a pas, sinon celui de la source est supprimé", async () => {
    const db = installFakeDb({
      tenant: [
        { id: SOURCE, societyId: SOCIETY_ID, entityType: "PERSONNE_PHYSIQUE" },
        { id: TARGET, societyId: SOCIETY_ID, entityType: "PERSONNE_PHYSIQUE" },
      ],
      tenantPortalAccess: [{ id: "portail-s", tenantId: SOURCE, isActive: true }],
    });
    expect(await mergeTenants(SOCIETY_ID, SOURCE, TARGET)).toEqual({ success: true });
    expect(db.tenantPortalAccess).toEqual([{ id: "portail-s", tenantId: TARGET, isActive: true }]);

    const db2 = installFakeDb({
      tenant: [
        { id: SOURCE, societyId: SOCIETY_ID, entityType: "PERSONNE_PHYSIQUE" },
        { id: TARGET, societyId: SOCIETY_ID, entityType: "PERSONNE_PHYSIQUE" },
      ],
      tenantPortalAccess: [
        { id: "portail-s", tenantId: SOURCE, isActive: true },
        { id: "portail-c", tenantId: TARGET, isActive: true },
      ],
    });
    expect(await mergeTenants(SOCIETY_ID, SOURCE, TARGET)).toEqual({ success: true });
    expect(db2.tenantPortalAccess).toEqual([{ id: "portail-c", tenantId: TARGET, isActive: true }]);
    expect(db2.tenant.find((t) => t.id === SOURCE)?.deletedAt).toBeInstanceOf(Date);
  });
});
