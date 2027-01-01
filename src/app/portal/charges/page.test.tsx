import { beforeEach, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { prismaMock } from "@/test/mocks/prisma";
import Page from "./page";

const mocks = vi.hoisted(() => ({ resolve: vi.fn(), check: vi.fn(), auth: vi.fn() }));
vi.mock("@/lib/portal-auth", () => ({ requirePortalAuth: mocks.auth }));
vi.mock("@/lib/portal-tenant", () => ({ resolvePortalTenant: mocks.resolve }));
vi.mock("@/lib/charge-preflight", () => ({ checkCharges: mocks.check }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw Error(url); } }));

const row = { id:"r1", leaseId:"private-id", fiscalYear:2026, periodStart:new Date("2025-12-31T23:00:00Z"),
  periodEnd:new Date("2026-12-31"), totalCharges:150, totalProvisions:120, balance:30,
  details:{ categories:[{categoryName:"Eau",tenantShare:150,sourceIds:["private-source"]}] },
  lease:{tenantId:"alice",leaseType:"HABITATION",startDate:new Date("2023-01-01"),tenantHistories:[],
    lot:{number:"A",building:{name:"Érables"}},society:{name:"Atlas"}} };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({tenantId:"alice"});
  mocks.resolve.mockResolvedValue({tenantId:"alice",societyId:"s1"});
  mocks.check.mockResolvedValue(new Map([["r1",{errors:[]}],["bad",{errors:["refus"]}]]));
  prismaMock.tenant.findMany.mockResolvedValue([{id:"alice"}] as never);
  prismaMock.lease.findMany.mockResolvedValue([{id:"private-id"}] as never);
  prismaMock.chargeRegularization.findMany.mockResolvedValue([row] as never);
});
it("session absente",async()=>{
  mocks.auth.mockRejectedValueOnce(Error());
  await expect(Page()).rejects.toThrow("/portal/login");
  expect(mocks.resolve).not.toHaveBeenCalled();
});
it("accès révoqué",async()=>{
  mocks.resolve.mockResolvedValueOnce(null);
  await expect(Page()).rejects.toThrow("/api/portal/logout");
  expect(prismaMock.tenant.findMany).not.toHaveBeenCalled();
});
it("borne les requêtes à la société et au locataire et réduit les données du navigateur",async()=>{
  const page = await Page();
  expect(prismaMock.tenant.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{id:"alice",societyId:"s1"}}));
  expect(prismaMock.lease.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{tenantId:{in:["alice"]},societyId:"s1",deletedAt:null}}));
  expect(prismaMock.chargeRegularization.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{leaseId:{in:["private-id"]},societyId:"s1",isFinalized:true}}));
  expect(JSON.stringify(page.props.children)).not.toMatch(/private-|alice/);
  render(page);
  expect(screen.getByText(/01\/01\/2026/)).toBeVisible();
  expect(screen.getByText(/article 23/)).toBeVisible();
});
it("exclut mobilité, cotitulaire, tiers, contrôle bloquant ou manquant",async()=>{
  prismaMock.chargeRegularization.findMany.mockResolvedValue([
    {...row,lease:{...row.lease,leaseType:"MOBILITE"}},
    {...row,details:{holders:[{tenantId:"alice"},{tenantId:"bob"}]}},
    {...row,lease:{...row.lease,tenantId:"bob"}},
    {...row,id:"bad"}, {...row,id:"missing"},
  ] as never);
  render(await Page());
  expect(screen.getByText("Aucun compte rendu disponible")).toBeVisible();
  expect(screen.queryByText(/Érables/)).toBeNull();
});
