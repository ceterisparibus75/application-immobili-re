import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const { requireActiveSocietyRouteContext } = vi.hoisted(() => ({ requireActiveSocietyRouteContext: vi.fn() }));
vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext }));

import { prismaMock } from "@/test/mocks/prisma";
import { GET } from "./route";

function call(id = "t1") {
  return GET(new Request(`https://app.test/api/tenants/${id}`), { params: Promise.resolve({ id }) });
}

describe("GET /api/tenants/[id] — revue de sécurité du 20/12/2026", () => {
  beforeEach(() => {
    requireActiveSocietyRouteContext.mockResolvedValue({ societyId: "s1", userId: "u1" });
  });

  it("exige le rôle GESTIONNAIRE (seul le formulaire de modification l'appelle)", async () => {
    requireActiveSocietyRouteContext.mockResolvedValue(NextResponse.json({}, { status: 403 }));
    const res = await call();
    expect(res.status).toBe(403);
    expect(requireActiveSocietyRouteContext).toHaveBeenCalledWith({ minRole: "GESTIONNAIRE", access: { module: "locataires", permission: "read" } });
    expect(prismaMock.tenant.findFirst).not.toHaveBeenCalled();
  });

  it("filtre par société, écarte les archivés et ne lit que les champs du formulaire", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ id: "t1" } as never);
    const res = await call();
    expect(res.status).toBe(200);
    const args = prismaMock.tenant.findFirst.mock.calls[0][0]!;
    expect(args.where).toEqual({ id: "t1", societyId: "s1", deletedAt: null });
    const fields = Object.keys(args.select ?? {});
    for (const hidden of ["idDocumentUrl", "kbisFileUrl", "insuranceStoragePath", "insuranceFileUrl", "deletedBy", "archivedReason"]) {
      expect(fields).not.toContain(hidden);
    }
  });

  it("répond 404 pour un locataire inconnu ou d'une autre société", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(null);
    expect((await call("autre")).status).toBe(404);
  });
});
