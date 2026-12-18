// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { downloadSignedDocument, findEnvelopeIdByCustomField, getEnvelopeStatus, uploadSocietyStorageFile, createAuditLog } =
  vi.hoisted(() => ({
    downloadSignedDocument: vi.fn(),
    findEnvelopeIdByCustomField: vi.fn(),
    getEnvelopeStatus: vi.fn(),
    uploadSocietyStorageFile: vi.fn(),
    createAuditLog: vi.fn().mockResolvedValue(undefined),
  }));

vi.mock("@/lib/docusign", () => ({ downloadSignedDocument, findEnvelopeIdByCustomField, getEnvelopeStatus }));
vi.mock("@/lib/society-storage", () => ({
  uploadSocietyStorageFile,
  storageViewUrl: (path: string) => `/api/storage/view?path=${encodeURIComponent(path)}`,
}));
vi.mock("@/lib/audit", () => ({ createAuditLog }));

import { archiveSignedDocument, reconcileUnattachedSignatureRequest, retryPendingSignatureWork } from "./signature-archive";

const COMPLETED = {
  id: "sig-1",
  societyId: "soc-1",
  envelopeId: "env-1",
  status: "COMPLETED",
  documentType: "BAIL",
  documentName: "Bail Dupont",
  leaseId: "lease-1",
  // Titulaire figé à l'envoi (A434) : une demande sans titulaire figé est « à classer ».
  tenantId: "tenant-1",
  createdAt: new Date("2026-12-01T10:00:00Z"),
  signedDocumentId: null,
};

describe("archiveSignedDocument (audit Codex A129)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    downloadSignedDocument.mockResolvedValue(Buffer.from("%PDF-signé"));
    uploadSocietyStorageFile.mockResolvedValue(undefined);
    prismaMock.lease.findFirst.mockResolvedValue({ id: "lease-1", lotId: "lot-1", tenantId: "tenant-1" } as never);
    prismaMock.document.create.mockResolvedValue({ id: "doc-signe" } as never);
    prismaMock.signatureRequest.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.leaseTenantHistory.findMany.mockResolvedValue([] as never);
    prismaMock.tenant.findFirst.mockResolvedValue({ id: "tenant-1" } as never);
  });

  it("télécharge le PDF signé, le stocke et le rattache comme document du bail", async () => {
    prismaMock.signatureRequest.findUnique
      .mockResolvedValueOnce(COMPLETED as never)
      .mockResolvedValueOnce({ signedDocumentId: null } as never);

    const result = await archiveSignedDocument("sig-1");

    expect(result).toEqual({ status: "archived", documentId: "doc-signe" });
    expect(downloadSignedDocument).toHaveBeenCalledWith("env-1", "combined");
    const path = uploadSocietyStorageFile.mock.calls[0][0] as string;
    expect(path).toMatch(/^documents\/soc-1\/signatures\/.*sig-1.*\.pdf$/);
    expect(prismaMock.$queryRaw).toHaveBeenCalled();
    expect(prismaMock.document.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          societyId: "soc-1",
          leaseId: "lease-1",
          lotId: "lot-1",
          tenantId: "tenant-1",
          category: "bail",
          storagePath: path,
          mimeType: "application/pdf",
        }),
      })
    );
    expect(prismaMock.signatureRequest.update).toHaveBeenCalledWith({
      where: { id: "sig-1" },
      data: expect.objectContaining({ signedDocumentId: "doc-signe", signedDocumentStoragePath: path, signedDocumentError: null }),
    });
  });

  it("est idempotent : sans effet si le document est déjà archivé", async () => {
    prismaMock.signatureRequest.findUnique.mockResolvedValueOnce({ ...COMPLETED, signedDocumentId: "doc-signe" } as never);
    const result = await archiveSignedDocument("sig-1");
    expect(result).toEqual({ status: "already", documentId: "doc-signe" });
    expect(downloadSignedDocument).not.toHaveBeenCalled();
    expect(prismaMock.document.create).not.toHaveBeenCalled();
  });

  it("ne crée pas un second document si une exécution concurrente l'a créé sous le verrou", async () => {
    prismaMock.signatureRequest.findUnique
      .mockResolvedValueOnce(COMPLETED as never)
      .mockResolvedValueOnce({ signedDocumentId: "doc-concurrent" } as never);
    const result = await archiveSignedDocument("sig-1");
    expect(result).toEqual({ status: "already", documentId: "doc-concurrent" });
    expect(prismaMock.document.create).not.toHaveBeenCalled();
  });

  it("en cas d'échec du téléchargement, compte l'essai pour la reprise", async () => {
    prismaMock.signatureRequest.findUnique.mockResolvedValueOnce(COMPLETED as never);
    downloadSignedDocument.mockImplementation(() => Promise.reject(new Error("DocuSign download error 500")));
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await archiveSignedDocument("sig-1");

    expect(result).toMatchObject({ status: "error", error: "DocuSign download error 500" });
    // Erreur du téléchargement chez DocuSign : transmise à la reprise (relecture R19).
    expect(result.status === "error" && result.docuSignError).toBeInstanceOf(Error);
    expect(prismaMock.signatureRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "sig-1", signedDocumentId: null },
      data: { signedDocumentError: "DocuSign download error 500", signedDocumentAttempts: { increment: 1 } },
    });
    expect(prismaMock.document.create).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("n'archive rien tant que la demande n'est pas signée", async () => {
    prismaMock.signatureRequest.findUnique.mockResolvedValueOnce({ ...COMPLETED, status: "DELIVERED" } as never);
    const result = await archiveSignedDocument("sig-1");
    expect(result.status).toBe("skipped");
    expect(downloadSignedDocument).not.toHaveBeenCalled();
  });
});

describe("reprise des envois non rattachés (audit Codex A127)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.signatureRequest.updateMany.mockResolvedValue({ count: 1 } as never);
  });

  it("rattache l'enveloppe retrouvée par le champ de corrélation et reprend son statut", async () => {
    findEnvelopeIdByCustomField.mockResolvedValue("env-trouvee");
    getEnvelopeStatus.mockResolvedValue({ envelopeId: "env-trouvee", status: "completed", completedDateTime: "2026-12-15T11:00:00Z" });

    const envelopeId = await reconcileUnattachedSignatureRequest({ id: "sig-1", createdAt: new Date("2026-12-15T10:00:00Z") });

    expect(envelopeId).toBe("env-trouvee");
    expect(findEnvelopeIdByCustomField).toHaveBeenCalledWith("mygestiaSignatureRequestId", "sig-1", new Date("2026-12-15T09:00:00Z"));
    expect(prismaMock.signatureRequest.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: "sig-1", envelopeId: null, status: { in: ["CREATING", "FAILED"] } },
      data: { envelopeId: "env-trouvee", status: "SENT", sendError: null, statusCheckFailures: 0, statusCheckNextAt: null, statusUnavailableSince: null },
    });
    expect(prismaMock.signatureRequest.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "COMPLETED", signedAt: new Date("2026-12-15T11:00:00Z") }),
    }));
  });

  it("passe en échec une demande restée « envoi en cours » sans enveloppe chez DocuSign", async () => {
    prismaMock.signatureRequest.findMany
      .mockResolvedValueOnce([] as never) // PDF signés à archiver
      .mockResolvedValueOnce([] as never) // envois incertains (enveloppe rattachée)
      .mockResolvedValueOnce([{ id: "sig-bloquee", status: "CREATING", createdAt: new Date("2026-12-15T08:00:00Z") }] as never);
    findEnvelopeIdByCustomField.mockResolvedValue(null);

    const summary = await retryPendingSignatureWork(new Date("2026-12-15T12:00:00Z"));

    expect(summary.markedFailed).toBe(1);
    expect(prismaMock.signatureRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "sig-bloquee", status: "CREATING", envelopeId: null },
      data: { status: "FAILED", sendError: "Envoi interrompu : aucune enveloppe DocuSign trouvée", statusUnavailableSince: null },
    });
  });
});
