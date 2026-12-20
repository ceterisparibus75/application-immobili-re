import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => new Map<string, unknown>());

vi.mock("@/lib/env", () => ({
  env: { ...process.env, UPSTASH_REDIS_REST_URL: "https://redis.test", UPSTASH_REDIS_REST_TOKEN: "jeton" },
}));
vi.mock("@upstash/redis", () => ({
  Redis: class {
    async set(key: string, value: unknown) { store.set(key, value); }
    async get(key: string) { return store.get(key) ?? null; }
  },
}));
vi.mock("@/lib/auth-session", () => ({ getFullSession: vi.fn(async () => ({ user: { id: "u1" } })) }));
vi.mock("@/lib/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/permissions")>()),
  requireSocietyAccess: vi.fn().mockResolvedValue({}),
}));
vi.mock("@react-pdf/renderer", () => ({ renderToBuffer: vi.fn(async () => Buffer.from("%PDF")) }));
vi.mock("@/lib/invoice-pdf", () => ({ InvoicePdf: () => null }));

import { NextRequest } from "next/server";
import { prismaMock } from "@/test/mocks/prisma";
import { GET, POST } from "./route";

describe("/api/invoices/preview-pdf — cache Redis chiffré (revue du 20/12/2026)", () => {
  beforeEach(() => {
    store.clear();
    prismaMock.society.findUnique.mockResolvedValue({ ibanEncrypted: null, bicEncrypted: null } as never);
  });

  it("ne stocke jamais les données de l'aperçu en clair, et les relit au rendu", async () => {
    const pdfData = { invoiceNumber: "", tenant: { name: "Jeanne Martin" }, society: { name: "SCI A" } };
    const res = await POST(new NextRequest("https://app.test/api/invoices/preview-pdf", {
      method: "POST",
      body: JSON.stringify({ societyId: "s1", pdfData }),
    }));
    const { token } = await res.json();
    const raw = [...store.values()][0];
    expect(typeof raw).toBe("string");
    expect(raw as string).not.toContain("Jeanne Martin");

    const pdf = await GET(new NextRequest(`https://app.test/api/invoices/preview-pdf?token=${token}`));
    expect(pdf.status).toBe(200);
  });

  it("ignore une entrée illisible (format antérieur au chiffrement)", async () => {
    store.set("invoice-preview:ancien", JSON.stringify({ data: {}, userId: "u1", societyId: "s1" }));
    const pdf = await GET(new NextRequest("https://app.test/api/invoices/preview-pdf?token=ancien"));
    expect(pdf.status).toBe(404);
  });
});
