/// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prismaMock as db } from "@/test/mocks/prisma";
import { parseLimit, preferencesSchema, usageEstimate, usagePeriod } from "./signature-center";
import { accountProvider, callbackPath } from "./signature-providers";
import { beginLink, linkCookie } from "./signature-link";
import { GET } from "@/app/api/signatures/docusign/callback/route";

const mock = vi.hoisted(() => ({ session: vi.fn(), permissions: vi.fn(), audit: vi.fn() }));
vi.mock("./permissions", () => ({ requireSocietyAccess: mock.permissions }));
vi.mock("./auth-session", () => ({ getFullSession: mock.session }));
vi.mock("./audit", () => ({ createAuditLog: mock.audit }));
vi.mock("./env", () => ({
  env: { AUTH_URL: "https://test.invalid", ENCRYPTION_KEY: Buffer.alloc(32).toString("base64") },
}));

const account = "abcdef00-cafe-4abc-9900-123456789012";
const network = vi.fn();
const ctx = { societyId: "s", userId: "u" };
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", network);
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("MYGESTIA_DOCUSIGN_ACCOUNT_MODE", "sandbox");
  vi.stubEnv("MYGESTIA_DOCUSIGN_ACCOUNT_CLIENT", account);
  vi.stubEnv("MYGESTIA_DOCUSIGN_ACCOUNT_SECRET", "fixture");
  mock.session.mockResolvedValue({ user: { id: "u" } });
  mock.permissions.mockResolvedValue({});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("calcule le mois UTC et les alertes sur montants entiers", () => {
  expect(usagePeriod("2026-12").until.toISOString()).toBe("2027-01-01T00:00:00.000Z");
  expect(usagePeriod("2026-13", new Date("2025-01-01")).period).toBe("2025-01");
  expect(parseLimit("1,23", true)).toBe(123);
  expect(parseLimit("1.234", true)).toBeNaN();
  expect(parseLimit("1,2")).toBeNaN();
  expect(parseLimit("")).toBeNull();
  expect(
    preferencesSchema.safeParse({ unitCents: null, monthlyBudgetCents: 10, monthlyQuota: 1 }).success,
  ).toBe(false);
  expect(usageEstimate(10, { unitCents: 20, monthlyBudgetCents: 200, monthlyQuota: 10 })).toEqual({
    cost: 200,
    budgetHit: true,
    quotaHit: true,
  });
  expect(usageEstimate(10, null)).toEqual({ cost: null, budgetHit: false, quotaHit: false });
});

it("refuse les prestataires non configurés et les mélanges de comptes test et production", () => {
  expect(accountProvider("autre", "https://test.invalid")).toBeNull();
  vi.stubEnv("VERCEL_ENV", "production");
  expect(accountProvider("docusign", "https://test.invalid")).toBeNull();
  vi.stubEnv("MYGESTIA_DOCUSIGN_ACCOUNT_MODE", "production");
  expect(accountProvider("docusign", "http://localhost")).toBeNull();
  expect(accountProvider("docusign", "https://test.invalid")?.mode).toBe("production");
  vi.stubEnv("MYGESTIA_DOCUSIGN_ACCOUNT_SECRET", "");
  expect(accountProvider("docusign", "https://test.invalid")).toBeNull();
});

async function request() {
  const link = await beginLink(ctx, account);
  const nonce = new URL(link.url).searchParams.get("state");
  const req = new NextRequest("https://test.invalid" + callbackPath + "?code=local-only&state=" + nonce);
  req.cookies.set("active-society-id", "s");
  req.cookies.set(linkCookie, link.cookie);
  return req;
}
function identity(id: string) {
  network
    .mockResolvedValueOnce(Response.json({ access_token: "temporary", refresh_token: "other" }))
    .mockResolvedValueOnce(
      Response.json({
        sub: account,
        accounts: [{ account_id: id, account_name: "Locataire test", base_uri: "https://demo.docusign.net" }],
      }),
    );
}
it("exige une session complète et les droits d’administration avant tout appel distant", async () => {
  const req = await request();
  mock.session.mockResolvedValueOnce(null);
  expect((await GET(req)).headers.get("location")).toContain("failure");
  mock.permissions.mockRejectedValueOnce(Error());
  expect((await GET(req)).headers.get("location")).toContain("failure");
  req.cookies.delete(linkCookie);
  expect((await GET(req)).headers.get("location")).toContain("failure");
  expect(network).not.toHaveBeenCalled();
  expect(db.signatureWorkspace.updateMany).not.toHaveBeenCalled();
});
it("consomme un état une seule fois et ne persiste aucun jeton", async () => {
  const req = await request();
  db.signatureWorkspace.updateMany
    .mockResolvedValueOnce({ count: 1 })
    .mockResolvedValueOnce({ count: 1 })
    .mockResolvedValueOnce({ count: 0 });
  identity(account);
  const response = await GET(req);
  expect(response.headers.get("location")).toBe("https://test.invalid/signatures?notice=linked");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  const calls = db.signatureWorkspace.updateMany.mock.calls;
  expect(calls[0][0].where).toMatchObject({
    societyId: "s",
    oauthUserId: "u",
    oauthExpiresAt: { gt: expect.any(Date) },
  });
  expect(calls[1][0].data).toMatchObject({
    accountLabel: "Locataire test",
    linkedBy: "u",
    credentials: expect.any(String),
  });
  expect(JSON.stringify(calls)).not.toContain("temporary");
  expect((await GET(req)).headers.get("location")).toContain("failure");
  expect(network).toHaveBeenCalledTimes(2);
});
it("refuse un compte différent du compte demandé", async () => {
  db.signatureWorkspace.updateMany.mockResolvedValueOnce({ count: 1 });
  identity("cccccc00-cafe-4abc-9900-123456789012");
  expect((await GET(await request())).headers.get("location")).toContain("failure");
  expect(db.signatureWorkspace.updateMany).toHaveBeenCalledTimes(1);
  expect(mock.audit).not.toHaveBeenCalled();
});
