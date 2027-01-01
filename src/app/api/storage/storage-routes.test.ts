import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import * as storagePaths from "@/lib/storage-paths";
import { prismaMock } from "@/test/mocks/prisma";
import { cookies } from "next/headers";

const {
  requireAuthenticatedRouteContext,
  requireActiveSocietyRouteContext,
  requireSocietyAccess,
  createClient,
  downloadMock,
  createSignedUrlMock,
  listBucketsMock,
  createBucketMock,
  createSignedUploadUrlMock,
} = vi.hoisted(() => {
  const downloadMock = vi.fn();
  const createSignedUrlMock = vi.fn();
  const createSignedUploadUrlMock = vi.fn();
  const fromMock = vi.fn(() => ({
    download: downloadMock,
    createSignedUrl: createSignedUrlMock,
    createSignedUploadUrl: createSignedUploadUrlMock,
  }));

  return {
    requireAuthenticatedRouteContext: vi.fn(),
    requireActiveSocietyRouteContext: vi.fn(),
    requireSocietyAccess: vi.fn(),
    createClient: vi.fn(() => ({
      storage: {
        from: fromMock,
        listBuckets: listBucketsMock,
        createBucket: createBucketMock,
      },
    })),
    downloadMock,
    createSignedUrlMock,
    listBucketsMock: vi.fn(),
    createBucketMock: vi.fn(),
    createSignedUploadUrlMock,
  };
});

vi.mock("@/lib/api-auth", () => ({
  requireAuthenticatedRouteContext,
}));

vi.mock("@/lib/api-society", () => ({
  requireActiveSocietyRouteContext,
}));

vi.mock("@/lib/permissions", async () => {
  const actual = await vi.importActual<typeof import("@/lib/permissions")>("@/lib/permissions");
  return {
    ...actual,
    requireSocietyAccess,
  };
});

vi.mock("@supabase/supabase-js", () => ({
  createClient,
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(),
}));

vi.mock("@/lib/env", () => ({ env: process.env }));

import { GET as viewFile } from "./view/route";
import { POST as signedUpload } from "./signed-upload/route";
import { POST as tusPatch } from "./tus-patch/route";
import { createTusUploadToken } from "@/lib/tus-upload-token";

describe("storage routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireAuthenticatedRouteContext.mockResolvedValue({ userId: "user-1" });
    requireActiveSocietyRouteContext.mockResolvedValue({ userId: "user-1", societyId: "society-1" });
    process.env.AUTH_SECRET = "test-auth-secret-0123456789abcdef0123456789";
    requireSocietyAccess.mockResolvedValue({ role: "ADMIN_SOCIETE" });
    downloadMock.mockResolvedValue({
      data: new Blob(["%PDF-hello"], { type: "text/plain" }),
      error: null,
    });
    createSignedUrlMock.mockResolvedValue({
      data: { signedUrl: "https://signed.example/file" },
      error: null,
    });
    listBucketsMock.mockResolvedValue({
      data: [{ name: "documents" }],
    });
    createBucketMock.mockResolvedValue({ error: null });
    createSignedUploadUrlMock.mockResolvedValue({
      data: { signedUrl: "https://upload.example/signed", token: "token-1" },
      error: null,
    });
    vi.mocked(cookies).mockResolvedValue({
      get: (name: string) =>
        name === "active-society-id" ? { name, value: "society-1" } : undefined,
    } as Awaited<ReturnType<typeof cookies>>);
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.example";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
    process.env.SUPABASE_STORAGE_BUCKET = "documents";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  });

  describe("GET /api/storage/view", () => {
    it.each([
      ["documents", "GESTIONNAIRE", "documents"],
      ["leases", "GESTIONNAIRE", "baux"],
      ["portal", "GESTIONNAIRE", "documents"],
      ["diagnostics", "GESTIONNAIRE", "documents"],
      ["invoices", "COMPTABLE", "facturation"],
      ["quittances", "COMPTABLE", "facturation"],
      ["logos", "LECTURE", "dashboard"],
    ])("contrôle le rôle et le module avant le stockage pour %s", async (folder, role, module) => {
      requireSocietyAccess.mockRejectedValueOnce(new Error("refus"));
      const res = await viewFile(new NextRequest("http://localhost/api/storage/view?path=" + folder + "/society-1/test.pdf"));
      expect(requireSocietyAccess).toHaveBeenCalledWith("user-1", "society-1",
        { minRole: role, module, permission: "read" });
      expect(res.status).toBe(403);
      expect(downloadMock).not.toHaveBeenCalled();
    });

    it.each(["documents", "portal", "leases"])("réserve les RIB de %s aux administrateurs", async (folder) => {
      requireSocietyAccess.mockResolvedValueOnce({ role: "GESTIONNAIRE" });
      const res = await viewFile(new NextRequest("http://localhost/api/storage/view?path=" + folder + "/society-1/RIB.pdf"));
      expect(res.status).toBe(403);
      expect(downloadMock).not.toHaveBeenCalled();
    });

    it("propage la réponse 401 si non authentifié", async () => {
      requireAuthenticatedRouteContext.mockResolvedValue(
        NextResponse.json({ error: "Non authentifié" }, { status: 401 })
      );

      const res = await viewFile(
        new NextRequest("http://localhost/api/storage/view?path=documents/society-1/test.pdf")
      );
      const body = await res.json();

      expect(res.status).toBe(401);
      expect(body).toEqual({ error: "Non authentifié" });
    });

    it("rejette un path traversal encodé", async () => {
      const res = await viewFile(
        new NextRequest("http://localhost/api/storage/view?path=%252e%252e%252fsecret.pdf")
      );

      expect(res.status).toBe(400);
      expect(downloadMock).not.toHaveBeenCalled();
    });

    it("retourne 403 si l'utilisateur n'a pas accès à la société du fichier", async () => {
      requireSocietyAccess.mockRejectedValue(new Error("forbidden"));

      const res = await viewFile(
        new NextRequest("http://localhost/api/storage/view?path=documents/society-2/test.pdf")
      );

      expect(res.status).toBe(403);
    });

    it("refuse un fichier temporaire de société au rôle LECTURE", async () => {
      requireSocietyAccess.mockImplementationOnce(async (_user, _society, minimum) => {
        if (minimum.minRole !== "LECTURE") throw new Error("Accès refusé");
        return { role: "LECTURE" };
      });
      const response = await viewFile(new NextRequest("http://localhost/api/storage/view?path=temp/society-1/import/test.pdf"));
      expect(response.status).toBe(403);
      expect(requireSocietyAccess).toHaveBeenCalledWith("user-1", "society-1", { minRole: "GESTIONNAIRE", module: "documents", permission: "read" });
      expect(downloadMock).not.toHaveBeenCalled();
    });

    it.each(["documents", "leases", "invoices", "quittances", "diagnostics", "portal", "logos"])(
      "contrôle les métadonnées bancaires avant lecture dans %s", async (folder) => {
        const path = `${folder}/society-1/piece.pdf`;
        const url = "http://localhost/api/storage/view?path=" + encodeURIComponent(path);
        requireSocietyAccess.mockResolvedValue({ role: "GESTIONNAIRE" });
        prismaMock.document.findMany.mockResolvedValueOnce([{ versions: [{ category: "rib" }] }] as never);
        expect((await viewFile(new NextRequest(url))).status).toBe(403);
        expect(prismaMock.document.findMany).toHaveBeenCalledWith(expect.objectContaining({
          where: expect.objectContaining({ societyId: "society-1", OR: expect.arrayContaining([{ storagePath: path }]) }),
          select: expect.objectContaining({ versions: expect.objectContaining({ select: expect.objectContaining({ category: true }) }) }),
        }));
        expect(downloadMock).not.toHaveBeenCalled();
        expect(createSignedUrlMock).not.toHaveBeenCalled();

        prismaMock.document.findMany.mockResolvedValueOnce([]);
        expect((await viewFile(new NextRequest(url))).status).toBe(200);
        expect(downloadMock).toHaveBeenCalledWith(path);
      },
    );

    it("autorise temp/<userId>/... sans contrôle société", async () => {
      const res = await viewFile(
        new NextRequest("http://localhost/api/storage/view?path=temp/user-1/import/test.pdf")
      );
      const body = await res.text();

      expect(res.status).toBe(200);
      expect(body).toBe("%PDF-hello");
      expect(requireSocietyAccess).not.toHaveBeenCalled();
    });

    it("autorise temp/<societyId>/... via contrôle société", async () => {
      const res = await viewFile(
        new NextRequest("http://localhost/api/storage/view?path=temp/society-1/import/test.pdf")
      );

      expect(res.status).toBe(200);
      expect(requireSocietyAccess).toHaveBeenCalledWith("user-1", "society-1", { minRole: "GESTIONNAIRE", module: "documents", permission: "read" });
    });

    it("contrôle l'accès société pour les quittances générées", async () => {
      const res = await viewFile(
        new NextRequest("http://localhost/api/storage/view?path=quittances/society-1/2026/quittance.pdf")
      );

      expect(res.status).toBe(200);
      expect(requireSocietyAccess).toHaveBeenCalledWith("user-1", "society-1", {
        minRole: "COMPTABLE", module: "facturation", permission: "read",
      });
    });

    it("relaie le fichier via une URL signée si le download direct échoue (sans redirection)", async () => {
      downloadMock.mockResolvedValue({
        data: null,
        error: { message: "not found" },
      });
      global.fetch = vi.fn().mockResolvedValue(new Response("%PDF-1.7", { status: 200 }));

      const res = await viewFile(
        new NextRequest("http://localhost/api/storage/view?path=documents/society-1/test.pdf")
      );

      expect(res.status).toBe(200);
      expect(global.fetch).toHaveBeenCalledWith("https://signed.example/file");
      expect(res.headers.get("location")).toBeNull();
      expect(res.headers.get("content-type")).toBe("application/pdf");
    });

    it("bloque le HTML, même si le stockage le déclare text/html", async () => {
      downloadMock.mockResolvedValue({
        data: new Blob(["<script>alert(1)</script>"], { type: "text/html" }),
        error: null,
      });

      const res = await viewFile(
        new NextRequest("http://localhost/api/storage/view?path=documents/society-1/page.html")
      );

      expect(res.status).toBe(415);
    });

    it("sert un fichier sans extension connue (ex. .docx) en pièce jointe", async () => {
      downloadMock.mockResolvedValue({
        data: new Blob(["PK"], { type: "text/html" }),
        error: null,
      });

      const res = await viewFile(
        new NextRequest("http://localhost/api/storage/view?path=documents/society-1/contrat.docx")
      );

      expect(res.headers.get("content-type")).toBe("application/octet-stream");
      expect(res.headers.get("content-disposition")).toContain("attachment");
    });

    it("affiche en ligne les PDF, images et textes", async () => {
      const pdf = await viewFile(
        new NextRequest("http://localhost/api/storage/view?path=documents/society-1/bail.pdf")
      );
      expect(pdf.headers.get("content-type")).toBe("application/pdf");
      expect(pdf.headers.get("content-disposition")).toBeNull();

      const txt = await viewFile(
        new NextRequest("http://localhost/api/storage/view?path=documents/society-1/notes.txt")
      );
      expect(txt.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(txt.headers.get("content-disposition")).toBeNull();
    });

    it("bloque les SVG", async () => {
      downloadMock.mockResolvedValue({
        data: new Blob(["<svg></svg>"], { type: "image/svg+xml" }),
        error: null,
      });

      const res = await viewFile(
        new NextRequest("http://localhost/api/storage/view?path=documents/society-1/logo.svg")
      );

      expect(res.status).toBe(415);
    });
  });

  describe("POST /api/storage/signed-upload", () => {
    it("retourne 400 si le nom de fichier manque", async () => {
      const res = await signedUpload(
        new NextRequest("http://localhost/api/storage/signed-upload", {
          method: "POST",
          body: JSON.stringify({}),
          headers: { "Content-Type": "application/json" },
        })
      );
      const body = await res.json();

      expect(res.status).toBe(400);
      expect(body).toEqual({ error: "Nom de fichier requis" });
    });

    it.each(["../../secret", "a\\b", "a%5Cb", "%252e%252e", "a%2Fb", "a#b"])("refuse le dossier invalide %s", async (entityFolder) => {
      const res = await signedUpload(
        new NextRequest("http://localhost/api/storage/signed-upload", {
          method: "POST",
          body: JSON.stringify({
            filename: "piece.pdf",
            societyId: "society-1",
            entityFolder,
          }),
          headers: { "Content-Type": "application/json" },
        })
      );
      const body = await res.json();

      expect(res.status).toBe(400);
      expect(body).toEqual({ error: "Dossier cible invalide" });
      expect(createSignedUploadUrlMock).not.toHaveBeenCalled();
    });

    it("retourne 403 si la société active ne correspond pas pour un upload document", async () => {
      vi.mocked(cookies).mockResolvedValue({
        get: (name: string) =>
          name === "active-society-id" ? { name, value: "society-2" } : undefined,
      } as Awaited<ReturnType<typeof cookies>>);

      const res = await signedUpload(
        new NextRequest("http://localhost/api/storage/signed-upload", {
          method: "POST",
          body: JSON.stringify({
            filename: "piece.pdf",
            contentType: "application/pdf",
            fileSize: 1024,
            societyId: "society-1",
            entityFolder: "general",
          }),
          headers: { "Content-Type": "application/json" },
        })
      );

      expect(res.status).toBe(403);
    });

    it("n’émet aucune signature si le contrôle de rattachement du chemin final échoue", async () => {
      const guard = vi.spyOn(storagePaths, "isSocietyDocumentPath").mockReturnValueOnce(false);
      try {
        const response = await signedUpload(new NextRequest("http://localhost/api/storage/signed-upload", {
          method: "POST",
          body: JSON.stringify({
            societyId: "society-1", entityFolder: "general",
            filename: "pièce jointe.pdf", contentType: "application/pdf", fileSize: 1024,
          }),
        }));
        expect(guard).toHaveBeenCalledWith(
          expect.stringMatching(/^documents\/society-1\/general\/\d+_pi_ce_jointe\.pdf$/), "society-1", "general",
        );
        expect(response.status).toBe(400);
        expect(createSignedUploadUrlMock).not.toHaveBeenCalled();
      } finally {
        guard.mockRestore();
      }
    });

    it("refuse avant signature un chemin assemblé trop long malgré un dossier valide", async () => {
      const response = await signedUpload(new NextRequest("http://localhost/api/storage/signed-upload", {
        method: "POST",
        body: JSON.stringify({
          societyId: "society-1", entityFolder: "a".repeat(490),
          filename: "pièce.pdf", contentType: "application/pdf", fileSize: 1024,
        }),
      }));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Chemin invalide" });
      expect(createSignedUploadUrlMock).not.toHaveBeenCalled();
    });

    it("génère un path document avec dossier nettoyé et contrôle GESTIONNAIRE", async () => {
      const res = await signedUpload(
        new NextRequest("http://localhost/api/storage/signed-upload", {
          method: "POST",
          body: JSON.stringify({
            filename: "pièce jointe.pdf",
            contentType: "application/pdf",
            fileSize: 1024,
            societyId: "society-1",
            entityFolder: "crg/lease-1",
          }),
          headers: { "Content-Type": "application/json" },
        })
      );
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(requireSocietyAccess).toHaveBeenCalledWith("user-1", "society-1", { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });
      expect(body.storagePath).toMatch(/^documents\/society-1\/crg\/lease-1\/\d+_pi_ce_jointe\.pdf$/);
      expect(createSignedUploadUrlMock).toHaveBeenCalledWith(body.storagePath);
      expect(body.contentType).toBe("application/pdf");
    });

    it("rejette un upload document si extension et type MIME divergent", async () => {
      const res = await signedUpload(
        new NextRequest("http://localhost/api/storage/signed-upload", {
          method: "POST",
          body: JSON.stringify({
            filename: "piece.pdf",
            contentType: "image/png",
            fileSize: 1024,
            societyId: "society-1",
            entityFolder: "general",
          }),
          headers: { "Content-Type": "application/json" },
        })
      );
      const body = await res.json();

      expect(res.status).toBe(400);
      expect(body.error).toContain("extension");
    });

    it("impose un accès ADMIN_SOCIETE pour l'upload de logo", async () => {
      await signedUpload(
        new NextRequest("http://localhost/api/storage/signed-upload", {
          method: "POST",
          body: JSON.stringify({
            filename: "logo.png",
            contentType: "image/png",
            fileSize: 128 * 1024,
            societyId: "society-1",
          }),
          headers: { "Content-Type": "application/json" },
        })
      );

      expect(requireSocietyAccess).toHaveBeenCalledWith("user-1", "society-1", { minRole: "ADMIN_SOCIETE", module: "parametres", permission: "write" });
    });

    it("génère un path temporaire par user quand societyId est absent", async () => {
      const res = await signedUpload(
        new NextRequest("http://localhost/api/storage/signed-upload", {
          method: "POST",
          body: JSON.stringify({
            filename: "draft.pdf", fileSize: 50, contentType: "application/pdf",
          }),
          headers: { "Content-Type": "application/json" },
        })
      );
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.storagePath).toMatch(/^temp\/user-1\/\d+_draft\.pdf$/);
      expect(requireSocietyAccess).not.toHaveBeenCalled();
    });

    // ── F-007 : validation logo ───────────────────────────────────────────────

    it("rejette un logo avec un MIME non autorisé (ex: PDF)", async () => {
      const res = await signedUpload(
        new NextRequest("http://localhost/api/storage/signed-upload", {
          method: "POST",
          body: JSON.stringify({
            filename: "logo.pdf",
            contentType: "application/pdf",
            fileSize: 1024,
            societyId: "society-1",
          }),
          headers: { "Content-Type": "application/json" },
        })
      );
      const body = await res.json();

      expect(res.status).toBe(400);
      expect(body.error).toContain("Format non supporté pour un logo");
    });

    it("rejette un logo SVG (non dans l'allowlist)", async () => {
      const res = await signedUpload(
        new NextRequest("http://localhost/api/storage/signed-upload", {
          method: "POST",
          body: JSON.stringify({
            filename: "logo.svg",
            contentType: "image/svg+xml",
            fileSize: 1024,
            societyId: "society-1",
          }),
          headers: { "Content-Type": "application/json" },
        })
      );

      expect(res.status).toBe(400);
    });

    it("rejette un logo sans taille de fichier", async () => {
      const res = await signedUpload(
        new NextRequest("http://localhost/api/storage/signed-upload", {
          method: "POST",
          body: JSON.stringify({
            filename: "logo.png",
            contentType: "image/png",
            societyId: "society-1",
          }),
          headers: { "Content-Type": "application/json" },
        })
      );
      const body = await res.json();

      expect(res.status).toBe(400);
      expect(body.error).toContain("invalide");
    });

    it("rejette un logo trop volumineux (> 5 Mo)", async () => {
      const res = await signedUpload(
        new NextRequest("http://localhost/api/storage/signed-upload", {
          method: "POST",
          body: JSON.stringify({
            filename: "logo.png",
            contentType: "image/png",
            fileSize: 6 * 1024 * 1024,
            societyId: "society-1",
          }),
          headers: { "Content-Type": "application/json" },
        })
      );
      const body = await res.json();

      expect(res.status).toBe(400);
      expect(body.error).toContain("5 Mo");
    });

    it("accepte un logo PNG valide et génère le storagePath correct", async () => {
      const res = await signedUpload(
        new NextRequest("http://localhost/api/storage/signed-upload", {
          method: "POST",
          body: JSON.stringify({
            filename: "logo.png",
            contentType: "image/png",
            fileSize: 512 * 1024,
            societyId: "society-1",
          }),
          headers: { "Content-Type": "application/json" },
        })
      );
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.storagePath).toMatch(/^logos\/society-1\/\d+_logo\.png$/);
    });
  });

  // ── F-007 : TUS patch — détection contenu dangereux ──────────────────────

  describe("POST /api/storage/tus-patch", () => {
    beforeEach(() => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.example";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_" + "x".repeat(31);
    });

    function makeTusPatchRequest(
      body: ArrayBuffer,
      tusUrl = "https://supabase.example/storage/v1/upload/resumable/abc",
      offset = "0",
      token: string | null = createTusUploadToken({ tusUrl, userId: "user-1", societyId: "society-1" })
    ) {
      return new NextRequest("http://localhost/api/storage/tus-patch", {
        method: "POST",
        body,
        headers: {
          "Content-Type": "application/offset+octet-stream",
          "x-tus-url": tusUrl,
          "x-upload-offset": offset,
          ...(token ? { "x-tus-token": token } : {}),
        },
      });
    }

    it("refuse un upload sans jeton TUS", async () => {
      global.fetch = vi.fn();
      const pdf = new TextEncoder().encode("%PDF-1.7");
      const res = await tusPatch(
        makeTusPatchRequest(pdf.buffer as ArrayBuffer, undefined, "0", null)
      );

      expect(res.status).toBe(403);
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("refuse le jeton TUS d'un autre utilisateur ou d'une autre société", async () => {
      global.fetch = vi.fn();
      const tusUrl = "https://supabase.example/storage/v1/upload/resumable/abc";
      const pdf = new TextEncoder().encode("%PDF-1.7");

      const otherUser = createTusUploadToken({ tusUrl, userId: "user-2", societyId: "society-1" });
      const res1 = await tusPatch(makeTusPatchRequest(pdf.buffer as ArrayBuffer, tusUrl, "0", otherUser));
      expect(res1.status).toBe(403);

      const otherSociety = createTusUploadToken({ tusUrl, userId: "user-1", societyId: "society-2" });
      const res2 = await tusPatch(makeTusPatchRequest(pdf.buffer as ArrayBuffer, tusUrl, "0", otherSociety));
      expect(res2.status).toBe(403);

      const otherUrl = createTusUploadToken({
        tusUrl: "https://supabase.example/storage/v1/upload/resumable/zzz",
        userId: "user-1",
        societyId: "society-1",
      });
      const res3 = await tusPatch(makeTusPatchRequest(pdf.buffer as ArrayBuffer, tusUrl, "0", otherUrl));
      expect(res3.status).toBe(403);

      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("refuse un jeton TUS expiré", async () => {
      global.fetch = vi.fn();
      const tusUrl = "https://supabase.example/storage/v1/upload/resumable/abc";
      const expired = createTusUploadToken(
        { tusUrl, userId: "user-1", societyId: "society-1" },
        Date.now() - 2 * 24 * 60 * 60 * 1000
      );
      const pdf = new TextEncoder().encode("%PDF-1.7");
      const res = await tusPatch(makeTusPatchRequest(pdf.buffer as ArrayBuffer, tusUrl, "0", expired));

      expect(res.status).toBe(403);
    });

    it("rejette si x-tus-url est absent", async () => {
      const req = new NextRequest("http://localhost/api/storage/tus-patch", {
        method: "POST",
        body: new ArrayBuffer(4),
        headers: { "Content-Type": "application/offset+octet-stream" },
      });

      const res = await tusPatch(req);
      expect(res.status).toBe(400);
    });

    it("rejette un contenu HTML en premier chunk (offset=0)", async () => {
      const html = new TextEncoder().encode("<html><body>Hello</body></html>");
      const res = await tusPatch(makeTusPatchRequest(html.buffer as ArrayBuffer));
      const body = await res.json();

      expect(res.status).toBe(400);
      expect(body.error).toContain("dangereux");
    });

    it("rejette un contenu SVG en premier chunk", async () => {
      const svg = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>");
      const res = await tusPatch(makeTusPatchRequest(svg.buffer as ArrayBuffer));

      expect(res.status).toBe(400);
    });

    it("rejette un contenu XML en premier chunk", async () => {
      const xml = new TextEncoder().encode("<?xml version='1.0'?><root/>");
      const res = await tusPatch(makeTusPatchRequest(xml.buffer as ArrayBuffer));

      expect(res.status).toBe(400);
    });

    it("ne vérifie pas le contenu pour les chunks suivants (offset != 0)", async () => {
      const html = new TextEncoder().encode("<html>could be partial chunk data</html>");
      // offset != 0 → pas de vérification magic bytes, relayé à Supabase
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        headers: { get: () => "1000" },
      } as unknown as Response);

      const res = await tusPatch(makeTusPatchRequest(html.buffer as ArrayBuffer, "https://supabase.example/storage/v1/upload/resumable/abc", "500"));

      // Supabase est appelé (pas de rejet magic bytes)
      expect(global.fetch).toHaveBeenCalled();
    });
  });
});
