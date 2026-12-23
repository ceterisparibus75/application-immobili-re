// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { prismaMock } from "@/test/mocks/prisma";

const { requireActiveSocietyRouteContext, download } = vi.hoisted(() => ({
  requireActiveSocietyRouteContext: vi.fn(),
  download: vi.fn(),
}));

vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext }));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ storage: { from: vi.fn(() => ({ download })) } })),
}));

import { GET } from "./route";

const call = (id: string) => GET(new Request(`http://localhost/api/tenants/${id}/insurance-file`) as never, { params: Promise.resolve({ id }) });

describe("GET /api/tenants/[id]/insurance-file", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
    requireActiveSocietyRouteContext.mockResolvedValue({ societyId: "soc-1", userId: "user-1" });
    download.mockResolvedValue({ data: new Blob(["%PDF-1.7"], { type: "application/pdf" }), error: null });
  });

  it("sert l'attestation d'un locataire de la société active (rôle gestionnaire au moins)", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ id: "t-1", insuranceStoragePath: "insurance/t-1/1766_att.pdf" } as never);

    const response = await call("t-1");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(await response.text()).toBe("%PDF-1.7");
    expect(requireActiveSocietyRouteContext).toHaveBeenCalledWith({ minRole: "GESTIONNAIRE", access: { module: "locataires", permission: "read" } });
    expect(prismaMock.tenant.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "t-1", societyId: "soc-1", deletedAt: null } })
    );
    expect(download).toHaveBeenCalledWith("insurance/t-1/1766_att.pdf");
  });

  it("anti-IDOR : locataire d'une autre société → 404, rien n'est lu", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(null);
    expect((await call("t-autre")).status).toBe(404);
    expect(download).not.toHaveBeenCalled();
  });

  it("chemin hors du dossier du locataire → 404", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ id: "t-1", insuranceStoragePath: "insurance/t-2/att.pdf" } as never);
    expect((await call("t-1")).status).toBe(404);
    expect(download).not.toHaveBeenCalled();
  });

  it("rôle insuffisant ou société non autorisée : la réponse de la garde est renvoyée", async () => {
    requireActiveSocietyRouteContext.mockResolvedValue(NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 }));
    expect((await call("t-1")).status).toBe(403);
    expect(prismaMock.tenant.findFirst).not.toHaveBeenCalled();
  });
});
