import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath, revalidateTag: vi.fn() }));

import { DEFAULT_PROPRIETAIRE_TX_OPTIONS, ensureOwnerProprietaire } from "./proprietaire-migration";

describe("ensureOwnerProprietaire (A286)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.society.updateMany.mockResolvedValue({ count: 2 } as never);
  });

  it("premier accès sans fiche : crée la fiche, rattache les sociétés, sans revalidatePath", async () => {
    prismaMock.proprietaire.findFirst.mockResolvedValue(null);
    prismaMock.user.findUnique.mockResolvedValue({ firstName: "Anne", lastName: "Martin" } as never);
    prismaMock.proprietaire.create.mockResolvedValue({ id: "prop-1" } as never);

    const result = await ensureOwnerProprietaire("user-1");

    expect(result).toEqual({ proprietaireId: "prop-1", created: true });
    expect(prismaMock.proprietaire.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ userId: "user-1", label: "Anne Martin" }) }),
    );
    expect(prismaMock.society.updateMany).toHaveBeenCalledWith({
      where: { ownerId: "user-1", proprietaireId: null },
      data: { proprietaireId: "prop-1" },
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("fiche existante : aucune création (idempotent)", async () => {
    prismaMock.proprietaire.findFirst.mockResolvedValue({ id: "prop-9" } as never);
    expect(await ensureOwnerProprietaire("user-1")).toEqual({ proprietaireId: "prop-9", created: false });
    expect(prismaMock.proprietaire.create).not.toHaveBeenCalled();
  });

  it("revue adverse — la transaction sous verrou a un délai explicite adapté à l'attente du verrou", async () => {
    prismaMock.proprietaire.findFirst.mockResolvedValue(null);
    prismaMock.user.findUnique.mockResolvedValue({ firstName: "Anne", lastName: "Martin" } as never);
    prismaMock.proprietaire.create.mockResolvedValue({ id: "prop-1" } as never);

    await ensureOwnerProprietaire("user-1");

    expect(prismaMock.$transaction).toHaveBeenCalledWith(expect.any(Function), DEFAULT_PROPRIETAIRE_TX_OPTIONS);
    // Au-delà des valeurs par défaut de Prisma (maxWait 2 s, timeout 5 s) : un second
    // accès attend la fin de la transaction du premier sous le verrou.
    expect(DEFAULT_PROPRIETAIRE_TX_OPTIONS.maxWait).toBeGreaterThan(2_000);
    expect(DEFAULT_PROPRIETAIRE_TX_OPTIONS.timeout).toBeGreaterThan(5_000);
    expect(DEFAULT_PROPRIETAIRE_TX_OPTIONS.timeout).toBeLessThanOrEqual(30_000);
  });

  it("la page propriétaire n'appelle plus d'action qui revalide pendant le rendu", () => {
    const root = path.resolve(__dirname, "../..");
    const page = readFileSync(path.join(root, "src/app/(app)/proprietaire/page.tsx"), "utf8");
    expect(page).not.toMatch(/migrateOwnerToProprietaire/);
    expect(page).not.toMatch(/revalidatePath/);
    expect(page).toMatch(/ensureOwnerProprietaire\(session\.user\.id\)/);
    const lib = readFileSync(path.join(root, "src/lib/proprietaire-migration.ts"), "utf8");
    expect(lib).not.toMatch(/from "next\/cache"/);
    expect(lib).not.toMatch(/^"use server"/m);
  });
});

/**
 * Contre-audit A286 : deux accès simultanés à /proprietaire créaient deux fiches
 * (reproduit sur PostgreSQL). Fiches en mémoire ; `$transaction` et le verrou
 * consultatif transactionnel sont simulés (verrou tenu jusqu'à la fin de la transaction).
 */
describe("ensureOwnerProprietaire — accès simultanés (contre-audit A286)", () => {
  type Fiche = { id: string; userId: string };
  let fiches: Fiche[];
  let lockedKeys: string[];

  const tick = () => new Promise((resolve) => setTimeout(resolve, 1));

  beforeEach(() => {
    vi.clearAllMocks();
    fiches = [];
    lockedKeys = [];
    const holders = new Map<string, Promise<void>>();

    prismaMock.proprietaire.findFirst.mockImplementation((async (args: { where: { userId: string } }) => {
      await tick();
      return fiches.find((fiche) => fiche.userId === args.where.userId) ?? null;
    }) as never);
    prismaMock.proprietaire.create.mockImplementation((async (args: { data: { userId: string } }) => {
      await tick();
      const fiche = { id: `prop-${fiches.length + 1}`, userId: args.data.userId };
      fiches.push(fiche);
      return fiche;
    }) as never);
    prismaMock.user.findUnique.mockResolvedValue({ firstName: "Anne", lastName: "Martin" } as never);
    prismaMock.society.updateMany.mockResolvedValue({ count: 1 } as never);

    prismaMock.$transaction.mockImplementation((async (fn: (tx: unknown) => Promise<unknown>) => {
      const releases: Array<() => void> = [];
      const tx = {
        proprietaire: prismaMock.proprietaire,
        user: prismaMock.user,
        society: prismaMock.society,
        $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
          const sql = strings.join("?");
          if (!sql.includes("pg_advisory_xact_lock")) throw new Error(`requête inattendue : ${sql}`);
          const key = String(values[0]);
          lockedKeys.push(key);
          while (holders.has(key)) await holders.get(key);
          let release: () => void = () => {};
          holders.set(key, new Promise<void>((resolve) => { release = () => { holders.delete(key); resolve(); }; }));
          releases.push(release);
          return 1;
        },
      };
      try {
        return await fn(tx);
      } finally {
        releases.forEach((release) => release());
      }
    }) as never);
  });

  it("deux accès simultanés : une seule fiche, la même pour les deux", async () => {
    const [a, b] = await Promise.all([ensureOwnerProprietaire("user-1"), ensureOwnerProprietaire("user-1")]);

    expect(fiches).toHaveLength(1);
    expect(a.proprietaireId).toBe(b.proprietaireId);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    expect(lockedKeys).toEqual(["proprietaire-default:user-1", "proprietaire-default:user-1"]);
  });

  it("dix accès simultanés de deux utilisateurs : une fiche par utilisateur", async () => {
    await Promise.all(
      Array.from({ length: 10 }, (_, i) => ensureOwnerProprietaire(i % 2 === 0 ? "user-1" : "user-2")),
    );
    expect(fiches.map((fiche) => fiche.userId).sort()).toEqual(["user-1", "user-2"]);
  });

  it("fiche déjà présente : aucun verrou ni transaction (lecture de navigation)", async () => {
    fiches.push({ id: "prop-9", userId: "user-1" });
    expect(await ensureOwnerProprietaire("user-1")).toEqual({ proprietaireId: "prop-9", created: false });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.society.updateMany).toHaveBeenCalledWith({
      where: { ownerId: "user-1", proprietaireId: null },
      data: { proprietaireId: "prop-9" },
    });
  });
});
