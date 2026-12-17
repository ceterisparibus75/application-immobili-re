import { describe, it, expect, vi, beforeEach } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

const { runDocumentAiReading } = vi.hoisted(() => ({ runDocumentAiReading: vi.fn() }));
const { scheduleDocumentAiReading } = vi.hoisted(() => ({ scheduleDocumentAiReading: vi.fn() }));
vi.mock("@/lib/document-ai-trigger", () => ({ scheduleDocumentAiReading }));
vi.mock("@/lib/document-ai-reading", () => ({
  runDocumentAiReading,
  DOCUMENT_AI_READING_FAILED: "Erreur lors de l analyse",
}));

import { updateDocument, deleteDocument, getDocuments, reloadDocuments, createDocumentVersion, relaunchDocumentAiReading } from "./document";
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
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.document.findFirst.mockResolvedValue(null);
    const r = await deleteDocument(SOCIETY_ID, DOC_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Document introuvable");
  });

  it("archive le document en base et crée un audit log", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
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

  it("ne supprime pas le fichier physique lors de l'archivage", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await deleteDocument(SOCIETY_ID, DOC_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.document.delete).not.toHaveBeenCalled();
  });

  it("retourne une erreur générique si la BDD échoue dans deleteDocument", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.document.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const r = await deleteDocument(SOCIETY_ID, DOC_ID);
    expect(r).toEqual({ success: false, error: "Erreur lors de la suppression" });
  });
});

// ─── Revue R13 : écritures conditionnées, relecture explicite ─────────────────

describe("revue R13 — updateDocument / deleteDocument écrivent sous condition", () => {
  beforeEach(() => {
    mockAuthSession(UserRole.GESTIONNAIRE);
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
    mockAuthSession(UserRole.GESTIONNAIRE);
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

// ─── createDocumentVersion ───────────────────────────────────────────────────

describe("createDocumentVersion — analyse automatique (décision du 16/12/2026)", () => {
  beforeEach(() => {
    scheduleDocumentAiReading.mockReset();
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.document.findFirst.mockResolvedValue(buildDocument({ versionNumber: 1, versions: [] }) as never);
    prismaMock.document.create.mockImplementation((async ({ data }: { data: { aiStatus: string | null } }) => ({ id: "doc-v2", versionNumber: 2, aiStatus: data.aiStatus })) as never);
  });

  it("image : version « pending » et lecture IA lancée", async () => {
    const r = await createDocumentVersion(SOCIETY_ID, DOC_ID, {
      fileName: "scan.png", storagePath: `documents/${SOCIETY_ID}/versions/1_scan.png`, mimeType: "image/png",
    });
    expect(r.success).toBe(true);
    expect((prismaMock.document.create.mock.calls[0][0] as { data: { aiStatus: string } }).data.aiStatus).toBe("pending");
    expect(scheduleDocumentAiReading).toHaveBeenCalledWith("doc-v2", "createDocumentVersion.analyze");
  });

  it("format non lisible : pas de lecture", async () => {
    await createDocumentVersion(SOCIETY_ID, DOC_ID, {
      fileName: "notes.txt", storagePath: `documents/${SOCIETY_ID}/versions/1_notes.txt`, mimeType: "text/plain",
    });
    expect(scheduleDocumentAiReading).not.toHaveBeenCalled();
  });
});

describe("createDocumentVersion — chemin et URL contrôlés", () => {
  const parent = buildDocument({
    versionNumber: 1,
    versions: [],
    buildingId: null,
    lotId: null,
    leaseId: null,
    tenantId: null,
  });

  beforeEach(() => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.document.findFirst.mockResolvedValue(parent as never);
    prismaMock.document.create.mockResolvedValue({ id: "doc-v2" } as never);
  });

  it("refuse un chemin rangé sous une autre société", async () => {
    const r = await createDocumentVersion(SOCIETY_ID, DOC_ID, {
      fileName: "bail.pdf",
      fileUrl: "https://evil.example/phish",
      storagePath: "documents/society-2/versions/1_bail.pdf",
    });
    expect(r).toEqual({ success: false, error: "Chemin de fichier invalide" });
    expect(prismaMock.document.create).not.toHaveBeenCalled();
  });

  it("refuse un chemin hors du dossier documents", async () => {
    const r = await createDocumentVersion(SOCIETY_ID, DOC_ID, {
      fileName: "bail.pdf",
      fileUrl: "x",
      storagePath: "documents/society-1/../../logos/society-2/logo.png",
    });
    expect(r.success).toBe(false);
    expect(prismaMock.document.create).not.toHaveBeenCalled();
  });

  it("crée la version avec une URL dérivée du chemin, jamais celle du client", async () => {
    const r = await createDocumentVersion(SOCIETY_ID, DOC_ID, {
      fileName: "bail.pdf",
      fileUrl: "https://evil.example/phish",
      storagePath: "documents/society-1/versions/1_bail.pdf",
    });
    expect(r).toEqual({ success: true, data: { id: "doc-v2", versionNumber: 2 } });
    expect(prismaMock.document.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        storagePath: "documents/society-1/versions/1_bail.pdf",
        fileUrl: "/api/storage/view?path=documents%2Fsociety-1%2Fversions%2F1_bail.pdf",
        versionNumber: 2,
      }),
    });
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
