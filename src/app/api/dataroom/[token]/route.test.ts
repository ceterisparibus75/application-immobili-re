import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prismaMock } from "@/test/mocks/prisma";

const { createClient, sendDataroomAccessEmail, limitMock } = vi.hoisted(() => ({
  createClient: vi.fn(),
  sendDataroomAccessEmail: vi.fn().mockResolvedValue(undefined),
  limitMock: vi.fn().mockResolvedValue({ success: true, reset: Date.now() + 10_000 }),
}));

vi.mock("bcryptjs", () => ({ default: { compare: async (value: string) => value === "correct" } }));
vi.mock("@supabase/supabase-js", () => ({ createClient }));
vi.mock("@/lib/email", () => ({ sendDataroomAccessEmail }));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@/lib/rate-limit", () => ({
  getApiRatelimit: () => ({ limit: limitMock }),
}));

import { GET } from "./route";
import { hashDataroomShareToken } from "@/lib/dataroom-share-token";
import { issueViewerToken } from "@/lib/dataroom-viewer";

const SHARE_TOKEN = "B".repeat(43);

describe("GET /api/dataroom/[token]", () => {
  function sharedRoom(allowDownload = true, documentDownload: boolean | null = null) {
    return {
      id: "dr-1",
      societyId: "soc-1",
      allowDownload,
      name: "Due diligence",
      description: "Documents",
      status: "ACTIF",
      expiresAt: new Date("2099-01-01"),
      password: "hash",
      creator: { email: "owner@test.fr" },
      documents: [{
        sortOrder: 1,
        allowDownload: documentDownload,
        document: {
          id: "doc-1",
          societyId: "soc-1",
          fileName: "bail.pdf",
          fileSize: 123,
          mimeType: "application/pdf",
          category: "bail",
          description: null,
          storagePath: "documents/soc-1/general/bail.pdf",
        },
      }],
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
    process.env.SUPABASE_STORAGE_BUCKET = "private-docs";
    process.env.AUTH_URL = "https://app.test";

    createClient.mockReturnValue({
      storage: {
        from: vi.fn().mockReturnValue({
          createSignedUrl: vi.fn().mockResolvedValue({
            data: { signedUrl: "https://signed.test/document.pdf" },
          }),
        }),
      },
    });
    prismaMock.dataroom.findUnique.mockResolvedValue(sharedRoom() as never);
    prismaMock.dataroomAccess.create.mockResolvedValue({} as never);
    prismaMock.dataroom.update.mockResolvedValue({} as never);
  });

  it.each<[boolean, boolean | null]>([[false, null], [false, true], [true, false]])(
    "ne signe rien si le téléchargement est bloqué (espace %s, document %s)",
    async (room, document) => {
      prismaMock.dataroom.findUnique.mockResolvedValueOnce(sharedRoom(room, document) as never);
      const response = await GET(new NextRequest("http://localhost/api/dataroom/token", {
        headers: { "x-dataroom-password": "correct" },
      }), { params: Promise.resolve({ token: SHARE_TOKEN }) });
      expect((await response.json()).documents[0]).toMatchObject({ signedUrl: null, allowDownload: false });
      expect(createClient.mock.results[0]?.value.storage.from).not.toHaveBeenCalled();
    },
  );

  it("utilise le bucket configuré et l'URL applicative pour les notifications", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/dataroom/token", {
        headers: { "x-dataroom-password": "correct", "x-forwarded-for": "203.0.113.10", "x-viewer-email": "viewer@test.fr" },
      }),
      { params: Promise.resolve({ token: SHARE_TOKEN }) }
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(prismaMock.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      entityId: "dr-1", details: expect.objectContaining({ event: "SHARE_VIEW", signedUrlsIssued: 1 }),
    }) });
    expect(body.documents[0].signedUrl).toBe("https://signed.test/document.pdf");
    expect(createClient).toHaveBeenCalledWith("https://supabase.test", "service-role");
    expect(sendDataroomAccessEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        dataroomUrl: "https://app.test/dataroom/dr-1",
        viewerIp: "203.0.113.10",
        viewerEmail: "viewer@test.fr",
      })
    );
  });

  it.each([{ password: null, expiresAt: new Date("2099-01-01") }, { password: "hash", expiresAt: null }])("ferme les anciens partages incomplets %o", async protection => {
    prismaMock.dataroom.findUnique.mockResolvedValue({ status: "ACTIF", ...protection } as never);
    const response = await GET(new NextRequest("https://app.test/api/dataroom/token"), { params: Promise.resolve({ token: SHARE_TOKEN }) });
    expect(response.status).toBe(404);
    expect(createClient).not.toHaveBeenCalled();
  });

  it("exclut les documents supprimés et masqués dès la requête", async () => {
    await GET(new NextRequest("http://localhost/api/dataroom/token", { headers: { "x-dataroom-password": "correct" } }), {
      params: Promise.resolve({ token: SHARE_TOKEN }),
    });

    expect(prismaMock.dataroom.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          documents: expect.objectContaining({
            where: { accessLevel: { not: "HIDDEN" }, document: { deletedAt: null } },
          }),
        }),
      })
    );
  });

  it("n'expose pas un document rattaché d'une autre société", async () => {
    prismaMock.dataroom.findUnique.mockResolvedValue({
      id: "dr-1",
      societyId: "soc-1",
      name: "Due diligence",
      description: null,
      status: "ACTIF",
      expiresAt: new Date("2099-01-01"),
      password: "hash",
      creator: null,
      documents: [
        {
          sortOrder: 1,
          accessLevel: "INHERIT",
          document: {
            id: "doc-x",
            societyId: "soc-2",
            fileName: "autre.pdf",
            fileSize: 1,
            mimeType: "application/pdf",
            category: "autre",
            description: null,
            storagePath: "documents/soc-2/general/autre.pdf",
          },
        },
      ],
    } as never);

    const response = await GET(new NextRequest("http://localhost/api/dataroom/token", { headers: { "x-dataroom-password": "correct" } }), {
      params: Promise.resolve({ token: SHARE_TOKEN }),
    });
    const body = await response.json();

    expect(body.documents).toEqual([]);
  });

  it("échappe l'email et l'IP fournis par le visiteur avant la notification", async () => {
    await GET(
      new NextRequest("http://localhost/api/dataroom/token", {
        headers: { "x-dataroom-password": "correct",
          "x-forwarded-for": "<b>1.2.3.4</b>",
          "x-viewer-email": '<a href="https://phish.test">cliquez</a>',
        },
      }),
      { params: Promise.resolve({ token: SHARE_TOKEN }) }
    );

    expect(sendDataroomAccessEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        viewerIp: "127.0.0.1",
        viewerEmail: "&lt;a href=&quot;https://phish.test&quot;&gt;cliquez&lt;/a&gt;",
      })
    );
  });

  it("cherche l'empreinte du jeton ; un ancien CUID ou une empreinte rejouée → 404 sans requête (revue du 20/12/2026)", async () => {
    prismaMock.dataroom.findUnique.mockResolvedValue(null);
    await GET(new NextRequest("http://localhost/api/dataroom/token", { headers: { "x-dataroom-password": "correct" } }), { params: Promise.resolve({ token: SHARE_TOKEN }) });
    expect(prismaMock.dataroom.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { shareToken: hashDataroomShareToken(SHARE_TOKEN) } }),
    );

    prismaMock.dataroom.findUnique.mockClear();
    for (const token of ["cmn0i838h0001u1twh40z9zsg", hashDataroomShareToken(SHARE_TOKEN)]) {
      const res = await GET(new NextRequest("http://localhost/api/dataroom/token", { headers: { "x-dataroom-password": "correct" } }), { params: Promise.resolve({ token }) });
      expect(res.status).toBe(404);
    }
    expect(prismaMock.dataroom.findUnique).not.toHaveBeenCalled();
  });

  describe("mode « E-mail requis » : adresse vérifiée seulement (revue du 20/12/2026, constat 6)", () => {
    const shareTokenHash = hashDataroomShareToken(SHARE_TOKEN);
    beforeEach(() => {
      prismaMock.dataroom.findUnique.mockResolvedValue({
        id: "dr-1", societyId: "soc-1", name: "DD", description: null, status: "ACTIF", expiresAt: new Date("2099-01-01"),
        password: "hash", accessMode: "EMAIL_REQUIRED", shareToken: shareTokenHash,
        creator: { email: "owner@test.fr" }, documents: [],
      } as never);
    });

    it("refuse une adresse simplement déclarée dans l'en-tête", async () => {
      const res = await GET(
        new NextRequest("http://localhost/api/dataroom/token", { headers: { "x-dataroom-password": "correct", "x-viewer-email": "pdg@cible.fr" } }),
        { params: Promise.resolve({ token: SHARE_TOKEN }) },
      );
      expect(res.status).toBe(401);
      expect((await res.json()).requiresEmailVerification).toBe(true);
      expect(prismaMock.dataroomAccess.create).not.toHaveBeenCalled();
    });

    it("n'enregistre que l'adresse du jeton vérifié, jamais celle de l'en-tête", async () => {
      const viewerToken = issueViewerToken({ dataroomId: "dr-1", shareTokenHash }, "jean@exemple.fr");
      const res = await GET(
        new NextRequest("http://localhost/api/dataroom/token", {
          headers: { "x-dataroom-password": "correct", "x-viewer-token": viewerToken, "x-viewer-email": "pdg@cible.fr" },
        }),
        { params: Promise.resolve({ token: SHARE_TOKEN }) },
      );
      expect(res.status).toBe(200);
      expect(prismaMock.dataroomAccess.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ viewerEmail: "jean@exemple.fr" }) }),
      );
    });

    it("refuse le jeton d'une autre dataroom", async () => {
      const viewerToken = issueViewerToken({ dataroomId: "dr-2", shareTokenHash }, "jean@exemple.fr");
      const res = await GET(
        new NextRequest("http://localhost/api/dataroom/token", { headers: { "x-dataroom-password": "correct", "x-viewer-token": viewerToken } }),
        { params: Promise.resolve({ token: SHARE_TOKEN }) },
      );
      expect(res.status).toBe(401);
    });
  });
});
