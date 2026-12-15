import { readFileSync } from "node:fs";
import { join } from "node:path";
import { prismaMock } from "@/test/mocks/prisma";

/**
 * Petite base en mémoire branchée sur `prismaMock`, pour vérifier ce que
 * deviennent réellement les données lors d'une fusion (tests de conservation
 * et d'exhaustivité de `src/actions/merge.ts`).
 *
 * - filtres simples : égalité, `null`, `in`, `notIn`, `not`, `gt` ; les
 *   filtres de relation imbriqués (objets sans opérateur connu) sont ignorés ;
 * - `delete` supprime en cascade les lignes dont `<modèle>Id` vaut l'id
 *   supprimé (comme `onDelete: Cascade`) ;
 * - `$transaction(fn)` est atomique : en cas d'erreur, la base revient à
 *   l'état d'avant la transaction.
 */

export type Row = Record<string, unknown> & { id: string };
export type FakeDb = Record<string, Row[]>;

const OPERATORS = new Set(["in", "notIn", "not", "gt"]);

function isOperatorObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object"
    && value !== null
    && !(value instanceof Date)
    && Object.keys(value).length > 0
    && Object.keys(value).every((k) => OPERATORS.has(k))
  );
}

function matches(row: Row, where: Record<string, unknown> | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, expected]) => {
    const actual = row[key];
    if (expected === null) return actual === null || actual === undefined;
    if (isOperatorObject(expected)) {
      if ("in" in expected && !(expected.in as unknown[]).includes(actual)) return false;
      if ("notIn" in expected && (expected.notIn as unknown[]).includes(actual)) return false;
      if ("not" in expected && actual === expected.not) return false;
      if ("gt" in expected) {
        if (actual === undefined || actual === null) return false;
        if (!((actual as number | Date) > (expected.gt as number | Date))) return false;
      }
      return true;
    }
    // Filtre de relation imbriqué (ex. `building: { societyId }`) : ignoré.
    if (typeof expected === "object" && !(expected instanceof Date)) return true;
    return actual === expected;
  });
}

export function lowerFirst(name: string): string {
  return name.charAt(0).toLowerCase() + name.slice(1);
}

/** Noms des modèles du schéma Prisma (délégués du client). */
export function schemaModelNames(): string[] {
  const schema = readFileSync(join(process.cwd(), "prisma/schema.prisma"), "utf8");
  return [...schema.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]);
}

type Args = { where?: Record<string, unknown>; data?: Record<string, unknown> };

/** Délégués laissés aux mocks de `mockAuthSession` (contrôle d'accès). */
const AUTH_DELEGATES = new Set(["user", "userSociety", "subscription", "society", "fiscalYear"]);

export function installFakeDb(initial: FakeDb): FakeDb {
  const db: FakeDb = initial;
  const delegates = schemaModelNames().map(lowerFirst).filter((d) => !AUTH_DELEGATES.has(d));
  for (const name of delegates) db[name] ??= [];

  const cascadeDelete = (model: string, id: string) => {
    const fk = `${model}Id`;
    for (const table of Object.keys(db)) {
      const removed = db[table].filter((r) => r[fk] === id);
      if (removed.length === 0) continue;
      db[table] = db[table].filter((r) => r[fk] !== id);
      for (const r of removed) cascadeDelete(table, r.id);
    }
  };

  const mock = prismaMock as unknown as Record<string, Record<string, { mockImplementation: (fn: (args: Args) => unknown) => void }>>;
  for (const name of delegates) {
    const delegate = mock[name];
    if (!delegate?.findMany) continue;
    const rows = () => db[name];
    delegate.findMany.mockImplementation(async (args) => rows().filter((r) => matches(r, args?.where)).map((r) => ({ ...r })));
    delegate.findFirst.mockImplementation(async (args) => {
      const r = rows().find((x) => matches(x, args?.where));
      return r ? { ...r } : null;
    });
    delegate.findUnique.mockImplementation(async (args) => {
      const r = rows().find((x) => matches(x, args?.where));
      return r ? { ...r } : null;
    });
    delegate.count.mockImplementation(async (args) => rows().filter((r) => matches(r, args?.where)).length);
    delegate.updateMany.mockImplementation(async (args) => {
      const hit = rows().filter((r) => matches(r, args.where));
      for (const r of hit) Object.assign(r, args.data);
      return { count: hit.length };
    });
    delegate.update.mockImplementation(async (args) => {
      const r = rows().find((x) => matches(x, args.where));
      if (!r) throw new Error(`${name}.update : ligne introuvable`);
      Object.assign(r, args.data);
      return { ...r };
    });
    delegate.delete.mockImplementation(async (args) => {
      const r = rows().find((x) => matches(x, args.where));
      if (!r) throw new Error(`${name}.delete : ligne introuvable`);
      db[name] = rows().filter((x) => x !== r);
      cascadeDelete(name, r.id);
      return r;
    });
    delegate.deleteMany.mockImplementation(async (args) => {
      const hit = rows().filter((r) => matches(r, args?.where));
      db[name] = rows().filter((r) => !hit.includes(r));
      for (const r of hit) cascadeDelete(name, r.id);
      return { count: hit.length };
    });
  }

  prismaMock.$transaction.mockImplementation((async (arg: unknown) => {
    if (typeof arg !== "function") return Promise.all(arg as Promise<unknown>[]);
    const snapshot = structuredClone(db);
    try {
      return await (arg as (tx: typeof prismaMock) => Promise<unknown>)(prismaMock);
    } catch (error) {
      for (const key of Object.keys(db)) delete db[key];
      Object.assign(db, snapshot);
      throw error;
    }
  }) as never);

  return db;
}
