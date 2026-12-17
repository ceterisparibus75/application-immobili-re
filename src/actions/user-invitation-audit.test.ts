// @vitest-environment node
/**
 * Création des utilisateurs (audit Codex du 16/12/2026) :
 * - A232 : le compte créé par un administrateur de société est rattaché à sa
 *   société dans la même opération (idempotente, reprenable), l'invitation
 *   ne part qu'après ce rattachement ; la visibilité reste stricte ailleurs.
 * - A233 : un refus de la messagerie est une erreur, l'invitation reste « à renvoyer ».
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";
import { buildMembership } from "@/test/factories";

const { checkSubscriptionActive, checkUserLimit, getUserSeatLimit, sendNewUserInviteEmail } = vi.hoisted(() => ({
  checkSubscriptionActive: vi.fn(),
  checkUserLimit: vi.fn(),
  getUserSeatLimit: vi.fn(),
  sendNewUserInviteEmail: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/plan-limits", () => ({ checkSubscriptionActive, checkUserLimit, getUserSeatLimit, userEndOfPeriodWarning: vi.fn(async () => null) }));
vi.mock("@/lib/email", () => ({ sendNewUserInviteEmail }));
vi.mock("@/lib/env", () => ({ env: { AUTH_URL: "https://app.test" } }));
vi.mock("bcryptjs", () => ({ compare: vi.fn(), hash: vi.fn().mockResolvedValue("hashed") }));

import { assignUserToSociety, createUser, resendInvitation } from "./user";

const SOCIETY_ID = "cm8m6m6m6000008l2a1bcdefg";
const NEW_USER_ID = "cm8m6m6m6000008l2a1newusr";
const CALLER_ID = "user-1";

type Membership = { userId: string; societyId: string; role: string; invitationSentAt?: Date | null; invitationError?: string | null };

/** Base minimale en mémoire : comptes et rattachements. */
function setupStore(initial: { users?: Array<{ id: string; email: string; lastLoginAt: Date | null }>; memberships?: Membership[] } = {}) {
  const users = [...(initial.users ?? [])];
  const memberships: Membership[] = [
    { userId: CALLER_ID, societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" },
    ...(initial.memberships ?? []),
  ];
  prismaMock.user.findUnique.mockImplementation((async (args: { where: { email?: string; id?: string } }) =>
    users.find((u) => (args.where.email ? u.email === args.where.email : u.id === args.where.id)) ?? null) as never);
  prismaMock.user.create.mockImplementation((async (args: { data: { email: string } }) => {
    const u = { id: NEW_USER_ID, email: args.data.email, lastLoginAt: null };
    users.push(u);
    return u;
  }) as never);
  prismaMock.user.update.mockImplementation((async (args: { where: { id: string } }) =>
    users.find((u) => u.id === args.where.id)) as never);
  prismaMock.userSociety.findUnique.mockImplementation((async (args: { where: { userId_societyId: { userId: string; societyId: string } } }) => {
    const { userId, societyId } = args.where.userId_societyId;
    if (userId === CALLER_ID) return buildMembership(UserRole.ADMIN_SOCIETE, { societyId });
    return memberships.find((m) => m.userId === userId && m.societyId === societyId) ?? null;
  }) as never);
  prismaMock.userSociety.upsert.mockImplementation((async (args: { create: Membership }) => {
    const found = memberships.find((m) => m.userId === args.create.userId && m.societyId === args.create.societyId);
    if (found) return found;
    memberships.push({ ...args.create });
    return args.create;
  }) as never);
  prismaMock.userSociety.updateMany.mockImplementation((async (args: { where: { userId: string; societyId?: string | { in: string[] } }; data: Partial<Membership> }) => {
    let count = 0;
    for (const m of memberships) {
      const sid = args.where.societyId;
      const matchSociety = !sid || (typeof sid === "string" ? m.societyId === sid : sid.in.includes(m.societyId));
      if (m.userId === args.where.userId && matchSociety) {
        Object.assign(m, args.data);
        count++;
      }
    }
    return { count };
  }) as never);
  prismaMock.userSociety.findMany.mockImplementation((async (args: { where: { userId?: string; societyId?: { in: string[] } } }) => {
    if (args.where.userId) return memberships.filter((m) => m.userId === args.where.userId && ["ADMIN_SOCIETE", "SUPER_ADMIN"].includes(m.role));
    return memberships.filter((m) => args.where.societyId?.in.includes(m.societyId));
  }) as never);
  prismaMock.userSociety.count.mockImplementation((async () => memberships.filter((m) => m.societyId === SOCIETY_ID).length) as never);
  prismaMock.userSociety.findFirst.mockResolvedValue({ role: "ADMIN_SOCIETE", societyId: SOCIETY_ID } as never);
  prismaMock.society.findUnique.mockResolvedValue({ name: "SCI Soleil" } as never);
  return { users, memberships };
}

const input = { name: "Martin", firstName: "Alice", email: "Alice@Example.com", societyId: SOCIETY_ID, role: "GESTIONNAIRE" as const };

describe("createUser — compte rattaché à la société de l'administrateur (A232)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    checkSubscriptionActive.mockResolvedValue({ active: true });
    checkUserLimit.mockResolvedValue({ allowed: true });
    getUserSeatLimit.mockResolvedValue({ limited: false });
    sendNewUserInviteEmail.mockResolvedValue({ success: true, emailId: "em_1" });
  });

  it("crée le compte, le rattache à la société avec le rôle choisi, puis invite", async () => {
    const store = setupStore();
    const r = await createUser(input);

    expect(r).toEqual({ success: true, data: { id: NEW_USER_ID } });
    const m = store.memberships.find((x) => x.userId === NEW_USER_ID);
    expect(m).toMatchObject({ societyId: SOCIETY_ID, role: "GESTIONNAIRE" });
    expect(m?.invitationSentAt).toBeInstanceOf(Date);
    // L'invitation part après le rattachement.
    const upsertOrder = prismaMock.userSociety.upsert.mock.invocationCallOrder[0];
    expect(sendNewUserInviteEmail.mock.invocationCallOrder[0]).toBeGreaterThan(upsertOrder);
    expect(sendNewUserInviteEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "alice@example.com" }));
  });

  it("reprise : un compte jamais connecté resté sans société est rattaché puis invité", async () => {
    const store = setupStore({ users: [{ id: NEW_USER_ID, email: "alice@example.com", lastLoginAt: null }] });
    const r = await createUser(input);
    expect(r.success).toBe(true);
    expect(store.memberships.filter((x) => x.userId === NEW_USER_ID)).toHaveLength(1);
    expect(prismaMock.user.create).not.toHaveBeenCalled();
    expect(sendNewUserInviteEmail).toHaveBeenCalledTimes(1);

    // Deuxième essai : même état, aucun second rattachement.
    const again = await createUser(input);
    expect(again.success).toBe(true);
    expect(store.memberships.filter((x) => x.userId === NEW_USER_ID)).toHaveLength(1);
  });

  it("le contrôle de visibilité reste strict pour rattacher un compte d'une autre société (anti-IDOR)", async () => {
    setupStore({ users: [{ id: NEW_USER_ID, email: "x@example.com", lastLoginAt: new Date() }] });
    const r = await assignUserToSociety({ userId: NEW_USER_ID, societyId: SOCIETY_ID, role: "LECTURE" });
    expect(r).toEqual({ success: false, error: "Utilisateur introuvable" });
  });
});

describe("invitation : résultat de la messagerie contrôlé (A233)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    checkSubscriptionActive.mockResolvedValue({ active: true });
    checkUserLimit.mockResolvedValue({ allowed: true });
    getUserSeatLimit.mockResolvedValue({ limited: false });
  });

  it("création : refus de la messagerie = erreur claire, compte rattaché, invitation à renvoyer", async () => {
    sendNewUserInviteEmail.mockResolvedValue({ success: false, error: "Domaine non vérifié" });
    const store = setupStore();
    const r = await createUser(input);

    expect(r.success).toBe(false);
    expect(r.error).toContain("Domaine non vérifié");
    expect(r.error).toContain("Renvoyer l'invitation");
    const m = store.memberships.find((x) => x.userId === NEW_USER_ID);
    expect(m).toMatchObject({ societyId: SOCIETY_ID, invitationError: "Domaine non vérifié" });
    expect(m?.invitationSentAt ?? null).toBeNull();
  });

  it("renvoi : refus de la messagerie = erreur, l'invitation reste à renvoyer", async () => {
    sendNewUserInviteEmail.mockResolvedValue({ success: false, error: "Quota dépassé" });
    const store = setupStore({
      users: [{ id: NEW_USER_ID, email: "alice@example.com", lastLoginAt: null }],
      memberships: [{ userId: NEW_USER_ID, societyId: SOCIETY_ID, role: "GESTIONNAIRE", invitationSentAt: null }],
    });
    const r = await resendInvitation(NEW_USER_ID);
    expect(r.success).toBe(false);
    expect(r.error).toContain("Quota dépassé");
    expect(store.memberships.find((x) => x.userId === NEW_USER_ID)).toMatchObject({ invitationError: "Quota dépassé", invitationSentAt: null });
  });

  it("renvoi : compte hors des sociétés de l'administrateur = introuvable (anti-IDOR)", async () => {
    sendNewUserInviteEmail.mockResolvedValue({ success: true });
    setupStore({ users: [{ id: NEW_USER_ID, email: "alice@example.com", lastLoginAt: null }] });
    const r = await resendInvitation(NEW_USER_ID);
    expect(r).toEqual({ success: false, error: "Utilisateur introuvable" });
    expect(sendNewUserInviteEmail).not.toHaveBeenCalled();
  });
});
