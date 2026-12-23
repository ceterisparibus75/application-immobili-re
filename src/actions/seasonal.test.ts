import { describe, it, expect, vi, beforeEach } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import {
  createSeasonalProperty,
  updateSeasonalProperty,
  deleteSeasonalProperty,
  createBooking,
  cancelBooking,
  createPricing,
  deletePricing,
  createBlockedDate,
} from "./seasonal";
import { createAuditLog } from "@/lib/audit";

const SOCIETY_ID = "society-1";
const PROP_ID = "cproperty01";
const BOOKING_ID = "cbooking012";
const PRICING_ID = "cpricing012";

const buildValidProperty = () => ({
  name: "Appartement Côte d'Azur",
  address: "5 avenue de la Mer",
  city: "Nice",
  postalCode: "06000",
  country: "France",
  propertyType: "APARTMENT" as const,
  capacity: 4,
  bedrooms: 2,
  bathrooms: 1,
  checkInTime: "15:00",
  checkOutTime: "11:00",
  minStay: 1,
});

// ─── createSeasonalProperty ───────────────────────────────────────────────────

describe("createSeasonalProperty", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await createSeasonalProperty(SOCIETY_ID, buildValidProperty());
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("erreur si role insuffisant (min GESTIONNAIRE requis)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await createSeasonalProperty(SOCIETY_ID, buildValidProperty());
    expect(r.success).toBe(false);
  });

  it("crée la propriété et l'audit log", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.seasonalProperty.create.mockResolvedValue({ id: PROP_ID } as never);

    const r = await createSeasonalProperty(SOCIETY_ID, buildValidProperty());
    expect(r.success).toBe(true);
    expect(r.data?.id).toBe(PROP_ID);
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "CREATE", entity: "SeasonalProperty" })
    );
  });
});

// ─── updateSeasonalProperty ───────────────────────────────────────────────────

describe("updateSeasonalProperty", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await updateSeasonalProperty(SOCIETY_ID, { id: PROP_ID, name: "Nouveau nom" });
    expect(r.success).toBe(false);
  });

  it("met à jour la propriété", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.seasonalProperty.update.mockResolvedValue({ id: PROP_ID } as never);

    const r = await updateSeasonalProperty(SOCIETY_ID, { id: PROP_ID, name: "Nouveau nom" });
    expect(r.success).toBe(true);
    expect(r.data?.id).toBe(PROP_ID);
  });
});

// ─── deleteSeasonalProperty ───────────────────────────────────────────────────

describe("deleteSeasonalProperty", () => {
  it("erreur si role GESTIONNAIRE (min ADMIN_SOCIETE requis)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await deleteSeasonalProperty(SOCIETY_ID, PROP_ID);
    expect(r.success).toBe(false);
  });

  it("supprime avec succès en tant qu'ADMIN_SOCIETE", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.seasonalProperty.delete.mockResolvedValue({ id: PROP_ID } as never);

    const r = await deleteSeasonalProperty(SOCIETY_ID, PROP_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.seasonalProperty.delete).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: PROP_ID, societyId: SOCIETY_ID } })
    );
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "DELETE", entity: "SeasonalProperty" })
    );
  });
});

// ─── createBooking ────────────────────────────────────────────────────────────

describe("createBooking", () => {
  const validInput = {
    propertyId: PROP_ID,
    guestName: "Jean Dupont",
    checkIn: "2026-07-01",
    checkOut: "2026-07-08",
    totalPrice: 700,
    cleaningFee: 50,
    platformFee: 70,
    guestCount: 2,
  };

  beforeEach(() => {
    prismaMock.seasonalProperty.findUnique.mockResolvedValue({ id: PROP_ID, capacity: 4, minStay: 1 } as never);
    prismaMock.seasonalBooking.findFirst.mockResolvedValue(null); // pas de chevauchement
    prismaMock.seasonalBlockedDate.findFirst.mockResolvedValue(null);
    prismaMock.seasonalBooking.create.mockResolvedValue({ id: BOOKING_ID } as never);
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await createBooking(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("erreur si role insuffisant (min GESTIONNAIRE requis)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await createBooking(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
  });

  it("erreur si chevauchement de réservation", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.seasonalBooking.findFirst.mockResolvedValue({ id: "cother012345" } as never);

    const r = await createBooking(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Ce créneau est déjà réservé");
  });

  it("calcule correctement le nombre de nuits (checkIn 1er, checkOut 8 = 7 nuits)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await createBooking(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    expect(prismaMock.seasonalBooking.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ nights: 7 }),
      })
    );
  });

  it("calcule le revenu net = totalPrice − platformFee", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    await createBooking(SOCIETY_ID, validInput);
    // netRevenue = 700 - 70 = 630
    expect(prismaMock.seasonalBooking.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ netRevenue: 630 }),
      })
    );
  });

  it("crée la réservation et son audit log", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await createBooking(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    expect(r.data?.id).toBe(BOOKING_ID);
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "CREATE", entity: "SeasonalBooking" })
    );
  });
});

// ─── cancelBooking ────────────────────────────────────────────────────────────

describe("cancelBooking", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await cancelBooking(SOCIETY_ID, BOOKING_ID);
    expect(r.success).toBe(false);
  });

  it("passe le statut à CANCELLED", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.seasonalBooking.findFirst.mockResolvedValue({ id: BOOKING_ID } as never);
    prismaMock.seasonalBooking.update.mockResolvedValue({} as never);

    const r = await cancelBooking(SOCIETY_ID, BOOKING_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.seasonalBooking.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: BOOKING_ID },
        data: { status: "CANCELLED" },
      })
    );
  });
});

// ─── createPricing / deletePricing ───────────────────────────────────────────

describe("createPricing", () => {
  const validInput = {
    propertyId: PROP_ID,
    name: "Haute saison été",
    startDate: "2026-07-01",
    endDate: "2026-08-31",
    pricePerNight: 120,
  };

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await createPricing(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
  });

  it("crée le tarif avec conversion des dates", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.seasonalProperty.findUnique.mockResolvedValue({ id: PROP_ID, capacity: 4, minStay: 1 } as never);
    prismaMock.seasonalPricing.create.mockResolvedValue({ id: PRICING_ID } as never);

    const r = await createPricing(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    // Les dates doivent être converties en objets Date
    expect(prismaMock.seasonalPricing.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          startDate: expect.any(Date),
          endDate: expect.any(Date),
        }),
      })
    );
  });
});

describe("deletePricing", () => {
  it("supprime le tarif", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { baux: ["delete"] });
    prismaMock.seasonalPricing.findFirst.mockResolvedValue({ id: PRICING_ID } as never);
    prismaMock.seasonalPricing.delete.mockResolvedValue({} as never);

    const r = await deletePricing(SOCIETY_ID, PRICING_ID);
    expect(r.success).toBe(true);
  });

  it("retourne une erreur si rôle insuffisant", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await deletePricing(SOCIETY_ID, PRICING_ID);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { baux: ["delete"] });
    prismaMock.seasonalPricing.findFirst.mockResolvedValue({ id: PRICING_ID } as never);
    prismaMock.seasonalPricing.delete.mockRejectedValue(new Error("DB error"));
    const r = await deletePricing(SOCIETY_ID, PRICING_ID);
    expect(r).toEqual({ success: false, error: "Erreur lors de la suppression" });
  });
});

describe("cancelBooking — erreurs", () => {
  it("retourne une erreur si rôle insuffisant", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await cancelBooking(SOCIETY_ID, BOOKING_ID);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.seasonalBooking.findFirst.mockResolvedValue({ id: BOOKING_ID } as never);
    prismaMock.seasonalBooking.update.mockRejectedValue(new Error("DB error"));
    const r = await cancelBooking(SOCIETY_ID, BOOKING_ID);
    expect(r).toEqual({ success: false, error: "Erreur lors de l'annulation" });
  });
});

// ─── createBlockedDate ────────────────────────────────────────────────────────

describe("createBlockedDate", () => {
  const validInput = {
    propertyId: PROP_ID,
    startDate: "2026-12-24",
    endDate: "2026-12-26",
    reason: "Usage personnel Noël",
  };

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await createBlockedDate(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
  });

  it("bloque les dates avec conversion en objets Date", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.seasonalProperty.findUnique.mockResolvedValue({ id: PROP_ID, capacity: 4, minStay: 1 } as never);
    prismaMock.seasonalBooking.findFirst.mockResolvedValue(null);
    prismaMock.seasonalBlockedDate.findFirst.mockResolvedValue(null);
    prismaMock.seasonalBlockedDate.create.mockResolvedValue({ id: "cblocked0123" } as never);

    const r = await createBlockedDate(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    expect(prismaMock.seasonalBlockedDate.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          startDate: expect.any(Date),
          endDate: expect.any(Date),
          reason: "Usage personnel Noël",
        }),
      })
    );
  });

  it("retourne une erreur si rôle insuffisant", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await createBlockedDate(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.seasonalProperty.findUnique.mockResolvedValue({ id: PROP_ID, capacity: 4, minStay: 1 } as never);
    prismaMock.seasonalBooking.findFirst.mockResolvedValue(null);
    prismaMock.seasonalBlockedDate.findFirst.mockResolvedValue(null);
    prismaMock.seasonalBlockedDate.create.mockRejectedValue(new Error("DB error"));
    const r = await createBlockedDate(SOCIETY_ID, validInput);
    expect(r).toEqual({ success: false, error: "Erreur lors du blocage des dates" });
  });
});

// ─── Zod validation errors ────────────────────────────────────────────────────

describe("createSeasonalProperty — erreurs Zod et DB (lignes 35, 54-55)", () => {
  it("retourne une erreur Zod si le nom est vide (ligne 35)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await createSeasonalProperty(SOCIETY_ID, { ...buildValidProperty(), name: "" });
    expect(r.success).toBe(false);
    expect(r.error).toBeTruthy();
  });

  it("retourne une erreur générique si la BDD échoue (lignes 54-55)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.seasonalProperty.create.mockRejectedValue(new Error("DB error"));
    const r = await createSeasonalProperty(SOCIETY_ID, buildValidProperty());
    expect(r).toEqual({ success: false, error: "Erreur lors de la création" });
  });
});

describe("updateSeasonalProperty — erreurs Zod, ForbiddenError et DB (lignes 67, 84-86)", () => {
  it("retourne une erreur Zod si l'id est manquant (ligne 67)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await updateSeasonalProperty(SOCIETY_ID, {} as any);
    expect(r.success).toBe(false);
    expect(r.error).toBeTruthy();
  });

  it("retourne une erreur si rôle insuffisant (ligne 84)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await updateSeasonalProperty(SOCIETY_ID, { id: PROP_ID, name: "Nouveau" });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue (lignes 85-86)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.seasonalProperty.update.mockRejectedValue(new Error("DB error"));
    const r = await updateSeasonalProperty(SOCIETY_ID, { id: PROP_ID, name: "Nouveau" });
    expect(r).toEqual({ success: false, error: "Erreur lors de la mise à jour" });
  });
});

describe("deleteSeasonalProperty — UnauthenticatedActionError et DB (lignes 110, 112-113)", () => {
  it("retourne une erreur si non authentifié (ligne 110)", async () => {
    mockUnauthenticated();
    const r = await deleteSeasonalProperty(SOCIETY_ID, PROP_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("retourne une erreur générique si la BDD échoue (lignes 112-113)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.seasonalProperty.delete.mockRejectedValue(new Error("DB error"));
    const r = await deleteSeasonalProperty(SOCIETY_ID, PROP_ID);
    expect(r).toEqual({ success: false, error: "Erreur lors de la suppression" });
  });
});

describe("createBooking — erreur Zod et DB (lignes 127, 172-173)", () => {
  it("retourne une erreur Zod si guestName est vide (ligne 127)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await createBooking(SOCIETY_ID, {
      propertyId: PROP_ID, guestName: "", checkIn: "2026-07-01", checkOut: "2026-07-08",
      totalPrice: 700, cleaningFee: 50, platformFee: 70, guestCount: 2,
    });
    expect(r.success).toBe(false);
    expect(r.error).toBeTruthy();
  });

  it("retourne une erreur générique si la BDD échoue (lignes 172-173)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.seasonalProperty.findUnique.mockResolvedValue({ id: PROP_ID, capacity: 4, minStay: 1 } as never);
    prismaMock.seasonalBooking.findFirst.mockResolvedValue(null);
    prismaMock.seasonalBlockedDate.findFirst.mockResolvedValue(null);
    prismaMock.seasonalBooking.create.mockRejectedValue(new Error("DB error"));
    const r = await createBooking(SOCIETY_ID, {
      propertyId: PROP_ID, guestName: "Jean", checkIn: "2026-07-01", checkOut: "2026-07-08",
      totalPrice: 700, cleaningFee: 50, platformFee: 70, guestCount: 2,
    });
    expect(r).toEqual({ success: false, error: "Erreur lors de la création de la réservation" });
  });
});

describe("createPricing — erreur Zod, ForbiddenError et DB (lignes 217, 231-233)", () => {
  it("retourne une erreur Zod si le nom est vide (ligne 217)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await createPricing(SOCIETY_ID, {
      propertyId: PROP_ID, name: "", startDate: "2026-07-01", endDate: "2026-08-31", pricePerNight: 100,
    });
    expect(r.success).toBe(false);
    expect(r.error).toBeTruthy();
  });

  it("retourne une erreur si rôle insuffisant (ligne 231)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await createPricing(SOCIETY_ID, {
      propertyId: PROP_ID, name: "Été", startDate: "2026-07-01", endDate: "2026-08-31", pricePerNight: 100,
    });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue (lignes 232-233)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.seasonalProperty.findUnique.mockResolvedValue({ id: PROP_ID, capacity: 4, minStay: 1 } as never);
    prismaMock.seasonalPricing.create.mockRejectedValue(new Error("DB error"));
    const r = await createPricing(SOCIETY_ID, {
      propertyId: PROP_ID, name: "Été", startDate: "2026-07-01", endDate: "2026-08-31", pricePerNight: 100,
    });
    expect(r).toEqual({ success: false, error: "Erreur lors de la création" });
  });
});

describe("deletePricing — UnauthenticatedActionError (ligne 249)", () => {
  it("retourne une erreur si non authentifié (ligne 249)", async () => {
    mockUnauthenticated();
    const r = await deletePricing(SOCIETY_ID, PRICING_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });
});

describe("createBlockedDate — erreur Zod (ligne 266)", () => {
  it("retourne une erreur Zod si propertyId est manquant (ligne 266)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await createBlockedDate(SOCIETY_ID, { startDate: "2026-12-24", endDate: "2026-12-26" } as any);
    expect(r.success).toBe(false);
    expect(r.error).toBeTruthy();
  });
});

describe("biens saisonniers — cloisonnement du lot (anti-IDOR)", () => {
  const FOREIGN_LOT = "clh3x2z4k0009qh8g7z1y2v9z";

  it("createSeasonalProperty refuse un lot d'une autre société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.lot.count.mockResolvedValue(0 as never);
    const r = await createSeasonalProperty(SOCIETY_ID, { ...buildValidProperty(), lotId: FOREIGN_LOT });
    expect(r).toEqual({ success: false, error: "Lot introuvable dans cette société" });
    expect(prismaMock.lot.count).toHaveBeenCalledWith({
      where: { id: { in: [FOREIGN_LOT] }, building: { societyId: SOCIETY_ID } },
    });
    expect(prismaMock.seasonalProperty.create).not.toHaveBeenCalled();
  });

  it("createSeasonalProperty accepte un lot de la société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.lot.count.mockResolvedValue(1 as never);
    prismaMock.seasonalProperty.create.mockResolvedValue({ id: PROP_ID } as never);
    const r = await createSeasonalProperty(SOCIETY_ID, { ...buildValidProperty(), lotId: FOREIGN_LOT });
    expect(r.success).toBe(true);
  });

  it("updateSeasonalProperty refuse un lot d'une autre société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.lot.count.mockResolvedValue(0 as never);
    const r = await updateSeasonalProperty(SOCIETY_ID, { id: PROP_ID, lotId: FOREIGN_LOT } as never);
    expect(r).toEqual({ success: false, error: "Lot introuvable dans cette société" });
    expect(prismaMock.seasonalProperty.update).not.toHaveBeenCalled();
  });
});

// ─── A113 : réservations simultanées et indisponibilités (audit Codex) ───────

describe("createBooking — verrou du logement et chevauchements (A113)", () => {
  type StoredBooking = { id: string; checkIn: Date; checkOut: Date; status: string };
  type RangeWhere = { checkIn: { lt: Date }; checkOut: { gt: Date }; status?: { notIn: string[] } };

  const input = (checkIn: string, checkOut: string, guestName = "Voyageur") => ({
    propertyId: PROP_ID,
    guestName,
    checkIn,
    checkOut,
    totalPrice: 700,
    cleaningFee: 0,
    platformFee: 0,
    guestCount: 2,
  });

  /**
   * Base simulée : la transaction est exclusive (comme le verrou FOR UPDATE
   * pris sur le logement) et les lectures « voient » les réservations déjà
   * créées. Les lectures rendent la main (setTimeout) pour laisser deux
   * actions lancées en même temps s'entrelacer.
   */
  function simulateDatabase(blocked: { startDate: Date; endDate: Date }[] = []) {
    const stored: StoredBooking[] = [];
    let queue: Promise<unknown> = Promise.resolve();
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

    prismaMock.seasonalProperty.findUnique.mockResolvedValue({ id: PROP_ID, capacity: 4, minStay: 1 } as never);
    prismaMock.$transaction.mockImplementation(((fn: (tx: typeof prismaMock) => Promise<unknown>) => {
      const run = queue.then(() => fn(prismaMock));
      queue = run.catch(() => undefined);
      return run;
    }) as never);
    prismaMock.$queryRaw.mockResolvedValue([] as never);
    prismaMock.seasonalBooking.findFirst.mockImplementation((async (args: { where: RangeWhere }) => {
      await tick();
      const { checkIn, checkOut, status } = args.where;
      const hit = stored.find(
        (b) => !(status?.notIn ?? []).includes(b.status) && b.checkIn < checkIn.lt && b.checkOut > checkOut.gt
      );
      return hit ? { id: hit.id } : null;
    }) as never);
    prismaMock.seasonalBlockedDate.findFirst.mockImplementation((async (args: {
      where: { startDate: { lt: Date }; endDate: { gt: Date } };
    }) => {
      await tick();
      const hit = blocked.find((b) => b.startDate < args.where.startDate.lt && b.endDate > args.where.endDate.gt);
      return hit ? { id: "cblocked0123" } : null;
    }) as never);
    prismaMock.seasonalBooking.create.mockImplementation((async (args: {
      data: { checkIn: Date; checkOut: Date };
    }) => {
      await tick();
      const booking = { id: `cbooking${stored.length}`, checkIn: args.data.checkIn, checkOut: args.data.checkOut, status: "CONFIRMED" };
      stored.push(booking);
      return { id: booking.id };
    }) as never);
    return stored;
  }

  it("deux réservations simultanées du même logement aux mêmes dates : une seule est acceptée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const stored = simulateDatabase();

    const [first, second] = await Promise.all([
      createBooking(SOCIETY_ID, input("2026-07-01", "2026-07-08", "Alice")),
      createBooking(SOCIETY_ID, input("2026-07-01", "2026-07-08", "Bruno")),
    ]);

    expect([first.success, second.success].sort()).toEqual([false, true]);
    expect([first, second].find((r) => !r.success)?.error).toBe("Ce créneau est déjà réservé");
    expect(stored).toHaveLength(1);
    // Le verrou de ligne est pris sur le logement avant le contrôle.
    const lockSql = (prismaMock.$queryRaw.mock.calls[0][0] as unknown as string[]).join("?");
    expect(lockSql).toContain('FROM "SeasonalProperty"');
    expect(lockSql).toContain("FOR UPDATE");
  });

  it("refuse une réservation qui chevauche une indisponibilité", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const stored = simulateDatabase([{ startDate: new Date("2026-07-05"), endDate: new Date("2026-07-10") }]);

    const r = await createBooking(SOCIETY_ID, input("2026-07-01", "2026-07-06"));

    expect(r).toEqual({ success: false, error: "Ce créneau est bloqué dans les indisponibilités" });
    expect(stored).toHaveLength(0);
  });

  it("accepte l'arrivée le jour du départ précédent (départ = arrivée suivante)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const stored = simulateDatabase([{ startDate: new Date("2026-07-15"), endDate: new Date("2026-07-20") }]);

    const first = await createBooking(SOCIETY_ID, input("2026-07-01", "2026-07-08"));
    const second = await createBooking(SOCIETY_ID, input("2026-07-08", "2026-07-15"));

    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect(stored).toHaveLength(2);
  });

  it("une réservation annulée ne bloque pas le créneau", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const stored = simulateDatabase();
    stored.push({ id: "cancelled01", checkIn: new Date("2026-07-01"), checkOut: new Date("2026-07-08"), status: "CANCELLED" });

    const r = await createBooking(SOCIETY_ID, input("2026-07-01", "2026-07-08"));
    expect(r.success).toBe(true);
  });

  it("deux indisponibilités simultanées sur la même période : une seule est enregistrée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    simulateDatabase();
    const blocked: { startDate: Date; endDate: Date }[] = [];
    prismaMock.seasonalBlockedDate.findFirst.mockImplementation((async (args: {
      where: { startDate: { lt: Date }; endDate: { gt: Date } };
    }) => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      return blocked.find((b) => b.startDate < args.where.startDate.lt && b.endDate > args.where.endDate.gt)
        ? { id: "cblocked0123" }
        : null;
    }) as never);
    prismaMock.seasonalBlockedDate.create.mockImplementation((async (args: {
      data: { startDate: Date; endDate: Date };
    }) => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      blocked.push({ startDate: args.data.startDate, endDate: args.data.endDate });
      return { id: `cblocked${blocked.length}` };
    }) as never);

    const period = { propertyId: PROP_ID, startDate: "2026-12-24", endDate: "2026-12-26" };
    const results = await Promise.all([createBlockedDate(SOCIETY_ID, period), createBlockedDate(SOCIETY_ID, period)]);

    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.find((r) => !r.success)?.error).toBe("Cette période est déjà bloquée");
    expect(blocked).toHaveLength(1);
  });

  it("refuse une indisponibilité sur une période réservée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const stored = simulateDatabase();
    stored.push({ id: "cbookingX", checkIn: new Date("2026-12-20"), checkOut: new Date("2026-12-25"), status: "CONFIRMED" });

    const r = await createBlockedDate(SOCIETY_ID, { propertyId: PROP_ID, startDate: "2026-12-24", endDate: "2026-12-26" });
    expect(r).toEqual({ success: false, error: "Impossible de bloquer une période déjà réservée" });
  });
});
