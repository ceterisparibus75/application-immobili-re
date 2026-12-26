import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requirePortalAuth } = vi.hoisted(() => ({
  requirePortalAuth: vi.fn(),
}));

const mockDownload = vi.hoisted(() => vi.fn());
const mockFrom = vi.hoisted(() => vi.fn(() => ({ download: mockDownload })));
const mockCreateClient = vi.hoisted(() => vi.fn(() => ({ storage: { from: mockFrom } })));

vi.mock("@/lib/portal-auth", () => ({ requirePortalAuth }));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@supabase/supabase-js", () => ({ createClient: mockCreateClient }));

import JSZip from "jszip";
import { GET } from "./route";

const TENANT_ROW = { id: "tenant-1", societyId: "society-1", email: "tenant@test.fr", billingEmail: null, mandataires: [] };
/** n quittances mensuelles, de la plus récente à la plus ancienne. */
function monthlyQuittances(n: number) {
  return Array.from({ length: n }, (_, i) => {
    const issueDate = new Date(Date.UTC(2026, 11 - i, 1));
    const num = `QUI-${String(n - i).padStart(3, "0")}`;
    return { invoiceNumber: num, fileUrl: `quittances/society-1/${num}.pdf`, issueDate };
  });
}

function getRequest() {
  return new Request("http://localhost/api/portal/quittances/archive") as never;
}

describe("GET /api/portal/quittances/archive", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
    process.env.SUPABASE_STORAGE_BUCKET = "documents";
    requirePortalAuth.mockResolvedValue({ tenantId: "tenant-1", societyId: "society-1", email: "tenant@test.fr" });
  });

  it("retourne 401 si la session portail est invalide", async () => {
    requirePortalAuth.mockRejectedValue(new Error("Acces portail non autorise"));

    const response = await GET(getRequest());

    expect(response.status).toBe(401);
  });

  it("retourne 503 si Supabase n'est pas configure", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    prismaMock.tenant.findFirst.mockResolvedValue({ id: "tenant-1", societyId: "society-1", email: "tenant@test.fr", billingEmail: null, mandataires: [] } as never);
    prismaMock.invoice.findMany.mockResolvedValue([]);

    const response = await GET(getRequest());

    expect(response.status).toBe(503);
  });

  it("retourne un zip vide si le locataire n'a aucune quittance avec fichier", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ id: "tenant-1", societyId: "society-1", email: "tenant@test.fr", billingEmail: null, mandataires: [] } as never);
    prismaMock.invoice.findMany.mockResolvedValue([]);

    const response = await GET(getRequest());

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/zip");
    expect(response.headers.get("Content-Disposition")).toContain("quittances");
    expect(response.headers.get("Content-Disposition")).toContain(".zip");
  });

  it("ne télécharge pas les quittances hors société", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(TENANT_ROW as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      { invoiceNumber: "QUI", fileUrl: "invoices/society-2/x.pdf", issueDate: new Date() },
    ] as never);
    expect((await GET(getRequest())).status).toBe(502);
    expect(mockDownload).not.toHaveBeenCalled();
  });

  it("retourne un zip avec les PDFs des quittances ayant un fileUrl", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ id: "tenant-1", societyId: "society-1", email: "tenant@test.fr", billingEmail: null, mandataires: [] } as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      { id: "inv-1", invoiceNumber: "QUI-2024-001", fileUrl: "invoices/society-1/2024/QUI-001.pdf", issueDate: new Date("2024-01-01") },
      { id: "inv-2", invoiceNumber: "QUI-2024-002", fileUrl: "invoices/society-1/2024/QUI-002.pdf", issueDate: new Date("2024-02-01") },
    ] as never);
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    mockDownload
      .mockResolvedValueOnce({ data: new Blob([pdfBytes], { type: "application/pdf" }), error: null })
      .mockResolvedValueOnce({ data: new Blob([pdfBytes], { type: "application/pdf" }), error: null });

    const response = await GET(getRequest());

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/zip");
    const buffer = await response.arrayBuffer();
    expect(buffer.byteLength).toBeGreaterThan(0);
  });

  it("répond par une erreur explicite si aucune quittance ne peut être récupérée", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ id: "tenant-1", societyId: "society-1", email: "tenant@test.fr", billingEmail: null, mandataires: [] } as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      { id: "inv-1", invoiceNumber: "QUI-2024-001", fileUrl: "invoices/society-1/2024/QUI-001.pdf", issueDate: new Date("2024-01-01") },
    ] as never);
    mockDownload.mockResolvedValue({ data: null, error: new Error("not found") });

    const response = await GET(getRequest());

    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body.error).toContain("Aucune quittance n'a pu être récupérée");
  });

  it("retourne 404 si le locataire n'est pas trouve (isolation securite)", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(null);

    const response = await GET(getRequest());

    expect(response.status).toBe(404);
  });

  it("n'appelle pas Supabase pour les quittances sans fileUrl", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ id: "tenant-1", societyId: "society-1", email: "tenant@test.fr", billingEmail: null, mandataires: [] } as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      { id: "inv-1", invoiceNumber: "QUI-2024-001", fileUrl: null, issueDate: new Date("2024-01-01") },
    ] as never);

    const response = await GET(getRequest());

    expect(response.status).toBe(200);
    expect(mockDownload).not.toHaveBeenCalled();
  });
});

describe("GET /api/portal/quittances/archive — cloisonnement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
    requirePortalAuth.mockResolvedValue({ tenantId: "tenant-1", societyId: "society-1", email: "tenant@test.fr" });
  });

  it("retourne 404 si l'accès portail est révoqué", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(null);
    const response = await GET(getRequest());
    expect(response.status).toBe(404);
    expect(prismaMock.invoice.findMany).not.toHaveBeenCalled();
  });

  it("restreint les quittances au locataire ET à la société de la session", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ id: "tenant-1", societyId: "society-1", email: "tenant@test.fr", billingEmail: null, mandataires: [] } as never);
    prismaMock.invoice.findMany.mockResolvedValue([]);
    await GET(getRequest());
    expect(prismaMock.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId: { in: ["tenant-1"] }, societyId: "society-1" }),
      })
    );
  });

  it("ni brouillon ni quittance annulée dans l'archive (essai de bout en bout du 16/12/2026)", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ id: "tenant-1", societyId: "society-1", email: "tenant@test.fr", billingEmail: null, mandataires: [] } as never);
    prismaMock.invoice.findMany.mockResolvedValue([]);
    await GET(getRequest());
    expect(prismaMock.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          invoiceType: "QUITTANCE",
          fileUrl: { not: null },
          status: { notIn: ["BROUILLON", "ANNULEE"] },
        }),
      })
    );
  });
});

describe("A28 — « Télécharger tout » sans plafond silencieux", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
    process.env.SUPABASE_STORAGE_BUCKET = "documents";
    requirePortalAuth.mockResolvedValue({ tenantId: "tenant-1", societyId: "society-1", email: "tenant@test.fr" });
    prismaMock.tenant.findFirst.mockResolvedValue(TENANT_ROW as never);
  });

  it("61 quittances dont une indisponible : 60 PDF et un LISEZMOI.txt qui nomme la manquante", async () => {
    const rows = monthlyQuittances(61);
    prismaMock.invoice.findMany.mockResolvedValue(rows as never);
    const missingPath = rows[30].fileUrl;
    mockDownload.mockImplementation(async (path: string) =>
      path === missingPath
        ? { data: null, error: new Error("Object not found") }
        : { data: new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46])]), error: null }
    );

    const response = await GET(getRequest());

    expect(response.status).toBe(200);
    // Plus de plafond à 60 : toutes les quittances sont demandées.
    expect(prismaMock.invoice.findMany).toHaveBeenCalledWith(expect.not.objectContaining({ take: expect.anything() }));
    expect(mockDownload).toHaveBeenCalledTimes(61);
    expect(response.headers.get("X-Quittances-Total")).toBe("61");
    expect(response.headers.get("X-Quittances-Incluses")).toBe("60");
    expect(response.headers.get("X-Quittances-Manquantes")).toBe("1");

    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    const pdfs = Object.keys(zip.files).filter((name) => name.endsWith(".pdf"));
    expect(pdfs).toHaveLength(60);
    const readme = await zip.file("LISEZMOI.txt")!.async("string");
    expect(readme).toContain("1 quittance n'a pas pu être récupérée");
    expect(readme).toContain(`${rows[30].invoiceNumber} (émise le 01/06/2024)`);
  });

  it("au-delà de la limite, l'archive annonce les quittances non incluses", async () => {
    const rows = monthlyQuittances(242);
    prismaMock.invoice.findMany.mockResolvedValue(rows as never);
    mockDownload.mockResolvedValue({ data: new Blob([new Uint8Array([1])]), error: null });

    const response = await GET(getRequest());

    expect(response.status).toBe(200);
    expect(response.headers.get("X-Quittances-Hors-Archive")).toBe("2");
    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    const readme = await zip.file("LISEZMOI.txt")!.async("string");
    expect(readme).toContain("240 quittances les plus récentes");
    expect(readme).toContain("téléchargez-les par année");
  });

  it("archive d'une année : filtre sur la date d'émission", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([]);
    const response = await GET(new Request("http://localhost/api/portal/quittances/archive?annee=2025") as never);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toContain("quittances-2025.zip");
    expect(prismaMock.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          issueDate: { gte: new Date("2025-01-01T00:00:00.000Z"), lt: new Date("2026-01-01T00:00:00.000Z") },
        }),
      })
    );
  });

  it("refuse une année mal formée", async () => {
    const response = await GET(new Request("http://localhost/api/portal/quittances/archive?annee=20xx") as never);
    expect(response.status).toBe(400);
  });
});
