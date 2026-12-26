import { describe, expect, it } from "vitest";
import { isPublicRoute, shouldRedirectAppHostToWww } from "./public-routes";

describe("isPublicRoute", () => {
  it.each([
    "/",
    "/login",
    "/signup",
    "/dataroom/share/tok-1",
    "/api/dataroom/tok-1",
    "/api/dataroom-health",
    "/api/dataroom/tok-1/portfolio",
    "/api/dataroom/tok-1/email-code",
    "/api/dataroom/tok-1/verify-email",
    "/api/documents/doc-1/analyze",
    "/api/supplier-invoices/inv-1/analyze",
    "/api/cron/daily-digest",
    "/api/webhooks/stripe",
    "/blog/article",
    "/logiciel-gestion-immobiliere",
    "/logiciel-gestion-locative",
    "/logiciel-gestion-sci",
    "/logiciel-fonciere",
    "/logiciel-gestion-patrimoine-immobilier",
    "/logiciel-gestion-baux-commerciaux",
    "/manifest.json",
    "/llms.txt",
    "/llms-full.txt",
    "/a-propos",
    "/pilote",
    "/pilote/sci",
    // API publique v1 : authentifiée par clé API dans la route, jamais par session.
    "/api/v1/buildings",
    "/api/v1/buildings/b-1",
    "/api/v1/webhooks/wh-1",
    "/api/v1/openapi",
  ])("%s est public", (path) => {
    expect(isPublicRoute(path)).toBe(true);
  });

  it.each([
    "/dataroom",
    "/dataroom/dr-1",
    "/dataroom/supervision",
    "/signatures",
    "/api/signatures/docusign/callback",
    "/api/dataroom-health/other",
    "/api/dataroom/tok-1/portfolio/other",
    "/dataroom/shareholders",
    "/dataroom/share",
    "/dataroom/share/tok-1/autre",
    "/api/dataroom",
    "/api/dataroom/tok-1/documents",
    "/api/dataroom/tok-1/email-code/autre",
    "/api/dataroom/tok-1/autre-chose",
    "/api/admin/migrate",
    "/api/cron/daily-digest/other",
    "/api/cron/new-job",
    "/api/authentication",
    "/api/publicity",
    "/api/webhooks/unknown",
    "/api/portal-other",
    "/api/portal/documents/other/extra/file",
    "/portal-admin",
    "/api/documents/doc-1/chat",
    "/proprietaire",
    "/login/two-factor",
    "/logiciel",
    "/logiciel-gestion-immobiliere/autre",
    "/llms.txt/autre",
    "/manifest.json.bak",
    "/a-propos/autre",
    "/pilote/autre",
    "/pilote/sci/autre",
    "/pilotes",
    "/pilote-sci",
    "/api/v1",
    "/api/v1x/buildings",
    "/api/buildings",
  ])("%s n'est pas public", (path) => {
    expect(isPublicRoute(path)).toBe(false);
  });

  it("routes de débogage : seulement si autorisées", () => {
    expect(isPublicRoute("/api/debug/x")).toBe(false);
    expect(isPublicRoute("/api/debug/x", { allowDebugRoutes: true })).toBe(true);
  });
});

describe("shouldRedirectAppHostToWww", () => {
  it.each([
    "/blog",
    "/blog/article",
    "/aide",
    "/aide/locatif",
    "/pricing",
    "/pricing/solutions",
    "/securite",
    "/logiciel-gestion-locative",
    "/llms.txt",
  ])("%s sur app part vers www", (path) => {
    expect(shouldRedirectAppHostToWww("app.mygestia.immo", path)).toBe(true);
  });

  it.each([
    "/",
    "/login",
    "/signup",
    "/dashboard",
    "/portal",
    "/api/auth/session",
    "/blogueur",
  ])("%s sur app reste sur app", (path) => {
    expect(shouldRedirectAppHostToWww("app.mygestia.immo", path)).toBe(false);
  });

  it("ne redirige jamais depuis www", () => {
    expect(shouldRedirectAppHostToWww("www.mygestia.immo", "/blog")).toBe(false);
  });
});
