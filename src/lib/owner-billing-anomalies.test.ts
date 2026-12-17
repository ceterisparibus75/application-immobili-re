/**
 * Relecture R15, I4 : propriétaires facturés deux fois détectés sur l'état en base (cron
 * sync-subscriptions), une fois par jour au plus.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const mocks = vi.hoisted(() => ({ reportError: vi.fn(), createAuditLog: vi.fn() }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: mocks.reportError, logNonBlocking: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: mocks.createAuditLog }));

import { DOUBLE_BILLING_AUDIT_ENTITY, reportOwnersWithDoubleBilling } from "./owner-billing-anomalies";

const later = new Date(Date.now() + 20 * 86_400_000);
const contract = (id: string, ownerId: string, cancelAt: Date | null = null) => ({
  id,
  ownerId,
  subscription: { planId: "PRO", status: "ACTIVE", stripeSubscriptionId: `sub_${id}`, trialEnd: null, cancelAt },
});

beforeEach(() => {
  mocks.reportError.mockReset();
  mocks.createAuditLog.mockReset();
  prismaMock.auditLog.findFirst.mockResolvedValue(null);
});

describe("reportOwnersWithDoubleBilling", () => {
  it("deux contrats durables (résiliation annulée) : signalé, journal d'audit écrit", async () => {
    prismaMock.society.findMany.mockResolvedValue([contract("A", "u1"), contract("X", "u1")] as never);
    expect(await reportOwnersWithDoubleBilling()).toBe(1);
    expect(mocks.reportError).toHaveBeenCalledTimes(1);
    expect(mocks.createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ societyId: "A", entity: DOUBLE_BILLING_AUDIT_ENTITY, entityId: "u1" }));
  });

  it("coexistence normale (l'autre contrat a sa résiliation programmée) : rien", async () => {
    prismaMock.society.findMany.mockResolvedValue([contract("A", "u1"), contract("X", "u1", later)] as never);
    expect(await reportOwnersWithDoubleBilling()).toBe(0);
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  it("déjà signalé aujourd'hui : pas de second signalement", async () => {
    prismaMock.society.findMany.mockResolvedValue([contract("A", "u1"), contract("X", "u1")] as never);
    prismaMock.auditLog.findFirst.mockResolvedValue({ id: "log" } as never);
    expect(await reportOwnersWithDoubleBilling()).toBe(0);
    expect(mocks.reportError).not.toHaveBeenCalled();
    expect(mocks.createAuditLog).not.toHaveBeenCalled();
  });

  it("propriétaires distincts : jamais regroupés", async () => {
    prismaMock.society.findMany.mockResolvedValue([contract("A", "u1"), contract("B", "u2")] as never);
    expect(await reportOwnersWithDoubleBilling()).toBe(0);
  });
});
