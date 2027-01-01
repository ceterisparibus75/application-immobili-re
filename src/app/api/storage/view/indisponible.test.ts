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
  it.each(["0","1"])("journal indisponible, accès autorisé puis retrait dl=%s",async dl=>{
    const report=vi.spyOn(console,"error").mockImplementation(()=>{})
    try {
      prismaMock.society.findUnique.mockResolvedValue({ownerId:USER_A,proprietaire:null} as never)
      const get=()=>GET(new NextRequest("https://app.test/api/storage/view?path=documents/society-1/temoin.pdf&dl="+dl))
      const read=()=>downloadFn.mockResolvedValueOnce({data:new Blob(["%PDF-fictif"]),error:null} as never)
      read()
      prismaMock.auditLog.create.mockRejectedValueOnce(new Error("temoin.pdf PDF-fictif"))
      const a=await get()
      expect(a.status).toBe(503)
      expect(await a.text()).toBe("")
      expect(a.headers.has("content-disposition")).toBe(false)
      expect(a.headers.get("cache-control")).toContain("no-store")
      expect(report).toHaveBeenCalledWith("[storage/view] audit unavailable")
      expect(JSON.stringify(report.mock.calls)).not.toMatch(/temoin.pdf|PDF-fictif/)
      expect(prismaMock.auditLog.create).toHaveBeenCalledTimes(1)
      prismaMock.society.findUnique.mockResolvedValue(null)
      expect((await get()).status).toBe(403)
      expect(downloadFn).toHaveBeenCalledTimes(1)
      prismaMock.society.findUnique.mockResolvedValue({ownerId:USER_A,proprietaire:null} as never)
      read()
      prismaMock.auditLog.create.mockResolvedValueOnce({} as never)
      expect((await get()).status).toBe(200)
      expect(prismaMock.auditLog.create).toHaveBeenCalledTimes(2)
      expect(report).toHaveBeenCalledWith("[storage/view] audit unavailable")
    }finally{ report.mockRestore() }
  })
})
