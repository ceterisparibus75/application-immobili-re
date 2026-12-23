// @vitest-environment node
/**
 * Limite d'utilisateurs sous verrou (18/12/2026) : TOUS les chemins qui ajoutent un membre à
 * une société — `createUser`, `assignUserToSociety`, `inviteContactAsUser` (compte actif et
 * compte nouveau) — recomptent le plafond sous `pg_advisory_xact_lock('user-limit:<société>')`
 * dans la transaction qui écrit le rattachement (`reserveSeatUnderLock`).
 *
 * Concurrence simulée : base en mémoire, verrou consultatif reproduit par un vrai mutex
 * asynchrone tenu jusqu'à la fin de la transaction, et contrôle préalable hors verrou
 * (`newMemberRefusal` → `checkUserLimit`) forcé à laisser passer les deux demandes en même
 * temps (barrière) : sans le recompte sous verrou, le plafond serait dépassé.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { checkSubscriptionActive, checkUserLimit, getUserSeatLimit } = vi.hoisted(() => ({
  checkSubscriptionActive: vi.fn(),
  checkUserLimit: vi.fn(),
  getUserSeatLimit: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("bcryptjs", () => ({ hash: vi.fn().mockResolvedValue("hashed-password"), compare: vi.fn() }));
vi.mock("@/lib/email", () => ({
  sendNewUserInviteEmail: vi.fn().mockResolvedValue({ success: true }),
  sendNewUserEmail: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock("@/lib/email-delivery", () => ({ deliverEmail: vi.fn().mockResolvedValue({ ok: true }) }));
vi.mock("@/lib/env", () => ({ env: { AUTH_URL: "https://app.example.com" } }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/plan-limits", () => ({ checkSubscriptionActive, checkUserLimit, getUserSeatLimit, userEndOfPeriodWarning: vi.fn(async () => null) }));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { assignUserToSociety, createUser } from "./user";
import { inviteContactAsUser } from "./contact";

const SOCIETY = "clh3x2z4k0000qh8g7z1y2v3t";
const OTHER_SOCIETY = "clh3x2z4k0009qh8g7z1y2v39";
const ADMIN = "user-1";
const USER_A = "clh3x2z4k0002qh8g7z1y2v3a";
const USER_B = "clh3x2z4k0003qh8g7z1y2v3b";
const CONTACT_A = "clh3x2z4k0004qh8g7z1y2v3c";
const CONTACT_B = "clh3x2z4k0005qh8g7z1y2v3d";
const MAX_USERS = 2;
const LIMIT_MESSAGE = "Limite de 2 utilisateurs atteinte pour le plan Starter. Passez au plan supérieur.";

type Membership = { userId: string; societyId: string; role: string };
type Account = { id: string; email: string; name: string; lastLoginAt: Date | null };

function setupStore(options: { accounts?: Account[]; members?: Membership[] } = {}) {
  const accounts: Account[] = [...(options.accounts ?? [])];
  const memberships: Membership[] = [
    { userId: ADMIN, societyId: SOCIETY, role: "ADMIN_SOCIETE" },
    { userId: ADMIN, societyId: OTHER_SOCIETY, role: "ADMIN_SOCIETE" },
    ...(options.members ?? []),
  ];
  const find = (userId: string, societyId: string) =>
    memberships.find((m) => m.userId === userId && m.societyId === societyId) ?? null;
  const countIn = (societyId: string) => memberships.filter((m) => m.societyId === societyId).length;
  const lockLog: string[] = [];

  // Verrou consultatif : un mutex par clé, tenu jusqu'à la fin de la transaction.
  const tails = new Map<string, Promise<void>>();
  async function acquire(key: string): Promise<() => void> {
    const previous = tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    tails.set(key, new Promise<void>((resolve) => { release = resolve; }));
    await previous;
    lockLog.push(key);
    return release;
  }

  prismaMock.$transaction.mockImplementation((async (fn: unknown) => {
    if (typeof fn !== "function") throw new Error("transaction interactive attendue");
    const releases: (() => void)[] = [];
    const executeRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      if (sql.includes("pg_advisory_xact_lock")) releases.push(await acquire(String(values[0])));
      return 1;
    };
    const tx = Object.assign(Object.create(prismaMock) as typeof prismaMock, { $executeRaw: executeRaw as never });
    try {
      return await (fn as (client: typeof tx) => Promise<unknown>)(tx);
    } finally {
      releases.forEach((release) => release());
    }
  }) as never);

  // Contrôle hors verrou : les deux premières demandes le passent ensemble (barrière, comptage
  // lu avant l'écriture de l'autre) ; les suivantes ne sont plus retenues.
  let waiting: (() => void)[] = [];
  let barrierOpen = false;
  checkUserLimit.mockImplementation(async (societyId: string) => {
    const before = countIn(societyId);
    if (!barrierOpen) {
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
        if (waiting.length >= 2) { barrierOpen = true; waiting.forEach((r) => r()); waiting = []; }
      });
    }
    return before >= MAX_USERS ? { allowed: false, message: LIMIT_MESSAGE } : { allowed: true };
  });

  prismaMock.user.findUnique.mockImplementation((async (args: { where: { email?: string; id?: string } }) =>
    accounts.find((a) => (args.where.email ? a.email === args.where.email : a.id === args.where.id)) ?? null) as never);
  prismaMock.user.create.mockImplementation((async (args: { data: { email: string; name: string } }) => {
    const account = { id: `cree-${accounts.length + 1}`, email: args.data.email, name: args.data.name, lastLoginAt: null };
    accounts.push(account);
    return account;
  }) as never);
  prismaMock.user.update.mockImplementation((async (args: { where: { id: string } }) =>
    accounts.find((a) => a.id === args.where.id)) as never);
  prismaMock.userSociety.findUnique.mockImplementation((async (args: { where: { userId_societyId: { userId: string; societyId: string } } }) =>
    find(args.where.userId_societyId.userId, args.where.userId_societyId.societyId)) as never);
  prismaMock.userSociety.findMany.mockImplementation((async (args: { where: { userId?: string; societyId?: { in: string[] } } }) =>
    args.where.userId
      ? memberships.filter((m) => m.userId === args.where.userId)
      : memberships.filter((m) => args.where.societyId?.in.includes(m.societyId))) as never);
  prismaMock.userSociety.count.mockImplementation((async (args: { where: { societyId: string } }) => countIn(args.where.societyId)) as never);
  prismaMock.userSociety.upsert.mockImplementation((async (args: { where: { userId_societyId: { userId: string; societyId: string } }; create: Membership; update: Partial<Membership> }) => {
    const key = args.where.userId_societyId;
    const existing = find(key.userId, key.societyId);
    if (existing) return Object.assign(existing, args.update);
    memberships.push({ ...args.create });
    return args.create;
  }) as never);
  prismaMock.userSociety.createMany.mockImplementation((async (args: { data: Membership[] }) => {
    let count = 0;
    for (const row of args.data) if (!find(row.userId, row.societyId)) { memberships.push({ ...row }); count++; }
    return { count };
  }) as never);
  prismaMock.userSociety.updateMany.mockResolvedValue({ count: 1 } as never);
  prismaMock.society.findUnique.mockResolvedValue({ name: "SCI Exemple", ownerId: ADMIN, proprietaire: null } as never);
  prismaMock.contact.findFirst.mockImplementation((async (args: { where: { id: string } }) =>
    args.where.id === CONTACT_A
      ? { id: CONTACT_A, name: "Alice", email: "alice@exemple.fr" }
      : { id: CONTACT_B, name: "Bruno", email: "bruno@exemple.fr" }) as never);

  return { memberships, lockLog, membersOf: (societyId: string) => memberships.filter((m) => m.societyId === societyId) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAuthSession("ADMIN_SOCIETE", SOCIETY);
  checkSubscriptionActive.mockResolvedValue({ active: true });
  getUserSeatLimit.mockResolvedValue({ limited: true, maxUsers: MAX_USERS, message: LIMIT_MESSAGE });
});

describe("limite d'utilisateurs — ajouts simultanés sous verrou (18/12/2026)", () => {
  it("assignUserToSociety : deux rattachements simultanés pour la dernière place, un seul passe", async () => {
    const store = setupStore({
      members: [
        { userId: USER_A, societyId: OTHER_SOCIETY, role: "LECTURE" },
        { userId: USER_B, societyId: OTHER_SOCIETY, role: "LECTURE" },
      ],
    });

    const results = await Promise.all([
      assignUserToSociety({ userId: USER_A, societyId: SOCIETY, role: "LECTURE" }),
      assignUserToSociety({ userId: USER_B, societyId: SOCIETY, role: "LECTURE" }),
    ]);

    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.find((r) => !r.success)).toEqual({ success: false, error: LIMIT_MESSAGE });
    expect(store.membersOf(SOCIETY)).toHaveLength(MAX_USERS);
    expect(store.lockLog).toEqual([`user-limit:${SOCIETY}`, `user-limit:${SOCIETY}`]);
  });

  it("assignUserToSociety : un changement de rôle sous le verrou ne compte pas de place", async () => {
    const store = setupStore({ members: [{ userId: USER_A, societyId: SOCIETY, role: "LECTURE" }] });
    getUserSeatLimit.mockResolvedValue({ limited: true, maxUsers: 0, message: "plafond" });
    const result = await assignUserToSociety({ userId: USER_A, societyId: SOCIETY, role: "GESTIONNAIRE" });
    expect(result).toEqual({ success: true });
    expect(store.membersOf(SOCIETY).find((m) => m.userId === USER_A)?.role).toBe("GESTIONNAIRE");
  });

  it("createUser : deux créations simultanées pour la dernière place, un seul compte rattaché", async () => {
    const store = setupStore();

    const results = await Promise.all([
      createUser({ email: "alice@exemple.fr", name: "Alice", societyId: SOCIETY, role: "LECTURE" }),
      createUser({ email: "bruno@exemple.fr", name: "Bruno", societyId: SOCIETY, role: "LECTURE" }),
    ]);

    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.find((r) => !r.success)).toEqual({ success: false, error: LIMIT_MESSAGE });
    expect(store.membersOf(SOCIETY)).toHaveLength(MAX_USERS);
  });

  it("inviteContactAsUser (comptes nouveaux) : deux invitations simultanées, une seule place prise", async () => {
    const store = setupStore();

    const results = await Promise.all([
      inviteContactAsUser(SOCIETY, CONTACT_A, "LECTURE"),
      inviteContactAsUser(SOCIETY, CONTACT_B, "LECTURE"),
    ]);

    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.find((r) => !r.success)).toEqual({ success: false, error: LIMIT_MESSAGE });
    expect(store.membersOf(SOCIETY)).toHaveLength(MAX_USERS);
  });

  it("inviteContactAsUser (comptes déjà actifs) : rattachements simultanés, une seule place prise", async () => {
    const store = setupStore({
      members: [
        { userId: USER_A, societyId: OTHER_SOCIETY, role: "LECTURE" },
        { userId: USER_B, societyId: OTHER_SOCIETY, role: "LECTURE" },
      ],
      accounts: [
        { id: USER_A, email: "alice@exemple.fr", name: "Alice", lastLoginAt: new Date("2026-12-01") },
        { id: USER_B, email: "bruno@exemple.fr", name: "Bruno", lastLoginAt: new Date("2026-12-01") },
      ],
    });

    const results = await Promise.all([
      inviteContactAsUser(SOCIETY, CONTACT_A, "LECTURE"),
      inviteContactAsUser(SOCIETY, CONTACT_B, "LECTURE"),
    ]);

    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.find((r) => !r.success)).toEqual({ success: false, error: LIMIT_MESSAGE });
    expect(store.membersOf(SOCIETY)).toHaveLength(MAX_USERS);
  });

  it("chemins mélangés (création + rattachement + invitation) : le plafond tient quel que soit le chemin", async () => {
    const store = setupStore({ members: [{ userId: USER_A, societyId: OTHER_SOCIETY, role: "LECTURE" }] });
    getUserSeatLimit.mockResolvedValue({ limited: true, maxUsers: 2, message: LIMIT_MESSAGE });
    // Trois demandes, une seule place : la barrière laisse passer les deux premières ensemble,
    // la troisième voit déjà le plafond atteint ou est refusée sous le verrou.
    const results = await Promise.all([
      createUser({ email: "claire@exemple.fr", name: "Claire", societyId: SOCIETY, role: "LECTURE" }),
      assignUserToSociety({ userId: USER_A, societyId: SOCIETY, role: "LECTURE" }),
    ]);
    const third = await inviteContactAsUser(SOCIETY, CONTACT_B, "LECTURE");

    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(third).toEqual({ success: false, error: LIMIT_MESSAGE });
    expect(store.membersOf(SOCIETY)).toHaveLength(MAX_USERS);
  });

  it("société de démonstration (plafond 0) : refus sous le verrou sans compter, même si le contrôle préalable laisse passer", async () => {
    const store = setupStore({ members: [{ userId: USER_A, societyId: OTHER_SOCIETY, role: "LECTURE" }] });
    const demoMessage = "La société de démonstration n'accueille pas d'autres utilisateurs.";
    getUserSeatLimit.mockResolvedValue({ limited: true, maxUsers: 0, message: demoMessage });
    checkUserLimit.mockResolvedValue({ allowed: true });

    const result = await assignUserToSociety({ userId: USER_A, societyId: SOCIETY, role: "LECTURE" });

    expect(result).toEqual({ success: false, error: demoMessage });
    expect(prismaMock.userSociety.count).not.toHaveBeenCalled();
    expect(store.membersOf(SOCIETY)).toHaveLength(1);
  });
});
