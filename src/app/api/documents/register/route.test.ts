// Extraction du texte au dépôt : lancée par runAfterResponse (after() de Next),
// comme dans upload-version, et non par une promesse sans attente que Vercel peut
// geler après la réponse.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { prismaMock } from "@/test/mocks/prisma";

const { requireActiveSocietyRouteContext, createAuditLog, createClient, extractAndStoreFullText, runAfterResponse } = vi.hoisted(() => ({
  requireActiveSocietyRouteContext: vi.fn(),
  createAuditLog: vi.fn(),
  createClient: vi.fn(),
  extractAndStoreFullText: vi.fn(),
  runAfterResponse: vi.fn(),
}));

vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext }));
vi.mock("@/lib/audit", () => ({ createAuditLog }));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@supabase/supabase-js", () => ({ createClient }));
vi.mock("@/lib/document-fulltext", () => ({ extractAndStoreFullText }));
vi.mock("@/lib/after-response", () => ({ runAfterResponse }));

import { POST } from "./route";

const call = (body: Record<string, unknown>) =>
  POST(new Request("http://localhost/api/documents/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }) as never);

describe("POST /api/documents/register — extraction du texte au dépôt", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://stockage.invalid";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "x".repeat(120);
    process.env.SUPABASE_STORAGE_BUCKET = "documents";
    process.env.AUTH_URL = "http://localhost.invalid";
    requireActiveSocietyRouteContext.mockResolvedValue({ societyId: "society-1", userId: "user-1" });
    createAuditLog.mockResolvedValue(undefined);
    createClient.mockReturnValue({
      storage: { from: () => ({ download: async () => ({ data: { size: 1024, arrayBuffer: async () => new ArrayBuffer(1024) } }), createSignedUrl: vi.fn().mockResolvedValue({ data: { signedUrl: "https://stockage.invalid/s" } }) }) },
    });
    prismaMock.document.create.mockResolvedValue({ id: "doc-1" } as never);
    // Déclenchement de l'analyse IA (fetch interne) : simulé, aucun appel réseau.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 202 })));
  });

  it("contrôle le nom bancaire même sans catégorie déclarée", async () => {
    requireActiveSocietyRouteContext.mockResolvedValueOnce({ societyId: "society-1", userId: "u" })
      .mockResolvedValueOnce(new NextResponse(null, { status: 403 }));
    const response = await call({ fileName: "RIB.pdf", storagePath: "documents/society-1/general/a.pdf" });
    expect(response.status).toBe(403);
    expect(requireActiveSocietyRouteContext).toHaveBeenLastCalledWith(expect.objectContaining({ minRole: "ADMIN_SOCIETE" }));
    expect(prismaMock.document.create).not.toHaveBeenCalled();
  });

  it("PDF : extraction planifiée par runAfterResponse, exécutée par la tâche différée", async () => {
    const res = await call({ fileName: "bail.pdf", fileSize: 1024, mimeType: "application/pdf", storagePath: "documents/society-1/general/1_bail.pdf" });
    expect(res.status).toBe(200);
    expect(runAfterResponse).toHaveBeenCalledWith("documents/register.fulltext", expect.any(Function));
    expect(extractAndStoreFullText).not.toHaveBeenCalled();
    const task = runAfterResponse.mock.calls[0][1] as () => Promise<unknown>;
    await task();
    expect(extractAndStoreFullText).toHaveBeenCalledWith("doc-1", "documents/society-1/general/1_bail.pdf");
  });

  it("autre format : aucune extraction", async () => {
    const res = await call({ fileName: "photo.png", fileSize: 1024, mimeType: "image/png", storagePath: "documents/society-1/general/1_photo.png" });
    expect(res.status).toBe(200);
    expect(runAfterResponse).not.toHaveBeenCalled();
  });
});
