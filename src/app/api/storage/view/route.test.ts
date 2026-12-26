import { leaseFileReference } from "@/lib/lease-file-reference";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { prismaMock } from "@/test/mocks/prisma";

vi.mock("@/lib/api-auth", () => ({
  requireAuthenticatedRouteContext: vi.fn(),
}));
vi.mock("@/lib/env", () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: "https://test.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-key",
    SUPABASE_STORAGE_BUCKET: "documents",
  },
}));

const { createClient, downloadFn } = vi.hoisted(() => {
  // Simule un fichier introuvable côté Supabase — on teste seulement l'ACL.
  const downloadFn = vi.fn().mockResolvedValue({ data: null, error: { message: "not found" } });
  const createSignedUrlFn = vi.fn().mockResolvedValue({ data: null, error: { message: "not found" } });
  const fromFn = vi.fn(() => ({ download: downloadFn, createSignedUrl: createSignedUrlFn }));
  return {
    downloadFn,
    createClient: vi.fn(() => ({ storage: { from: fromFn } })),
  };
});
vi.mock("@supabase/supabase-js", () => ({ createClient }));

import { requireAuthenticatedRouteContext } from "@/lib/api-auth";
import { GET } from "./route";

const USER_A = "user-a";

function mockAuth() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(requireAuthenticatedRouteContext as any).mockResolvedValue({ userId: USER_A });
}

function callGet(path: string) {
  return GET(new NextRequest(`http://localhost/api/storage/view?path=${encodeURIComponent(path)}`));
}

describe("GET /api/storage/view", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuth();
    prismaMock.society.findUnique.mockResolvedValue(null);
    prismaMock.userSociety.findUnique.mockResolvedValue(null);
  });

  it.each(["lease", "document"] as const)("ne substitue pas le nouveau PDF à une référence %s", async (kind) => {
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: USER_A, proprietaire: null } as never);
    const open = (path: string) => {
      if (kind === "lease") prismaMock.lease.findFirst.mockResolvedValueOnce({ leaseFileStoragePath: path } as never);
      else prismaMock.document.findFirst.mockResolvedValueOnce({ storagePath: path } as never);
    };
    const link = (path: string) => "https://app.test" + leaseFileReference(kind, "d", "s", path);
    const old = link("documents/s/v1.pdf");
    const current = "documents/s/v2.pdf";
    for (const url of [old, old + "&dl=1", link(current) + "&version=", link(current).split("version=")[0] + "version="]) {
      open(current);
      const response = await GET(new NextRequest(url));
      expect(response.status).toBe(409);
      expect(response.headers.get("cache-control")).toContain("no-store");
    }
    expect(downloadFn).not.toHaveBeenCalled();
    open(current);
    downloadFn.mockResolvedValueOnce({ data: new Blob(["%PDF-test"]), error: null });
    expect((await GET(new NextRequest(link(current)))).status).toBe(200);
    expect(downloadFn).toHaveBeenCalledWith(current);
  });

  it("relit la référence dans sa société et refuse un chemin incohérent", async () => {
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: USER_A, proprietaire: null } as never);
    const request = () => GET(new NextRequest("https://app.test/api/storage/view?kind=document&id=d&societyId=s"));
    prismaMock.document.findFirst.mockResolvedValueOnce({ storagePath: "documents/autre/a.pdf" } as never);
    expect((await request()).status).toBe(404);
    expect(downloadFn).not.toHaveBeenCalled();
    expect(prismaMock.document.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "d", societyId: "s", deletedAt: null },
    }));
    prismaMock.document.findFirst.mockResolvedValueOnce({ storagePath: "documents/s/a.pdf" } as never);
    downloadFn.mockResolvedValueOnce({ data: new Blob(["%PDF-test"]), error: null });
    expect((await request()).status).toBe(200);
  });

  it("refuse path inconnu (rootFolder non whitelisté)", async () => {
    const r = await callGet("secret/malicious.txt");
    expect(r.status).toBe(403);
  });

  it("refuse les chemins de moins de 2 segments", async () => {
    const r = await callGet("documents");
    expect(r.status).toBe(403);
  });

  it("refuse path traversal (résolu en path inconnu, donc 403 via whitelist)", async () => {
    // documents/../secret/x → normalize → secret/x → rootFolder "secret" non whitelisté
    const r = await callGet("documents/../secret/x");
    expect([400, 403]).toContain(r.status);
  });

  it("refuse les chemins absolus (le `/` initial est nettoyé, mais le rootFolder n'est pas whitelisté)", async () => {
    const r = await callGet("/etc/passwd");
    // Le sanitizer enlève le `/` initial → `etc/passwd`. rootFolder "etc" non whitelisté → 403.
    expect([400, 403]).toContain(r.status);
  });

  it.each([["0", "DOCUMENT_VIEW"], ["1", "DOCUMENT_DOWNLOAD"]])("trace la remise sans chemin privé ni contenu %s", async (dl, event) => {
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: USER_A, proprietaire: null } as never);
    downloadFn.mockResolvedValueOnce({ data: new Blob(["%PDF-test"]), error: null } as never);
    const r = await GET(new NextRequest("https://app.test/api/storage/view?path=documents/society-1/confidentiel.pdf&dl=" + dl));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toContain("no-store");
    expect(prismaMock.auditLog.create.mock.calls[0][0].data).toMatchObject({
      societyId: "society-1", userId: USER_A, entityId: expect.stringMatching(/^[a-f0-9]{64}$/),
      details: { event, result: "served" },
    });
  });

  it("autorise documents/<societyId>/file.pdf si l'utilisateur a accès", async () => {
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: USER_A, proprietaire: null } as never);
    // Le download Supabase est mocké pour retourner une erreur (on teste juste l'auth)
    const r = await callGet("documents/society-1/file.pdf");
    // Devrait passer le check ACL et tenter le download. On accepte 404 (file not found) ou autre, mais pas 403.
    expect(r.status).not.toBe(403);
  });

  it("refuse documents/<societyId>/file.pdf si l'utilisateur n'a pas accès", async () => {
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "other", proprietaire: null } as never);
    prismaMock.userSociety.findUnique.mockResolvedValue(null);
    const r = await callGet("documents/society-1/file.pdf");
    expect(r.status).toBe(403);
  });

  it.each(["documents", "invoices", "quittances", "leases", "diagnostics", "portal"])(
    "respecte le retrait de lecture avant téléchargement dans %s", async (folder) => {
      prismaMock.userSociety.findUnique.mockResolvedValue({
        role: "GESTIONNAIRE", modulePermissions: {},
      } as never);
      expect((await callGet(folder + "/society-1/test.pdf")).status).toBe(403);
      expect(downloadFn).not.toHaveBeenCalled();
    },
  );

  it("autorise temp/<userId>/file pour son propre userId", async () => {
    const r = await callGet(`temp/${USER_A}/upload.pdf`);
    expect(r.status).not.toBe(403);
  });
});

describe("GET /api/storage/view — traversée encodée", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuth();
    // Accès accordé à society-1 : seule la validation du chemin doit bloquer.
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: USER_A, proprietaire: null } as never);
  });

  // Valeur brute placée dans l'URL (la requête la décode une fois).
  it.each([
    ["simple", "documents/society-1/%2e%2e/%2e%2e/documents/society-2/x.pdf"],
    ["majuscules", "documents/society-1/%2E%2E/%2E%2E/documents/society-2/x.pdf"],
    ["mixte", "documents/society-1/.%2E/%2e./documents/society-2/x.pdf"],
    ["double", "documents/society-1/%252e%252e/%252e%252e/documents/society-2/x.pdf"],
    ["triple", "documents/society-1/%2525252e%2525252e/%2525252e%2525252e/documents/society-2/x.pdf"],
    ["quadruple", "documents/society-1/%252525252e%252525252e/documents/society-2/x.pdf"],
  ])("refuse l'encodage %s sans appeler le stockage", async (_label, rawQuery) => {
    const r = await GET(new NextRequest(`http://localhost/api/storage/view?path=${rawQuery}`));
    expect(r.status).toBe(400);
    expect(createClient).not.toHaveBeenCalled();
  });
});

