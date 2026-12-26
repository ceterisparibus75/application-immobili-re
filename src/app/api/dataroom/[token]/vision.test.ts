import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { textPdf } from "@/test/pdf-samples";
import { digestOf } from "@/lib/dataroom-page";
import { POST } from "./route";
const { viewer, download, allowed, signUrl } = vi.hoisted(() => ({
  viewer: vi.fn(),
  download: vi.fn(),
  allowed: vi.fn(),
  signUrl: vi.fn(),
}));
vi.mock("@/lib/dataroom-share-access", () => ({ getDataroomViewer: viewer }));
vi.mock("@/lib/dataroom-entitlements", () => ({ hasDataroomTier: allowed }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ storage: { from: () => ({ download, createSignedUrl: signUrl }) } }),
}));
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_SUPABASE_URL: "https://storage.invalid", SUPABASE_SERVICE_ROLE_KEY: "test" },
}));
vi.mock("@/lib/email", () => ({ sendDataroomAccessEmail: vi.fn() }));
const pdf = textPdf(2);
const digest = digestOf(pdf);
const source = {
  id: "original",
  versionNumber: 1,
  fileName: "initial.pdf",
  fileSize: pdf.length,
  storagePath: "documents/s/first.pdf",
  mimeType: "application/pdf",
  societyId: "s",
  description: null,
};
const published = {
  versionId: "v2",
  versionNumber: 2,
  title: "bail.pdf",
  revision: "revision",
  stage: 1,
  mode: "DOWNLOAD",
  masks: [],
  digest,
  signedOffAt: new Date().toISOString(),
};
const visit = (changes: Record<string, unknown> = {}) => ({
  dataroom: {
    id: "room",
    societyId: "s",
    society: { name: "Société d’essai" },
    allowDownload: true,
    expiresAt: new Date("2099-01-01"),
    documents: [
      {
        id: "dd",
        accessLevel: "VISIBLE",
        vision: { ...published, ...changes },
        document: {
          ...source,
          versions: [{ ...source, id: "v2", versionNumber: 2, storagePath: "documents/s/second.pdf" }],
        },
      },
    ],
  },
  invite: null,
  group: null,
  viewerEmailVerified: true,
  viewerEmail: "example@example.test",
});
const request = (kind: string, page = 1) =>
  POST(
    new NextRequest("https://test.invalid/api/dataroom/t", {
      method: "POST",
      body: JSON.stringify({ documentId: source.id, kind, page }),
    }),
    { params: Promise.resolve({ token: "t" }) },
  );
describe("Versions contrôlées dans le portail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    viewer.mockResolvedValue(visit());
    allowed.mockResolvedValue(true);
    download.mockResolvedValue({
      data: { size: pdf.length, arrayBuffer: async () => Uint8Array.from(pdf).buffer },
    });
  });
  it("télécharge les octets de la version sélectionnée sans URL de l'original", async () => {
    const response = await request("download");
    expect(response.status).toBe(200);
    expect(download).toHaveBeenCalledWith("documents/s/second.pdf");
    expect(digestOf(new Uint8Array(await response.arrayBuffer()))).toBe(digest);
    expect(signUrl).not.toHaveBeenCalled();
  });
  it("rend une page masquée et ferme les deux accès source", async () => {
    viewer.mockResolvedValue(visit({ masks: [{ page: 1, x: 0.1, y: 0.3, w: 0.5, h: 0.1 }] }));
    for (const action of ["download", "view"]) expect((await request(action)).status).toBe(403);
    expect(download).not.toHaveBeenCalled();
    const response = await request("page");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(response.headers.get("x-page-count")).toBe("2");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(signUrl).not.toHaveBeenCalled();
  }, 20000);
  it("ne transmet rien après déclassement d'une lecture protégée", async () => {
    viewer.mockResolvedValue(visit({ mode: "PAGE" }));
    allowed.mockResolvedValue(false);
    for (const action of ["page", "download", "view"]) expect((await request(action)).status).toBe(403);
    expect(download).not.toHaveBeenCalled();
  });
  it("bloque une source modifiée et ne propose pas de lien de repli", async () => {
    viewer.mockResolvedValue(visit({ digest: "0".repeat(64) }));
    for (const action of ["page", "download", "view"]) expect((await request(action)).status).toBe(403);
    expect(signUrl).not.toHaveBeenCalled();
  });
  it("tient compte du retrait de droits pendant le téléchargement", async () => {
    viewer.mockResolvedValueOnce(visit()).mockResolvedValue(visit({ mode: "CARD" }));
    expect((await request("download")).status).toBe(403);
  });
});
