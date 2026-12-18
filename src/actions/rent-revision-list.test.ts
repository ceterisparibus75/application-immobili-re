import { beforeEach, describe, expect, it, vi } from "vitest";
import { UserRole } from "@/generated/prisma/client";
import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { getSocietyRevisions } from "./rent-revision-list";

const SOCIETY_ID = "society-1";
const LEASE_ID = "clh3x2z4k0001qh8g7z1y2v3t";
const REV_ID = "clh3x2z4k0002qh8g7z1y2v3t";
const d = (y: number, m: number, day: number): Date => new Date(y, m - 1, day);

function revisionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "rev-1",
    status: "PROPOSEE",
    scheduledDate: d(2026, 10, 1),
    effectiveDate: d(2026, 10, 1),
    previousRentHT: 1000,
    newRentHT: 1040,
    indexType: "ILC",
    baseIndexValue: 125,
    newIndexValue: 130,
    formula: "1000 × 130 / 125",
    source: "CRON",
    createdAt: d(2026, 10, 2),
    notifiedAt: null,
    notificationFileUrl: null,
    validatedAt: null,
    validatedBy: null,
    rejectedAt: null,
    rejectedById: null,
    rejectionReason: null,
    lease: {
      id: LEASE_ID,
      status: "EN_COURS",
      currentRentHT: 1000,
      leaseType: "COMMERCIAL_369",
      indexationRegime: null,
      tenant: { entityType: "PERSONNE_MORALE", companyName: "Durand SAS", firstName: null, lastName: null },
      lot: { number: "A1", building: { name: "Les Pins", city: "Lyon" } },
    },
    ...overrides,
  };
}

describe("getSocietyRevisions", () => {
  // Indicateur « Reprendre l'enregistrement » (relecture R13) : aucune preuve d'envoi par défaut.
  beforeEach(() => {
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([] as never);
  });
  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await getSocietyRevisions(SOCIETY_ID);
    expect(r.success).toBe(false);
    expect(prismaMock.rentRevision.findMany).not.toHaveBeenCalled();
  });

  it("filtre invalide → erreur Zod", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await getSocietyRevisions(SOCIETY_ID, { statuses: ["INCONNU" as never] });
    expect(r.success).toBe(false);
    expect(prismaMock.rentRevision.findMany).not.toHaveBeenCalled();
  });

  it("requête scopée par société, filtres statut / bail / ids, plafond", async () => {
    mockAuthSession(UserRole.LECTURE);
    prismaMock.rentRevision.findMany.mockResolvedValue([] as never);

    await getSocietyRevisions(SOCIETY_ID, { statuses: ["REJETEE", "RENONCEE"], leaseId: LEASE_ID, ids: [REV_ID], limit: 20 });
    expect(prismaMock.rentRevision.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          lease: { societyId: SOCIETY_ID, deletedAt: null, id: LEASE_ID },
          status: { in: ["REJETEE", "RENONCEE"] },
          id: { in: [REV_ID] },
        },
        take: 20,
      }),
    );

    await getSocietyRevisions(SOCIETY_ID);
    expect(prismaMock.rentRevision.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { lease: { societyId: SOCIETY_ID, deletedAt: null } }, take: 200 }),
    );
  });

  it("liste d'ids vide : aucune requête", async () => {
    mockAuthSession(UserRole.LECTURE);
    expect(await getSocietyRevisions(SOCIETY_ID, { ids: [] })).toEqual({ success: true, data: [] });
    expect(prismaMock.rentRevision.findMany).not.toHaveBeenCalled();
  });

  it("met en forme : locataire, lot, régime effectif, proposition obsolète, auteurs", async () => {
    mockAuthSession(UserRole.LECTURE);
    prismaMock.rentRevision.findMany.mockResolvedValue([
      // Loyer du bail modifié depuis la proposition → obsolète
      revisionRow({ lease: { ...revisionRow().lease, currentRentHT: 1010 } }),
      revisionRow({
        id: "rev-2",
        status: "REJETEE",
        rejectedAt: d(2026, 10, 5),
        rejectedById: "user-2",
        rejectionReason: "Indice erroné",
        lease: {
          ...revisionRow().lease,
          leaseType: "HABITATION",
          tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: "Marie", lastName: "Curie" },
        },
      }),
      revisionRow({ id: "rev-3", status: "VALIDEE", validatedAt: d(2026, 10, 3), validatedBy: "user-3" }),
    ] as never);
    prismaMock.user.findMany.mockResolvedValue([
      { id: "user-2", name: null, firstName: "Paul", lastName: "Martin", email: "paul@example.com" },
      { id: "user-3", name: null, firstName: null, lastName: null, email: "gestion@example.com" },
    ] as never);

    const r = await getSocietyRevisions(SOCIETY_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ["user-2", "user-3"] } } }),
    );
    const [stale, rejected, validated] = r.data ?? [];
    expect(stale).toMatchObject({
      id: "rev-1",
      isStale: true,
      regime: "ECHELLE_MOBILE",
      lease: { tenantName: "Durand SAS", lotNumber: "A1", buildingName: "Les Pins", buildingCity: "Lyon", currentRentHT: 1010 },
    });
    expect(rejected).toMatchObject({
      status: "REJETEE",
      isStale: false,
      regime: "LOI_1989",
      rejectedByName: "Paul Martin",
      rejectionReason: "Indice erroné",
      lease: { tenantName: "Marie Curie" },
    });
    expect(validated).toMatchObject({ isStale: false, validatedByName: "gestion@example.com", rejectedByName: null });
  });

  it("sans auteur à résoudre : pas de lecture des utilisateurs", async () => {
    mockAuthSession(UserRole.LECTURE);
    prismaMock.rentRevision.findMany.mockResolvedValue([revisionRow()] as never);
    const r = await getSocietyRevisions(SOCIETY_ID);
    expect(r.data?.[0]).toMatchObject({ isStale: false, validatedByName: null });
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
  });

  it("erreur base → message générique", async () => {
    mockAuthSession(UserRole.LECTURE);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    prismaMock.rentRevision.findMany.mockRejectedValue(new Error("DB"));
    expect((await getSocietyRevisions(SOCIETY_ID)).error).toBe("Erreur lors de la récupération des révisions");
  });
});
