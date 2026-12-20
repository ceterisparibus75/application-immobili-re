import { beforeEach, describe, expect, it, vi } from "vitest";

const mail = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@/lib/email", () => ({ sendSecurityAlertEmail: mail.send }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: vi.fn() }));

import { prismaMock } from "@/test/mocks/prisma";
import { NEW_ADMIN_REFUSAL, alertAdminGranted, recentAdminRefusal } from "./security-alerts";

const NOW = new Date("2026-12-20T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600 * 1000);

beforeEach(() => {
  mail.send.mockReset().mockResolvedValue({ success: true });
});

describe("recentAdminRefusal — administrateur ajouté depuis moins de 48 h", () => {
  beforeEach(() => {
    prismaMock.auditLog.findFirst.mockResolvedValue(null);
  });

  it("refuse un membre ancien promu administrateur il y a moins de 48 h (journal d'audit)", async () => {
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "owner", ownerAttachedAt: null, proprietaire: null } as never);
    prismaMock.userSociety.findUnique.mockResolvedValue({ createdAt: hoursAgo(500), user: { createdAt: hoursAgo(500) } } as never);
    prismaMock.auditLog.findFirst.mockResolvedValue({ id: "log" } as never);
    expect(await recentAdminRefusal("u", "s", NOW)).toBe(NEW_ADMIN_REFUSAL);
    expect(prismaMock.auditLog.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ entity: "UserSociety", entityId: "u-s" }) }),
    );
  });

  it("refuse le « propriétaire » d'une société réclamée il y a moins de 48 h (claimSociety)", async () => {
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "u", ownerAttachedAt: hoursAgo(1), proprietaire: null } as never);
    prismaMock.userSociety.findUnique.mockResolvedValue({ createdAt: hoursAgo(500), user: { createdAt: hoursAgo(500) } } as never);
    expect(await recentAdminRefusal("u", "s", NOW)).toBe(NEW_ADMIN_REFUSAL);
  });

  it("refuse un rattachement récent", async () => {
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "owner", proprietaire: null } as never);
    prismaMock.userSociety.findUnique.mockResolvedValue({ createdAt: hoursAgo(5), user: { createdAt: hoursAgo(500) } } as never);
    expect(await recentAdminRefusal("u", "s", NOW)).toBe(NEW_ADMIN_REFUSAL);
  });

  it("refuse un compte créé récemment, même rattaché depuis longtemps", async () => {
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "owner", proprietaire: null } as never);
    prismaMock.userSociety.findUnique.mockResolvedValue({ createdAt: hoursAgo(500), user: { createdAt: hoursAgo(1) } } as never);
    expect(await recentAdminRefusal("u", "s", NOW)).toBe(NEW_ADMIN_REFUSAL);
  });

  it("accepte au-delà de 48 h", async () => {
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "owner", proprietaire: null } as never);
    prismaMock.userSociety.findUnique.mockResolvedValue({ createdAt: hoursAgo(49), user: { createdAt: hoursAgo(49) } } as never);
    expect(await recentAdminRefusal("u", "s", NOW)).toBeNull();
  });

  it("le propriétaire n'est jamais concerné (inscription du jour comprise)", async () => {
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "u", proprietaire: null } as never);
    prismaMock.userSociety.findUnique.mockResolvedValue({ createdAt: hoursAgo(1), user: { createdAt: hoursAgo(1) } } as never);
    expect(await recentAdminRefusal("u", "s", NOW)).toBeNull();
  });
});

describe("alertAdminGranted — alerte à l'ajout d'un administrateur", () => {
  it("prévient les autres administrateurs et le propriétaire, pas le nouvel administrateur", async () => {
    prismaMock.userSociety.findMany.mockResolvedValue([{ user: { email: "Admin@Example.test" } }] as never);
    prismaMock.society.findUnique.mockResolvedValue({ name: "SCI A", owner: { id: "owner", email: "owner@example.test", isActive: true } } as never);
    prismaMock.user.findUnique.mockResolvedValue({ name: "X", firstName: null, email: "x@example.test" } as never);

    expect(await alertAdminGranted({ societyId: "s", targetUserId: "new", role: "ADMIN_SOCIETE", actorUserId: "a" })).toBe(2);
    expect(prismaMock.userSociety.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ userId: { notIn: ["new", "a"] } }) }),
    );
    expect(mail.send.mock.calls.map((c) => c[0].to)).toEqual(["admin@example.test", "owner@example.test"]);
  });

  it("aucun courriel pour un rôle qui n'est pas administrateur", async () => {
    expect(await alertAdminGranted({ societyId: "s", targetUserId: "new", role: "GESTIONNAIRE", actorUserId: "a" })).toBe(0);
    expect(mail.send).not.toHaveBeenCalled();
  });
});
