// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { PAClient, type SubmitInvoiceMetadata } from "./pa-client";
vi.mock("@/lib/env", () => ({ env: { PA_API_BASE_URL: "https://simulation.invalid" } }));
const metadata: SubmitInvoiceMetadata = {
  invoiceNumber: "TEST", issueDate: "2026-10-01", seller: { name: "Test", siren: "123456789" },
  buyer: { name: "Fictif", siren: "" }, format: "CII", profile: "EN16931",
  currency: "EUR", totalHT: 100, totalTTC: 120, processingRule: "B2C"
};
const send = (m = metadata) => new PAClient().submitInvoice(Buffer.from("<test/>"), m, "fictif");
afterEach(() => vi.unstubAllGlobals());
it.each([{}, {id: 0}, {id:"x"}, {id:42,processing_rule:"B2B"}, {id:42,processing_rule:null}])("ne déclare pas réussi un accusé incohérent %j", async body=>{
  const fetch = vi.fn(async()=>Response.json(body));
  vi.stubGlobal("fetch",fetch);
  await expect(send()).rejects.toThrow("vérifier");
  expect(fetch).toHaveBeenCalledTimes(1);
});
it("n'envoie pas de professionnel sur le circuit particulier", async()=>{
  const fetch=vi.fn();
  vi.stubGlobal("fetch",fetch);
  await expect(send({...metadata,buyer:{...metadata.buyer,siren:"123456789"}})).rejects.toThrow("incompatible");
  expect(fetch).not.toHaveBeenCalled();
});
it("ne rejoue pas après perte de réponse",async()=>{
  const fetch=vi.fn().mockRejectedValue(new Error("réponse perdue"));
  vi.stubGlobal("fetch",fetch);
  await expect(send()).rejects.toThrow("vérifier");
  expect(fetch).toHaveBeenCalledTimes(1);
});
it("exige la règle particulière explicite avec identifiant entier",async()=>{
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({id:42,processing_rule:"B2C"})));
  await expect(send()).resolves.toMatchObject({flowId:"42",status:"DEPOSEE"});
});
it.each([{id:94},{id:"94"},{flowId:"94"}])("préserve le reçu professionnel sous forme de texte %j",async ack=>{
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json(ack)));
  await expect(send({...metadata,processingRule:undefined,buyer:{...metadata.buyer,siren:"987654321"}})).resolves.toMatchObject({flowId:"94"});
});
it("refuse un reçu professionnel vide",async()=>{
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({})));
  await expect(send({...metadata,processingRule:undefined,buyer:{...metadata.buyer,siren:"987654321"}})).rejects.toThrow("vérifier");
});
it.each([
  {id:42}, {id:42,processing_rule:""}, {id:"",processing_rule:"B2C"},
  {id:42,processing_rule:"B2C",processingRule:"B2B"},
  {id:42,processing_rule:"B2C",flowId:43},
  {id:42,processing_rule:"B2C",error:"rejet"},
  {id:42,processing_rule:"B2C",direction:"in"},
  {id:42,processing_rule:"B2C",en_invoice:{number:"autre"}},
  {id:42,processing_rule:"B2C",events:[{status_code:"api:accepted",invoice_id:43}]},
  ...["api:invalid","api:rejected","fr:210","fr:213","ppf:flow-1-rejected","inconnu"].map(status_code=>({
    id:42,processing_rule:"B2C",events:[{status_code:"api:validated"},{status_code}]
  }))
])("arrêt sans second appel pour %j", async ack=>{
  const fetch=vi.fn(async()=>Response.json(ack));
  vi.stubGlobal("fetch",fetch);
  await expect(send()).rejects.toThrow("vérifier");
  expect(fetch).toHaveBeenCalledTimes(1);
});
it.each([{id:""}, {id:"  "}, {id:null,flowId:"94"}, {flowId:" "}, {id:94,processing_rule:"B2C"}])(
  "refuse un reçu professionnel vide ou contradictoire %j",async ack=>{
    vi.stubGlobal("fetch",vi.fn(async()=>Response.json(ack)));
    await expect(send({...metadata,processingRule:undefined,buyer:{...metadata.buyer,siren:"987654321"}})).rejects.toThrow("vérifier");
  });
it.each([
  [{error:"fictif"},502],
  [{http_status_code:400,message:"refus",id:12},502],
  [{http_status_code:400,message:"refus"},400],
])("distingue refus documenté et réponse ambiguë %j",async (body,status)=>{
  const fetch=vi.fn(async()=>Response.json(body,{status:400}));
  vi.stubGlobal("fetch",fetch);
  await expect(send()).rejects.toMatchObject({status});
  expect(fetch).toHaveBeenCalledTimes(1);
});
it("conserve chaque octet XML B2C sans repli multipart après perte de réponse", async()=>{
  const xml = Buffer.from("<test>é €</test>");
  let verified = false;
  const transport = vi.fn(async (url: string, init: RequestInit) => {
    const req = new Request(url, init);
    expect(req.headers.get("content-type")).toBe("application/xml");
    expect(req.redirect).toBe("error");
    expect(req.headers.get("authorization")).toBe("Bearer fictif");
    expect(Buffer.from(await req.arrayBuffer())).toEqual(xml);
    verified = true;
    throw new Error("réponse perdue");
  });
  vi.stubGlobal("fetch", transport);
  await expect(new PAClient().submitInvoice(xml, metadata, "fictif")).rejects.toThrow("vérifier");
  expect(transport).toHaveBeenCalledTimes(1);
  expect(verified).toBe(true);
});
