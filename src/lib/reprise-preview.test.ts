import {describe, it, expect, vi, afterEach} from "vitest";
import {previewRead, previewRoute} from "./reprise-preview";
import {buildNonceCsp, buildPublicCsp} from "./csp";
afterEach(()=>vi.unstubAllEnvs());
describe("Recette privée",()=>{
  for (const p of ["/api/cron/run","/api/webhooks/stripe","/api/auth/forgot-password","/api/storage/tus-patch","/api/bank","/api/invoices","/api/sign","/api/send","/api/postal","/api/pdp"]) {
    it(p,()=>{for(const m of ["GET","POST","PUT","DELETE","PATCH"]) expect(previewRoute(m,p)).toBe(false);});
  }
  it("lecture sans mutation",()=>{
    expect(previewRoute("POST","/documents")).toBe(false);
    expect(previewRoute("GET","/documents")).toBe(true);
    expect(previewRoute("POST","/login/two-factor")).toBe(true);
    expect(previewRoute("GET","/api/storage/view")).toBe(true);
  });
  it("seul stockage cible en lecture",()=>{
    const u=new URL("https://ffuhhujwysopwtynddgw.supabase.co/storage/v1/object/documents/test");
    expect(previewRead("GET",u)).toBe(true);
    expect(previewRead("POST",u)).toBe(false);
    u.hostname="fictif.invalid";
    expect(previewRead("GET",u)).toBe(false);
  });
  it("aucune origine externe autorisée dans les directives",()=>{
    vi.stubEnv("VERCEL_ENV","preview");vi.stubEnv("MG92_PRIVATE","1");
    for(const csp of [buildNonceCsp("abc"),buildPublicCsp()]) expect(csp).not.toMatch(/https:|wss:/);
  });
});
