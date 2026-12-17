import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/audit", async (importOriginal) => {
  return await importOriginal();
});

import { prismaMock } from "@/test/mocks/prisma";
import { createAuditLog, getAuditLogs, getAuditLogsForExport, TECHNICAL_AUDIT_ENTITIES } from "./audit";
import { SYNC_CURSOR_ENTITY } from "./einvoicing-sync";
import { DIGEST_SNAPSHOT_ENTITY } from "./digest-indexation-snapshot";
import { REPORT_SCHEDULE_CLAIM_ENTITY } from "./reports/schedule-claim";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const USER_ID = "clh3x2z4k0001qh8g7z1y2v3u";

describe("createAuditLog", () => {
  it("crée une entrée d'audit avec les paramètres fournis", async () => {
    prismaMock.auditLog.create.mockResolvedValue({} as never);

    await createAuditLog({
      societyId: SOCIETY_ID,
      userId: USER_ID,
      action: "CREATE",
      entity: "Lot",
      entityId: "lot-001",
    });

    expect(prismaMock.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        societyId: SOCIETY_ID,
        userId: USER_ID,
        action: "CREATE",
        entity: "Lot",
        entityId: "lot-001",
      }),
    });
  });

  it("inclut les details si fournis", async () => {
    prismaMock.auditLog.create.mockResolvedValue({} as never);

    await createAuditLog({
      societyId: SOCIETY_ID,
      action: "UPDATE",
      entity: "Invoice",
      entityId: "inv-001",
      details: { amount: 1200 },
    });

    expect(prismaMock.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ details: { amount: 1200 } }),
    });
  });

  it("ne lève pas d'exception si Prisma échoue (audit silencieux)", async () => {
    prismaMock.auditLog.create.mockRejectedValue(new Error("DB error"));
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      createAuditLog({ societyId: SOCIETY_ID, action: "DELETE", entity: "Tenant", entityId: "t-001" })
    ).resolves.not.toThrow();
    // L'échec n'est pas masqué : journalisé avec l'écriture visée.
    expect(consoleSpy).toHaveBeenCalledWith(
      "[AUDIT] Failed to create audit log:",
      expect.objectContaining({ action: "DELETE", entity: "Tenant", entityId: "t-001", userId: null }),
      expect.any(Error),
    );

    consoleSpy.mockRestore();
  });
});

describe("getAuditLogs", () => {
  const fakeLogs = [
    { id: "log-1", entity: "Invoice", entityId: "inv-001", action: "CREATE", createdAt: new Date(), user: null },
  ];

  it("retourne les logs paginés avec total", async () => {
    prismaMock.auditLog.findMany.mockResolvedValue(fakeLogs as never);
    prismaMock.auditLog.count.mockResolvedValue(1);

    const result = await getAuditLogs(SOCIETY_ID);

    expect(result.logs).toHaveLength(1);
    expect(result.total).toBe(1);
    expect(result.page).toBe(1);
    expect(result.perPage).toBe(50);
    expect(result.totalPages).toBe(1);
  });

  it("calcule totalPages correctement", async () => {
    prismaMock.auditLog.findMany.mockResolvedValue([] as never);
    prismaMock.auditLog.count.mockResolvedValue(125);

    const result = await getAuditLogs(SOCIETY_ID, { perPage: 50 });

    expect(result.totalPages).toBe(3);
  });

  it("filtre par entity si fourni", async () => {
    prismaMock.auditLog.findMany.mockResolvedValue([] as never);
    prismaMock.auditLog.count.mockResolvedValue(0);

    await getAuditLogs(SOCIETY_ID, { entity: "Lot" });

    expect(prismaMock.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ entity: "Lot" }),
      })
    );
  });

  it("filtre par userId si fourni", async () => {
    prismaMock.auditLog.findMany.mockResolvedValue([] as never);
    prismaMock.auditLog.count.mockResolvedValue(0);

    await getAuditLogs(SOCIETY_ID, { userId: USER_ID });

    expect(prismaMock.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: USER_ID }),
      })
    );
  });

  it("applique la pagination via skip/take", async () => {
    prismaMock.auditLog.findMany.mockResolvedValue([] as never);
    prismaMock.auditLog.count.mockResolvedValue(100);

    await getAuditLogs(SOCIETY_ID, { page: 3, perPage: 10 });

    expect(prismaMock.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 20, take: 10 })
    );
  });

  it("ajoute un filtre OR si search est fourni", async () => {
    prismaMock.auditLog.findMany.mockResolvedValue([] as never);
    prismaMock.auditLog.count.mockResolvedValue(0);

    await getAuditLogs(SOCIETY_ID, { search: "Alice" });

    expect(prismaMock.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            expect.objectContaining({ entity: expect.objectContaining({ contains: "Alice" }) }),
          ]),
        }),
      })
    );
  });

  it("filtre par startDate et endDate si fournis", async () => {
    prismaMock.auditLog.findMany.mockResolvedValue([] as never);
    prismaMock.auditLog.count.mockResolvedValue(0);

    const startDate = new Date("2026-01-01");
    const endDate = new Date("2026-04-30");
    await getAuditLogs(SOCIETY_ID, { startDate, endDate });

    expect(prismaMock.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          createdAt: { gte: startDate, lte: endDate },
        }),
      })
    );
  });
});

describe("getAuditLogs — filtre par action (B5 arm1 L67)", () => {
  it("filtre par action si fourni", async () => {
    prismaMock.auditLog.findMany.mockResolvedValue([] as never);
    prismaMock.auditLog.count.mockResolvedValue(0);

    await getAuditLogs(SOCIETY_ID, { action: "CREATE" });

    expect(prismaMock.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ action: "CREATE" }),
      })
    );
  });
});

describe("getAuditLogsForExport", () => {
  it("retourne tous les logs sans pagination (limit 10000)", async () => {
    prismaMock.auditLog.findMany.mockResolvedValue([
      { id: "log-1", entity: "Invoice", entityId: "inv-001", action: "CREATE" },
    ] as never);

    const result = await getAuditLogsForExport(SOCIETY_ID);

    expect(result).toHaveLength(1);
    expect(prismaMock.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 10000 })
    );
  });

  it("filtre par entity et action si fournis", async () => {
    prismaMock.auditLog.findMany.mockResolvedValue([] as never);

    await getAuditLogsForExport(SOCIETY_ID, { entity: "Tenant", action: "DELETE" });

    expect(prismaMock.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ entity: "Tenant", action: "DELETE" }),
      })
    );
  });

  it("ajoute un filtre OR si search est fourni dans l'export", async () => {
    prismaMock.auditLog.findMany.mockResolvedValue([] as never);

    await getAuditLogsForExport(SOCIETY_ID, { search: "Bob" });

    expect(prismaMock.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            expect.objectContaining({ entity: expect.objectContaining({ contains: "Bob" }) }),
          ]),
        }),
      })
    );
  });

  it("filtre par userId → B15 arm1 L128", async () => {
    prismaMock.auditLog.findMany.mockResolvedValue([] as never);

    await getAuditLogsForExport(SOCIETY_ID, { userId: USER_ID });

    expect(prismaMock.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: USER_ID }),
      })
    );
  });

  it("filtre par startDate seul → B16 arm0, B18 arm0 TRUE, B19 arm1 FALSE", async () => {
    prismaMock.auditLog.findMany.mockResolvedValue([] as never);

    const startDate = new Date("2026-01-01");
    await getAuditLogsForExport(SOCIETY_ID, { startDate });

    expect(prismaMock.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          createdAt: expect.objectContaining({ gte: startDate }),
        }),
      })
    );
  });

  it("filtre par endDate seul → B18 arm1 FALSE, B19 arm0 TRUE", async () => {
    prismaMock.auditLog.findMany.mockResolvedValue([] as never);

    const endDate = new Date("2026-04-30");
    await getAuditLogsForExport(SOCIETY_ID, { endDate });

    expect(prismaMock.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          createdAt: expect.objectContaining({ lte: endDate }),
        }),
      })
    );
  });
});

describe("entités techniques masquées du journal de la société (revue adverse du 16/12/2026)", () => {
  /** Évalue les conditions `entity` (égalité, `notIn`) du where, `AND` compris. */
  function entityAllowed(where: Record<string, unknown>, entity: string): boolean {
    const conditions = [where, ...(((where.AND as Record<string, unknown>[] | undefined) ?? []))];
    return conditions.every((condition) => {
      const c = condition.entity as unknown;
      if (c === undefined) return true;
      if (typeof c === "string") return c === entity;
      const filter = c as { notIn?: string[]; in?: string[] };
      if (filter.notIn && filter.notIn.includes(entity)) return false;
      if (filter.in && !filter.in.includes(entity)) return false;
      return true;
    });
  }

  it("liste les registres techniques du curseur de facturation électronique et du résumé quotidien", () => {
    expect(TECHNICAL_AUDIT_ENTITIES).toEqual(
      expect.arrayContaining([SYNC_CURSOR_ENTITY, DIGEST_SNAPSHOT_ENTITY, REPORT_SCHEDULE_CLAIM_ENTITY])
    );
  });

  it("getAuditLogs ne renvoie ni les curseurs de synchronisation ni les instantanés du résumé quotidien", async () => {
    prismaMock.auditLog.findMany.mockResolvedValue([] as never);
    prismaMock.auditLog.count.mockResolvedValue(0);

    await getAuditLogs(SOCIETY_ID);

    const where = prismaMock.auditLog.findMany.mock.calls[0][0]!.where as Record<string, unknown>;
    expect(entityAllowed(where, "EInvoicingSyncCursor")).toBe(false);
    expect(entityAllowed(where, "DailyDigest")).toBe(false);
    expect(entityAllowed(where, "Invoice")).toBe(true);
    expect(prismaMock.auditLog.count.mock.calls[0][0]!.where).toEqual(where);
  });

  it("même demandées explicitement (filtre ou recherche), elles restent masquées", async () => {
    prismaMock.auditLog.findMany.mockResolvedValue([] as never);
    prismaMock.auditLog.count.mockResolvedValue(0);

    await getAuditLogs(SOCIETY_ID, { entity: "EInvoicingSyncCursor", search: "Cursor" });

    const where = prismaMock.auditLog.findMany.mock.calls[0][0]!.where as Record<string, unknown>;
    expect(entityAllowed(where, "EInvoicingSyncCursor")).toBe(false);
  });

  it("l'export CSV les masque aussi", async () => {
    prismaMock.auditLog.findMany.mockResolvedValue([] as never);

    await getAuditLogsForExport(SOCIETY_ID, { entity: "DailyDigest" });

    const where = prismaMock.auditLog.findMany.mock.calls[0][0]!.where as Record<string, unknown>;
    expect(entityAllowed(where, "DailyDigest")).toBe(false);
  });
});

