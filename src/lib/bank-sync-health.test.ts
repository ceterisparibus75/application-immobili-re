import { afterEach, expect, it, vi } from "vitest";
import { getBankSyncHealthAlerts } from "./bank-sync-health";
const findMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { bankAccount: { findMany } } }));
const now = new Date("2026-12-29T11:00:00Z");
const account = {id:"test",bankName:"Banque fictive",accountName:"Courant",lastSyncAt:now,
  lastSyncAttemptAt:now, connection:{provider:"POWENS",expiresAt:null}};
async function read(...rows: object[]) {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  findMany.mockResolvedValue(rows);
  const x = await getBankSyncHealthAlerts("SCI-test");
  expect(findMany).toHaveBeenCalledWith(expect.objectContaining({where:{societyId:"SCI-test",isActive:true}}));
  return x;
}
afterEach(()=> {vi.useRealTimers();vi.clearAllMocks();});
it("signale les trois avis fictifs de janvier sans déclarer de panne",async()=>{
  const rows=["BRED","Crédit Agricole","Caisse d’Épargne"].map((bankName,i)=>({...account,bankName,
    connection:{provider:"POWENS",expiresAt:new Date(i?"2027-01-03T23:00Z":"2027-01-02T23:00Z")}}));
  const results=await read(...rows);
  expect(results.map(x=>x.kind)).toEqual(["expiring","expiring","expiring"]);
  expect(results[0].detail).toContain("03/01/2027");
  expect(results[1].detail).toContain("04/01/2027");
});
it("une tentative récente ne rajeunit pas une réussite de 48 heures",async()=>{
  const rows=await read({...account,lastSyncAt:new Date(+now-48*3600000)},account,{...account,connection:null});
  expect(rows.map(x=>x.kind)).toEqual(["stale"]);
});
it("distingue une erreur, une absence de date et une reprise interrompue",async()=>{
  const rows=await read({...account,lastSyncAt:null},{...account,syncResumeOffset:50},{...account,lastSyncError:"test"});
  expect(rows.map(x=>x.kind)).toEqual(["error","stale","stale"]);
  expect(rows[2].message).toContain("incomplet");
});
it("un avis proche ne masque pas un import interrompu",async()=>{
  const [a]=await read({...account,syncResumeOffset:50,connection:{provider:"POWENS",expiresAt:new Date("2027-01-03")}});
  expect(a).toMatchObject({kind:"expiring",freshness:"Import incomplet"});
});
