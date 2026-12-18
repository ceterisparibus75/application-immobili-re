/**
 * Relecture R15, I4 : propriétaires facturés deux fois détectés sur l'état en base (cron
 * sync-subscriptions), une fois par jour au plus.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const mocks = vi.hoisted(() => ({ reportError: vi.fn() }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: mocks.reportError, logNonBlocking: vi.fn() }));

import { DOUBLE_BILLING_MARK_IDENTIFIER, reportOwnersWithDoubleBilling } from "./owner-billing-anomalies";

const later = new Date(Date.now() + 20 * 86_400_000);
const contract = (id: string, ownerId: string, cancelAt: Date | null = null) => ({
  id,
  ownerId,
  subscription: { planId: "PRO", status: "ACTIVE", stripeSubscriptionId: `sub_${id}`, trialEnd: null, cancelAt },
});

beforeEach(() => {
  mocks.reportError.mockReset();
  prismaMock.verificationToken.create.mockResolvedValue({} as never);
  prismaMock.verificationToken.deleteMany.mockResolvedValue({ count: 0 } as never);
});

describe("reportOwnersWithDoubleBilling", () => {
  it("deux contrats durables (résiliation annulée) : Sentry seul, rien dans le journal d'audit", async () => {
    prismaMock.society.findMany.mockResolvedValue([contract("A", "u1"), contract("X", "u1")] as never);
    expect(await reportOwnersWithDoubleBilling(new Date("2026-12-17T07:30:00Z"))).toBe(1);
    expect(mocks.reportError).toHaveBeenCalledTimes(1);
    expect(mocks.reportError.mock.calls[0][2]).toEqual(expect.objectContaining({ ownerId: "u1", societyIds: ["A", "X"] }));
    expect(prismaMock.verificationToken.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ identifier: DOUBLE_BILLING_MARK_IDENTIFIER, token: "owner-double-billing:u1:2026-12-17" }),
    });
    expect(prismaMock.auditLog.create).not.toHaveBeenCalled();
    expect(prismaMock.auditLog.findFirst).not.toHaveBeenCalled();
  });

  it("coexistence normale (l'autre contrat a sa résiliation programmée) : rien", async () => {
    prismaMock.society.findMany.mockResolvedValue([contract("A", "u1"), contract("X", "u1", later)] as never);
    expect(await reportOwnersWithDoubleBilling()).toBe(0);
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  it("déjà signalé aujourd'hui : pas de second signalement", async () => {
    prismaMock.society.findMany.mockResolvedValue([contract("A", "u1"), contract("X", "u1")] as never);
    prismaMock.verificationToken.create.mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }));
    expect(await reportOwnersWithDoubleBilling()).toBe(0);
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  it("propriétaires distincts : jamais regroupés", async () => {
    prismaMock.society.findMany.mockResolvedValue([contract("A", "u1"), contract("B", "u2")] as never);
    expect(await reportOwnersWithDoubleBilling()).toBe(0);
  });
});
