import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requireActiveSocietyRouteContext } = vi.hoisted(() => ({ requireActiveSocietyRouteContext: vi.fn() }));
vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext }));

import { GET } from "./route";

const doc = (overrides: Record<string, unknown> = {}) => ({
  id: "doc-1", fileName: "Bail.pdf", fileUrl: "u1", storagePath: "s1", versionNumber: 1,
  category: "bail", description: null, fullText: null,
  aiSummary: "Loyer de 800 euros", aiTags: ["bail"], userTags: [], aiStatus: "done",
  createdAt: new Date("2026-01-01"), versions: [] as unknown[],
  ...overrides,
});
const v2 = (overrides: Record<string, unknown> = {}) => ({
  id: "doc-2", fileName: "Avenant.pdf", fileUrl: "u2", storagePath: "s2", versionNumber: 2,
  aiSummary: "Loyer porté à 900 euros", aiTags: ["avenant"], aiStatus: "done", ...overrides,
});
const search = async (q: string) => {
  const res = await GET({ nextUrl: new URL(`http://x/api/documents/search?q=${encodeURIComponent(q)}`) } as never);
  return (await res.json()).documents as Array<{ id: string; aiSummary: string | null; analyzedVersionNumber: number | null }>;
};

describe("GET /api/documents/search — dernière version analysée", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireActiveSocietyRouteContext.mockResolvedValue({ societyId: "society-1", userId: "u" });
  });

  it("ne cherche que les documents de la liste et inclut les lectures des versions", async () => {
    prismaMock.document.findMany.mockResolvedValue([] as never);
    await search("loyer");
    const where = (prismaMock.document.findMany.mock.calls[0][0] as { where: Record<string, unknown> }).where;
    expect(where).toMatchObject({ societyId: "society-1", deletedAt: null, versionOf: null });
    expect(JSON.stringify(where)).toContain("versions");
  });

  it("renvoie le document d'origine avec le résumé de la version 2 analysée", async () => {
    prismaMock.document.findMany.mockResolvedValueOnce([doc({ versions: [v2()] })] as never).mockResolvedValueOnce([] as never);
    const [hit] = await search("900");
    expect(hit).toMatchObject({ id: "doc-1", aiSummary: "Loyer porté à 900 euros", analyzedVersionNumber: 2 });
  });

  it("le résumé remplacé de la version 1 ne fait plus remonter le document", async () => {
    prismaMock.document.findMany.mockResolvedValueOnce([doc({ versions: [v2()] })] as never).mockResolvedValueOnce([] as never);
    expect(await search("800")).toEqual([]);
  });

  it("version 2 pas encore lue : le résumé de la version 1 reste celui de la dernière version analysée", async () => {
    prismaMock.document.findMany.mockResolvedValueOnce([doc({ versions: [v2({ aiSummary: null, aiTags: [], aiStatus: "pending" })] })] as never).mockResolvedValueOnce([] as never);
    const [hit] = await search("800");
    expect(hit).toMatchObject({ id: "doc-1", aiSummary: "Loyer de 800 euros", analyzedVersionNumber: 1 });
  });

  it("recherche sur serveur : filtre locataire, jokers échappés, saisie bornée, 50 résultats au plus", async () => {
    prismaMock.document.findMany.mockResolvedValue([] as never);
    await GET({ nextUrl: new URL("http://x/api/documents/search?q=" + encodeURIComponent("100%_x") + "&tenantId=t1") } as never);
    const args = prismaMock.document.findMany.mock.calls[0][0] as { where: { tenantId?: string; OR: Array<Record<string, { contains?: string }>> }; take: number };
    expect(args.where.tenantId).toBe("t1");
    expect(args.where.OR.find((c) => "fullText" in c)!.fullText.contains).toBe("100\\%\\_x");
    expect(args.take).toBe(150);

    prismaMock.document.findMany.mockClear();
    await GET({ nextUrl: new URL("http://x/api/documents/search?q=" + "a".repeat(500)) } as never);
    const long = prismaMock.document.findMany.mock.calls[0][0] as { where: { tenantId?: string; OR: Array<Record<string, { contains?: string }>> } };
    expect(long.where.tenantId).toBeUndefined();
    expect(long.where.OR.find((c) => "fileName" in c)!.fileName.contains).toHaveLength(200);
  });

  it("texte extrait : jamais lu, comparé en SQL parmi les candidats", async () => {
    prismaMock.document.findMany
      .mockResolvedValueOnce([doc({ id: "d1", aiSummary: null, aiTags: [] }), doc({ id: "d2", aiSummary: null, aiTags: [] })] as never)
      .mockResolvedValueOnce([{ id: "d2" }] as never);
    const hits = await search("100%");
    expect(hits.map((h) => h.id)).toEqual(["d2"]);
    const first = prismaMock.document.findMany.mock.calls[0][0] as { select: Record<string, unknown> };
    expect(first.select).not.toHaveProperty("fullText");
    const second = prismaMock.document.findMany.mock.calls[1][0] as { where: Record<string, unknown>; select: Record<string, unknown> };
    expect(second.where).toEqual({ id: { in: ["d1", "d2"] }, fullText: { contains: "100\\%", mode: "insensitive" } });
    expect(second.select).toEqual({ id: true });
  });

  it("versions cherchées dans la société seulement", async () => {
    prismaMock.document.findMany.mockResolvedValue([] as never);
    await search("loyer");
    const args = prismaMock.document.findMany.mock.calls[0][0] as { where: { OR: Array<Record<string, unknown>> }; select: { versions: { where: unknown } } };
    expect(args.select.versions.where).toEqual({ deletedAt: null, societyId: "society-1" });
    expect(JSON.stringify(args.where.OR.find((c) => "versions" in c))).toContain('"societyId":"society-1"');
  });
});

describe("GET /api/documents/search?mode=contenu — contenu seul (revue R15)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireActiveSocietyRouteContext.mockResolvedValue({ societyId: "society-1", userId: "u" });
  });
  const contenu = async (q: string, extra = "") => {
    const res = await GET({ nextUrl: new URL(`http://x/api/documents/search?mode=contenu&q=${encodeURIComponent(q)}${extra}`) } as never);
    return res.json() as Promise<{ ids: string[]; limited: boolean }>;
  };

  it("renvoie les seuls identifiants, sans lire le texte, versions comprises", async () => {
    prismaMock.document.findMany.mockResolvedValue([{ id: "d1" }] as never);
    expect(await contenu("50%", "&tenantId=t1")).toEqual({ ids: ["d1"], limited: false });
    const args = prismaMock.document.findMany.mock.calls[0][0] as { where: Record<string, unknown>; select: unknown; take: number };
    expect(args.select).toEqual({ id: true });
    expect(args.take).toBe(501);
    expect(args.where).toMatchObject({ societyId: "society-1", deletedAt: null, versionOf: null, tenantId: "t1" });
    expect(JSON.stringify(args.where)).toContain('"versions":{"some":{"deletedAt":null,"societyId":"society-1","fullText"');
    expect(JSON.stringify(args.where)).toContain("50\\\\%");
  });

  it("au-delà de 500 documents : limité", async () => {
    prismaMock.document.findMany.mockResolvedValue(Array.from({ length: 501 }, (_, i) => ({ id: `d${i}` })) as never);
    const res = await contenu("loyer");
    expect(res.ids).toHaveLength(500);
    expect(res.limited).toBe(true);
  });
});
