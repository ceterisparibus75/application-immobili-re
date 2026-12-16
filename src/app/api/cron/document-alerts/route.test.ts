import { beforeEach, describe, expect, it, vi } from "vitest";

import { prismaMock } from "@/test/mocks/prisma";

const { sendMail, reportError } = vi.hoisted(() => ({
  sendMail: vi.fn().mockResolvedValue({ success: true }),
  reportError: vi.fn(),
}));
vi.mock("@/lib/email", () => ({ sendMail }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError, logNonBlocking: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: process.env }));

import { GET } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = "cron-secret";
  process.env.AUTH_URL = "https://app.test";
  prismaMock.document.findMany.mockResolvedValue([]);
  prismaMock.userSociety.findMany.mockResolvedValue([]);
});

describe("GET /api/cron/document-alerts", () => {
  it("retourne 401 si Authorization manquant", async () => {
    const response = await GET(new Request("http://localhost/api/cron/document-alerts") as never);
    expect(response.status).toBe(401);
  });

  it("retourne 401 si Authorization invalide", async () => {
    const response = await GET(
      new Request("http://localhost/api/cron/document-alerts", {
        headers: { Authorization: "Bearer wrong-secret" },
      }) as never,
    );
    expect(response.status).toBe(401);
  });

  it("retourne 401 si l'ancien header x-cron-secret est utilisé (régression Vercel Cron)", async () => {
    const response = await GET(
      new Request("http://localhost/api/cron/document-alerts", {
        headers: { "x-cron-secret": "cron-secret" },
      }) as never,
    );
    // Le helper accepte uniquement Authorization: Bearer (compatible Vercel Cron)
    expect(response.status).toBe(401);
  });

  it("accepte Authorization: Bearer <secret> (Vercel Cron)", async () => {
    const response = await GET(
      new Request("http://localhost/api/cron/document-alerts", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never,
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.sent).toBe(0);
  });

  it("A69 — un échec d'envoi n'est pas compté comme envoyé", async () => {
    prismaMock.document.findMany.mockResolvedValue([
      {
        id: "doc-1",
        societyId: "soc-1",
        fileName: "Assurance PNO.pdf",
        expiresAt: new Date(Date.now() + 10 * 24 * 3600 * 1000),
        society: { id: "soc-1", name: "SCI Test" },
        building: { name: "Résidence A" },
      },
    ] as never);
    prismaMock.userSociety.findMany.mockResolvedValue([
      { userId: "u-1", user: { email: "gestion@test.fr", firstName: "Léa" } },
      { userId: "u-2", user: { email: "admin@test.fr", firstName: "Max" } },
    ] as never);
    sendMail
      .mockResolvedValueOnce({ success: false, error: "Adresse rejetée" })
      .mockResolvedValueOnce({ success: true, emailId: "re_9" });

    const response = await GET(
      new Request("http://localhost/api/cron/document-alerts", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never,
    );
    const body = await response.json();

    expect(body).toEqual({ sent: 1, failed: 1, documentsFound: 1, success: false, outcome: "partial" });
    expect(response.status).toBe(207);
    expect(reportError).toHaveBeenCalledWith(
      "cron/document-alerts.send-failed",
      expect.any(Error),
      expect.objectContaining({ societyId: "soc-1", userId: "u-1" }),
    );
  });
});
