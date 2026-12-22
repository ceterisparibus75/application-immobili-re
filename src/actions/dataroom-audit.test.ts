import { bankSelection } from "@/lib/bank-document";
import type { Mock } from "vitest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

vi.mock("@/lib/email-quota", () => ({ consumeEmailQuota: vi.fn().mockResolvedValue(null) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/email", () => ({
  sendDataroomDocumentAddedEmail: vi.fn().mockResolvedValue({ success: true }),
  sendDataroomAccessEmail: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock("@/lib/env", () => ({ env: { AUTH_URL: "https://app.example.com" } }));

import * as actions from "./dataroom";

const SOCIETY_ID = "society-1";
const DATAROOM_ID = "dr-1";

const room = (overrides: Record<string, unknown> = {}) => ({
  id: DATAROOM_ID, societyId: SOCIETY_ID, name: "Vente A", status: "ACTIF", expiresAt: null,
  templateKey: null, checklist: null, reportSettings: null, society: { name: "SCI" }, ...overrides,
});

beforeEach(() => {
  mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
});

describe("A268 — statistiques de consultation calculées sur toute la période", () => {
  it("compte côté serveur (count / groupBy), sans dépendre des 50 accès affichés", async () => {
    prismaMock.dataroom.findFirst.mockResolvedValue({
      ...room(), documents: [], accesses: [{ id: "a1" }], _count: { documents: 0, accesses: 500 },
    } as never);
    prismaMock.dataroomAccess.count.mockResolvedValueOnce(500 as never).mockResolvedValueOnce(120 as never);
    (prismaMock.dataroomAccess.groupBy as unknown as Mock).mockResolvedValueOnce([
      { viewerEmail: "a@x.fr", ipAddress: "1.1.1.1" },
      { viewerEmail: "A@x.fr", ipAddress: "2.2.2.2" },
      { viewerEmail: null, ipAddress: "3.3.3.3" },
      { viewerEmail: "", ipAddress: "3.3.3.3" },
      { viewerEmail: null, ipAddress: null },
    ] as never).mockResolvedValueOnce([{ viewerEmail: "a@x.fr", ipAddress: "1.1.1.1" }] as never);

    const result = await actions.getDataroom(SOCIETY_ID, DATAROOM_ID);

    expect(result?.accessStats).toEqual({ totalAccesses: 500, uniqueVisitors: 2, accessesLast7Days: 120 });
    expect(prismaMock.dataroomAccess.count).toHaveBeenCalledWith({ where: { dataroomId: DATAROOM_ID } });
    expect(prismaMock.dataroomAccess.count).toHaveBeenCalledWith({
      where: { dataroomId: DATAROOM_ID, createdAt: { gte: expect.any(Date) } },
    });
  });
});

describe("A269 — checklist mise à jour élément par élément", () => {
  it("deux utilisateurs cochant deux éléments différents conservent les deux coches", async () => {
    let stored: unknown = [
      { id: "c1", label: "Titre", section: "A", required: true, done: false },
      { id: "c2", label: "Diagnostics", section: "A", required: true, done: false },
    ];
    prismaMock.dataroom.findFirst.mockImplementation((async () => room({ checklist: stored })) as never);
    prismaMock.dataroom.update.mockImplementation((async (args: { data: { checklist: unknown } }) => {
      stored = args.data.checklist;
      return room({ checklist: stored });
    }) as never);

    const a = await actions.setDataroomChecklistItem(SOCIETY_ID, DATAROOM_ID, "c1", true);
    const b = await actions.setDataroomChecklistItem(SOCIETY_ID, DATAROOM_ID, "c2", true);

    expect(a.success && b.success).toBe(true);
    expect((stored as Array<{ done: boolean }>).map((i) => i.done)).toEqual([true, true]);
    expect(prismaMock.$queryRaw).toHaveBeenCalledBefore(prismaMock.dataroom.findFirst);
  });

  it("un élément absent est signalé, rien n'est écrit", async () => {
    prismaMock.dataroom.findFirst.mockResolvedValue(room({ checklist: [] }) as never);
    const result = await actions.setDataroomChecklistItem(SOCIETY_ID, DATAROOM_ID, "inconnu", true);
    expect(result.success).toBe(false);
    expect(result.error).toContain("rechargez");
    expect(prismaMock.dataroom.update).not.toHaveBeenCalled();
  });

  it("le remplacement du document entier depuis les réglages est refusé", async () => {
    prismaMock.dataroom.findFirst.mockResolvedValue(room() as never);
    const result = await actions.updateDataroom(SOCIETY_ID, DATAROOM_ID, { checklist: [] });
    expect(result.success).toBe(false);
    expect(prismaMock.dataroom.update).not.toHaveBeenCalled();
  });
});

describe("A270 — documents supprimés de la GED exclus de l'administration", () => {
  it("getDataroom applique la même règle que la consultation externe", async () => {
    prismaMock.dataroom.findFirst.mockResolvedValue(null as never);
    await actions.getDataroom(SOCIETY_ID, DATAROOM_ID);
    const args = prismaMock.dataroom.findFirst.mock.calls[0][0] as {
      include: { documents: { where: unknown }; _count: { select: { documents: unknown } } };
    };
    expect(args.include.documents.where).toEqual({ document: { deletedAt: null } });
    expect(args.include._count.select.documents).toEqual({ where: { document: { deletedAt: null } } });
  });
});

describe("A273 — sélecteur de documents paginé", () => {
  it("ne renvoie que l'identifiant, le nom et la catégorie, dans la société, sans supprimés ni pièces déjà présentes", async () => {
    prismaMock.dataroom.findFirst.mockResolvedValue({ id: DATAROOM_ID } as never);
    prismaMock.document.findMany.mockResolvedValue(
      Array.from({ length: 21 }, (_, i) => ({ id: `d${i}`, fileName: `Doc ${i}.pdf`, category: null, createdAt: new Date(0) })) as never,
    );
    const result = await actions.searchDocumentsForDataroom(SOCIETY_ID, DATAROOM_ID, {
      query: " bail ",
      cursor: "1767225600000.d0",
    });

    expect(result.items).toHaveLength(20);
    expect(result.items[0]).toEqual({ id: "d0", fileName: "Doc 0.pdf", category: null });
    expect(result.hasMore).toBe(true);
    expect(prismaMock.document.findMany).toHaveBeenCalledWith({
      where: {
        societyId: SOCIETY_ID,
        deletedAt: null,
        versionOf: null,
        dataroomDocuments: { none: { dataroomId: DATAROOM_ID } },
        fileName: { contains: "bail", mode: "insensitive" },
        OR: [
          { createdAt: { lt: new Date(1767225600000) } },
          { createdAt: new Date(1767225600000), id: { lt: "d0" } },
        ],
      },
      select: { id: true, ...bankSelection, createdAt: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 21,
    });
  });

  it("dataroom d'une autre société : aucun document", async () => {
    prismaMock.dataroom.findFirst.mockResolvedValue(null as never);
    const result = await actions.searchDocumentsForDataroom(SOCIETY_ID, "autre", {});
    expect(result).toEqual({ items: [], hasMore: false, nextCursor: null });
    expect(prismaMock.document.findMany).not.toHaveBeenCalled();
  });
});

describe("A267 — réglages des rapports programmés", () => {
  it("enregistre fréquence et destinataires sans effacer la date du dernier envoi", async () => {
    prismaMock.dataroom.findFirst.mockResolvedValue(room() as never);
    prismaMock.$executeRaw.mockResolvedValue(1 as never);
    const result = await actions.updateDataroomReportSettings(SOCIETY_ID, DATAROOM_ID, {
      enabled: true, frequency: "WEEKLY", recipients: "a@x.fr, b@y.fr",
    });
    expect(result.success).toBe(true);
    // Fusion JSON atomique (||) : lastSentAt / lastSentPeriod posés par la tâche restent en place.
    expect(prismaMock.$executeRaw).toHaveBeenCalled();
    expect(prismaMock.dataroom.update).not.toHaveBeenCalled();
  });

  it("refuse un destinataire invalide ou une activation sans destinataire", async () => {
    prismaMock.dataroom.findFirst.mockResolvedValue(room() as never);
    expect((await actions.updateDataroomReportSettings(SOCIETY_ID, DATAROOM_ID, {
      enabled: true, frequency: "DAILY", recipients: "pas-un-email",
    })).success).toBe(false);
    expect((await actions.updateDataroomReportSettings(SOCIETY_ID, DATAROOM_ID, {
      enabled: true, frequency: "DAILY", recipients: " ",
    })).success).toBe(false);
    expect(prismaMock.$executeRaw).not.toHaveBeenCalled();
  });

  it("updateDataroom n'accepte plus les réglages de rapport", async () => {
    prismaMock.dataroom.findFirst.mockResolvedValue(room() as never);
    const result = await actions.updateDataroom(SOCIETY_ID, DATAROOM_ID, { reportSettings: { enabled: true } });
    expect(result.success).toBe(false);
  });
});
