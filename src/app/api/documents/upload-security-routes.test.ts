import { leaseFileReference } from "@/lib/lease-file-reference";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requireActiveSocietyRouteContext, createAuditLog, createClient } = vi.hoisted(() => ({
  requireActiveSocietyRouteContext: vi.fn(),
  createAuditLog: vi.fn(),
  createClient: vi.fn(),
}));

vi.mock("@/lib/api-society", () => ({
  requireActiveSocietyRouteContext,
}));

vi.mock("@/lib/audit", () => ({
  createAuditLog,
}));

vi.mock("@/lib/env", () => ({ env: process.env }));

vi.mock("@supabase/supabase-js", () => ({
  createClient,
}));

import { POST as registerDocument } from "./register/route";
import { POST as createTusUpload } from "../storage/tus-create/route";
import { POST as uploadStream } from "./upload-stream/route";

const SOCIETY_CONTEXT = {
  societyId: "society-1",
  userId: "user-1",
};

function jsonRequest(url: string, body: unknown): Request {
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("document upload route security", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "x".repeat(120);
    process.env.SUPABASE_STORAGE_BUCKET = "documents";
    process.env.AUTH_URL = "http://localhost:3000";
    process.env.CRON_SECRET = "test-cron";

    requireActiveSocietyRouteContext.mockResolvedValue(SOCIETY_CONTEXT);
    createAuditLog.mockResolvedValue(undefined);
    // Entités de rattachement : de la société active par défaut.
    prismaMock.building.findFirst.mockResolvedValue({ id: "building-1" } as never);
    prismaMock.lot.findFirst.mockResolvedValue({ id: "lot-1" } as never);
    prismaMock.lease.findFirst.mockResolvedValue({ id: "lease-1" } as never);
    prismaMock.tenant.findFirst.mockResolvedValue({ id: "tenant-1" } as never);
    createClient.mockReturnValue({
      storage: {
        from: vi.fn().mockReturnValue({
          download: vi.fn().mockResolvedValue({ data: { size: 1024, arrayBuffer: async () => new ArrayBuffer(1024) } }),
          createSignedUrl: vi.fn().mockResolvedValue({
            data: { signedUrl: "https://signed.example/document.pdf" },
          }),
        }),
      },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, {
        status: 201,
        headers: { Location: "/storage/v1/upload/resumable/abc123" },
      })
    );
  });

  it.each([undefined, "society-2"])("refuse avant stockage si formulaire %s", async societyId => {
    const response = await createTusUpload(jsonRequest("http://localhost/api/storage/tus-create", {
      societyId, filename: "bail.pdf", mimeType: "application/pdf", fileSize: 1024, entityFolder: "general",
    }) as never);
    expect(response.status).toBe(409);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("refuse une session TUS avec extension incoherente", async () => {
    const response = await createTusUpload(
      jsonRequest("http://localhost/api/storage/tus-create", {
        filename: "payload.exe",
        mimeType: "application/pdf",
        fileSize: 1024,
        societyId: "society-1",
        entityFolder: "general",
      }) as never
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error).toBe("L'extension du fichier ne correspond pas au type déclaré");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("refuse une session TUS avec dossier de destination traversant", async () => {
    const response = await createTusUpload(
      jsonRequest("http://localhost/api/storage/tus-create", {
        filename: "bail.pdf",
        mimeType: "application/pdf",
        fileSize: 1024,
        societyId: "society-1",
        entityFolder: "../../secret",
      }) as never
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error).toBe("Dossier cible invalide");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("refuse l'enregistrement d'un document hors societe active", async () => {
    const response = await registerDocument(
      jsonRequest("http://localhost/api/documents/register", {
        fileName: "bail.pdf",
        fileSize: 1024,
        mimeType: "application/pdf",
        storagePath: "documents/other-society/general/1_bail.pdf",
      }) as never
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error).toBe("Chemin de stockage invalide");
    expect(prismaMock.document.create).not.toHaveBeenCalled();
  });

  it("enregistre un document TUS valide avec le MIME normalise", async () => {
    prismaMock.document.create.mockResolvedValue({ id: "doc-1" } as never);

    const response = await registerDocument(
      jsonRequest("http://localhost/api/documents/register", {
        fileName: "bail.pdf",
        fileSize: 1024,
        mimeType: "Application/PDF",
        storagePath: "documents/society-1/general/1_bail.pdf",
      }) as never
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.document.id).toBe("doc-1");
    expect(prismaMock.document.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          mimeType: "application/pdf",
          aiStatus: "pending",
          societyId: "society-1",
        }),
      })
    );
  });

  it("rattache un PDF de bail déposé sur un locataire à son bail actif", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      { id: "lease-1", lotId: "lot-1", tenantId: "tenant-1", leaseFileUrl: null },
    ] as never);
    prismaMock.document.create.mockResolvedValue({ id: "doc-1" } as never);
    prismaMock.lease.update.mockResolvedValue({ id: "lease-1" } as never);

    const response = await registerDocument(
      jsonRequest("http://localhost/api/documents/register", {
        fileName: "bail.pdf",
        fileSize: 1024,
        mimeType: "application/pdf",
        storagePath: "documents/society-1/tenants/tenant-1/1_bail.pdf",
        category: "bail",
        tenantId: "tenant-1",
      }) as never
    );

    expect(response.status).toBe(200);
    expect(prismaMock.document.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          category: "bail",
          tenantId: "tenant-1",
          leaseId: "lease-1",
          lotId: "lot-1",
        }),
      })
    );
    expect(prismaMock.lease.update).toHaveBeenCalledWith({
      where: { id: "lease-1" },
      data: {
        leaseFileUrl: "documents/society-1/tenants/tenant-1/1_bail.pdf",
        leaseFileStoragePath: "documents/society-1/tenants/tenant-1/1_bail.pdf",
      },
    });
  });

  it("remplace le PDF du bail lors d'un upload explicite depuis la fiche bail", async () => {
    prismaMock.lease.findFirst.mockResolvedValue({
      id: "lease-1",
      lotId: "lot-1",
      tenantId: "tenant-1",
      leaseFileUrl: "https://existing.example/bail.pdf",
    } as never);
    prismaMock.document.create.mockResolvedValue({ id: "doc-1" } as never);
    prismaMock.lease.update.mockResolvedValue({ id: "lease-1" } as never);

    const response = await registerDocument(
      jsonRequest("http://localhost/api/documents/register", {
        fileName: "bail-remplacement.pdf",
        fileSize: 1024,
        mimeType: "application/pdf",
        storagePath: "documents/society-1/leases/lease-1/2_bail-remplacement.pdf",
        category: "bail",
        leaseId: "lease-1",
        syncLeasePdf: true,
      }) as never
    );

    expect(response.status).toBe(200);
    const reference = leaseFileReference("lease", "lease-1", "society-1",
      "documents/society-1/leases/lease-1/2_bail-remplacement.pdf");
    expect(await response.json()).toMatchObject({ leaseFileUrl: reference, document: { fileUrl: reference } });
    expect(prismaMock.document.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          category: "bail",
          tenantId: "tenant-1",
          leaseId: "lease-1",
          lotId: "lot-1",
        }),
      })
    );
    expect(prismaMock.lease.update).toHaveBeenCalledWith({
      where: { id: "lease-1" },
      data: {
        leaseFileUrl: "documents/society-1/leases/lease-1/2_bail-remplacement.pdf",
        leaseFileStoragePath: "documents/society-1/leases/lease-1/2_bail-remplacement.pdf",
      },
    });
  });

  it("rattache un état des lieux déposé sur un locataire à son bail actif sans remplacer le PDF du bail", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      { id: "lease-1", lotId: "lot-1", tenantId: "tenant-1", leaseFileUrl: null },
    ] as never);
    prismaMock.document.create.mockResolvedValue({ id: "doc-1" } as never);

    const response = await registerDocument(
      jsonRequest("http://localhost/api/documents/register", {
        fileName: "etat-des-lieux.pdf",
        fileSize: 1024,
        mimeType: "application/pdf",
        storagePath: "documents/society-1/tenants/tenant-1/1_etat-des-lieux.pdf",
        category: "etat_des_lieux",
        tenantId: "tenant-1",
      }) as never
    );

    expect(response.status).toBe(200);
    expect(prismaMock.document.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          category: "etat_des_lieux",
          tenantId: "tenant-1",
          leaseId: "lease-1",
          lotId: "lot-1",
        }),
      })
    );
    expect(prismaMock.lease.update).not.toHaveBeenCalled();
  });

  it("rattache un état des lieux déposé sur un lot à son bail actif", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      { id: "lease-1", lotId: "lot-1", tenantId: "tenant-1", leaseFileUrl: "https://existing.example/bail.pdf" },
    ] as never);
    prismaMock.document.create.mockResolvedValue({ id: "doc-1" } as never);

    const response = await registerDocument(
      jsonRequest("http://localhost/api/documents/register", {
        fileName: "etat-des-lieux.pdf",
        fileSize: 1024,
        mimeType: "application/pdf",
        storagePath: "documents/society-1/lots/lot-1/1_etat-des-lieux.pdf",
        category: "etat_des_lieux",
        lotId: "lot-1",
      }) as never
    );

    expect(response.status).toBe(200);
    expect(prismaMock.document.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          category: "etat_des_lieux",
          tenantId: "tenant-1",
          leaseId: "lease-1",
          lotId: "lot-1",
        }),
      })
    );
  });

  it("refuse l'enregistrement TUS rattaché à un locataire d'une autre société", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(null);

    const response = await registerDocument(
      jsonRequest("http://localhost/api/documents/register", {
        fileName: "bail.pdf",
        fileSize: 1024,
        mimeType: "application/pdf",
        storagePath: "documents/society-1/general/1700000000000_bail.pdf",
        tenantId: "tenant-autre-societe",
      }) as never
    );

    expect(response.status).toBe(404);
    expect(prismaMock.tenant.findFirst).toHaveBeenCalledWith({
      where: { id: "tenant-autre-societe", societyId: "society-1" },
      select: { id: true },
    });
    expect(prismaMock.document.create).not.toHaveBeenCalled();
  });

  it.each([
    ["x-building-id", "building"],
    ["x-lot-id", "lot"],
    ["x-lease-id", "lease"],
    ["x-tenant-id", "tenant"],
  ] as const)("upload-stream refuse un en-tête %s d'une autre société", async (header, model) => {
    prismaMock[model].findFirst.mockResolvedValue(null as never);
    const upload = vi.fn();
    createClient.mockReturnValue({ storage: { from: vi.fn(() => ({ upload })) } });

    const response = await uploadStream(
      new Request("http://localhost/api/documents/upload-stream", {
        method: "POST",
        headers: {
          "content-type": "application/pdf",
          "x-filename": "bail.pdf",
          "x-filesize": "1024",
          "x-entity-type": model === "building" ? "building" : model,
          [header]: "id-autre-societe",
        },
        body: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
      }) as never
    );

    expect(response.status).toBe(404);
    expect(upload).not.toHaveBeenCalled();
    expect(prismaMock.document.create).not.toHaveBeenCalled();
  });
});
