const active = vi.hoisted(() => ({ value: "society-1" as string | undefined }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => name === "active-society-id" && active.value ? { value: active.value } : undefined }) }));
import { describe, it, expect, vi, beforeEach } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

const { runDocumentAiReading } = vi.hoisted(() => ({ runDocumentAiReading: vi.fn() }));
vi.mock("@/lib/document-ai-reading", () => ({
  runDocumentAiReading,
  DOCUMENT_AI_READING_FAILED: "Erreur lors de l analyse",
}));

import { bulkUpdateCategory, updateDocument, deleteDocument, getDocuments, reloadDocuments, relaunchDocumentAiReading, getExpiringDocuments } from "./document";
import { createAuditLog } from "@/lib/audit";

const SOCIETY_ID = "society-1";
const DOC_ID = "doc-1";

const buildDocument = (overrides = {}) => ({
  id: DOC_ID,
  societyId: SOCIETY_ID,
  fileName: "bail.pdf",
  fileUrl: "https://example.com/storage/v1/object/documents/soc/bail.pdf",
  category: "bail",
  description: null,
  expiresAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});

// ─── updateDocument ───────────────────────────────────────────────────────────

describe("updateDocument", () => {
  const validInput = { category: "assurance", description: "Attestation annuelle" };

  beforeEach(() => {
    prismaMock.document.findFirst.mockResolvedValue(buildDocument() as never);
    prismaMock.document.updateMany.mockResolvedValue({ count: 1 } as never);
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await updateDocument(SOCIETY_ID, DOC_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("erreur si role LECTURE (min GESTIONNAIRE requis)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await updateDocument(SOCIETY_ID, DOC_ID, validInput);
    expect(r.success).toBe(false);
  });

  it("erreur si catégorie vide", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await updateDocument(SOCIETY_ID, DOC_ID, { category: "" });
    expect(r.success).toBe(false);
    expect(r.error).toContain("Catégorie requise");
  });

  it("erreur si document introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.document.findFirst.mockResolvedValue(null);
    const r = await updateDocument(SOCIETY_ID, DOC_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Document introuvable");
  });

  it("met à jour la catégorie et crée un audit log", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await updateDocument(SOCIETY_ID, DOC_ID, validInput);
    expect(r.success).toBe(true);
    expect(prismaMock.document.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: DOC_ID, societyId: SOCIETY_ID, deletedAt: null },
        data: expect.objectContaining({ category: "assurance" }),
      })
    );
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "UPDATE", entity: "Document", entityId: DOC_ID })
    );
  });

  it("remet expiresAt à null si chaîne vide passée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    await updateDocument(SOCIETY_ID, DOC_ID, { category: "bail", expiresAt: "" });
    const call = prismaMock.document.updateMany.mock.calls[0][0];
    expect(call.data.expiresAt).toBeNull();
  });

  it("retourne une erreur générique si la BDD échoue dans updateDocument", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.document.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const r = await updateDocument(SOCIETY_ID, DOC_ID, { category: "bail" });
    expect(r).toEqual({ success: false, error: "Erreur lors de la mise à jour" });
  });
});

// ─── deleteDocument ───────────────────────────────────────────────────────────

describe("deleteDocument", () => {
  beforeEach(() => {
    prismaMock.document.findFirst.mockResolvedValue(buildDocument() as never);
    prismaMock.document.updateMany.mockResolvedValue({ count: 1 } as never);
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await deleteDocument(SOCIETY_ID, DOC_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("erreur si role LECTURE (min GESTIONNAIRE requis)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await deleteDocument(SOCIETY_ID, DOC_ID);
    expect(r.success).toBe(false);
  });

  it("erreur si document introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { documents: ["delete"] });
    prismaMock.document.findFirst.mockResolvedValue(null);
    const r = await deleteDocument(SOCIETY_ID, DOC_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Document introuvable");
  });

  it("préserve une facture liée à une charge", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { documents: ["delete"] });
    prismaMock.charge.findFirst.mockResolvedValueOnce({ id: "c1" } as never);
    expect((await deleteDocument(SOCIETY_ID, DOC_ID)).error).toMatch(/liée à des charges/);
    expect(prismaMock.document.updateMany).not.toHaveBeenCalled();
  });

  it("archive le document en base et crée un audit log", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { documents: ["delete"] });
    const r = await deleteDocument(SOCIETY_ID, DOC_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.document.updateMany).toHaveBeenCalledWith({
      where: { id: DOC_ID, societyId: SOCIETY_ID, deletedAt: null },
      data: expect.objectContaining({
        deletedAt: expect.any(Date),
        deletedBy: "user-1",
        archivedReason: "Suppression utilisateur",
      }),
    });
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "DELETE", entity: "Document", entityId: DOC_ID })
    );
  });

  it("refuse la mise en corbeille tant qu'un envoi en signature attend DocuSign (relecture R13)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { documents: ["delete"] });
    prismaMock.signatureRequest.count.mockResolvedValue(1 as never);
    const r = await deleteDocument(SOCIETY_ID, DOC_ID);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/attente de confirmation par DocuSign/);
    expect(prismaMock.document.update).not.toHaveBeenCalled();
    expect(prismaMock.signatureRequest.count).toHaveBeenCalledWith({
      where: { documentId: DOC_ID, OR: [{ status: "CREATING" }, { status: { in: ["CREATING", "FAILED"] }, envelopeId: { not: null } }] },
    });
    // Contrôle sous le verrou de ligne du document (même verrou que la réservation).
    const sql = (prismaMock.$queryRaw.mock.calls[0]?.[0] as unknown as string[]).join("?");
    expect(sql).toContain('FROM "Document"');
    expect(sql).toContain("FOR NO KEY UPDATE");
  });

  it("ne supprime pas le fichier physique lors de l'archivage", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { documents: ["delete"] });
    const r = await deleteDocument(SOCIETY_ID, DOC_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.document.delete).not.toHaveBeenCalled();
  });

  it("retourne une erreur générique si la BDD échoue dans deleteDocument", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { documents: ["delete"] });
    prismaMock.document.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const r = await deleteDocument(SOCIETY_ID, DOC_ID);
    expect(r).toEqual({ success: false, error: "Erreur lors de la suppression" });
  });
});

// ─── Revue R13 : écritures conditionnées, relecture explicite ─────────────────

describe("revue R13 — updateDocument / deleteDocument écrivent sous condition", () => {
  beforeEach(() => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { documents: ["delete"] });
    prismaMock.document.findFirst.mockResolvedValue(buildDocument() as never);
  });

  it("document supprimé entre la lecture et l'écriture : updateDocument refuse", async () => {
    vi.mocked(createAuditLog).mockClear();
    prismaMock.document.updateMany.mockResolvedValue({ count: 0 } as never);
    const r = await updateDocument(SOCIETY_ID, DOC_ID, { category: "bail" });
    expect(r).toEqual({ success: false, error: "Document introuvable" });
    expect(createAuditLog).not.toHaveBeenCalled();
  });

  it("deleteDocument : rien d'écrit → refus, pas de journal de suppression", async () => {
    vi.mocked(createAuditLog).mockClear();
    prismaMock.document.updateMany.mockResolvedValue({ count: 0 } as never);
    const r = await deleteDocument(SOCIETY_ID, DOC_ID);
    expect(r).toEqual({ success: false, error: "Document introuvable" });
    expect(createAuditLog).not.toHaveBeenCalled();
  });
});

describe("revue R13 — reloadDocuments", () => {
  it("sans accès : échec explicite, jamais une liste vide", async () => {
    mockUnauthenticated();
    const r = await reloadDocuments(SOCIETY_ID);
    expect(r.success).toBe(false);
    expect(prismaMock.document.findMany).not.toHaveBeenCalled();
  });

  it("avec accès : liste filtrée, versions limitées à la société", async () => {
    mockAuthSession(UserRole.LECTURE);
    prismaMock.document.findMany.mockResolvedValue([] as never);
    const r = await reloadDocuments(SOCIETY_ID, { tenantId: "t1" });
    expect(r).toEqual({ success: true, data: [] });
    const args = prismaMock.document.findMany.mock.calls[0][0] as { where: Record<string, unknown>; include: { versions: { where: Record<string, unknown> } } };
    expect(args.where).toMatchObject({ societyId: SOCIETY_ID, tenantId: "t1", deletedAt: null, versionOf: null });
    expect(args.include.versions.where).toEqual({ deletedAt: null, societyId: SOCIETY_ID });
  });

  it("recherche sur serveur : ni texte extrait ni métadonnées IA dans la liste", async () => {
    mockAuthSession(UserRole.LECTURE);
    prismaMock.document.findMany.mockResolvedValue([] as never);
    await getDocuments(SOCIETY_ID);
    await reloadDocuments(SOCIETY_ID);
    for (const call of prismaMock.document.findMany.mock.calls) {
      expect((call[0] as { omit: Record<string, boolean> }).omit).toEqual({ fullText: true, aiMetadata: true });
    }
  });
});

// ─── getDocuments ─────────────────────────────────────────────────────────────

describe("getDocuments", () => {
  it("retourne un tableau vide si non authentifié", async () => {
    mockUnauthenticated();
    const result = await getDocuments(SOCIETY_ID);
    expect(result).toEqual([]);
  });

  it("retourne les documents de la société sans filtre", async () => {
    mockAuthSession(UserRole.LECTURE);
    prismaMock.document.findMany.mockResolvedValue([buildDocument()] as never);
    const result = await getDocuments(SOCIETY_ID);
    expect(result).toHaveLength(1);
  });

  it("filtre par buildingId si fourni", async () => {
    mockAuthSession(UserRole.LECTURE);
    prismaMock.document.findMany.mockResolvedValue([]);
    await getDocuments(SOCIETY_ID, { buildingId: "bld-1" });
    expect(prismaMock.document.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ buildingId: "bld-1" }),
      })
    );
  });

  it("filtre par lotId si fourni", async () => {
    mockAuthSession(UserRole.LECTURE);
    prismaMock.document.findMany.mockResolvedValue([]);
    await getDocuments(SOCIETY_ID, { lotId: "lot-1" });
    expect(prismaMock.document.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ lotId: "lot-1" }),
      })
    );
  });

  it("filtre par leaseId, tenantId et category si fournis (lignes 41-43)", async () => {
    mockAuthSession(UserRole.LECTURE);
    prismaMock.document.findMany.mockResolvedValue([]);
    await getDocuments(SOCIETY_ID, { leaseId: "lease-1", tenantId: "tenant-1", category: "bail" });
    expect(prismaMock.document.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ leaseId: "lease-1", tenantId: "tenant-1", category: "bail" }),
      })
    );
  });
});

describe("updateDocument — expiresAt fournie (ligne 80)", () => {
  it("convertit expiresAt en Date si non vide", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.document.findFirst.mockResolvedValue({
      id: DOC_ID, societyId: SOCIETY_ID, fileUrl: "https://example.com/file.pdf",
    } as never);
    prismaMock.document.updateMany.mockResolvedValue({ count: 1 } as never);

    const r = await updateDocument(SOCIETY_ID, DOC_ID, { category: "assurance", expiresAt: "2030-12-31" });
    expect(r.success).toBe(true);
    const call = prismaMock.document.updateMany.mock.calls[0][0];
    expect(call.data.expiresAt).toBeInstanceOf(Date);
  });
});

describe("deleteDocument — archivage logique", () => {
  beforeEach(() => vi.clearAllMocks());

  it("archive aussi les documents dont l'URL n'est pas une URL Supabase Storage", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { documents: ["delete"] });
    prismaMock.document.findFirst.mockResolvedValue({
      id: DOC_ID, societyId: SOCIETY_ID, fileUrl: "https://cdn.example.com/file.pdf",
    } as never);
    prismaMock.document.updateMany.mockResolvedValue({ count: 1 } as never);

    const r = await deleteDocument(SOCIETY_ID, DOC_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.document.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ deletedAt: expect.any(Date) }),
    }));
  });
});




// ─── relaunchDocumentAiReading ───────────────────────────────────────────────

describe("relaunchDocumentAiReading", () => {
  beforeEach(() => {
    runDocumentAiReading.mockReset();
    prismaMock.document.findFirst.mockResolvedValue(
      buildDocument({ aiStatus: "error", aiRetryCount: 3 }) as never
    );
    prismaMock.document.update.mockResolvedValue({} as never);
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await relaunchDocumentAiReading(SOCIETY_ID, DOC_ID);
    expect(r.success).toBe(false);
    expect(runDocumentAiReading).not.toHaveBeenCalled();
  });

  it("refuse le rôle LECTURE (GESTIONNAIRE minimum)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await relaunchDocumentAiReading(SOCIETY_ID, DOC_ID);
    expect(r.success).toBe(false);
    expect(prismaMock.document.update).not.toHaveBeenCalled();
  });

  it("refuse un document qui n'est pas en erreur", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.document.findFirst.mockResolvedValue(buildDocument({ aiStatus: "done", aiRetryCount: 0 }) as never);
    const r = await relaunchDocumentAiReading(SOCIETY_ID, DOC_ID);
    expect(r.success).toBe(false);
    expect(runDocumentAiReading).not.toHaveBeenCalled();
  });

  it("cherche le document dans la société seulement", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.document.findFirst.mockResolvedValue(null);
    const r = await relaunchDocumentAiReading(SOCIETY_ID, DOC_ID);
    expect(r.error).toBe("Document introuvable");
    expect(prismaMock.document.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: DOC_ID, societyId: SOCIETY_ID, deletedAt: null } })
    );
  });

  it("remet le compteur à zéro, journalise avec l'utilisateur et relance aussitôt", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    runDocumentAiReading.mockResolvedValue({ ok: true, summary: "Bail", tags: ["bail"], metadata: {} });
    const r = await relaunchDocumentAiReading(SOCIETY_ID, DOC_ID);
    expect(r).toEqual({ success: true, data: { summary: "Bail", tags: ["bail"] } });
    expect(prismaMock.document.update).toHaveBeenCalledWith({
      where: { id: DOC_ID },
      data: { aiRetryCount: 0, aiLastErrorAt: null },
    });
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        societyId: SOCIETY_ID,
        userId: "user-1",
        entity: "Document",
        entityId: DOC_ID,
        details: expect.objectContaining({ event: "RELAUNCH_AI_READING", previousRetryCount: 3 }),
      })
    );
    expect(runDocumentAiReading).toHaveBeenCalledWith(DOC_ID, SOCIETY_ID);
  });

  it("nouvel échec : message clair", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    runDocumentAiReading.mockResolvedValue({ ok: false, status: 500, error: "Erreur lors de l analyse" });
    const r = await relaunchDocumentAiReading(SOCIETY_ID, DOC_ID);
    expect(r.success).toBe(false);
    expect(r.error).toContain("La lecture a encore échoué");
  });
});

// ─── Revue R15 : mise à jour partielle, valeurs attendues ─────────────────────

describe("revue R15 — updateDocument partiel sous valeurs attendues", () => {
  beforeEach(() => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.document.findFirst.mockResolvedValue(buildDocument({ description: "Premier" }) as never);
    vi.mocked(createAuditLog).mockClear();
  });

  it("n'écrit que les champs envoyés, à condition qu'ils n'aient pas changé", async () => {
    prismaMock.document.updateMany.mockResolvedValue({ count: 1 } as never);
    const r = await updateDocument(SOCIETY_ID, DOC_ID, { description: "Deuxième", expected: { description: "Premier" } });
    expect(r.success).toBe(true);
    const args = prismaMock.document.updateMany.mock.calls.at(-1)![0] as { where: Record<string, unknown>; data: Record<string, unknown> };
    expect(args.data).toEqual({ description: "Deuxième" });
    expect(args.where).toEqual({ id: DOC_ID, societyId: SOCIETY_ID, deletedAt: null, AND: [{ description: "Premier" }] });
  });

  it("description attendue vide : NULL ou chaîne vide", async () => {
    prismaMock.document.updateMany.mockResolvedValue({ count: 1 } as never);
    await updateDocument(SOCIETY_ID, DOC_ID, { description: "x", expected: { description: "" } });
    const args = prismaMock.document.updateMany.mock.calls.at(-1)![0] as { where: Record<string, unknown> };
    expect(args.where.AND).toEqual([{ OR: [{ description: null }, { description: "" }] }]);
  });

  it("valeur changée ailleurs : conflit signalé, rien d'écrit ni journalisé", async () => {
    prismaMock.document.updateMany.mockResolvedValue({ count: 0 } as never);
    const r = await updateDocument(SOCIETY_ID, DOC_ID, { category: "facture", expected: { category: "bail" } });
    expect(r.success).toBe(false);
    expect(r.data).toEqual({ conflict: true });
    expect(r.error).toMatch(/modifié par ailleurs.*catégorie/);
    expect(createAuditLog).not.toHaveBeenCalled();
  });

  it("revue R17 — valeurs attendues vides : NULL accepté (tags [], catégorie « autre »)", async () => {
    prismaMock.document.updateMany.mockResolvedValue({ count: 1 } as never);
    await updateDocument(SOCIETY_ID, DOC_ID, { userTags: ["bail"], category: "bail", expected: { userTags: [], category: "autre" } });
    const args = prismaMock.document.updateMany.mock.calls.at(-1)![0] as { where: { AND: unknown[] } };
    expect(args.where.AND).toEqual([
      { OR: [{ category: null }, { category: "autre" }] },
      { OR: [{ userTags: { equals: null } }, { userTags: { isEmpty: true } }] },
    ]);
  });

  it("revue R17 — valeur attendue plus longue que les limites de saisie : acceptée", async () => {
    prismaMock.document.updateMany.mockResolvedValue({ count: 1 } as never);
    const r = await updateDocument(SOCIETY_ID, DOC_ID, { description: "Courte", expected: { description: "x".repeat(600) } });
    expect(r.success).toBe(true);
    const tooLong = await updateDocument(SOCIETY_ID, DOC_ID, { description: "x".repeat(501) });
    expect(tooLong.success).toBe(false);
  });

  it("aucun champ : refus sans écriture", async () => {
    prismaMock.document.updateMany.mockClear();
    const r = await updateDocument(SOCIETY_ID, DOC_ID, {});
    expect(r).toEqual({ success: false, error: "Aucune modification à enregistrer" });
    expect(prismaMock.document.updateMany).not.toHaveBeenCalled();
  });

  it("documents arrivant à échéance : sans texte extrait ni métadonnées IA", async () => {
    prismaMock.document.findMany.mockClear();
    prismaMock.document.findMany.mockResolvedValue([] as never);
    await getExpiringDocuments(SOCIETY_ID);
    expect(prismaMock.document.findMany.mock.calls.length).toBeGreaterThan(0);
    for (const call of prismaMock.document.findMany.mock.calls) {
      expect((call[0] as { omit: Record<string, boolean> }).omit).toEqual({ fileUrl: true, fullText: true, aiMetadata: true });
    }
  });
});

describe("Confidentialité des pièces bancaires", () => {
  it.each(["R.I.B", "mouvements bancaires"])("protège aussi les catégories historiques %s", async category => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const doc = buildDocument({ category });
    prismaMock.document.findMany.mockResolvedValue([doc] as never);
    prismaMock.document.findFirst.mockResolvedValue(doc as never);
    expect(await getDocuments(SOCIETY_ID)).toEqual([]);
    expect((await updateDocument(SOCIETY_ID, DOC_ID, { category: "autre" })).success).toBe(false);
    expect((await bulkUpdateCategory(SOCIETY_ID, [DOC_ID], "autre")).success).toBe(false);
    expect(prismaMock.document.updateMany).not.toHaveBeenCalled();
  });

  it("refuse une catégorie libre à la saisie individuelle et groupée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const category = "hors-catalogue";
    expect((await updateDocument(SOCIETY_ID, DOC_ID, { category })).error).toContain("Catégorie inconnue");
    expect((await bulkUpdateCategory(SOCIETY_ID, [DOC_ID], category)).error).toBe("Catégorie inconnue");
    expect(prismaMock.document.updateMany).not.toHaveBeenCalled();
  });

  it("réserve le classement rib et le déclassement groupé aux administrateurs", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.document.findFirst.mockResolvedValue(buildDocument() as never);
    expect((await updateDocument(SOCIETY_ID, DOC_ID, { category: "rib" })).success).toBe(false);
    prismaMock.document.findMany.mockResolvedValue([buildDocument({ versions: [{ category: "rib" }] })] as never);
    expect((await bulkUpdateCategory(SOCIETY_ID, [DOC_ID], "autre")).success).toBe(false);
    expect(prismaMock.document.updateMany).not.toHaveBeenCalled();
  });

  it("bloque le déclassement individuel et le classement groupé par un gestionnaire", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.document.findFirst.mockResolvedValue(buildDocument({ category: "rib" }) as never);
    prismaMock.document.findMany.mockResolvedValue([buildDocument()] as never);
    expect((await updateDocument(SOCIETY_ID, DOC_ID, { category: "autre" })).success).toBe(false);
    expect((await bulkUpdateCategory(SOCIETY_ID, [DOC_ID], "rib")).success).toBe(false);
    expect(prismaMock.document.updateMany).not.toHaveBeenCalled();
  });

  it("masque les échéances bancaires et remplace les liens de la GED", async () => {
    mockAuthSession(UserRole.LECTURE);
    prismaMock.document.findMany.mockResolvedValue([
      buildDocument({ id: "masque", versions: [{ category: "rib" }] }),
      buildDocument({ storagePath: "documents/society-1/bail.pdf" }),
    ] as never);
    const docs = await getDocuments(SOCIETY_ID);
    expect(docs).toHaveLength(1);
    expect(docs[0].fileUrl).toMatch(/^\/api\/storage\/view/);
    const result = await getExpiringDocuments(SOCIETY_ID);
    expect(result.expired).toMatchObject([{ id: DOC_ID }]);
    expect(result.expiringSoon).toMatchObject([{ id: DOC_ID }]);
    for (const [query] of prismaMock.document.findMany.mock.calls.slice(-2)) {
      expect(query).toMatchObject({
        omit: { fileUrl: true },
        include: { versions: { select: { category: true } } },
      });
    }
  });
});

it.each([undefined, "society-2"])("bloque les cinq actions GED si société active %s", async value => {
  mockAuthSession(UserRole.GESTIONNAIRE, undefined, { documents: ["delete"] });
  vi.clearAllMocks();
  active.value = value;
  try {
    for (const result of await Promise.all([
      reloadDocuments(SOCIETY_ID), updateDocument(SOCIETY_ID, DOC_ID, { category: "bail" }),
      deleteDocument(SOCIETY_ID, DOC_ID), bulkUpdateCategory(SOCIETY_ID, [DOC_ID], "bail"),
      relaunchDocumentAiReading(SOCIETY_ID, DOC_ID),
    ])) expect(result).toMatchObject({ success: false, error: expect.stringContaining("société active") });
    expect(prismaMock.document.findMany).not.toHaveBeenCalled();
    expect(prismaMock.document.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.document.updateMany).not.toHaveBeenCalled();
    expect(runDocumentAiReading).not.toHaveBeenCalled();
  } finally { active.value = SOCIETY_ID; }
});
