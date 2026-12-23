// Scénarios de l'audit Codex du 16/12/2026 sur l'invitation d'un contact (A165 et A166).
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("bcryptjs", () => ({ hash: vi.fn().mockResolvedValue("hashed-password") }));
vi.mock("@/lib/email", () => ({ sendNewUserEmail: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { AUTH_URL: "https://app.example.com" } }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: vi.fn() }));

import { Prisma } from "@/generated/prisma/client";
import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { sendNewUserEmail } from "@/lib/email";
import { checkSubscriptionActive, checkUserLimit } from "@/lib/plan-limits";
import { getContactInvitationStatus, inviteContactAsUser } from "./contact";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const CONTACT_ID = "clh3x2z4k0001qh8g7z1y2v3u";
const EMAIL = "martin@plomberie.fr";

type FakeUser = { id: string; email: string; lastLoginAt: Date | null; passwordHash: string };
type FakeMembership = { userId: string; societyId: string; role: string; invitationSentAt: Date | null; invitationError: string | null };

/** Base minimale en mémoire pour les comptes et les rattachements. */
function fakeStore() {
  const users: FakeUser[] = [];
  const memberships: FakeMembership[] = [];
  let failMembership = false;
  prismaMock.$transaction.mockImplementation((async (run: (tx: typeof prismaMock) => Promise<unknown>) => {
    const savedUsers = structuredClone(users);
    const savedMemberships = structuredClone(memberships);
    try {
      return await run(prismaMock);
    } catch (error) {
      users.splice(0, users.length, ...savedUsers);
      memberships.splice(0, memberships.length, ...savedMemberships);
      throw error;
    }
  }) as never);
  prismaMock.userSociety.findMany.mockImplementation((async ({ where }: { where: { userId?: string; societyId?: { in: string[] } } }) =>
    where.userId
      ? [{ societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" }]
      : memberships.filter(m => where.societyId?.in.includes(m.societyId))) as never);

  prismaMock.user.findUnique.mockImplementation(((args: { where: { email: string } }) =>
    Promise.resolve(users.find((u) => u.email === args.where.email) ?? null)) as never);
  prismaMock.user.create.mockImplementation(((args: { data: { email: string; passwordHash: string } }) => {
    const user = { id: `user-${users.length + 1}`, email: args.data.email, lastLoginAt: null, passwordHash: args.data.passwordHash };
    users.push(user);
    return Promise.resolve(user);
  }) as never);
  prismaMock.user.update.mockImplementation(((args: { where: { id: string }; data: { passwordHash: string } }) => {
    const user = users.find((u) => u.id === args.where.id)!;
    user.passwordHash = args.data.passwordHash;
    return Promise.resolve(user);
  }) as never);
  const findMembership = (userId: string, societyId: string) =>
    memberships.find((m) => m.userId === userId && m.societyId === societyId) ?? null;
  prismaMock.userSociety.findUnique.mockImplementation(((args: { where: { userId_societyId?: { userId: string; societyId: string } } }) => {
    const key = args.where.userId_societyId;
    // Contrôle d'accès de la session de test (propriétaire de la société) : pas de rattachement à lire.
    if (!key) return Promise.resolve(null);
    return Promise.resolve(findMembership(key.userId, key.societyId));
  }) as never);
  prismaMock.userSociety.upsert.mockImplementation(((args: { where: { userId_societyId: { userId: string; societyId: string } }; create: Pick<FakeMembership, "userId" | "societyId" | "role"> }) => {
    if (failMembership) return Promise.reject(new Error("connexion perdue"));
    const key = args.where.userId_societyId;
    const existing = findMembership(key.userId, key.societyId);
    if (existing) return Promise.resolve(existing);
    const created = { invitationSentAt: null, invitationError: null, ...args.create };
    memberships.push(created);
    return Promise.resolve(created);
  }) as never);
  prismaMock.userSociety.updateMany.mockImplementation(((args: { where: { userId: string; societyId: string }; data: Partial<FakeMembership> }) => {
    const m = findMembership(args.where.userId, args.where.societyId);
    if (m) Object.assign(m, args.data);
    return Promise.resolve({ count: m ? 1 : 0 });
  }) as never);

  return {
    users,
    memberships,
    failMembershipOnce() { failMembership = true; },
    restore() { failMembership = false; },
  };
}

beforeEach(() => {
  mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
  prismaMock.society.findUnique.mockResolvedValue({ ownerId: "user-1", proprietaire: null } as never);
  prismaMock.contact.findFirst.mockResolvedValue({ id: CONTACT_ID, societyId: SOCIETY_ID, name: "Martin Plomberie", email: EMAIL } as never);
  vi.mocked(sendNewUserEmail).mockReset();
});

describe("Visibilité des comptes invités depuis un contact", () => {
  it("annule le renvoi si la première connexion a eu lieu avant la mise à jour", async () => {
    const store = fakeStore();
    store.users.push({ id: "membre", email: EMAIL, lastLoginAt: null, passwordHash: "initial" });
    store.memberships.push({ userId: "membre", societyId: SOCIETY_ID, role: "LECTURE", invitationSentAt: null, invitationError: null });
    prismaMock.user.update.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("Compte modifié", {
      code: "P2025", clientVersion: "test",
    }));
    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toContain("Le compte a changé");
    expect(prismaMock.user.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "membre", email: EMAIL, lastLoginAt: null },
    }));
    expect(prismaMock.userSociety.upsert).not.toHaveBeenCalled();
    expect(sendNewUserEmail).not.toHaveBeenCalled();
  });

  it.each([
    { état: "actif", lastLoginAt: new Date("2026-11-01"), société: "autre-client" },
    { état: "en attente", lastLoginAt: null, société: "autre-client" },
    { état: "sans société", lastLoginAt: null, société: null },
  ])("refuse un compte $état hors périmètre avant toute écriture", async ({ lastLoginAt, société }) => {
    const store = fakeStore();
    store.users.push({ id: "tiers", email: EMAIL, lastLoginAt, passwordHash: "inchangé" });
    if (société) store.memberships.push({
      userId: "tiers", societyId: société, role: "LECTURE", invitationSentAt: null, invitationError: null,
    });
    const before = structuredClone(store.memberships);
    expect(await inviteContactAsUser(SOCIETY_ID, CONTACT_ID)).toEqual({ success: false, error: "Utilisateur introuvable" });
    expect(store.users[0].passwordHash).toBe("inchangé");
    expect(store.memberships).toEqual(before);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(prismaMock.userSociety.createMany).not.toHaveBeenCalled();
    expect(prismaMock.userSociety.upsert).not.toHaveBeenCalled();
    expect(sendNewUserEmail).not.toHaveBeenCalled();
  });
});

describe("A165 — une invitation refusée par la messagerie n'est pas annoncée réussie", () => {
  it("refus de la messagerie : erreur claire, invitation « à renvoyer », puis renvoi possible", async () => {
    const store = fakeStore();
    vi.mocked(sendNewUserEmail).mockResolvedValueOnce({ success: false, error: "Adresse refusée par Resend" });

    const first = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID, "GESTIONNAIRE");

    expect(first.success).toBe(false);
    expect(first.error).toMatch(/courriel d'invitation n'a pas été envoyé/);
    expect(first.error).toMatch(/Adresse refusée par Resend/);
    expect(store.memberships).toHaveLength(1);
    expect(store.memberships[0]).toMatchObject({ invitationSentAt: null, invitationError: "Adresse refusée par Resend" });
    expect(await getContactInvitationStatus(SOCIETY_ID, CONTACT_ID)).toMatchObject({ state: "TO_SEND" });

    // Nouvelle tentative : plus bloquée par « déjà membre », le courriel part.
    vi.mocked(sendNewUserEmail).mockResolvedValueOnce({ success: true, emailId: "email-2" });
    const second = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID, "GESTIONNAIRE");

    expect(second.success).toBe(true);
    expect(sendNewUserEmail).toHaveBeenCalledTimes(2);
    expect(store.users).toHaveLength(1);
    expect(store.memberships).toHaveLength(1);
    expect(store.memberships[0].invitationSentAt).toBeInstanceOf(Date);
    expect(store.memberships[0].invitationError).toBeNull();
    expect(await getContactInvitationStatus(SOCIETY_ID, CONTACT_ID)).toMatchObject({ state: "SENT" });
  });

  it("compte déjà actif et déjà membre : toujours « déjà membre », aucun courriel", async () => {
    const store = fakeStore();
    store.users.push({ id: "user-actif", email: EMAIL, lastLoginAt: new Date("2026-11-01"), passwordHash: "x" });
    store.memberships.push({ userId: "user-actif", societyId: SOCIETY_ID, role: "LECTURE", invitationSentAt: null, invitationError: null });

    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID, "LECTURE");

    expect(result).toEqual({ success: false, error: "Cet utilisateur est déjà membre de cette société" });
    expect(sendNewUserEmail).not.toHaveBeenCalled();
  });
});

describe("A166 — une panne entre la création du compte et son rattachement se reprend proprement", () => {
  it("le super-administrateur peut reprendre un compte sans rattachement", async () => {
    const store = fakeStore();
    mockAuthSession("SUPER_ADMIN", SOCIETY_ID);
    prismaMock.userSociety.findMany.mockResolvedValueOnce([{ societyId: SOCIETY_ID, role: "SUPER_ADMIN" }] as never);
    // État laissé par l'ancienne version : compte créé, jamais connecté, sans société.
    store.users.push({ id: "user-orphelin", email: EMAIL, lastLoginAt: null, passwordHash: "ancien" });
    vi.mocked(sendNewUserEmail).mockResolvedValueOnce({ success: true, emailId: "email-1" });

    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID, "COMPTABLE");

    expect(result).toEqual({ success: true, data: { userId: "user-orphelin" } });
    expect(store.memberships).toEqual([
      expect.objectContaining({ userId: "user-orphelin", societyId: SOCIETY_ID, role: "COMPTABLE" }),
    ]);
    expect(sendNewUserEmail).toHaveBeenCalledTimes(1);
    expect(prismaMock.user.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "user-orphelin", email: EMAIL, lastLoginAt: null },
    }));
    // Nouveaux identifiants : le mot de passe envoyé est celui enregistré.
    expect(store.users[0].passwordHash).toBe("hashed-password");
    expect(store.memberships[0].invitationSentAt).toBeInstanceOf(Date);
  });

  it("panne au rattachement : rien n'est envoyé, création et rattachement dans la même transaction, reprise sans doublon", async () => {
    const store = fakeStore();
    store.failMembershipOnce();

    const failed = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID, "LECTURE");

    expect(failed.success).toBe(false);
    expect(sendNewUserEmail).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);

    expect(store.users).toHaveLength(0);
    expect(store.memberships).toHaveLength(0);
    store.restore();
    vi.mocked(sendNewUserEmail).mockResolvedValueOnce({ success: true, emailId: "email-1" });
    const retried = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID, "LECTURE");

    expect(retried.success).toBe(true);
    expect(store.users).toHaveLength(1);
    expect(store.memberships).toHaveLength(1);
    expect(sendNewUserEmail).toHaveBeenCalledTimes(1);
  });

  it("rattaché mais jamais invité avec succès : « Renvoyer l'invitation » envoie le courriel et garde le rôle", async () => {
    const store = fakeStore();
    store.users.push({ id: "user-2", email: EMAIL, lastLoginAt: null, passwordHash: "ancien" });
    store.memberships.push({ userId: "user-2", societyId: SOCIETY_ID, role: "GESTIONNAIRE", invitationSentAt: null, invitationError: null });
    vi.mocked(sendNewUserEmail).mockResolvedValueOnce({ success: true, emailId: "email-3" });

    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID, "LECTURE");

    expect(result.success).toBe(true);
    expect(sendNewUserEmail).toHaveBeenCalledTimes(1);
    expect(store.memberships[0]).toMatchObject({ role: "GESTIONNAIRE" });
    expect(store.memberships[0].invitationSentAt).toBeInstanceOf(Date);
  });
});

describe("Limite d'utilisateurs de l'offre (même contrôle que assignUserToSociety)", () => {
  const LIMIT_MESSAGE = "Limite de 2 utilisateurs atteinte pour le plan Essentiel. Passez au plan supérieur.";

  it("limite atteinte : aucun compte créé, aucun courriel, même message que le rattachement", async () => {
    const store = fakeStore();
    vi.mocked(checkUserLimit).mockResolvedValueOnce({ allowed: false, message: LIMIT_MESSAGE });

    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID, "LECTURE");

    expect(result).toEqual({ success: false, error: LIMIT_MESSAGE });
    expect(checkUserLimit).toHaveBeenCalledWith(SOCIETY_ID);
    expect(store.users).toHaveLength(0);
    expect(store.memberships).toHaveLength(0);
    expect(sendNewUserEmail).not.toHaveBeenCalled();
  });

  it("limite atteinte : un compte actif d'une autre société n'est pas rattaché", async () => {
    const store = fakeStore();
    store.users.push({ id: "user-actif", email: EMAIL, lastLoginAt: new Date("2026-11-01"), passwordHash: "x" });
    prismaMock.userSociety.findMany.mockResolvedValueOnce([{ societyId: "autre-societe", role: "ADMIN_SOCIETE" }] as never);
    store.memberships.push({ userId: "user-actif", societyId: "autre-societe", role: "LECTURE", invitationSentAt: null, invitationError: null });
    vi.mocked(checkUserLimit).mockResolvedValueOnce({ allowed: false, message: LIMIT_MESSAGE });

    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID, "LECTURE");

    expect(result).toEqual({ success: false, error: LIMIT_MESSAGE });
    expect(prismaMock.userSociety.createMany).not.toHaveBeenCalled();
  });

  it("abonnement inactif : invitation refusée avec le motif de l'abonnement", async () => {
    const store = fakeStore();
    vi.mocked(checkSubscriptionActive).mockResolvedValueOnce({ active: false, message: "Votre abonnement a expiré." });

    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID, "LECTURE");

    expect(result).toEqual({ success: false, error: "Votre abonnement a expiré." });
    expect(store.users).toHaveLength(0);
  });

  it("renvoi à un membre déjà rattaché : la limite ne bloque pas (aucune place supplémentaire)", async () => {
    const store = fakeStore();
    store.users.push({ id: "user-2", email: EMAIL, lastLoginAt: null, passwordHash: "ancien" });
    store.memberships.push({ userId: "user-2", societyId: SOCIETY_ID, role: "LECTURE", invitationSentAt: null, invitationError: null });
    vi.mocked(checkUserLimit).mockResolvedValue({ allowed: false, message: LIMIT_MESSAGE });
    vi.mocked(sendNewUserEmail).mockResolvedValueOnce({ success: true, emailId: "email-4" });

    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID, "LECTURE");

    vi.mocked(checkUserLimit).mockResolvedValue({ allowed: true });
    expect(result.success).toBe(true);
    expect(sendNewUserEmail).toHaveBeenCalledTimes(1);
  });
});
