/// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { MODULES } from "@/lib/permissions";
import { GET as health } from "@/app/api/health/route";
import { POST as samples } from "@/app/api/test-emails/route";
import { GET as diagnostic } from "@/app/api/admin/diagnostic-einvoicing/route";
import { POST as subscriptions } from "@/app/api/admin/fix-subscription/route";
import { POST as letter } from "@/app/api/ai/generate-letter/route";
import { POST as forgot } from "@/app/api/auth/forgot-password/route";
import { POST as bankPdf } from "@/app/api/bank/parse-pdf/route";
import { GET as callback } from "@/app/api/banque/callback/route";
import { GET as charge } from "@/app/api/charges/[id]/route";
import { GET as piste } from "@/app/api/chorus-pro/test-connection/route";
import { GET as accounts } from "@/app/api/comptabilite/accounts/route";
import { POST as addAccount } from "@/app/api/comptabilite/accounts/route";
import { GET as entries } from "@/app/api/comptabilite/entries/route";
import { GET as fec } from "@/app/api/comptabilite/fec/route";
import { POST as verifyFec } from "@/app/api/comptabilite/fec/route";
import { POST as consent } from "@/app/api/consent/cookie/route";
import { GET as pending } from "@/app/api/cron/apply-pending-bank-changes/route";
import { GET as watch } from "@/app/api/cron/bank-watch/route";
import { GET as monitor } from "@/app/api/cron/security-monitor/route";
import { GET as collect } from "@/app/api/cron/syndic-collect/route";
import { GET as dashboard } from "@/app/api/dashboard/export/route";
import { GET as bootstrap } from "@/app/api/society/bootstrap/route";
import { POST as statement } from "@/app/api/statements/extract/route";
import { POST as ledger } from "@/app/api/comptabilite/grand-livre/pdf/route";
import { GET as oauth } from "@/app/api/einvoicing/oauth/authorize/route";
import { GET as invoice } from "@/app/api/invoices/[id]/pdf/route";
import { POST as sendInvoice } from "@/app/api/invoices/[id]/send-email/route";
import { GET as magic } from "@/app/api/portal/magic/[token]/route";
import { GET as accountStatement } from "@/app/api/tenants/[id]/statement-pdf/route";
import { GET as valuation } from "@/app/api/valuations/[id]/pdf/route";

const { holder, mail, defer, mailLimit } = vi.hoisted(() => ({
  mailLimit: vi.fn().mockResolvedValue({ success: true }),
  holder: { prisma: null as unknown }, mail: vi.fn().mockResolvedValue({ success: true }), defer: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ get prisma() { return holder.prisma; } }));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "agent" } }) }));
vi.mock("next/cache", () => ({ unstable_cache: (load: () => unknown) => load, revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "demo" }) }) }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(url); } }));
vi.mock("@/lib/env", () => ({ env: { AUTH_URL: "https://app.test", CRON_SECRET: "fixture", TEST_EMAIL_TO: "tests@example.test" } }));
vi.mock("@/lib/after-response", () => ({ runAfterResponse: defer }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/email", () => ({
  sendReminderEmail: mail, sendInvoiceEmail: mail, sendReceiptEmail: mail, sendSignupCodeEmail: mail,
  sendNewUserEmail: mail, sendWelcomeEmail: mail, sendPortalActivationEmail: mail, sendPortalLoginCodeEmail: mail,
  sendInsuranceReminderEmail: mail, sendDataroomDocumentAddedEmail: mail, sendDataroomAccessEmail: mail,
  sendInvoiceReminderEmail: mail, sendPasswordResetEmail: mail, sendSecurityAlertEmail: mail,
}));
vi.mock("@/lib/stripe", () => ({ getStripe: () => ({ subscriptions: { list: async () => ({ data: [] }) } }) }));
vi.mock("@/lib/rate-limit", () => ({ getMailRequestRatelimit: () => ({ limit: mailLimit }), getLoginRatelimit: () => ({ limit: async () => ({ success: true }) }) }));
vi.mock("@/lib/webhook-rate-limit", () => ({ enforceWebhookRateLimit: async () => null }));
vi.mock("@/lib/portal-magic-link", () => ({ consumePortalMagicLink: async () => null }));
vi.mock("@/lib/piste", () => ({ isPisteConfigured: () => false }));
vi.mock("@/lib/stripe-delay", () => ({ applyStripe: async () => 0 }));
vi.mock("@/lib/bank-change", () => ({ applyDueBankChanges: async () => ({ applied: 2, failed: 0, realerted: 0 }) }));
vi.mock("@/lib/supplier-bank-change", () => ({ processSupplierRequests: async () => ({ applied: 1, failed: 0, realerted: 1 }) }));
vi.mock("@/lib/bank-job-health", () => ({ check: async () => ({ status: 204 }) }));
vi.mock("@/lib/security-health", () => ({ monitorHealth: async () => ({ status: 204 }) }));
vi.mock("@/lib/syndic-job", () => ({ collectNext: async () => ({ ok: true, imported: 2 }) }));

let pg: PgliteDatabase;
const base = "https://app.test/api/";
const get = (path: string) => new NextRequest(base + path);
const job = (path: string) => new NextRequest(base + "cron/" + path, { headers: { authorization: "Bearer fixture" } });
const post = (path: string, data: object) => new NextRequest(base + path, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
});
const missing = { params: Promise.resolve({ id: "clh3x2z4k0001qh8g7z1y2v3t" }) };
beforeAll(async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Service externe hors test")));
  pg = await createPgliteDatabase();
  holder.prisma = pg.prisma;
  await pg.db.exec("SET session_replication_role = origin");
  const db = pg.prisma;
  await db.user.create({ data: { id: "agent", email: "agent@example.test", passwordHash: "fixture" } });
  await db.society.create({ data: {
    id: "demo", name: "Dossier neuf", addressLine1: "2 rue Exemple", city: "Lyon", postalCode: "69001",
    legalForm: "SAS", taxRegime: "IS", vatRegime: "TVA",
  } });
  await db.userSociety.create({ data: {
    userId: "agent", societyId: "demo", role: "SUPER_ADMIN",
    modulePermissions: Object.fromEntries(MODULES.map(m => [m, ["read", "write", "delete"]])),
  } });
}, 240_000);
afterAll(async () => {
  vi.unstubAllGlobals();
  await pg?.close();
});

it("GET health constate la disponibilité de PostgreSQL", async () => {
  expect(await (await health()).json()).toMatchObject({ status: "healthy", checks: { database: { status: "ok" } } });
});
it("POST test-emails agrège les résultats du transport fictif", async () => {
  mail.mockClear();
  const response = await samples(post("test-emails", { secret: "fixture" }));
  const body = await response.json();
  const count = Object.keys(body.results).length;
  expect(count).toBeGreaterThan(0);
  expect(mail).toHaveBeenCalledTimes(count);
  expect(body.message).toContain(`${count}/${count}`);
  expect(body.message).toContain("tests@example.test");
});
it("GET diagnostic-einvoicing indique l’hôte de test", async () => {
  expect(await (await diagnostic()).json()).toMatchObject({ authApp: { AUTH_URL: "https://app.test" } });
});
it("POST fix-subscription ne synchronise rien pour un catalogue vide", async () => {
  const request = new NextRequest(base + "admin/fix-subscription", { method: "POST", headers: { authorization: "Bearer fixture" } });
  expect(await (await subscriptions(request)).json()).toEqual({ found: 0, synced: 0 });
});
it("POST generate-letter demande les champs obligatoires", async () => {
  expect((await letter(post("ai/generate-letter", {}))).status).toBe(400);
});
it("POST forgot-password programme une tâche différée simulée", async () => {
  const result = await forgot(post("auth/forgot-password", { email: "agent@example.test" }));
  expect((await result.json()).message).toContain("lien de réinitialisation");
  expect(defer).toHaveBeenCalledWith("forgot-password", expect.any(Function));
});
it("POST forgot-password conserve la réponse générique lorsque le quota est épuisé", async () => {
  defer.mockClear();
  mailLimit.mockResolvedValueOnce({ success: false });
  const result = await forgot(post("auth/forgot-password", { email: " AGENT@example.test " }));
  expect((await result.json()).message).toContain("lien de réinitialisation");
  expect(mailLimit).toHaveBeenLastCalledWith(expect.stringMatching(/^reset:[a-f0-9]{64}$/));
  expect(defer).not.toHaveBeenCalled();
});
it("POST bank/parse-pdf signale le service IA désactivé", async () => {
  expect((await bankPdf(post("bank/parse-pdf", {}))).status).toBe(503);
});
it("GET banque/callback redirige une liaison interrompue", async () => {
  await expect(callback(get("banque/callback"))).rejects.toThrow("/banque?error=missing_state");
});
it("GET chorus-pro/test-connection indique la configuration manquante", async () => {
  const result = await piste();
  expect(result.status).toBe(400);
  expect((await result.json()).ok).toBe(false);
});
it("POST puis GET comptabilite/accounts restituent le compte créé", async () => {
  const row = { code: "606300", type: "CHARGE", label: "Fournitures" };
  const created = await addAccount(post("comptabilite/accounts", row));
  expect(created.status).toBe(201);
  expect(await (await accounts()).json()).toEqual([expect.objectContaining({ code: row.code, label: row.label })]);
});
it("GET comptabilite/entries renvoie un journal vide", async () => {
  expect(await (await entries(get("comptabilite/entries?year=2025"))).json()).toEqual([]);
});
for (const [method, call] of [
  ["GET", () => fec(get("comptabilite/fec?year=2025"))],
  ["POST", () => verifyFec(post("comptabilite/fec", { year: "2025" }))],
] as const) {
  it(method + " comptabilite/fec explique le prérequis SIRET", async () => {
    const response = await call();
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("SIRET");
  });
}
it.each(["accepted", "rejected"])("POST consent/cookie enregistre %s", async decision => {
  const result = await consent(post("consent/cookie", { decision, visitorId: "visiteur-test" }));
  expect(await result.json()).toEqual({ ok: true });
});
it("GET apply-pending-bank-changes additionne les lots simulés", async () => {
  const response = await pending(job("apply-pending-bank-changes"));
  expect(await response.json()).toMatchObject({ applied: 3, failed: 0, realerted: 1 });
});
it("GET bank-watch reste silencieux si les deux sondes répondent", async () => {
  mail.mockClear();
  expect(await (await watch(job("bank-watch"))).json()).toEqual({ healthy: true });
  expect(mail).not.toHaveBeenCalled();
});
it("GET security-monitor laisse finir une exécution déjà en cours", async () => {
  await pg.prisma.bankJobStatus.create({ data: { id: "security-lease", checkedAt: new Date(), healthy: true } });
  expect((await monitor(job("security-monitor"))).status).toBe(204);
});
it("GET syndic-collect restitue le volume simulé", async () => {
  expect(await (await collect(job("syndic-collect"))).json()).toMatchObject({ imported: 2 });
});
it("GET dashboard/export produit un document PDF pour une société neuve", async () => {
  const response = await dashboard();
  expect(response.status).toBe(200);
  expect(Buffer.from(await response.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");
});
it("GET society/bootstrap sélectionne la première société et revient au tableau de bord", async () => {
  const response = await bootstrap(get("society/bootstrap"));
  expect(response.cookies.get("active-society-id")?.value).toBe("demo");
  expect(response.headers.get("location")).toBe("https://app.test/dashboard");
});
it("POST statements/extract demande le relevé absent", async () => {
  const response = await statement(new NextRequest(base + "statements/extract", { method: "POST", body: new FormData() }));
  expect(response.status).toBe(400);
  expect((await response.json()).error).toContain("fichier");
});
it("POST grand-livre/pdf signale les paramètres absents", async () => {
  const response = await ledger(post("comptabilite/grand-livre/pdf", {}));
  expect(response.status).toBe(400);
  expect((await response.json()).error.code).toBe("INVALID_PAYLOAD");
});
it("GET einvoicing/oauth/authorize signale l’intégration non configurée", async () => {
  const response = await oauth(get("einvoicing/oauth/authorize?societyId=demo"));
  expect(response.headers.get("location")).toContain("missing_config");
});
it("GET portal/magic redirige au terme du lien fictif", async () => {
  const token = "x".repeat(64);
  const response = await magic(get("portal/magic/" + token), { params: Promise.resolve({ token }) });
  expect(response.headers.get("location")).toContain("expired_link");
});
for (const [name, invoke] of [
  ["GET charges/[id]", () => charge(get("charges/absent"), missing)],
  ["GET invoices/[id]/pdf", () => invoice(get("invoices/absent/pdf"), missing)],
  ["POST invoices/[id]/send-email", () => sendInvoice(post("invoices/absent/send-email", {}), missing)],
  ["GET tenants/[id]/statement-pdf", () => accountStatement(get("tenants/absent/statement-pdf"), missing)],
  ["GET valuations/[id]/pdf", () => valuation(get("valuations/absent/pdf"), missing)],
] as const) {
  it(name + " indique que la fiche est absente", async () => {
    mail.mockClear();
    expect((await invoke()).status).toBe(404);
    expect(mail).not.toHaveBeenCalled();
  });
}
