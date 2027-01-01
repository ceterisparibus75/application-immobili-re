// @vitest-environment node
import { it, expect, vi, beforeEach } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import { exportLeaseList, getLeaseList } from "./lease-queries";
import { parseLeaseListQuery, buildLeaseListWhere } from "@/lib/lists/lease-list";
const fx = vi.hoisted(() => ({ access: vi.fn(), active: vi.fn() }));
vi.mock("@/lib/action-society", () => ({ getOptionalSocietyActionContext: fx.access }));
vi.mock("@/lib/baux-society", () => ({ isActiveBauxSociety: fx.active }));
beforeEach(() => {
    fx.access.mockResolvedValue({});
    fx.active.mockResolvedValue(true);
    db.leaseAmendment.findMany.mockResolvedValue([]);
    db.rentRevision.findMany.mockResolvedValue([]);
});
const row = (id: string) => ({ id, leaseNumber: "BA-" + id, startDate: new Date("2025-01-01"), leaseType: "HABITATION", status: "EN_COURS", currentRentHT: 1200, paymentFrequency: "MENSUEL", tenant: { entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Fictif", displayName: " Duo Atlas " }, lot: { number: "1", building: { name: "Atlas" } }, leaseLots: [] });

it("01 même locataire, deux numéros et une ligne sans numéro", async () => {
    db.lease.findMany.mockResolvedValue([row("1"), row("2"), { ...row("3"), leaseNumber: null }] as never);
    const out = await exportLeaseList("s", {});
    expect(out.rows.map(l => l.leaseNumber)).toEqual(["BA-1", "BA-2", ""]);
    expect(new Set(out.rows.map(l => l.tenantName)).size).toBe(1);
});

it("02 recherche du nom collectif et colonnes distinctes", async () => {
    db.lease.findMany.mockResolvedValue([row("1")] as never);
    const out = await exportLeaseList("s", { q: "Duo Atlas" });
    for (const token of ["Duo", "Atlas"])
        expect(JSON.stringify(db.lease.findMany.mock.calls[0][0]?.where)).toContain('"displayName":{"contains":"' + token + '"');
    expect(out.rows[0]).toMatchObject({ displayName: "Duo Atlas", tenantName: "Jean Fictif" });
    expect(out.rows[0]).not.toHaveProperty("signer");
});

it("04 total mensuel de 2200 et hausse future exclue", async () => {
    const rows = [row("1"), { ...row("2"), paymentFrequency: "TRIMESTRIEL", currentRentHT: 3300 }];
    db.lease.findMany.mockResolvedValue(rows as never);
    db.lease.count.mockResolvedValue(2);
    db.rentRevision.findMany.mockResolvedValue([{ leaseId: "2", effectiveDate: new Date("2099-01-01"), previousRentHT: 3000, newRentHT: 3300 }] as never);
    const out = await getLeaseList("s", parseLeaseListQuery({ tri: "mensuel" }));
    expect(out?.totalMensuel).toBe(2200);
});

it("05 égalités stables malgré ordre inverse et montant trimestriel", async () => {
    const rows = [row("b"), { ...row("c"), paymentFrequency: "TRIMESTRIEL", currentRentHT: 3000 }, row("a")];
    db.lease.count.mockResolvedValue(3);
    for (const ls of [rows, [...rows].reverse()]) {
        db.lease.findMany.mockResolvedValue(ls as never);
        expect((await getLeaseList("s", parseLeaseListQuery({ tri: "mensuel" })))?.data.map(l => l.id)).toEqual(["a", "b", "c"]);
    }
});

it("11 recherche secondaire par existence, sans concaténation de listes", async () => {
    const where = buildLeaseListWhere("s", parseLeaseListQuery({ q: "Nantes" }));
    expect(JSON.stringify(where)).toMatch(/leaseLots.*some.*city.*Nantes/);
    db.lease.findMany.mockResolvedValue([row("a")] as never);
    db.lease.count.mockResolvedValue(1);
    const list = await getLeaseList("s", parseLeaseListQuery({ q: "Nantes" }));
    expect(list?.data.map(l => l.id)).toEqual(["a"]);
});

it("06 export des 5001 lignes sur deux tranches disjointes", async () => {
    const all = Array.from({length:5001}, (_,i)=>row(String(i+1)));
    db.lease.findMany.mockResolvedValueOnce(all as never)
        .mockResolvedValueOnce(all.slice(5000) as never);
    const first = await exportLeaseList("s",{},0);
    const second = await exportLeaseList("s",{},1);
    expect(db.lease.findMany.mock.calls.map(([args])=>[args?.skip,args?.take])).toEqual([[0,5001],[5000,5001]]);
    expect([first.rows.length,first.truncated,second.rows.length,second.truncated]).toEqual([5000,true,1,false]);
    const ids = [...first.rows,...second.rows].map(item=>item.leaseNumber);
    expect(new Set(ids).size).toBe(5001);
    expect(ids.at(-1)).toBe("BA-5001");
});
