// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";
import { DocuSignApiError } from "@/lib/docusign-errors";

const {
  revalidatePath,
  createAuditLog,
  checkSignatureFeature,
  createEnvelope,
  getEmbeddedSigningUrl,
  voidEnvelope,
  getEnvelopeStatus,
} = vi.hoisted(() => ({
  revalidatePath: vi.fn(),
  createAuditLog: vi.fn().mockResolvedValue(undefined),
  checkSignatureFeature: vi.fn(),
  createEnvelope: vi.fn(),
  getEmbeddedSigningUrl: vi.fn(),
  voidEnvelope: vi.fn().mockResolvedValue(undefined),
  getEnvelopeStatus: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("crypto", async original => ({ ...await original<typeof import("crypto")>(), randomUUID: vi.fn(() => "client-user-1") }));
vi.mock("@/lib/audit", () => ({ createAuditLog }));
vi.mock("@/lib/plan-limits", () => ({ checkSignatureFeature }));
vi.mock("@/lib/env", () => ({
  env: {
    AUTH_URL: "https://app.test",
    NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-key",
    SUPABASE_STORAGE_BUCKET: "documents",
  },
}));
vi.mock("@/lib/society-storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/society-storage")>()),
  downloadSocietyStorageFile: vi.fn(),
}));
vi.mock("@/lib/docusign", () => ({
  createEnvelope,
  getEmbeddedSigningUrl,
  voidEnvelope,
  getEnvelopeStatus,
}));
const { archiveSignedDocument, reconcileUnattachedSignatureRequest } = vi.hoisted(() => ({
  archiveSignedDocument: vi.fn(),
  reconcileUnattachedSignatureRequest: vi.fn(),
}));
// Relecture réelle de l'enveloppe (checkSignatureEnvelope) sur le client DocuSign simulé.
vi.mock("@/lib/signature-archive", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/signature-archive")>()),
  archiveSignedDocument,
  reconcileUnattachedSignatureRequest,
}));

import { leaseFileReference } from "@/lib/lease-file-reference";
import { downloadSocietyStorageFile } from "@/lib/society-storage";
import {
  cancelSignatureRequest,
  createSignatureRequest,
  createSignatureRequestFromUrl,
  getEmbeddedSigningUrlForRequest,
  getSignatureRequests,
  retrieveSignedDocument,
  syncSignatureStatus,
} from "./signature";

describe("signature actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    checkSignatureFeature.mockResolvedValue({ allowed: true });
    vi.mocked(downloadSocietyStorageFile).mockResolvedValue({ buffer: Buffer.from("pdf"), contentType: "application/pdf" });
    prismaMock.signatureRequest.updateMany.mockResolvedValue({ count: 0 } as never);
  });

  const OWN_SIGNED_URL =
    "https://proj.supabase.co/storage/v1/object/sign/documents/leases/society-1/123_bail.pdf?token=abc";

  describe("createSignatureRequest", () => {
    it("retourne une erreur si non authentifié", async () => {
      mockUnauthenticated();

      const result = await createSignatureRequest("society-1", {
        documentType: "BAIL",
        documentName: "Bail principal",
        documentBase64: "ZmFrZQ==",
        signerEmail: "alice@example.com",
        signerName: "Alice Durand",
      });

      expect(result).toEqual({ success: false, error: "Non authentifie" });
    });

    it("retourne le message de limitation de plan si la signature n'est pas autorisée", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      checkSignatureFeature.mockResolvedValue({
        allowed: false,
        message: "Fonctionnalité réservée au plan Enterprise",
      });

      const result = await createSignatureRequest("society-1", {
        documentType: "BAIL",
        documentName: "Bail principal",
        documentBase64: "ZmFrZQ==",
        signerEmail: "alice@example.com",
        signerName: "Alice Durand",
      });

      expect(result).toEqual({
        success: false,
        error: "Fonctionnalité réservée au plan Enterprise",
      });
      expect(createEnvelope).not.toHaveBeenCalled();
    });

    it("crée une demande embarquée, persiste l'enveloppe et retourne l'URL de signature", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      createEnvelope.mockResolvedValue("env-1");
      getEmbeddedSigningUrl.mockResolvedValue("https://sign.test/url");
      prismaMock.signatureRequest.create.mockResolvedValue({
        id: "sig-1",
      } as never);

      const result = await createSignatureRequest("society-1", {
        documentType: "BAIL",
        documentName: "Bail principal",
        documentBase64: "ZmFrZQ==",
        signerEmail: "alice@example.com",
        signerName: "Alice Durand",
        subject: "Merci de signer",
        embedded: true,
        returnUrl: "https://app.test/retour",
      });

      expect(result).toEqual({
        success: true,
        data: {
          id: "sig-1",
          signingUrl: "https://sign.test/url",
        },
      });
      expect(createEnvelope).toHaveBeenCalledWith({
        subject: "Merci de signer",
        message: undefined,
        documents: [{ contentBase64: "ZmFrZQ==", name: "Bail principal" }],
        signers: [{ email: "alice@example.com", name: "Alice Durand", clientUserId: "client-user-1" }],
        customFields: { mygestiaSignatureRequestId: "sig-1" },
      });
      expect(prismaMock.signatureRequest.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          societyId: "society-1",
          status: "CREATING",
          envelopeId: null,
          signerClientId: "client-user-1",
          signerEmail: "alice@example.com",
          signerName: "Alice Durand",
        }),
        select: { id: true },
      });
      expect(prismaMock.signatureRequest.updateMany).toHaveBeenCalledWith({
        where: { id: "sig-1", envelopeId: null, status: { in: ["CREATING", "FAILED"] } },
        data: { envelopeId: "env-1", status: "SENT", sendError: null, statusCheckFailures: 0, statusCheckNextAt: null, statusUnavailableSince: null },
      });
      expect(getEmbeddedSigningUrl).toHaveBeenCalledWith(
        "env-1",
        { email: "alice@example.com", name: "Alice Durand", clientUserId: "client-user-1" },
        "https://app.test/retour"
      );
      expect(createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          societyId: "society-1",
          userId: "user-1",
          action: "CREATE",
          entity: "SignatureRequest",
          entityId: "sig-1",
        })
      );
      expect(revalidatePath).toHaveBeenCalledWith("/baux");
      expect(revalidatePath).toHaveBeenCalledWith("/documents");
    });
  });

  describe("createSignatureRequestFromUrl", () => {
    it.each(["lease", "document"] as const)("relit la version affichée depuis la fiche du bail (%s)", async kind => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      const path = "documents/society-1/version.pdf";
      const lease = { id: "lease-1", tenantId: "t", lotId: "l", leaseFileStoragePath: kind === "lease" ? path : null };
      prismaMock.lease.findFirst.mockResolvedValue(lease as never);
      prismaMock.document.findMany.mockResolvedValue([{ id: "doc", category: "bail", storagePath: path }] as never);
      createEnvelope.mockResolvedValue("env-version");
      prismaMock.signatureRequest.create.mockResolvedValue({ id: "sig-version" } as never);
      const send = (file: string) => createSignatureRequestFromUrl("society-1", {
        documentUrl: leaseFileReference(kind, kind === "lease" ? "lease-1" : "doc", "society-1", file),
        documentName: "Bail", documentType: "BAIL", documentId: "lease-1", leaseId: "lease-1",
        signerEmail: "bob@example.com", signerName: "Bob Dupont",
      });
      expect((await send("documents/society-1/ancien.pdf")).success).toBe(false);
      expect(createEnvelope).not.toHaveBeenCalled();
      expect((await send(path)).success).toBe(true);
      expect(downloadSocietyStorageFile).toHaveBeenCalledWith(path, "society-1");
      expect(createEnvelope).toHaveBeenCalledOnce();
    });

    it("abandonne si la pièce GED change entre lecture et réservation", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      const path = "documents/society-1/bail.pdf";
      prismaMock.lease.findFirst.mockResolvedValue({ id: "lease-1", tenantId: "t", lotId: "l", leaseFileStoragePath: null } as never);
      const original = { id: "doc", category: "bail", storagePath: path };
      const replacement = { ...original, id: "v2", versionOf: "doc", storagePath: "documents/society-1/autre.pdf" };
      prismaMock.document.findMany.mockResolvedValueOnce([original] as never)
        .mockResolvedValueOnce([replacement, original] as never);
      const result = await createSignatureRequestFromUrl("society-1", {
        documentUrl: leaseFileReference("document", "doc", "society-1", path),
        documentName: "Bail", documentType: "BAIL", documentId: "lease-1", leaseId: "lease-1",
        signerEmail: "bob@example.com", signerName: "Bob Dupont",
      });
      expect(result.success).toBe(false);
      expect(createEnvelope).not.toHaveBeenCalled();
    });

    it("crée une demande depuis un fichier du stockage de la société, sans fetch de l'URL", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      prismaMock.lease.findFirst.mockResolvedValue({ id: "lease-1", leaseFileStoragePath: null } as never);

      createEnvelope.mockResolvedValue("env-url-1");
      prismaMock.signatureRequest.create.mockResolvedValue({ id: "sig-url-1" } as never);

      const result = await createSignatureRequestFromUrl("society-1", {
        documentUrl: OWN_SIGNED_URL,
        documentName: "Bail.pdf",
        documentType: "BAIL",
        documentId: "lease-1",
        signerEmail: "bob@example.com",
        signerName: "Bob Dupont",
        leaseId: "lease-1",
      });

      expect(result).toEqual({ success: true, data: { id: "sig-url-1" } });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(downloadSocietyStorageFile).toHaveBeenCalledWith("leases/society-1/123_bail.pdf", "society-1");
      expect(prismaMock.lease.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "lease-1", societyId: "society-1" } })
      );
      expect(createEnvelope).toHaveBeenCalledWith(
        expect.objectContaining({
          documents: [{ contentBase64: Buffer.from("pdf").toString("base64"), name: "Bail.pdf" }],
          signers: [{ email: "bob@example.com", name: "Bob Dupont" }],
        })
      );
      expect(revalidatePath).toHaveBeenCalledWith("/baux/lease-1");

      vi.unstubAllGlobals();
    });

    it("accepte une URL /api/storage/view de la société", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      createEnvelope.mockResolvedValue("env-url-2");
      prismaMock.signatureRequest.create.mockResolvedValue({ id: "sig-url-2" } as never);

      const result = await createSignatureRequestFromUrl("society-1", {
        documentUrl: `/api/storage/view?path=${encodeURIComponent("documents/society-1/bail.pdf")}`,
        documentName: "Bail.pdf",
        documentType: "BAIL",
        signerEmail: "bob@example.com",
        signerName: "Bob Dupont",
      });

      expect(result.success).toBe(true);
      expect(downloadSocietyStorageFile).toHaveBeenCalledWith("documents/society-1/bail.pdf", "society-1");
    });

    it("retourne une erreur si le document est inaccessible", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      vi.mocked(downloadSocietyStorageFile).mockResolvedValue(null);

      const result = await createSignatureRequestFromUrl("society-1", {
        documentUrl: "documents/society-1/missing.pdf",
        documentName: "Missing.pdf",
        documentType: "BAIL",
        signerEmail: "bob@example.com",
        signerName: "Bob Dupont",
      });

      expect(result).toEqual({ success: false, error: "Impossible de recuperer le document" });
    });

    it.each([
      ["une URL externe arbitraire", "https://evil.test/doc.pdf"],
      ["une adresse interne (SSRF)", "http://169.254.169.254/latest/meta-data/"],
      ["une URL Supabase d'un autre projet", "https://other.supabase.co/storage/v1/object/sign/documents/leases/society-1/a.pdf?token=x"],
      ["un fichier d'une autre société", "https://proj.supabase.co/storage/v1/object/sign/documents/leases/society-2/a.pdf?token=x"],
      ["une traversée de répertoire", "/api/storage/view?path=documents%2Fsociety-1%2F..%2F..%2Fdocuments%2Fsociety-2%2Fa.pdf"],
      ["un dossier non autorisé", "temp/society-1/a.pdf"],
    ])("refuse %s sans rien télécharger ni envoyer", async (_label, documentUrl) => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      const result = await createSignatureRequestFromUrl("society-1", {
        documentUrl,
        documentName: "doc.pdf",
        documentType: "AUTRE",
        signerEmail: "attacker@example.com",
        signerName: "Attaquant",
      });

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Document non autorisé/);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(downloadSocietyStorageFile).not.toHaveBeenCalled();
      expect(createEnvelope).not.toHaveBeenCalled();
      vi.unstubAllGlobals();
    });

    it("refuse un bail d'une autre société", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      prismaMock.lease.findFirst.mockResolvedValue(null);

      const result = await createSignatureRequestFromUrl("society-1", {
        documentUrl: OWN_SIGNED_URL,
        documentName: "Bail.pdf",
        documentType: "BAIL",
        leaseId: "lease-other",
        signerEmail: "bob@example.com",
        signerName: "Bob",
      });

      expect(result).toEqual({ success: false, error: "Bail introuvable ou placé dans la corbeille" });
      expect(createEnvelope).not.toHaveBeenCalled();
    });

    it("refuse un document d'une autre société", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      prismaMock.document.findFirst.mockResolvedValue(null);

      const result = await createSignatureRequestFromUrl("society-1", {
        documentUrl: OWN_SIGNED_URL,
        documentName: "Bail.pdf",
        documentType: "AUTRE",
        documentId: "doc-other",
        signerEmail: "bob@example.com",
        signerName: "Bob",
      });

      expect(result).toEqual({ success: false, error: "Document introuvable ou placé dans la corbeille" });
      expect(createEnvelope).not.toHaveBeenCalled();
    });
  });

  describe("getSignatureRequests", () => {
    it("retourne null si l'utilisateur n'a pas accès à la société", async () => {
      mockUnauthenticated();

      const result = await getSignatureRequests("society-1");

      expect(result).toBeNull();
    });

    it("retourne les demandes filtrées par statut", async () => {
      mockAuthSession(UserRole.LECTURE);
      prismaMock.signatureRequest.findMany.mockResolvedValue([
        { id: "sig-1", status: "SENT" },
      ] as never);

      const result = await getSignatureRequests("society-1", { status: "SENT" });

      expect(result).toHaveLength(1);
      expect(prismaMock.signatureRequest.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ status: "SENT" }) })
      );
    });
  });

  describe("getEmbeddedSigningUrlForRequest", () => {
    it("retourne une erreur si la demande n'a pas de signerClientId", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      prismaMock.signatureRequest.findFirst.mockResolvedValue({
        id: "sig-1",
        societyId: "society-1",
        signerClientId: null,
        status: "SENT",
      } as never);

      const result = await getEmbeddedSigningUrlForRequest(
        "society-1",
        "sig-1",
        "https://app.test/retour"
      );

      expect(result).toEqual({
        success: false,
        error: "Signature embarquee non disponible pour cette demande",
      });
      expect(getEmbeddedSigningUrl).not.toHaveBeenCalled();
    });

    it("retourne une erreur si la demande est introuvable", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      prismaMock.signatureRequest.findFirst.mockResolvedValue(null);

      const result = await getEmbeddedSigningUrlForRequest("society-1", "sig-404", "https://app.test/retour");
      expect(result).toEqual({ success: false, error: "Demande introuvable" });
    });

    it("retourne une erreur si le document a déjà été signé", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      prismaMock.signatureRequest.findFirst.mockResolvedValue({
        id: "sig-1",
        societyId: "society-1",
        signerClientId: "client-1",
        status: "COMPLETED",
        envelopeId: "env-1",
        signerEmail: "alice@example.com",
        signerName: "Alice",
      } as never);

      const result = await getEmbeddedSigningUrlForRequest("society-1", "sig-1", "https://app.test/retour");
      expect(result).toEqual({ success: false, error: "Ce document a deja ete signe" });
    });

    it("retourne l'URL de signature si la demande est valide", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      prismaMock.signatureRequest.findFirst.mockResolvedValue({
        id: "sig-1",
        societyId: "society-1",
        signerClientId: "client-1",
        status: "SENT",
        envelopeId: "env-1",
        signerEmail: "alice@example.com",
        signerName: "Alice",
      } as never);
      getEmbeddedSigningUrl.mockResolvedValue("https://sign.test/embedded");

      const result = await getEmbeddedSigningUrlForRequest("society-1", "sig-1", "https://app.test/retour");
      expect(result).toEqual({ success: true, data: { signingUrl: "https://sign.test/embedded" } });
    });

    it("accepte un chemin relatif et le transforme en URL de l'application", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      prismaMock.signatureRequest.findFirst.mockResolvedValue({
        id: "sig-1", societyId: "society-1", signerClientId: "client-1", status: "SENT",
        envelopeId: "env-1", signerEmail: "alice@example.com", signerName: "Alice",
      } as never);
      getEmbeddedSigningUrl.mockResolvedValue("https://sign.test/embedded");

      const result = await getEmbeddedSigningUrlForRequest("society-1", "sig-1", "/baux/lease-1?signed=1");
      expect(result.success).toBe(true);
      expect(getEmbeddedSigningUrl).toHaveBeenCalledWith(
        "env-1", expect.anything(), "https://app.test/baux/lease-1?signed=1"
      );
    });

    it.each([
      "https://evil.test/phishing",
      "//evil.test/phishing",
      "/\\evil.test/phishing",
      "javascript:alert(1)",
    ])("refuse l'URL de retour hors application %s", async (returnUrl) => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      const result = await getEmbeddedSigningUrlForRequest("society-1", "sig-1", returnUrl);
      expect(result).toEqual({ success: false, error: "URL de retour non autorisée" });
      expect(prismaMock.signatureRequest.findFirst).not.toHaveBeenCalled();
      expect(getEmbeddedSigningUrl).not.toHaveBeenCalled();
    });

    it("refuse un utilisateur en LECTURE", async () => {
      mockAuthSession(UserRole.LECTURE);
      const result = await getEmbeddedSigningUrlForRequest("society-1", "sig-1", "https://app.test/retour");
      expect(result.success).toBe(false);
      expect(getEmbeddedSigningUrl).not.toHaveBeenCalled();
    });
  });

  describe("cancelSignatureRequest", () => {
    it("retourne une erreur si la demande est introuvable", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      prismaMock.signatureRequest.findFirst.mockResolvedValue(null);

      const result = await cancelSignatureRequest("society-1", "sig-404");
      expect(result).toEqual({ success: false, error: "Demande introuvable" });
    });

    it("retourne une erreur si la demande est déjà finalisée", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      prismaMock.signatureRequest.findFirst.mockResolvedValue({
        id: "sig-1",
        societyId: "society-1",
        envelopeId: "env-1",
        status: "COMPLETED",
      } as never);

      const result = await cancelSignatureRequest("society-1", "sig-1");
      expect(result).toEqual({ success: false, error: "Cette demande ne peut plus etre annulee" });
    });

    it("annule une demande active et la marque VOIDED", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      prismaMock.signatureRequest.findFirst.mockResolvedValue({
        id: "sig-1",
        societyId: "society-1",
        envelopeId: "env-1",
        status: "SENT",
      } as never);
      prismaMock.signatureRequest.updateMany.mockResolvedValue({ count: 1 } as never);

      const result = await cancelSignatureRequest("society-1", "sig-1", "Demande annulée");

      expect(result).toEqual({ success: true });
      expect(voidEnvelope).toHaveBeenCalledWith("env-1", "Demande annulée");
      expect(prismaMock.signatureRequest.updateMany).toHaveBeenCalledWith({
        where: { id: "sig-1", status: { in: ["CREATING", "FAILED", "SENT", "DELIVERED"] } },
        data: expect.objectContaining({ status: "VOIDED", voidedAt: expect.any(Date), voidReason: "Demande annulée" }),
      });
      expect(createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "UPDATE",
          entity: "SignatureRequest",
          entityId: "sig-1",
          details: { action: "voided", reason: "Demande annulée" },
        })
      );
    });
  });

  describe("syncSignatureStatus", () => {
    it.each([UserRole.LECTURE, UserRole.COMPTABLE])(
      "refusée au rôle %s : ni lecture chez DocuSign, ni échec écrit, ni archivage (relecture A432)",
      async (role) => {
        mockAuthSession(role);
        const result = await syncSignatureStatus("society-1", "sig-1");
        expect(result.success).toBe(false);
        expect(result.error).toMatch(/insuffisantes|refus/i);
        expect(prismaMock.signatureRequest.findFirst).not.toHaveBeenCalled();
        expect(getEnvelopeStatus).not.toHaveBeenCalled();
        expect(prismaMock.signatureRequest.updateMany).not.toHaveBeenCalled();
        expect(archiveSignedDocument).not.toHaveBeenCalled();
      }
    );

    it("synchronise le statut completed et renseigne signedAt", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      prismaMock.signatureRequest.findFirst.mockResolvedValue({
        id: "sig-1",
        societyId: "society-1",
        envelopeId: "env-1",
        status: "SENT",
      } as never);
      getEnvelopeStatus.mockResolvedValue({
        status: "completed",
        completedDateTime: "2026-04-20T10:30:00.000Z",
      });

      prismaMock.signatureRequest.updateMany.mockResolvedValue({ count: 1 } as never);
      prismaMock.signatureRequest.findUnique.mockResolvedValue({ status: "COMPLETED", signedDocumentId: null } as never);

      const result = await syncSignatureStatus("society-1", "sig-1");

      expect(result).toEqual({
        success: true,
        data: { status: "COMPLETED" },
      });
      expect(prismaMock.signatureRequest.updateMany).toHaveBeenCalledWith({
        where: { id: "sig-1", status: { in: ["CREATING", "FAILED", "SENT", "DELIVERED"] } },
        data: expect.objectContaining({
          status: "COMPLETED",
          signedAt: new Date("2026-04-20T10:30:00.000Z"),
        }),
      });
      expect(archiveSignedDocument).toHaveBeenCalledWith("sig-1");
    });

    it("retourne une erreur générique si la BDD échoue", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      prismaMock.signatureRequest.findFirst.mockRejectedValue(new Error("DB error"));
      const result = await syncSignatureStatus("society-1", "sig-1");
      expect(result).toEqual({ success: false, error: "Erreur lors de la synchronisation" });
    });
  });

  describe("cancelSignatureRequest — erreurs", () => {
    it("retourne une erreur si rôle insuffisant", async () => {
      mockAuthSession(UserRole.LECTURE);
      const result = await cancelSignatureRequest("society-1", "sig-1");
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/insuffisantes|refus/i);
    });

    it("retourne une erreur générique si la BDD échoue", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      prismaMock.signatureRequest.findFirst.mockRejectedValue(new Error("DB connection lost"));
      const result = await cancelSignatureRequest("society-1", "sig-1");
      expect(result).toEqual({ success: false, error: "Erreur lors de l'annulation" });
    });
  });

  describe("createSignatureRequest — cloisonnement", () => {
    it("refuse un documentId qui n'appartient pas à la société", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      prismaMock.document.findFirst.mockResolvedValue(null);
      prismaMock.lease.findFirst.mockResolvedValue(null);
      const result = await createSignatureRequest("society-1", {
        documentType: "BAIL",
        documentId: "clh3x2z4k0000qh8g7z1y2v3t",
        documentName: "Bail",
        documentBase64: "ZmFrZQ==",
        signerEmail: "alice@example.com",
        signerName: "Alice",
      });
      expect(result).toEqual({ success: false, error: "Document introuvable ou placé dans la corbeille" });
      expect(createEnvelope).not.toHaveBeenCalled();
    });

    it("refuse une URL de retour hors application", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      const result = await createSignatureRequest("society-1", {
        documentType: "BAIL",
        documentName: "Bail",
        documentBase64: "ZmFrZQ==",
        signerEmail: "alice@example.com",
        signerName: "Alice",
        embedded: true,
        returnUrl: "https://evil.test/retour",
      });
      expect(result).toEqual({ success: false, error: "URL de retour non autorisée" });
      expect(createEnvelope).not.toHaveBeenCalled();
    });
  });

  describe("createSignatureRequest — branches manquantes", () => {
    it("retourne une erreur Zod si l'input est invalide (ligne 38)", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const result = await createSignatureRequest("society-1", {} as any);
      expect(result.success).toBe(false);
    });

    it("retourne succes sans signingUrl si non-embarque (ligne 95)", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      createEnvelope.mockResolvedValue("env-notemb");
      prismaMock.signatureRequest.create.mockResolvedValue({ id: "sig-notemb" } as never);
      const result = await createSignatureRequest("society-1", {
        documentType: "BAIL",
        documentName: "Bail.pdf",
        documentBase64: "ZmFrZQ==",
        signerEmail: "alice@example.com",
        signerName: "Alice",
      });
      expect(result).toEqual({ success: true, data: { id: "sig-notemb" } });
    });

    it("retourne une erreur si role LECTURE (ligne 98)", async () => {
      mockAuthSession(UserRole.LECTURE);
      const result = await createSignatureRequest("society-1", {
        documentType: "BAIL",
        documentName: "Bail.pdf",
        documentBase64: "ZmFrZQ==",
        signerEmail: "alice@example.com",
        signerName: "Alice",
      });
      expect(result.success).toBe(false);
    });

    it("retourne une erreur generique si la BDD echoue (lignes 99-100)", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      createEnvelope.mockResolvedValue("env-dberr");
      prismaMock.signatureRequest.create.mockRejectedValue(new Error("DB error"));
      const result = await createSignatureRequest("society-1", {
        documentType: "BAIL",
        documentName: "Bail.pdf",
        documentBase64: "ZmFrZQ==",
        signerEmail: "alice@example.com",
        signerName: "Alice",
      });
      expect(result).toEqual({ success: false, error: "Erreur lors de la création de la demande de signature" });
    });
  });

  describe("createSignatureRequestFromUrl — branches manquantes", () => {
    it("retourne une erreur si plan non autorise (ligne 126)", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      checkSignatureFeature.mockResolvedValue({ allowed: false, message: "Plan insuffisant" });
      const result = await createSignatureRequestFromUrl("society-1", {
        documentUrl: "https://storage.test/doc.pdf",
        documentName: "doc.pdf",
        documentType: "BAIL",
        signerEmail: "alice@example.com",
        signerName: "Alice",
      });
      expect(result).toEqual({ success: false, error: "Plan insuffisant" });
    });

    it("retourne une erreur si non authentifie (ligne 173)", async () => {
      mockUnauthenticated();
      const result = await createSignatureRequestFromUrl("society-1", {
        documentUrl: "https://storage.test/doc.pdf",
        documentName: "doc.pdf",
        documentType: "BAIL",
        signerEmail: "alice@example.com",
        signerName: "Alice",
      });
      expect(result).toEqual({ success: false, error: "Non authentifie" });
    });

    it("retourne une erreur si role LECTURE (ligne 174)", async () => {
      mockAuthSession(UserRole.LECTURE);
      const result = await createSignatureRequestFromUrl("society-1", {
        documentUrl: "https://storage.test/doc.pdf",
        documentName: "doc.pdf",
        documentType: "BAIL",
        signerEmail: "alice@example.com",
        signerName: "Alice",
      });
      expect(result.success).toBe(false);
    });

    it("retourne une erreur generique si la BDD echoue (lignes 175-176)", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      createEnvelope.mockResolvedValue("env-url-dberr");
      prismaMock.signatureRequest.create.mockRejectedValue(new Error("DB error"));
      const result = await createSignatureRequestFromUrl("society-1", {
        documentUrl: OWN_SIGNED_URL,
        documentName: "doc.pdf",
        documentType: "BAIL",
        signerEmail: "alice@example.com",
        signerName: "Alice",
      });
      expect(result).toEqual({ success: false, error: "Erreur lors de la création de la demande de signature" });
    });
  });

  describe("getEmbeddedSigningUrlForRequest — branches manquantes", () => {
    it("retourne une erreur si non authentifie (ligne 227)", async () => {
      mockUnauthenticated();
      const result = await getEmbeddedSigningUrlForRequest("society-1", "sig-1", "https://app.test/retour");
      expect(result).toEqual({ success: false, error: "Non authentifie" });
    });

    it("retourne une erreur generique si la BDD echoue (lignes 229-230)", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE);
      prismaMock.signatureRequest.findFirst.mockRejectedValue(new Error("DB error"));
      const result = await getEmbeddedSigningUrlForRequest("society-1", "sig-1", "https://app.test/retour");
      expect(result).toEqual({ success: false, error: "Impossible d'obtenir l'URL de signature" });
    });
  });

  describe("cancelSignatureRequest — non authentifie", () => {
    it("retourne une erreur si non authentifie (ligne 273)", async () => {
      mockUnauthenticated();
      const result = await cancelSignatureRequest("society-1", "sig-1");
      expect(result).toEqual({ success: false, error: "Non authentifie" });
    });
  });

  describe("syncSignatureStatus — branches manquantes", () => {
    it("retourne une erreur si non authentifie (ligne 313)", async () => {
      mockUnauthenticated();
      const result = await syncSignatureStatus("society-1", "sig-1");
      expect(result).toEqual({ success: false, error: "Non authentifie" });
    });

    it("retourne une erreur si pas de membership (ligne 314)", async () => {
      mockAuthSession(UserRole.LECTURE);
      prismaMock.userSociety.findUnique.mockResolvedValue(null as never);
      const result = await syncSignatureStatus("society-1", "sig-1");
      expect(result.success).toBe(false);
    });
  });

  describe("getEmbeddedSigningUrlForRequest — ForbiddenError (ligne 228)", () => {
    it("retourne une erreur si pas de membership (ligne 228)", async () => {
      mockAuthSession(UserRole.LECTURE);
      prismaMock.userSociety.findUnique.mockResolvedValue(null as never);
      const result = await getEmbeddedSigningUrlForRequest("society-1", "sig-1", "https://app.test/retour");
      expect(result.success).toBe(false);
    });
  });

});

// ─── Audit Codex A127 / A128 / A129 ──────────────────────────────────────────

describe("signature — enregistrement avant envoi et verrou par document", () => {
  const OWN_URL = "https://proj.supabase.co/storage/v1/object/sign/documents/leases/society-1/123_bail.pdf?token=abc";
  const leaseInput = {
    documentUrl: OWN_URL,
    documentName: "Bail.pdf",
    documentType: "BAIL" as const,
    documentId: "lease-1",
    leaseId: "lease-1",
    signerEmail: "bob@example.com",
    signerName: "Bob Dupont",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    checkSignatureFeature.mockResolvedValue({ allowed: true });
    vi.mocked(downloadSocietyStorageFile).mockResolvedValue({ buffer: Buffer.from("pdf"), contentType: "application/pdf" });
    prismaMock.lease.findFirst.mockResolvedValue({ id: "lease-1", leaseFileStoragePath: null } as never);
    prismaMock.signatureRequest.findFirst.mockResolvedValue(null);
    prismaMock.signatureRequest.updateMany.mockResolvedValue({ count: 1 } as never);
  });

  it("A127 : la demande est enregistrée (CREATING) AVANT l'envoi à DocuSign, puis rattachée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const order: string[] = [];
    prismaMock.signatureRequest.create.mockImplementation((async () => {
      order.push("create");
      return { id: "sig-a127" };
    }) as never);
    createEnvelope.mockImplementation(async () => {
      order.push("envoi");
      return "env-a127";
    });

    const result = await createSignatureRequestFromUrl("society-1", leaseInput);

    expect(result).toEqual({ success: true, data: { id: "sig-a127" } });
    expect(order).toEqual(["create", "envoi"]);
    expect(createEnvelope).toHaveBeenCalledWith(
      expect.objectContaining({ customFields: { mygestiaSignatureRequestId: "sig-a127" } })
    );
    expect(prismaMock.signatureRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "sig-a127", envelopeId: null, status: { in: ["CREATING", "FAILED"] } },
      data: { envelopeId: "env-a127", status: "SENT", sendError: null, statusCheckFailures: 0, statusCheckNextAt: null, statusUnavailableSince: null },
    });
  });

  it("A127 / A432 : un refus certain de DocuSign (4xx) marque la demande « échec » au lieu de la perdre", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.signatureRequest.create.mockResolvedValue({ id: "sig-ko" } as never);
    createEnvelope.mockImplementation(() => Promise.reject(new DocuSignApiError("DocuSign 400", 400)));

    const result = await createSignatureRequestFromUrl("society-1", leaseInput);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Échec de l'envoi/);
    expect(prismaMock.signatureRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "sig-ko", status: "CREATING", envelopeId: null },
      data: { status: "FAILED", sendError: "DocuSign 400" },
    });
  });

  it("A432 : un résultat indéterminé (5xx, coupure) conserve la réservation « envoi en cours »", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.signatureRequest.create.mockResolvedValue({ id: "sig-incertaine" } as never);
    createEnvelope.mockImplementation(() => Promise.reject(new DocuSignApiError("DocuSign 503", 503)));

    const result = await createSignatureRequestFromUrl("society-1", leaseInput);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/n'a pas été reçue/);
    expect(prismaMock.signatureRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "sig-incertaine", status: "CREATING", envelopeId: null },
      data: { sendError: expect.stringMatching(/^Réponse de DocuSign non reçue : envoi à confirmer/) },
    });
    expect(prismaMock.signatureRequest.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) })
    );
  });

  it("A128 : verrouille le bail et renvoie la demande en cours sans créer de seconde enveloppe", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.signatureRequest.findFirst.mockResolvedValue({
      id: "sig-en-cours",
      signerName: "Bob Dupont",
      createdAt: new Date("2026-12-15T10:00:00Z"),
    } as never);

    const result = await createSignatureRequestFromUrl("society-1", leaseInput);

    expect(prismaMock.$queryRaw).toHaveBeenCalled();
    const lockSql = (prismaMock.$queryRaw.mock.calls[0][0] as unknown as string[]).join("?");
    expect(lockSql).toMatch(/FOR NO KEY UPDATE/);
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({ id: "sig-en-cours", alreadyPending: true });
    expect(result.data?.message).toMatch(/déjà en cours/);
    expect(prismaMock.signatureRequest.create).not.toHaveBeenCalled();
    expect(createEnvelope).not.toHaveBeenCalled();
  });

  it("A128 : deux demandes simultanées pour le même bail ne créent qu'une enveloppe", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    // Base simulée : la transaction est sérialisée par le verrou du bail, la
    // seconde voit la demande enregistrée par la première.
    const rows: Array<{ id: string; signerName: string; createdAt: Date }> = [];
    let queue = Promise.resolve();
    prismaMock.$transaction.mockImplementation(((fn: (tx: typeof prismaMock) => Promise<unknown>) => {
      const run = queue.then(() => fn(prismaMock));
      queue = run.then(() => undefined, () => undefined);
      return run;
    }) as never);
    prismaMock.signatureRequest.findFirst.mockImplementation((async () => rows[0] ?? null) as never);
    prismaMock.signatureRequest.create.mockImplementation((async () => {
      const row = { id: `sig-${rows.length + 1}`, signerName: "Bob Dupont", createdAt: new Date() };
      rows.push(row);
      return { id: row.id };
    }) as never);
    createEnvelope.mockResolvedValue("env-unique");

    const [a, b] = await Promise.all([
      createSignatureRequestFromUrl("society-1", leaseInput),
      createSignatureRequestFromUrl("society-1", leaseInput),
    ]);

    expect(createEnvelope).toHaveBeenCalledTimes(1);
    expect(rows).toHaveLength(1);
    expect([a.data?.alreadyPending, b.data?.alreadyPending].filter(Boolean)).toHaveLength(1);
  });

  it("A129 : « Récupérer le document signé » archive le PDF d'une demande signée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.signatureRequest.findFirst.mockResolvedValue({ id: "sig-1", status: "COMPLETED", leaseId: "lease-1" } as never);
    archiveSignedDocument.mockResolvedValue({ status: "archived", documentId: "doc-signe" });

    const result = await retrieveSignedDocument("society-1", "sig-1");

    expect(result).toEqual({ success: true, data: { documentId: "doc-signe" } });
    expect(archiveSignedDocument).toHaveBeenCalledWith("sig-1");
    expect(prismaMock.signatureRequest.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "sig-1", societyId: "society-1" } })
    );
  });

  it("A129 : refuse la récupération d'une demande non signée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.signatureRequest.findFirst.mockResolvedValue({ id: "sig-1", status: "SENT", leaseId: null } as never);
    const result = await retrieveSignedDocument("society-1", "sig-1");
    expect(result).toEqual({ success: false, error: "Le document n'est pas encore signé" });
    expect(archiveSignedDocument).not.toHaveBeenCalled();
  });
});
