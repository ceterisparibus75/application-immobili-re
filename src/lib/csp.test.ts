import { describe, expect, it } from "vitest";
import { applyPublicCsp, buildNonceCsp, buildPublicCsp, isPageRequest } from "./csp";

describe("csp", () => {
  it("politique authentifiée : nonce + strict-dynamic", () => {
    const csp = buildNonceCsp("abc");
    expect(csp).toContain("script-src 'self' 'nonce-abc' 'wasm-unsafe-eval' 'strict-dynamic'");
    expect(csp).toContain("default-src 'self'");
  });

  it("politique publique : pas de nonce, scripts limités à l'origine et Zendesk", () => {
    const csp = buildPublicCsp();
    expect(csp).not.toContain("nonce-");
    expect(csp).toMatch(/script-src 'self' 'unsafe-inline' https:\/\/static\.zdassets\.com/);
    expect(csp).toContain("base-uri 'self'");
  });

  it("distingue les pages des routes API et fichiers", () => {
    expect(isPageRequest("/")).toBe(true);
    expect(isPageRequest("/portal/documents")).toBe(true);
    expect(isPageRequest("/api/portal/login")).toBe(false);
    expect(isPageRequest("/sw.js")).toBe(false);
    expect(isPageRequest("/manifest.json")).toBe(false);
    expect(isPageRequest("/monitoring")).toBe(false);
  });

  it("n'ajoute l'en-tête qu'aux pages", () => {
    const page = applyPublicCsp({ headers: new Headers() }, "/login");
    expect(page.headers.get("Content-Security-Policy")).toBe(buildPublicCsp());
    const api = applyPublicCsp({ headers: new Headers() }, "/api/public/x");
    expect(api.headers.get("Content-Security-Policy")).toBeNull();
  });
});

it("autorise uniquement le stockage TUS du projet de la page authentifiée",()=>{
 const host="https://test.storage.supabase.co"
 expect(buildNonceCsp("abc","https://test.supabase.co")).toContain(host);
 expect(buildNonceCsp("abc","https://test.supabase.co.example.org")).not.toContain(host);
 expect(buildNonceCsp("abc")).not.toContain(host);
 expect(buildPublicCsp()).not.toContain(host);
})
