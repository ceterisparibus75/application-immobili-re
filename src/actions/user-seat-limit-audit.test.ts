// @vitest-environment node
/**
 * A234 (audit Codex du 16/12/2026) : le plafond d'utilisateurs ne s'applique
 * qu'à l'ajout d'un nouveau membre, pas au changement de rôle d'un membre.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";
import { buildMembership } from "@/test/factories";

const { checkSubscriptionActive, checkUserLimit } = vi.hoisted(() => ({
  checkSubscriptionActive: vi.fn(),
  checkUserLimit: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/plan-limits", () => ({ checkSubscriptionActive, checkUserLimit, getUserSeatLimit: vi.fn(), userEndOfPeriodWarning: vi.fn(async () => null) }));

import { assignUserToSociety } from "./user";

const SOCIETY_ID = "cm8m6m6m6000008l2a1bcdefg";
const MEMBER_ID = "cm8m6m6m6000008l2a1member";

function setup(targetMembership: { role: string } | null) {
  prismaMock.userSociety.findUnique.mockImplementation((async (args: { where: { userId_societyId: { userId: string } } }) =>
    args.where.userId_societyId.userId === "user-1"
      ? buildMembership(UserRole.ADMIN_SOCIETE, { societyId: SOCIETY_ID })
      : targetMembership ? { id: "m1", ...targetMembership } : null) as never);
  prismaMock.userSociety.findMany.mockImplementation((async (args: { where: { userId?: string } }) =>
    args.where.userId ? [{ societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" }] : [{ userId: MEMBER_ID }]) as never);
  prismaMock.user.findUnique.mockResolvedValue({ email: "m@example.com", name: "M", firstName: null } as never);
  prismaMock.userSociety.upsert.mockResolvedValue({} as never);
}

describe("assignUserToSociety — plafond d'utilisateurs (A234)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    checkSubscriptionActive.mockResolvedValue({ active: true });
    checkUserLimit.mockResolvedValue({ allowed: false, message: "Limite de 2 utilisateurs atteinte" });
  });

  it("plafond atteint : le rôle d'un membre existant se change quand même", async () => {
    setup({ role: "LECTURE" });
    const r = await assignUserToSociety({ userId: MEMBER_ID, societyId: SOCIETY_ID, role: "GESTIONNAIRE" });
    expect(r).toEqual({ success: true });
    expect(prismaMock.userSociety.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: { role: "GESTIONNAIRE" } }));
  });

  it("plafond atteint : l'ajout d'un nouveau membre reste refusé", async () => {
    setup(null);
    const r = await assignUserToSociety({ userId: MEMBER_ID, societyId: SOCIETY_ID, role: "GESTIONNAIRE" });
    expect(r).toEqual({ success: false, error: "Limite de 2 utilisateurs atteinte" });
    expect(prismaMock.userSociety.upsert).not.toHaveBeenCalled();
  });
});
