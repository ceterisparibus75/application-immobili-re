// @vitest-environment node
vi.mock("@/lib/stripe-delay", () => ({ planStripe: vi.fn().mockResolvedValue(null), clearStripe: {} }));
import { planStripe } from "@/lib/stripe-delay";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prismaMock } from "@/test/mocks/prisma";

const { auth, exchangeConnectOAuthCode, retrieveConnectAccount, requireSocietyAccess, createAuditLog } =
  vi.hoisted(() => ({
    auth: vi.fn(),
    exchangeConnectOAuthCode: vi.fn(),
    retrieveConnectAccount: vi.fn(),
    requireSocietyAccess: vi.fn(),
    createAuditLog: vi.fn(),
  }));

vi.mock("@/lib/auth", () => ({ auth }));
vi.mock("@/lib/stripe-connect", () => ({ exchangeConnectOAuthCode, retrieveConnectAccount }));
vi.mock("@/lib/permissions", () => ({ requireSocietyAccess }));
vi.mock("@/lib/audit", () => ({ createAuditLog }));

import { GET } from "./route";
import { STRIPE_CONNECT_NONCE_COOKIE } from "@/lib/stripe-connect-state";

const NONCE = "0123456789abcdef0123456789abcdef";
const STATE = `soc-1.user-1.${NONCE}`;

function callback(state: string, cookieNonce?: string) {
  const url = `https://app.test/api/stripe/connect/callback?code=ac_123&state=${encodeURIComponent(state)}`;
  const headers: Record<string, string> = {};
  if (cookieNonce !== undefined) headers.cookie = `${STRIPE_CONNECT_NONCE_COOKIE}=${cookieNonce}`;
  return GET(new NextRequest(url, { headers }));
}

describe("GET /api/stripe/connect/callback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.mockResolvedValue({ user: { id: "user-1" } });
    requireSocietyAccess.mockResolvedValue(undefined);
    exchangeConnectOAuthCode.mockResolvedValue({ stripeUserId: "acct_attaquant" });
    retrieveConnectAccount.mockResolvedValue({ charges_enabled: true, payouts_enabled: true });
    createAuditLog.mockResolvedValue(undefined);
    prismaMock.society.update.mockResolvedValue({} as never);
  });

  it("refuse un retour sans cookie de nonce (state forgé / lien piégé)", async () => {
    const res = await callback(STATE);

    expect(res.headers.get("location")).toContain("stripe_connect=erreur");
    expect(exchangeConnectOAuthCode).not.toHaveBeenCalled();
    expect(prismaMock.society.update).not.toHaveBeenCalled();
  });

  it("refuse un nonce qui ne correspond pas au cookie", async () => {
    const res = await callback(STATE, "ffffffffffffffffffffffffffffffff");

    expect(res.headers.get("location")).toContain("stripe_connect=erreur");
    expect(exchangeConnectOAuthCode).not.toHaveBeenCalled();
  });

  it("accepte un retour dont le nonce correspond au cookie, puis efface le cookie", async () => {
    const res = await callback(STATE, NONCE);

    expect(res.headers.get("location")).toContain("stripe_connect=ok");
    expect(exchangeConnectOAuthCode).toHaveBeenCalledWith("ac_123");
    expect(planStripe).toHaveBeenCalledWith("soc-1","user-1","acct_attaquant");
    expect(prismaMock.society.update).not.toHaveBeenCalled();
    const cleared = res.cookies.get(STRIPE_CONNECT_NONCE_COOKIE);
    expect(cleared?.value).toBe("");
  });

  it("efface le cookie même en cas de refus", async () => {
    const res = await callback(STATE, "ffffffffffffffffffffffffffffffff");
    expect(res.cookies.get(STRIPE_CONNECT_NONCE_COOKIE)?.value).toBe("");
  });

  it("refuse si la session ne correspond pas à l'utilisateur du state", async () => {
    auth.mockResolvedValue({ user: { id: "user-2" } });
    const res = await callback(STATE, NONCE);

    expect(res.headers.get("location")).toContain("stripe_connect=erreur");
    expect(exchangeConnectOAuthCode).not.toHaveBeenCalled();
  });
});
