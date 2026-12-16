/**
 * Synchronisation des factures reçues — audit Codex du 17/12/2026
 * (A107 jeton et destinataire, A108 curseur, A109 facture déjà payée,
 * A110 statuts monotones).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { searchFlows, downloadFlowDocument, getPAClient, getSocietyAccessToken } = vi.hoisted(() => {
  const searchFlows = vi.fn();
  const downloadFlowDocument = vi.fn();
  return {
    searchFlows,
    downloadFlowDocument,
    getPAClient: vi.fn(() => ({ searchFlows, downloadFlowDocument })),
    getSocietyAccessToken: vi.fn(),
  };
});

vi.mock("@/lib/pa-client", () => ({ getPAClient }));
vi.mock("@/lib/pa-oauth", () => ({ getSocietyAccessToken }));
vi.mock("@/lib/env", () => ({ env: {} })); // pas de stockage : aucun téléchargement
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/revalidate-analytics", () => ({ revalidateSocietyAnalytics: vi.fn() }));

import type { Flow } from "@/lib/pa-client";
import { SYNC_TIME_BUDGET_MS, syncReceivedInvoicesForSociety } from "./einvoicing-sync";

const SOCIETY_A = "soc-a";
const SIRET_A = "12345678900011";

function flow(overrides: Partial<Flow> = {}): Flow {
  return {
    flowId: "101",
    invoiceNumber: "F-2026-001",
    seller: { siren: "555666777", siret: "55566677700012", name: "Plomberie Martin" },
    buyer: { siren: "123456789", name: "SCI Les Tilleuls", identifiers: [SIRET_A] },
    issueDate: "2026-12-01",
    totalTTC: 1200,
    currency: "EUR",
    status: "RECUE",
    depositedAt: "2026-12-01T08:00:00Z",
    direction: "in",
    ...overrides,
  };
}

const page = (flows: Flow[], nextCursor: string | null, hasMore = false) =>
  ({ flows, excluded: [], total: flows.length, hasMore, nextCursor });

beforeEach(() => {
  vi.clearAllMocks();
  getPAClient.mockReturnValue({ searchFlows, downloadFlowDocument });
  getSocietyAccessToken.mockResolvedValue("jeton-societe-a");
  prismaMock.supplierInvoice.findUnique.mockResolvedValue(null);
  prismaMock.supplierInvoice.create.mockResolvedValue({} as never);
  prismaMock.supplierInvoice.update.mockResolvedValue({} as never);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("A107 — jeton et destinataire propres à chaque société", () => {
  it("interroge la plateforme avec le jeton de la société et son SIRET", async () => {
    searchFlows.mockResolvedValue(page([], null));
    await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);
    expect(getSocietyAccessToken).toHaveBeenCalledWith(SOCIETY_A);
    expect(searchFlows).toHaveBeenCalledWith(
      expect.objectContaining({ siret: SIRET_A, direction: "in" }),
      "jeton-societe-a",
    );
  });

  it("n'enregistre pas une facture adressée à une autre société et le journalise", async () => {
    searchFlows.mockResolvedValue(page([
      flow({ flowId: "201", buyer: { siren: "999888777", name: "SCI Voisine", identifiers: ["99988877700015"] } }),
      flow({ flowId: "202", buyer: { siren: "", name: "Sans identifiant", identifiers: [] } }),
    ], "202"));

    const result = await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);

    expect(result).toEqual({ success: true, data: { created: 0, updated: 0, skipped: 2 } });
    expect(prismaMock.supplierInvoice.create).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("non enregistrée"));
  });

  it("accepte une facture adressée au SIREN de la société", async () => {
    searchFlows.mockResolvedValue(page([flow({ buyer: { siren: "123456789", name: "SCI", identifiers: ["123456789"] } })], "101"));
    const result = await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);
    expect(result.data?.created).toBe(1);
  });

  it("n'attribue pas une facture déjà rattachée à une autre société", async () => {
    searchFlows.mockResolvedValue(page([flow()], "101"));
    prismaMock.supplierInvoice.findUnique.mockResolvedValue({
      id: "si-b", societyId: "soc-b", ppfStatus: "RECUE", status: "PENDING_REVIEW",
    } as never);
    const result = await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);
    expect(result.data).toEqual({ created: 0, updated: 0, skipped: 1 });
    expect(prismaMock.supplierInvoice.update).not.toHaveBeenCalled();
  });
});

describe("A108 — pagination par curseur et relecture idempotente", () => {
  it("passe l'identifiant de la dernière facture lue comme curseur de la page suivante", async () => {
    searchFlows
      .mockResolvedValueOnce(page([flow({ flowId: "101" }), flow({ flowId: "150" })], "150", true))
      .mockResolvedValueOnce(page([flow({ flowId: "151" })], "151", false));

    const result = await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);

    expect(searchFlows).toHaveBeenCalledTimes(2);
    expect(searchFlows.mock.calls[0][0].startingAfterId).toBeUndefined();
    expect(searchFlows.mock.calls[1][0].startingAfterId).toBe("150");
    expect(result.data?.created).toBe(3);
  });

  it("une facture relue n'est ni recréée ni modifiée", async () => {
    searchFlows.mockResolvedValue(page([flow()], "101"));
    prismaMock.supplierInvoice.findUnique.mockResolvedValue({
      id: "si-1", societyId: SOCIETY_A, ppfStatus: "RECUE", status: "PENDING_REVIEW",
    } as never);
    const result = await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);
    expect(result.data).toEqual({ created: 0, updated: 0, skipped: 0 });
    expect(prismaMock.supplierInvoice.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { ppfInvoiceId: "101" } }),
    );
    expect(prismaMock.supplierInvoice.create).not.toHaveBeenCalled();
    expect(prismaMock.supplierInvoice.update).not.toHaveBeenCalled();
  });

  it("une création concurrente (clé unique) est traitée comme une relecture", async () => {
    searchFlows.mockResolvedValue(page([flow()], "101"));
    prismaMock.supplierInvoice.create.mockRejectedValue(Object.assign(new Error("Unique constraint"), { code: "P2002" }));
    const result = await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);
    expect(result).toEqual({ success: true, data: { created: 0, updated: 0, skipped: 0 } });
  });
});

describe("A108 (contre-audit) — plus de 10 000 flux : progression mémorisée par société", () => {
  const TOTAL = 10_001;
  /** Plateforme simulée : flux 1 à 10 001, pages de `limit` après `startingAfterId`. */
  function platform() {
    searchFlows.mockImplementation(async (query: { startingAfterId?: string; limit: number }) => {
      const start = query.startingAfterId ? Number(query.startingAfterId) : 0;
      const ids = Array.from({ length: Math.max(0, Math.min(query.limit, TOTAL - start)) }, (_, i) => start + i + 1);
      const last = ids.at(-1);
      return page(ids.map((id) => flow({ flowId: String(id), invoiceNumber: `F-${id}` })), last ? String(last) : null, (last ?? TOTAL) < TOTAL);
    });
  }
  /** Registre AuditLog simulé : la dernière ligne écrite fait foi. */
  function cursorRegistry() {
    const rows: Array<{ societyId: string; entity: string; entityId: string; details: unknown }> = [];
    prismaMock.auditLog.create.mockImplementation((async (args: { data: (typeof rows)[number] }) => {
      rows.push(args.data);
      return args.data;
    }) as never);
    prismaMock.auditLog.findFirst.mockImplementation((async (args: { where: { societyId: string; entity: string; entityId: string } }) => {
      const match = rows.filter((r) => r.societyId === args.where.societyId && r.entity === args.where.entity && r.entityId === args.where.entityId);
      return match.at(-1) ?? null;
    }) as never);
    return rows;
  }

  it("deux passages de 100 pages traitent les 10 001 flux : le second reprend au 10 001e, le troisième repart du début", async () => {
    platform();
    const rows = cursorRegistry();
    const seen = new Set<string>();
    prismaMock.supplierInvoice.create.mockImplementation((async (args: { data: { ppfInvoiceId: string } }) => {
      seen.add(args.data.ppfInvoiceId);
      return {};
    }) as never);

    const first = await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);
    expect(first.data?.created).toBe(10_000);
    expect(searchFlows).toHaveBeenCalledTimes(100);
    expect(rows.at(-1)).toMatchObject({ entity: "EInvoicingSyncCursor", entityId: SOCIETY_A, details: { cursor: "10000", siret: SIRET_A } });

    searchFlows.mockClear();
    const second = await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);
    expect(searchFlows).toHaveBeenCalledTimes(1);
    expect(searchFlows.mock.calls[0][0].startingAfterId).toBe("10000");
    expect(second.data?.created).toBe(1);
    expect(seen.size).toBe(TOTAL);
    expect(seen.has("10001")).toBe(true);
    // Fin de liste atteinte : curseur effacé.
    expect(rows.at(-1)).toMatchObject({ details: { cursor: null } });

    searchFlows.mockClear();
    await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);
    expect(searchFlows.mock.calls[0][0].startingAfterId).toBeUndefined();
  });

  it("curseur propre à chaque société : celui de A ne s'applique pas à B", async () => {
    platform();
    cursorRegistry();
    await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);
    searchFlows.mockClear();
    await syncReceivedInvoicesForSociety("soc-b", "98765432100019");
    expect(searchFlows.mock.calls[0][0].startingAfterId).toBeUndefined();
  });

  it("SIRET modifié depuis la mémorisation : reprise du début", async () => {
    platform();
    cursorRegistry();
    await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);
    searchFlows.mockClear();
    await syncReceivedInvoicesForSociety(SOCIETY_A, "12345678900029");
    expect(searchFlows.mock.calls[0][0].startingAfterId).toBeUndefined();
  });

  it("revue adverse — exception de la plateforme à la page 61 : la progression des 60 pages est mémorisée, le passage suivant y reprend", async () => {
    platform();
    const rows = cursorRegistry();
    const realSearch = searchFlows.getMockImplementation()!;
    searchFlows.mockImplementation(async (query: { startingAfterId?: string; limit: number }) => {
      if (query.startingAfterId === "6000") throw new Error("SUPER PDP indisponible");
      return realSearch(query);
    });

    await expect(syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A)).rejects.toThrow("SUPER PDP indisponible");
    expect(rows.at(-1)).toMatchObject({ entity: "EInvoicingSyncCursor", details: { cursor: "6000", siret: SIRET_A } });

    platform();
    searchFlows.mockClear();
    await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);
    expect(searchFlows.mock.calls[0][0].startingAfterId).toBe("6000");
  });

  it("revue adverse — exception à l'enregistrement d'une facture (hors doublon) : reprise à la page en échec", async () => {
    platform();
    const rows = cursorRegistry();
    prismaMock.supplierInvoice.create.mockImplementation((async (args: { data: { ppfInvoiceId: string } }) => {
      if (args.data.ppfInvoiceId === "5050") throw new Error("base indisponible");
      return {};
    }) as never);

    await expect(syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A)).rejects.toThrow("base indisponible");
    // Pages 1 à 50 terminées : la 51e (flux 5 001 à 5 100) sera relue.
    expect(rows.at(-1)).toMatchObject({ details: { cursor: "5000" } });
  });

  it("revue adverse — progression mémorisée toutes les 10 pages (arrêt brutal de la fonction sans `finally`)", async () => {
    platform();
    const rows = cursorRegistry();
    await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);
    const cursors = rows.map((row) => (row.details as { cursor: string | null }).cursor);
    expect(cursors.slice(0, 3)).toEqual(["1000", "2000", "3000"]);
    expect(cursors.at(-1)).toBe("10000");
    expect(new Set(cursors).size).toBe(cursors.length); // pas d'écriture en double
  });

  it("revue adverse — délai dépassé : la lecture s'arrête avant l'échéance, curseur mémorisé, reprise au passage suivant", async () => {
    platform();
    const rows = cursorRegistry();
    let clock = 1_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => clock);
    const realSearch = searchFlows.getMockImplementation()!;
    searchFlows.mockImplementation(async (query: { startingAfterId?: string; limit: number }) => {
      clock += 10_000; // 10 s par page
      return realSearch(query);
    });
    try {
      const result = await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A, "system", { deadline: 1_000_000 + 125_000 });
      expect(result.success).toBe(true);
      expect(searchFlows).toHaveBeenCalledTimes(13);
      expect(rows.at(-1)).toMatchObject({ details: { cursor: "1300" } });
    } finally {
      nowSpy.mockRestore();
    }
    platform();
    searchFlows.mockClear();
    await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);
    expect(searchFlows.mock.calls[0][0].startingAfterId).toBe("1300");
  });

  it("revue adverse — sans échéance fournie, le budget de temps par défaut reste sous la durée maximale de la route", () => {
    expect(SYNC_TIME_BUDGET_MS).toBeLessThanOrEqual(240_000);
    expect(SYNC_TIME_BUDGET_MS).toBeGreaterThan(0);
  });

  it("liste courte lue en entier sans curseur mémorisé : aucune écriture dans le registre", async () => {
    searchFlows.mockResolvedValue(page([flow()], "101"));
    cursorRegistry();
    await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);
    expect(prismaMock.auditLog.create).not.toHaveBeenCalled();
  });
});

describe("A109 — facture reçue déjà payée", () => {
  it("est créée au statut payé et non « en attente de validation »", async () => {
    searchFlows.mockResolvedValue(page([flow({ status: "PAYEE", paidAt: "2026-12-05T09:00:00Z" })], "101"));
    await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);
    expect(prismaMock.supplierInvoice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: "PAID",
        ppfStatus: "PAYEE",
        paymentStatus: "CONFIRMED",
        paymentExecutedAt: new Date("2026-12-05T09:00:00Z"),
      }),
    });
  });

  it("une facture restée en attente avec le statut PAYEE est rattrapée au passage suivant", async () => {
    searchFlows.mockResolvedValue(page([flow({ status: "PAYEE" })], "101"));
    prismaMock.supplierInvoice.findUnique.mockResolvedValue({
      id: "si-1", societyId: SOCIETY_A, ppfStatus: "PAYEE", status: "PENDING_REVIEW",
    } as never);
    await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);
    expect(prismaMock.supplierInvoice.update).toHaveBeenCalledWith({
      where: { id: "si-1" },
      data: expect.objectContaining({ status: "PAID", ppfStatus: "PAYEE" }),
    });
  });
});

describe("A110 — statuts monotones", () => {
  it("une synchronisation ne fait pas régresser une facture payée", async () => {
    searchFlows.mockResolvedValue(page([flow({ status: "RECUE" })], "101"));
    prismaMock.supplierInvoice.findUnique.mockResolvedValue({
      id: "si-1", societyId: SOCIETY_A, ppfStatus: "PAYEE", status: "PAID",
    } as never);
    await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);
    expect(prismaMock.supplierInvoice.update).not.toHaveBeenCalled();
  });

  it("une facture validée dans MyGestia ne revient pas « en attente »", async () => {
    searchFlows.mockResolvedValue(page([flow({ status: "MISE_A_DISPOSITION" })], "101"));
    prismaMock.supplierInvoice.findUnique.mockResolvedValue({
      id: "si-1", societyId: SOCIETY_A, ppfStatus: "RECUE", status: "VALIDATED",
    } as never);
    await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);
    expect(prismaMock.supplierInvoice.update).not.toHaveBeenCalled();
  });

  it("un refus explicite de la plateforme s'applique", async () => {
    searchFlows.mockResolvedValue(page([flow({ status: "REFUSEE" })], "101"));
    prismaMock.supplierInvoice.findUnique.mockResolvedValue({
      id: "si-1", societyId: SOCIETY_A, ppfStatus: "RECUE", status: "PENDING_REVIEW",
    } as never);
    await syncReceivedInvoicesForSociety(SOCIETY_A, SIRET_A);
    expect(prismaMock.supplierInvoice.update).toHaveBeenCalledWith({
      where: { id: "si-1" },
      data: expect.objectContaining({ status: "REJECTED", ppfStatus: "REFUSEE" }),
    });
  });
});
