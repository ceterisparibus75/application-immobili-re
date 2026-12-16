// Invitations depuis l'administration des utilisateurs (dernier lot, 17/12/2026) : même règle
// que l'invitation d'un contact — envoi par deliverEmail, refus signalé avec son motif,
// invitation « à renvoyer » suivie sur UserSociety (invitationSentAt / invitationError).
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("bcryptjs", () => ({ hash: vi.fn().mockResolvedValue("hashed-password"), compare: vi.fn() }));
vi.mock("@/lib/email", () => ({ sendNewUserInviteEmail: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { AUTH_URL: "https://app.example.com" } }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: vi.fn() }));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { sendNewUserInviteEmail } from "@/lib/email";
import { checkUserLimit } from "@/lib/plan-limits";
import { createUser, resendInvitation } from "./user";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const EMAIL = "claire@exemple.fr";

type FakeUser = { id: string; email: string; name: string; firstName: string | null; lastLoginAt: Date | null; resetToken: string | null };
type FakeMembership = { userId: string; societyId: string; role: string; invitationSentAt: Date | null; invitationError: string | null };

/** Base minimale en mémoire pour les comptes et les rattachements. */
function fakeStore() {
  const users: FakeUser[] = [];
  const memberships: FakeMembership[] = [];
  const findMembership = (userId: string, societyId: string) =>
    memberships.find((m) => m.userId === userId && m.societyId === societyId) ?? null;

  prismaMock.user.findUnique.mockImplementation(((args: { where: { email?: string; id?: string } }) =>
    Promise.resolve(users.find((u) => (args.where.email ? u.email === args.where.email : u.id === args.where.id)) ?? null)) as never);
  prismaMock.user.create.mockImplementation(((args: { data: { email: string; name: string; firstName: string | null; resetToken: string } }) => {
    const user = { id: `user-${users.length + 10}`, email: args.data.email, name: args.data.name, firstName: args.data.firstName, lastLoginAt: null, resetToken: args.data.resetToken };
    users.push(user);
    return Promise.resolve(user);
  }) as never);
  prismaMock.user.update.mockImplementation(((args: { where: { id: string }; data: { resetToken: string } }) => {
    const user = users.find((u) => u.id === args.where.id)!;
    user.resetToken = args.data.resetToken;
    return Promise.resolve(user);
  }) as never);
  prismaMock.userSociety.findUnique.mockImplementation(((args: { where: { userId_societyId?: { userId: string; societyId: string } } }) => {
    const key = args.where.userId_societyId;
    // Contrôle d'accès de la session de test : l'appelant administre la société.
    if (key?.userId === "user-1") return Promise.resolve({ role: "ADMIN_SOCIETE", societyId: key.societyId, userId: "user-1" });
    if (!key) return Promise.resolve(null);
    return Promise.resolve(findMembership(key.userId, key.societyId));
  }) as never);
  prismaMock.userSociety.findFirst.mockResolvedValue({ role: "ADMIN_SOCIETE" } as never);
  // Visibilité de l'administrateur (renvoi limité aux comptes de ses sociétés, A233) :
  // l'appelant « user-1 » administre SOCIETY_ID.
  prismaMock.userSociety.findMany.mockImplementation(((args: { where: { userId?: string; societyId?: { in: string[] } } }) =>
    Promise.resolve(args.where.userId
      ? [{ societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" }]
      : memberships.filter((m) => args.where.societyId?.in.includes(m.societyId)))) as never);
  prismaMock.userSociety.upsert.mockImplementation(((args: { where: { userId_societyId: { userId: string; societyId: string } }; create: Pick<FakeMembership, "userId" | "societyId" | "role"> }) => {
    const key = args.where.userId_societyId;
    const existing = findMembership(key.userId, key.societyId);
    if (existing) return Promise.resolve(existing);
    const created = { invitationSentAt: null, invitationError: null, ...args.create };
    memberships.push(created);
    return Promise.resolve(created);
  }) as never);
  prismaMock.userSociety.updateMany.mockImplementation(((args: { where: { userId: string; societyId?: string | { in: string[] } }; data: Partial<FakeMembership> }) => {
    const sid = args.where.societyId;
    const targets = memberships.filter((m) => m.userId === args.where.userId
      && (!sid || (typeof sid === "string" ? m.societyId === sid : sid.in.includes(m.societyId))));
    for (const m of targets) Object.assign(m, args.data);
    return Promise.resolve({ count: targets.length });
  }) as never);

  return { users, memberships };
}

beforeEach(() => {
  mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
  prismaMock.society.findUnique.mockResolvedValue({ ownerId: "user-1", proprietaire: null } as never);
  vi.mocked(sendNewUserInviteEmail).mockReset();
});

describe("createUser — invitation refusée par la messagerie", () => {
  it("refus : erreur avec le motif, compte rattaché à la société, invitation « à renvoyer »", async () => {
    const store = fakeStore();
    vi.mocked(sendNewUserInviteEmail).mockResolvedValueOnce({ success: false, error: "Adresse refusée par Resend" });

    const result = await createUser({ name: "Martin", firstName: "Claire", email: EMAIL, societyId: SOCIETY_ID, role: "GESTIONNAIRE" });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/courriel d'invitation n'a pas été envoyé/);
    expect(result.error).toMatch(/Adresse refusée par Resend/);
    expect(result.error).toMatch(/Renvoyer l'invitation/);
    // Plus de compte sans société : créé ET rattaché, même par un administrateur de société.
    expect(store.users).toHaveLength(1);
    expect(store.memberships).toEqual([
      expect.objectContaining({ societyId: SOCIETY_ID, role: "GESTIONNAIRE", invitationSentAt: null, invitationError: "Adresse refusée par Resend" }),
    ]);
  });

  it("exception de l'envoi : même traitement, jamais annoncée réussie", async () => {
    const store = fakeStore();
    vi.mocked(sendNewUserInviteEmail).mockRejectedValueOnce(new Error("SMTP KO"));

    const result = await createUser({ name: "Martin", email: EMAIL, societyId: SOCIETY_ID, role: "LECTURE" });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/SMTP KO/);
    expect(store.memberships[0].invitationError).toBe("SMTP KO");
  });

  it("envoi accepté : succès, date d'envoi enregistrée", async () => {
    const store = fakeStore();
    vi.mocked(sendNewUserInviteEmail).mockResolvedValueOnce({ success: true, emailId: "email-1" });

    const result = await createUser({ name: "Martin", email: EMAIL, societyId: SOCIETY_ID, role: "LECTURE" });

    expect(result).toEqual({ success: true, data: { id: store.users[0].id } });
    expect(store.memberships[0].invitationSentAt).toBeInstanceOf(Date);
    expect(store.memberships[0].invitationError).toBeNull();
  });

  it("limite d'utilisateurs atteinte : aucun compte créé, aucun courriel", async () => {
    const store = fakeStore();
    vi.mocked(checkUserLimit).mockResolvedValueOnce({ allowed: false, message: "Limite de 2 utilisateurs atteinte pour le plan Essentiel. Passez au plan supérieur." });

    const result = await createUser({ name: "Martin", email: EMAIL, societyId: SOCIETY_ID, role: "LECTURE" });

    expect(result).toEqual({ success: false, error: "Limite de 2 utilisateurs atteinte pour le plan Essentiel. Passez au plan supérieur." });
    expect(store.users).toHaveLength(0);
    expect(sendNewUserInviteEmail).not.toHaveBeenCalled();
  });
});

describe("resendInvitation — résultat de l'envoi contrôlé", () => {
  it("refus : erreur avec le motif et l'invitation reste à renvoyer ; envoi accepté ensuite : date enregistrée", async () => {
    const store = fakeStore();
    store.users.push({ id: "user-20", email: EMAIL, name: "Martin", firstName: null, lastLoginAt: null, resetToken: null });
    store.memberships.push({ userId: "user-20", societyId: SOCIETY_ID, role: "LECTURE", invitationSentAt: null, invitationError: null });
    vi.mocked(sendNewUserInviteEmail).mockResolvedValueOnce({ success: false, error: "Quota quotidien atteint" });

    const failed = await resendInvitation("user-20");

    expect(failed.success).toBe(false);
    expect(failed.error).toMatch(/Quota quotidien atteint/);
    expect(failed.error).toMatch(/reste à renvoyer/);
    expect(store.memberships[0]).toMatchObject({ invitationSentAt: null, invitationError: "Quota quotidien atteint" });

    vi.mocked(sendNewUserInviteEmail).mockResolvedValueOnce({ success: true, emailId: "email-2" });
    const retried = await resendInvitation("user-20");

    expect(retried).toEqual({ success: true });
    expect(store.memberships[0].invitationSentAt).toBeInstanceOf(Date);
    expect(store.memberships[0].invitationError).toBeNull();
  });
});
