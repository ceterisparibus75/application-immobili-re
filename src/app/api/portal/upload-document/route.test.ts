// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { getPortalSession, resolvePortalTenant, notifyRecipientsOnce, storage } = vi.hoisted(() => ({
  getPortalSession: vi.fn(),
  resolvePortalTenant: vi.fn(),
  notifyRecipientsOnce: vi.fn(),
  storage: {
    upload: vi.fn(),
    remove: vi.fn(),
  },
}));

vi.mock("@/lib/portal-auth", () => ({ getPortalSession }));
vi.mock("@/lib/portal-tenant", () => ({ resolvePortalTenant }));
vi.mock("@/lib/notifications-internal", () => ({ notifyRecipientsOnce }));
vi.mock("@/lib/after-response", () => ({ runAfterResponse: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ storage: { from: vi.fn(() => storage) } })),
}));

import { POST } from "./route";

const PDF = "%PDF-1.7\n%justificatif";

function formRequest(file: File) {
  const form = new FormData();
  form.append("file", file);
  return new Request("http://localhost/api/portal/upload-document", {
    method: "POST",
    body: form,
  }) as never;
}
const pdfFile = () =>
  new File([new TextEncoder().encode(PDF)], "justificatif domicile.pdf", { type: "application/pdf" });

describe("POST /api/portal/upload-document", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
    getPortalSession.mockResolvedValue({ tenantId: "tenant-1", email: "tenant@test.fr" });
    resolvePortalTenant.mockResolvedValue({ tenantId: "tenant-1", societyId: "soc-1", email: "tenant@test.fr" });
    storage.upload.mockResolvedValue({ data: {}, error: null });
    storage.remove.mockResolvedValue({ data: [{}], error: null });
    prismaMock.lease.findMany.mockResolvedValue([{ id: "lease-1", lotId: "lot-1" }] as never);
    prismaMock.document.create.mockResolvedValue({ id: "doc-1" } as never);
    prismaMock.tenant.findFirst.mockResolvedValue({
      entityType: "PERSONNE_PHYSIQUE",
      companyName: null,
      firstName: "Jeanne",
      lastName: "Martin",
    } as never);
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-a" }, { userId: "user-b" }] as never);
    notifyRecipientsOnce.mockResolvedValue(2);
  });

  it("rejette un PDF déclaré dont les magic bytes ne sont pas ceux d'un PDF", async () => {
    const response = await POST(
      formRequest(new File([new TextEncoder().encode("not a pdf")], "attestation.pdf", { type: "application/pdf" }))
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error.code).toBe("BAD_REQUEST");
    expect(body.error.message).toContain("contenu du fichier");
  });

  it("A216 — le stockage refuse le fichier : erreur avec message, aucune fiche ni notification", async () => {
    storage.upload.mockResolvedValue({ data: null, error: { message: "Bucket plein" } });

    const response = await POST(formRequest(pdfFile()));
    const body = await response.json();

    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(body.error.message).toMatch(/n'a pas pu être enregistré/);
    expect(body.data).toBeUndefined();
    expect(prismaMock.document.create).not.toHaveBeenCalled();
    expect(notifyRecipientsOnce).not.toHaveBeenCalled();
  });

  it("A216 — stockage non configuré : erreur, jamais un faux succès", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    const response = await POST(formRequest(pdfFile()));

    expect(response.status).toBe(503);
    expect((await response.json()).error.message).toMatch(/n'a pas été envoyé/);
    expect(prismaMock.document.create).not.toHaveBeenCalled();
  });

  it("A217 — crée la fiche Document du locataire et de son bail, puis notifie les gestionnaires", async () => {
    const response = await POST(formRequest(pdfFile()));
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(body.data.document.id).toBe("doc-1");
    expect(prismaMock.portalDocumentGrant.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      tenantId: "tenant-1", societyId: "soc-1", email: "tenant@test.fr", documentId: "doc-1", versionId: "doc-1",
    }) });

    const created = prismaMock.document.create.mock.calls[0][0];
    expect(created.data).toMatchObject({
      societyId: "soc-1",
      tenantId: "tenant-1",
      leaseId: "lease-1",
      lotId: "lot-1",
      category: "transmis_locataire",
      fileName: "justificatif domicile.pdf",
      mimeType: "application/pdf",
      aiStatus: "pending",
    });
    const path = String(created.data.storagePath);
    expect(path).toMatch(/^portal\/soc-1\/tenant-1\/\d+-justificatif_domicile\.pdf$/);
    expect(created.data.fileUrl).toBe(path);
    expect(storage.upload.mock.calls[0][0]).toBe(path);

    // Baux du locataire de la session uniquement (société, non supprimés, en cours).
    expect(prismaMock.lease.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: "tenant-1", societyId: "soc-1", deletedAt: null, status: "EN_COURS" },
      })
    );
    expect(prismaMock.userSociety.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { societyId: "soc-1", role: { in: ["ADMIN_SOCIETE", "GESTIONNAIRE"] } } })
    );
    expect(notifyRecipientsOnce).toHaveBeenCalledWith(
      expect.objectContaining({
        societyId: "soc-1",
        userIds: ["user-a", "user-b"],
        type: "DOCUMENT_RECEIVED",
        link: "/documents?tenantId=tenant-1&documentId=doc-1",
      })
    );
    expect(notifyRecipientsOnce.mock.calls[0][0].message).toContain("Jeanne Martin");
  });

  it("A217 — plusieurs baux en cours : rattachement au seul locataire", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      { id: "lease-1", lotId: "lot-1" },
      { id: "lease-2", lotId: "lot-2" },
    ] as never);

    await POST(formRequest(pdfFile()));

    const created = prismaMock.document.create.mock.calls[0][0];
    expect(created.data.tenantId).toBe("tenant-1");
    expect(created.data.leaseId).toBeNull();
    expect(created.data.lotId).toBeNull();
  });

  it("A217 — la création de la fiche échoue : le fichier est retiré du stockage", async () => {
    prismaMock.document.create.mockRejectedValue(new Error("base indisponible"));

    const response = await POST(formRequest(pdfFile()));

    expect(response.status).toBe(500);
    expect((await response.json()).error.message).toMatch(/n'a pas pu être enregistré/);
    const uploadedPath = storage.upload.mock.calls[0][0];
    expect(storage.remove).toHaveBeenCalledWith([uploadedPath]);
    expect(notifyRecipientsOnce).not.toHaveBeenCalled();
  });

  it("A217 — un échec de notification ne fait pas échouer le dépôt enregistré", async () => {
    notifyRecipientsOnce.mockRejectedValue(new Error("enum absente"));

    const response = await POST(formRequest(pdfFile()));

    expect(response.status).toBe(201);
    expect(storage.remove).not.toHaveBeenCalled();
  });
});
