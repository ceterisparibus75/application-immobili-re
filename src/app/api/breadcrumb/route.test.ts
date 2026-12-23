import { expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prismaMock } from "@/test/mocks/prisma";
import { buildMembership } from "@/test/factories";
import { GET } from "./route";

vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "user-1" } }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "society-1" }) }) }));

it("résout uniquement les segments lisibles de la société active", async () => {
  prismaMock.society.findUnique.mockResolvedValue(null);
  prismaMock.userSociety.findUnique.mockResolvedValue(buildMembership("GESTIONNAIRE", {
    modulePermissions: { dashboard: ["read"], patrimoine: ["read"], locataires: [] },
  }));
  prismaMock.building.findFirst.mockResolvedValue({ name: "Les Lilas" } as never);
  const building = "cm8m6m6m6000008l2a1bcdefg";
  const tenant = "cm8m6m6m6000008l2a1bcdefh";
  const result = await GET(new NextRequest(
    "http://localhost/api/breadcrumb?path=/immeubles/" + building + "/locataires/" + tenant,
  ));
  expect(await result.json()).toEqual({ 1: "Les Lilas" });
  expect(result.headers.get("cache-control")).toContain("no-store");
  expect(prismaMock.building.findFirst).toHaveBeenCalledWith(expect.objectContaining({
    where: { id: building, societyId: "society-1" },
  }));
  expect(prismaMock.tenant.findFirst).not.toHaveBeenCalled();
});
