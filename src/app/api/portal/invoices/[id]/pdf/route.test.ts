// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requirePortalAuth, resolvePortalTenant, download, reportError } = vi.hoisted(() => ({
  requirePortalAuth: vi.fn(),
  resolvePortalTenant: vi.fn(),
  download: vi.fn(),
  reportError: vi.fn(),
}));
vi.mock("@/lib/portal-auth", () => ({ requirePortalAuth }));
vi.mock("@/lib/portal-tenant", () => ({ resolvePortalTenant }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError }));
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_SUPABASE_URL: "https://stockage.test", SUPABASE_SERVICE_ROLE_KEY: "cle", SUPABASE_STORAGE_BUCKET: "documents" },
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ storage: { from: () => ({ download }) } }),
}));

import { GET } from "./route";

const call = (id = "inv-1") => GET(new Request("http://localhost") as never, { params: Promise.resolve({ id }) });

describe("GET /api/portal/invoices/[id]/pdf", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requirePortalAuth.mockResolvedValue({ tenantId: "tenant-1", email: "tenant@test.fr" });
    resolvePortalTenant.mockResolvedValue({ tenantId: "tenant-1", societyId: "soc-1", email: "tenant@test.fr" });
  });

  it("refuse un chemin hors société avant le téléchargement", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue({ fileUrl: "invoices/soc-2/f.pdf" } as never);
    expect((await call()).status).toBe(404);
    expect(download).not.toHaveBeenCalled();
  });

  it("401 sans session du portail, sans lire la base", async () => {
    requirePortalAuth.mockRejectedValue(new Error("Non authentifié"));
    const response = await call();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Accès non autorisé" });
    expect(prismaMock.invoice.findFirst).not.toHaveBeenCalled();
  });

  it("401 si l'accès au portail est révoqué (session sans locataire habilité)", async () => {
    resolvePortalTenant.mockResolvedValue(null);
    const response = await call();
    expect(response.status).toBe(401);
    expect(prismaMock.invoice.findFirst).not.toHaveBeenCalled();
  });

  it("404 pour la facture d'un autre locataire ou d'une autre société : filtre société + locataire de la session, jamais un brouillon", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    const response = await call("inv-autre");
    expect(response.status).toBe(404);
    expect(prismaMock.invoice.findFirst.mock.calls[0][0]?.where).toEqual({
      id: "inv-autre",
      societyId: "soc-1",
      tenantId: { in: ["tenant-1"] },
      status: { not: "BROUILLON" },
    });
    expect(download).not.toHaveBeenCalled();
  });

  it("404 si le document n'a pas de fichier", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue({ fileUrl: null, invoiceNumber: "F-1" } as never);
    expect((await call()).status).toBe(404);
  });

  it("200 : PDF du locataire relu dans le stockage, sans cache partagé", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue({ fileUrl: "invoices/soc-1/inv-1.pdf", invoiceNumber: "F-2026-001" } as never);
    const bytes = new TextEncoder().encode("%PDF-1.4");
    download.mockResolvedValue({ data: { arrayBuffer: async () => bytes.buffer }, error: null });
    const response = await call();
    expect(response.status).toBe(200);
    expect(download).toHaveBeenCalledWith("invoices/soc-1/inv-1.pdf");
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Content-Disposition")).toContain("FACTURE-F-2026-001.pdf");
    expect(new TextDecoder().decode(await response.arrayBuffer())).toBe("%PDF-1.4");
  });

  it("une panne du stockage n'est plus un 401 : 404 si le fichier manque, 500 sur exception", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue({ fileUrl: "invoices/soc-1/inv-1.pdf", invoiceNumber: "F-1" } as never);
    download.mockResolvedValueOnce({ data: null, error: new Error("Object not found") });
    expect((await call()).status).toBe(404);

    download.mockRejectedValueOnce(new Error("réseau"));
    const response = await call();
    expect(response.status).toBe(500);
    expect(reportError).toHaveBeenCalledWith("portal/invoice-pdf", expect.any(Error), { tenantId: "tenant-1" });
  });
});
