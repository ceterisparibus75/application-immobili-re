// @vitest-environment node
import {it,expect,vi,beforeEach} from "vitest";
import {prismaMock as db} from "@/test/mocks/prisma";
import {collectNext} from "./syndic-job";
import {browse,Pause} from "./syndic-browser";
import {decrypt} from "./encryption";
import {allowedOrigins,acceptsUrl,matchesReference,relevant} from "./syndic-automatic";
vi.mock("./syndic-browser",()=>({browse:vi.fn(),Pause:class extends Error{}}));
vi.mock("./encryption",()=>({decrypt:vi.fn()}));
const target={buildingId:"b",societyId:"s",portalUrl:"https://myfoncia.com/",revision:"v1"};
const source={...target,secret:"test",page:1,position:0,nextAt:new Date(0)};
beforeEach(()=>{
  vi.clearAllMocks();
  db.syndicSource.findFirst.mockResolvedValue(source as never);
  db.syndicSource.updateMany.mockResolvedValue({count:1});
  vi.mocked(decrypt).mockReturnValue(JSON.stringify(target));
});
it("n’accepte que les domaines prévus et une référence entière",()=>{
  const origins=allowedOrigins(target.portalUrl);
  expect(acceptsUrl("https://my-foncia.fonciamillenium.net/",origins)).toBe(true);
  expect(allowedOrigins("https://agence.fr/")).toEqual([]);
  expect(acceptsUrl("https://myfoncia.com.exemple.fr/",origins)).toBe(false);
  expect(matchesReference("Bâtiment B / 13 BIS route de Béthune","13 bis route de Bethune")).toBe(true);
  expect(matchesReference("Bâtiment 1234567","123456")).toBe(false);
  expect(relevant("Décompte définitif")).toBe(true);
  expect(relevant("Contrat assurance")).toBe(false);
});
it("exclut un passage concurrent et un changement d’immeuble",async()=>{
  db.syndicSource.updateMany.mockResolvedValueOnce({count:0});
  expect(await collectNext()).toBeNull();
  vi.mocked(decrypt).mockReturnValue(JSON.stringify({...target,buildingId:"autre"}));
  expect(await collectNext()).toEqual({ok:false,imported:0});
  expect(browse).not.toHaveBeenCalled();
});
it("suspend après une vérification imposée sans nouvelle tentative",async()=>{
  vi.mocked(browse).mockRejectedValueOnce(new Pause("Code requis"));
  expect((await collectNext())?.ok).toBe(false);
  expect(db.syndicSource.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({data:expect.objectContaining({resume:"paused"})}));
});
it("reprend le curseur et consigne les PDF écartés",async()=>{
  db.syndicSource.findFirst.mockResolvedValue({...source,resume:"reading",page:4,position:8} as never);
  vi.mocked(browse).mockImplementationOnce(async(_,page,position,_check,_store,save)=>{
    expect([page,position]).toEqual([4,8]);
    await save(4,9);
    return {more:true,skipped:1,seen:1};
  });
  expect((await collectNext())?.ok).toBe(true);
  expect(db.syndicSource.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
    data:expect.objectContaining({message:expect.stringContaining("1 PDF")})}));
});
