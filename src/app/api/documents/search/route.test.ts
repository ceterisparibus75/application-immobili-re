import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requireActiveSocietyRouteContext, searchDocumentContent, requireSocietyAccess, ForbiddenError } = vi.hoisted(() => ({
  requireActiveSocietyRouteContext: vi.fn(),
  searchDocumentContent: vi.fn(),
  requireSocietyAccess: vi.fn(),
  ForbiddenError: class ForbiddenError extends Error {},
}));
vi.mock("@/lib/permissions", () => ({ requireSocietyAccess, ForbiddenError }));
vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext }));
vi.mock("@/lib/document-content-search", () => ({ searchDocumentContent }));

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
  const res = await GET({ nextUrl: new URL(`http://x/api/documents/search?societyId=society-1&q=${encodeURIComponent(q)}`) } as never);
  return (await res.json()).documents as Array<{ id: string; aiSummary: string | null; analyzedVersionNumber: number | null }>;
};

describe("GET /api/documents/search — dernière version analysée", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireActiveSocietyRouteContext.mockResolvedValue({ societyId: "society-1", userId: "u" });
    requireSocietyAccess.mockResolvedValue(undefined);
    searchDocumentContent.mockResolvedValue([]);
  });

  it("masque la lecture IA sans autorisation de contenu même sur correspondance du nom", async () => {
    requireSocietyAccess.mockRejectedValue(new ForbiddenError());
    prismaMock.document.findMany.mockResolvedValue([doc({ versions: [v2()] })] as never);
    expect(await search("Bail")).toMatchObject([{ aiSummary: null, aiTags: [], analyzedVersionNumber: null }]);
    expect(searchDocumentContent).not.toHaveBeenCalled();
  });

  it("ne cherche que les documents de la liste et inclut les lectures des versions", async () => {
    prismaMock.document.findMany.mockResolvedValue([] as never);
    await search("loyer");
    const where = (prismaMock.document.findMany.mock.calls[0][0] as { where: Record<string, unknown> }).where;
    expect(where).toMatchObject({ societyId: "society-1", deletedAt: null, versionOf: null });
    expect(JSON.stringify(where)).toContain("versions");
  });

  it("renvoie le document d'origine avec le résumé de la version 2 analysée", async () => {
    prismaMock.document.findMany.mockResolvedValueOnce([doc({ versions: [v2()] })] as never);
    const [hit] = await search("900");
    expect(hit).toMatchObject({ id: "doc-1", aiSummary: "Loyer porté à 900 euros", analyzedVersionNumber: 2 });
  });

  it("le résumé remplacé de la version 1 ne fait plus remonter le document", async () => {
    prismaMock.document.findMany.mockResolvedValueOnce([doc({ versions: [v2()] })] as never);
    expect(await search("800")).toEqual([]);
  });

  it("version 2 pas encore lue : le résumé de la version 1 reste celui de la dernière version analysée", async () => {
    prismaMock.document.findMany.mockResolvedValueOnce([doc({ versions: [v2({ aiSummary: null, aiTags: [], aiStatus: "pending" })] })] as never);
    const [hit] = await search("800");
    expect(hit).toMatchObject({ id: "doc-1", aiSummary: "Loyer de 800 euros", analyzedVersionNumber: 1 });
  });

  it("recherche sur serveur : filtre locataire, jokers échappés, saisie bornée, 50 résultats au plus", async () => {
    prismaMock.document.findMany.mockResolvedValue([] as never);
    await GET({ nextUrl: new URL("http://x/api/documents/search?societyId=society-1&q=" + encodeURIComponent("100%_x") + "&tenantId=t1") } as never);
    const args = prismaMock.document.findMany.mock.calls[0][0] as { where: { tenantId?: string; OR: Array<Record<string, { contains?: string }>> }; take: number };
    expect(args.where.tenantId).toBe("t1");
    expect(args.where.OR.find((c) => "fileName" in c)!.fileName.contains).toBe("100\\%\\_x");
    expect(args.where.OR.some((c) => "fullText" in c)).toBe(false);
    expect(searchDocumentContent).toHaveBeenCalledWith({ societyId: "society-1", q: "100%_x", tenantId: "t1", limit: 501 });
    expect(args.take).toBe(150);

    prismaMock.document.findMany.mockClear();
    await GET({ nextUrl: new URL("http://x/api/documents/search?societyId=society-1&q=" + "a".repeat(500)) } as never);
    const long = prismaMock.document.findMany.mock.calls[0][0] as { where: { tenantId?: string; OR: Array<Record<string, { contains?: string }>> } };
    expect(long.where.tenantId).toBeUndefined();
    expect(long.where.OR.find((c) => "fileName" in c)!.fileName.contains).toHaveLength(200);
  });

  it("texte extrait : documents retenus par la recherche sur la dernière version", async () => {
    searchDocumentContent.mockResolvedValue(["d2"]);
    prismaMock.document.findMany.mockResolvedValueOnce([doc({ id: "d1", aiSummary: null, aiTags: [] }), doc({ id: "d2", aiSummary: null, aiTags: [] })] as never);
    const hits = await search("clause");
    expect(hits.map((h) => h.id)).toEqual(["d2"]);
    const first = prismaMock.document.findMany.mock.calls[0][0] as { where: { OR: Array<Record<string, unknown>> }; select: Record<string, unknown> };
    expect(first.select).not.toHaveProperty("fullText");
    expect(first.where.OR).toContainEqual({ id: { in: ["d2"] } });
    expect(prismaMock.document.findMany).toHaveBeenCalledTimes(1);
  });

  it("versions cherchées dans la société seulement", async () => {
    prismaMock.document.findMany.mockResolvedValue([] as never);
    await search("loyer");
    const args = prismaMock.document.findMany.mock.calls[0][0] as { where: { OR: Array<Record<string, unknown>> }; select: { versions: { where: unknown } } };
    expect(args.select.versions.where).toEqual({ deletedAt: null, societyId: "society-1" });
    expect(JSON.stringify(args.where.OR.find((c) => "versions" in c))).toContain('"societyId":"society-1"');
  });
});

describe("GET /api/documents/search?mode=contenu — contenu seul (revue R15, décision du 17/12/2026)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireActiveSocietyRouteContext.mockResolvedValue({ societyId: "society-1", userId: "u" });
    requireSocietyAccess.mockResolvedValue(undefined);
  });
  const contenu = async (q: string, extra = "") => {
    const res = await GET({ nextUrl: new URL(`http://x/api/documents/search?societyId=society-1&mode=contenu&q=${encodeURIComponent(q)}${extra}`) } as never);
    return res.json() as Promise<{ ids: string[]; limited: boolean }>;
  };

  it("compte en lecture seule : recherche dans le texte extrait refusée (revue de sécurité du 20/12/2026)", async () => {
    requireSocietyAccess.mockRejectedValue(new ForbiddenError("Accès refusé"));
    const body = await contenu("FR76");
    expect(body).toMatchObject({ ids: [], limited: false, contentSearchAllowed: false });
    expect(searchDocumentContent).not.toHaveBeenCalled();
    expect(requireSocietyAccess).toHaveBeenCalledWith("u", "society-1", { minRole: "GESTIONNAIRE", module: "documents", permission: "read" });
  });

  it("identifiants de la recherche sur la dernière version, société et locataire de la requête", async () => {
    searchDocumentContent.mockResolvedValue(["d1"]);
    expect(await contenu("50%", "&tenantId=t1")).toEqual({ ids: ["d1"], limited: false, contentSearchAllowed: true });
    expect(searchDocumentContent).toHaveBeenCalledWith({ societyId: "society-1", q: "50%", tenantId: "t1", limit: 501 });
    expect(prismaMock.document.findMany).not.toHaveBeenCalled();
  });

  it("au-delà de 500 documents : limité", async () => {
    searchDocumentContent.mockResolvedValue(Array.from({ length: 501 }, (_, i) => `d${i}`));
    const res = await contenu("loyer");
    expect(res.ids).toHaveLength(500);
    expect(res.limited).toBe(true);
  });
});

it.each(["", "&societyId=s2", "&societyId=s1&societyId=s2"])("refuse une recherche hors contexte %s", async extra => {
  vi.clearAllMocks();
  requireActiveSocietyRouteContext.mockResolvedValue({ societyId: "s1", userId: "u" });
  const result = await GET({ nextUrl: new URL("http://x/api/documents/search?q=bail" + extra) } as never);
  expect(result.status).toBe(409);
  expect(searchDocumentContent).not.toHaveBeenCalled();
  expect(prismaMock.document.findMany).not.toHaveBeenCalled();
});
