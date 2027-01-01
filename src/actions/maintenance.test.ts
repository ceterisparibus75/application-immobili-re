import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";
import { createAuditLog } from "@/lib/audit";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import {
  createMaintenance,
  maintenanceProviders,
  deleteMaintenance,
  updateMaintenance,
} from "./maintenance";

const SOCIETY_ID = "society-1";
const BUILDING_ID = "cm8m6m6m6000008l2a1bcdefg";
const MAINTENANCE_ID = "cm8m6m6m6000008l2a1bcdefh";
const LOT_ID = "cm8m6m6m6000008l2a1bcdefj";

describe("maintenance actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();

    const result = await createMaintenance(SOCIETY_ID, {
      buildingId: BUILDING_ID,
      title: "Réparation chaudière",
      isPaid: false,
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("authentifié");
  });

  it("retourne une erreur si l'immeuble n'existe pas", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.building.findFirst.mockResolvedValue(null);

    const result = await createMaintenance(SOCIETY_ID, {
      buildingId: BUILDING_ID,
      title: "Réparation chaudière",
      isPaid: false,
    });

    expect(result).toEqual({ success: false, error: "Immeuble introuvable" });
  });

  it("crée une intervention avec conversion des dates et audit", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    prismaMock.maintenance.create.mockResolvedValue({
      id: MAINTENANCE_ID,
      title: "Réparation chaudière",
      buildingId: BUILDING_ID,
    } as never);

    const result = await createMaintenance(SOCIETY_ID, {
      buildingId: BUILDING_ID,
      title: "Réparation chaudière",
      scheduledAt: "2026-05-01",
      completedAt: "2026-05-03",
      cost: 320,
      isPaid: "on",
      notes: "Urgent",
    } as never);

    expect(result).toEqual({ success: true, data: { id: MAINTENANCE_ID } });
    expect(prismaMock.maintenance.create).toHaveBeenCalledWith({
      data: {
        buildingId: BUILDING_ID,
        lotId: null,
        title: "Réparation chaudière",
        description: null,
        scheduledAt: new Date("2026-05-01"),
        completedAt: new Date("2026-05-03"),
        cost: 320,
        isPaid: true,
        notes: "Urgent",
        nature: "ENTRETIEN_COURANT",
      },
    });
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "CREATE",
        entity: "Maintenance",
        entityId: MAINTENANCE_ID,
      })
    );
  });

  it("met à jour puis supprime une intervention existante", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { patrimoine: ["delete"] });
    prismaMock.maintenance.findFirst
      .mockResolvedValueOnce({ id: MAINTENANCE_ID, buildingId: BUILDING_ID } as never)
      .mockResolvedValueOnce({ id: MAINTENANCE_ID, buildingId: BUILDING_ID } as never);

    const updateResult = await updateMaintenance(SOCIETY_ID, {
      id: MAINTENANCE_ID,
      title: "Réparation finalisée",
      completedAt: "2026-05-04",
    });
    const deleteResult = await deleteMaintenance(SOCIETY_ID, MAINTENANCE_ID);

    expect(updateResult).toEqual({ success: true });
    expect(prismaMock.maintenance.update).toHaveBeenCalledWith({
      where: { id: MAINTENANCE_ID },
      data: {
        title: "Réparation finalisée",
        completedAt: new Date("2026-05-04"),
      },
    });
    expect(deleteResult).toEqual({ success: true });
    expect(prismaMock.maintenance.delete).toHaveBeenCalledWith({
      where: { id: MAINTENANCE_ID },
    });
  });

  it("A59 / A153 — une modification des seules notes garde les dates prévue et de réalisation", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.maintenance.findFirst.mockResolvedValue({
      id: MAINTENANCE_ID,
      buildingId: BUILDING_ID,
      scheduledAt: new Date("2026-03-05"),
      completedAt: new Date("2026-03-06"),
    } as never);

    const result = await updateMaintenance(SOCIETY_ID, {
      id: MAINTENANCE_ID,
      notes: "Devis n° 42 reçu",
    });

    expect(result).toEqual({ success: true });
    const data = prismaMock.maintenance.update.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.notes).toBe("Devis n° 42 reçu");
    // Absent = inchangé : Prisma ignore les clés undefined.
    expect(data.scheduledAt).toBeUndefined();
    expect(data.completedAt).toBeUndefined();
  });

  it("A59 — un null explicite vide la date", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.maintenance.findFirst.mockResolvedValue({ id: MAINTENANCE_ID, buildingId: BUILDING_ID } as never);

    await updateMaintenance(SOCIETY_ID, { id: MAINTENANCE_ID, completedAt: null });

    const data = prismaMock.maintenance.update.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.completedAt).toBeNull();
    expect(data.scheduledAt).toBeUndefined();
  });

  it("A60 — enregistre le lot choisi de l'immeuble", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    prismaMock.lot.count.mockResolvedValue(1 as never);
    prismaMock.lot.findFirst.mockResolvedValue({ id: LOT_ID } as never);
    prismaMock.maintenance.create.mockResolvedValue({ id: MAINTENANCE_ID, title: "Peinture", buildingId: BUILDING_ID } as never);

    const result = await createMaintenance(SOCIETY_ID, {
      buildingId: BUILDING_ID,
      lotId: LOT_ID,
      title: "Peinture",
      isPaid: false,
    });

    expect(result.success).toBe(true);
    expect(prismaMock.lot.findFirst).toHaveBeenCalledWith({
      where: { id: LOT_ID, buildingId: BUILDING_ID },
      select: { id: true },
    });
    expect(prismaMock.maintenance.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ lotId: LOT_ID }),
    });
  });

  it("A60 — refuse un lot d'un autre immeuble", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    prismaMock.lot.count.mockResolvedValue(1 as never);
    prismaMock.lot.findFirst.mockResolvedValue(null);

    const result = await createMaintenance(SOCIETY_ID, {
      buildingId: BUILDING_ID,
      lotId: LOT_ID,
      title: "Peinture",
      isPaid: false,
    });

    expect(result).toEqual({ success: false, error: "Lot introuvable dans cet immeuble" });
    expect(prismaMock.maintenance.create).not.toHaveBeenCalled();
  });

  it("A60 — le formulaire de création propose le lot (« Tout l'immeuble » par défaut)", () => {
    const page = readFileSync(
      join(process.cwd(), "src/app/(app)/patrimoine/immeubles/[id]/maintenances/nouveau/page.tsx"),
      "utf8"
    );
    expect(page).toContain('name="lotId"');
    expect(page).toContain("Tout l'immeuble");
    expect(page).toContain("lotId: data.lotId || null");
  });

  it("retourne une erreur si updateMaintenance ne trouve pas l'intervention", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.maintenance.findFirst.mockResolvedValue(null);

    const result = await updateMaintenance(SOCIETY_ID, {
      id: MAINTENANCE_ID,
      title: "Titre quelconque",
    });

    expect(result).toEqual({ success: false, error: "Intervention introuvable" });
  });

  it("retourne une erreur si deleteMaintenance ne trouve pas l'intervention", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { patrimoine: ["delete"] });
    prismaMock.maintenance.findFirst.mockResolvedValue(null);

    const result = await deleteMaintenance(SOCIETY_ID, MAINTENANCE_ID);

    expect(result).toEqual({ success: false, error: "Intervention introuvable" });
  });

  it("retourne non authentifié pour updateMaintenance", async () => {
    mockUnauthenticated();
    const result = await updateMaintenance(SOCIETY_ID, { id: MAINTENANCE_ID });
    expect(result.success).toBe(false);
    expect(result.error).toContain("authentifié");
  });

  it("retourne non authentifié pour deleteMaintenance", async () => {
    mockUnauthenticated();
    const result = await deleteMaintenance(SOCIETY_ID, MAINTENANCE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toContain("authentifié");
  });

  it("retourne une erreur si rôle insuffisant pour updateMaintenance", async () => {
    mockAuthSession(UserRole.LECTURE);
    const result = await updateMaintenance(SOCIETY_ID, { id: MAINTENANCE_ID, title: "Test" });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans updateMaintenance", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.maintenance.findFirst.mockResolvedValue({ id: MAINTENANCE_ID, buildingId: BUILDING_ID } as never);
    prismaMock.maintenance.update.mockRejectedValue(new Error("DB connection lost"));

    const result = await updateMaintenance(SOCIETY_ID, { id: MAINTENANCE_ID, title: "Test" });
    expect(result).toEqual({ success: false, error: "Erreur lors de la mise à jour" });
  });

  it("retourne une erreur si rôle insuffisant pour deleteMaintenance", async () => {
    mockAuthSession(UserRole.LECTURE);
    const result = await deleteMaintenance(SOCIETY_ID, MAINTENANCE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans deleteMaintenance", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { patrimoine: ["delete"] });
    prismaMock.maintenance.findFirst.mockResolvedValue({ id: MAINTENANCE_ID, buildingId: BUILDING_ID } as never);
    prismaMock.maintenance.delete.mockRejectedValue(new Error("DB connection lost"));

    const result = await deleteMaintenance(SOCIETY_ID, MAINTENANCE_ID);
    expect(result).toEqual({ success: false, error: "Erreur lors de la suppression" });
  });

  it("retourne une erreur si rôle insuffisant pour createMaintenance", async () => {
    mockAuthSession(UserRole.LECTURE);
    const result = await createMaintenance(SOCIETY_ID, {
      buildingId: BUILDING_ID,
      title: "Réparation chaudière",
      isPaid: false,
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur Zod si buildingId invalide dans createMaintenance (lignes 28-30)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const result = await createMaintenance(SOCIETY_ID, {
      buildingId: "not-a-cuid",
      title: "Réparation chaudière",
      isPaid: false,
    });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur Zod si id invalide dans updateMaintenance (lignes 91-93)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const result = await updateMaintenance(SOCIETY_ID, { id: "not-a-cuid", title: "Test" });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur générique si la BDD échoue dans createMaintenance", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    prismaMock.maintenance.create.mockRejectedValue(new Error("DB connection lost"));

    const result = await createMaintenance(SOCIETY_ID, {
      buildingId: BUILDING_ID,
      title: "Réparation chaudière",
      isPaid: false,
    });
    expect(result).toEqual({ success: false, error: "Erreur lors de la création de l'intervention" });
  });

  it("updateMaintenance avec scheduledAt mais sans completedAt (ligne 110 true / ligne 111 false)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.maintenance.findFirst.mockResolvedValue({ id: MAINTENANCE_ID, buildingId: BUILDING_ID } as never);

    const result = await updateMaintenance(SOCIETY_ID, {
      id: MAINTENANCE_ID,
      scheduledAt: "2026-06-01",
      // completedAt absent → inchangé (A59)
    });

    expect(result).toEqual({ success: true });
    const data = prismaMock.maintenance.update.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.scheduledAt).toEqual(new Date("2026-06-01"));
    expect(data.completedAt).toBeUndefined();
  });
});

describe("maintenance — cloisonnement immeuble / lot (anti-IDOR)", () => {
  const FOREIGN_LOT = "cm8m6m6m6000008l2a1bcdefx";
  const FOREIGN_BUILDING = "cm8m6m6m6000008l2a1bcdefy";

  it("createMaintenance refuse un lot d'une autre société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    prismaMock.lot.count.mockResolvedValue(0 as never);

    const result = await createMaintenance(SOCIETY_ID, {
      buildingId: BUILDING_ID,
      lotId: FOREIGN_LOT,
      title: "Fuite",
      isPaid: false,
    });

    expect(result).toEqual({ success: false, error: "Lot introuvable dans cette société" });
    expect(prismaMock.maintenance.create).not.toHaveBeenCalled();
  });

  it("createMaintenance accepte un lot de la société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    prismaMock.lot.count.mockResolvedValue(1 as never);
    prismaMock.lot.findFirst.mockResolvedValue({ id: FOREIGN_LOT } as never);
    prismaMock.maintenance.create.mockResolvedValue({ id: MAINTENANCE_ID, title: "Fuite", buildingId: BUILDING_ID } as never);

    const result = await createMaintenance(SOCIETY_ID, {
      buildingId: BUILDING_ID,
      lotId: FOREIGN_LOT,
      title: "Fuite",
      isPaid: false,
    });

    expect(result.success).toBe(true);
  });

  it("updateMaintenance refuse un immeuble d'une autre société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.maintenance.findFirst.mockResolvedValue({ id: MAINTENANCE_ID, buildingId: BUILDING_ID } as never);
    prismaMock.building.count.mockResolvedValue(0 as never);

    const result = await updateMaintenance(SOCIETY_ID, {
      id: MAINTENANCE_ID,
      buildingId: FOREIGN_BUILDING,
    } as never);

    expect(result).toEqual({ success: false, error: "Immeuble introuvable dans cette société" });
    expect(prismaMock.maintenance.update).not.toHaveBeenCalled();
  });

  it("updateMaintenance refuse un lot d'une autre société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.maintenance.findFirst.mockResolvedValue({ id: MAINTENANCE_ID, buildingId: BUILDING_ID } as never);
    prismaMock.lot.count.mockResolvedValue(0 as never);

    const result = await updateMaintenance(SOCIETY_ID, {
      id: MAINTENANCE_ID,
      lotId: FOREIGN_LOT,
    } as never);

    expect(result).toEqual({ success: false, error: "Lot introuvable dans cette société" });
    expect(prismaMock.maintenance.update).not.toHaveBeenCalled();
  });
});

describe("prestataire à la création", () => {
  const input = { buildingId: BUILDING_ID, contactId: LOT_ID, title: "Façade", isPaid: false };
  it("refuse un contact absent du périmètre", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    prismaMock.contact.findFirst.mockResolvedValue(null);
    expect((await createMaintenance(SOCIETY_ID, input)).success).toBe(false);
    expect(prismaMock.maintenance.create).not.toHaveBeenCalled();
  });
  it("conserve le filtre société et prestataire actif au rattachement", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    prismaMock.contact.findFirst.mockResolvedValue({ id: LOT_ID } as never);
    prismaMock.maintenance.create.mockResolvedValue({ id: MAINTENANCE_ID } as never);
    expect((await createMaintenance(SOCIETY_ID, input)).success).toBe(true);
    expect(prismaMock.maintenance.create.mock.calls[0][0].data.contact).toEqual({
      connect: { id: LOT_ID, societyId: SOCIETY_ID, isActive: true, contactType: "PRESTATAIRE" },
    });
  });
});

it("ne propose aucun prestataire sans session", async () => {
  mockUnauthenticated();
  expect(await maintenanceProviders(SOCIETY_ID)).toEqual([]);
  expect(prismaMock.contact.findMany).not.toHaveBeenCalled();
});

it("propose uniquement les prestataires actifs de la société", async () => {
  mockAuthSession(UserRole.GESTIONNAIRE);
  prismaMock.contact.findMany.mockResolvedValue([]);
  await maintenanceProviders(SOCIETY_ID);
  expect(prismaMock.contact.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { societyId: SOCIETY_ID, isActive: true, contactType: "PRESTATAIRE" },
    select: { id: true, name: true, company: true },
  }));
});
