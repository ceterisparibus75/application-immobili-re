// @vitest-environment node
import {it,expect,vi,beforeEach} from "vitest";
import {prismaMock as db} from "@/test/mocks/prisma";
import {neighborLeases} from "./lease-neighbors";
import {exportLeaseList,getLeaseList} from "./lease-queries";
import {parseLeaseListQuery,buildLeaseListWhere} from "@/lib/lists/lease-list";
const fx=vi.hoisted(()=>({access:vi.fn(),active:vi.fn()}));
vi.mock("@/lib/action-society",()=>({getOptionalSocietyActionContext:fx.access}));
vi.mock("@/lib/baux-society",()=>({isActiveBauxSociety:fx.active}));
vi.mock("@/lib/lease-creation",()=>({computeLeaseEndDate:()=>new Date("2027-01-01")}));
beforeEach(()=>{
 fx.access.mockResolvedValue({});fx.active.mockResolvedValue(true);
 db.leaseAmendment.findMany.mockResolvedValue([]);db.rentRevision.findMany.mockResolvedValue([]);
});
const base={societyId:"s",lots:["l"],date:"2026-01-01",months:12};
it("08 lots principaux et secondaires, dates et société",async()=>{
 db.lease.findMany.mockResolvedValue([]);
 await neighborLeases(base);
 expect(db.lease.findMany.mock.calls[0][0]?.where).toMatchObject({societyId:"s",deletedAt:null,startDate:{lte:new Date("2027-01-01")}});
 expect(JSON.stringify(db.lease.findMany.mock.calls[0][0])).toContain("leaseLots");
});
it("08 changement de société puis retrait du droit",async()=>{
 fx.active.mockResolvedValueOnce(false);fx.access.mockResolvedValueOnce(null);
 expect(await neighborLeases(base)).toBeNull();expect(await neighborLeases(base)).toBeNull();
 expect(db.lease.findMany).not.toHaveBeenCalled();
});
it("11 recherche sur les bâtiments secondaires",()=>{
 const parts=JSON.stringify(buildLeaseListWhere("s",parseLeaseListQuery({q:"Nantes"})));
 expect(parts.match(/addressLine1/g)).toHaveLength(2);expect(parts.match(/city/g)).toHaveLength(2);
});
it("05 tri mensuel sur toutes les pages avant découpage et ordre stable",async()=>{
 const rows=Array.from({length:26},(_,i)=>({id:"l"+i,currentRentHT:i===0?3000:1200,paymentFrequency:i===0?"TRIMESTRIEL":"MENSUEL"}));
 db.lease.count.mockResolvedValue(26);
 db.lease.findMany.mockResolvedValueOnce(rows as never).mockResolvedValueOnce(rows as never).mockResolvedValueOnce(rows as never);
 const result=await getLeaseList("s",parseLeaseListQuery({tri:"mensuel",page:"2",taille:"25"}));
 expect(result?.data.map(l=>l.id)).toEqual(["l0"]);
 expect(result?.totalMensuel).toBe(31000);
});
it("06 seconde tranche de 5001 lignes, aucune répétition",async()=>{
 const row={id:"fin",leaseNumber:"BA-5001",tenant:{},startDate:new Date(),lot:{building:{}},leaseLots:[],currentRentHT:900,paymentFrequency:"MENSUEL"};
 db.lease.findMany.mockResolvedValue([row] as never);
 const result=await exportLeaseList("s",{},1);
 expect(db.lease.findMany.mock.calls[0][0]?.skip).toBe(5000);
 expect(result.rows.map(r=>r.leaseNumber)).toEqual(["BA-5001"]);expect(result.truncated).toBe(false);
 await expect(exportLeaseList("s",{},-1)).rejects.toThrow();
});
