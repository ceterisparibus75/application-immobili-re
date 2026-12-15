// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession } from "@/test/helpers";
import { installFakeDb, lowerFirst, type FakeDb } from "@/test/fake-merge-db";
import { UserRole } from "@/generated/prisma/client";
import {
  BUILDING_MERGE_RELATIONS,
  LOT_MERGE_RELATIONS,
  TENANT_MERGE_RELATIONS,
  type MergeRelationMap,
} from "@/lib/merge-relations";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/revalidate-analytics", () => ({ revalidateSocietyAnalytics: vi.fn() }));

import { mergeBuildings, mergeLots, mergeTenants } from "./merge";

const SOCIETY_ID = "cm8m6m6m6000008l2a1bcdefg";
const SOURCE = "source";
const TARGET = "cible";

/**
 * Lit `prisma/schema.prisma` et recense, pour un modèle, toutes les clés
 * étrangères qui le désignent :
 * - relations déclarées (`@relation(fields: [...])` vers ce modèle), quelle
 *   que soit la règle `onDelete` ;
 * - identifiants sans relation déclarée (ex. `Message.lotId`), repérés par
 *   leur nom (`lotId`, `linkedTenantId`…), sauf s'ils portent une relation
 *   vers un autre modèle (ex. `CoproVote.lotId` → `CoproLot`).
 */
function foreignKeysTo(target: string): string[] {
  const schema = readFileSync(join(process.cwd(), "prisma/schema.prisma"), "utf8");
  const idName = new RegExp(`^\\w*${target}Id$`, "i");
  const keys = new Set<string>();
  for (const model of schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const [, name, body] = model;
    const lines = body.split("\n").map((l) => l.replace(/\/\/.*$/, "").trim()).filter(Boolean);
    const relationFields = new Map<string, string>(); // fk -> modèle visé
    for (const line of lines) {
      const field = line.match(/^(\w+)\s+(\w+)(\[\])?\??\s*(.*)$/);
      if (!field) continue;
      const fk = field[4].match(/@relation\([^)]*fields:\s*\[([^\]]*)\]/);
      if (!fk) continue;
      for (const f of fk[1].split(",").map((s) => s.trim())) relationFields.set(f, field[2]);
    }
    for (const line of lines) {
      const field = line.match(/^(\w+)\s+(String|Int)\??(\s|$)/);
      if (!field) continue;
      const fieldName = field[1];
      const relatedModel = relationFields.get(fieldName);
      if (relatedModel === target) keys.add(`${name}.${fieldName}`);
      else if (!relatedModel && idName.test(fieldName) && name !== target) keys.add(`${name}.${fieldName}`);
    }
  }
  return [...keys].sort();
}

/** Base contenant, pour chaque clé étrangère, une ligne rattachée à la source. */
function seedOneRowPerRelation(map: MergeRelationMap, base: FakeDb): FakeDb {
  const db = base;
  let n = 0;
  for (const key of Object.keys(map)) {
    const [model, fk] = key.split(".");
    const table = lowerFirst(model);
    db[table] ??= [];
    db[table].push({ id: `${table}-${++n}`, societyId: SOCIETY_ID, [fk]: SOURCE });
  }
  return db;
}

const CASES = [
  {
    model: "Building",
    map: BUILDING_MERGE_RELATIONS,
    merge: mergeBuildings,
    base: (): FakeDb => ({
      building: [
        { id: SOURCE, societyId: SOCIETY_ID, name: "Source" },
        { id: TARGET, societyId: SOCIETY_ID, name: "Cible" },
      ],
    }),
  },
  {
    model: "Lot",
    map: LOT_MERGE_RELATIONS,
    merge: mergeLots,
    base: (): FakeDb => ({
      lot: [
        { id: SOURCE, buildingId: "bld-1", number: "A01" },
        { id: TARGET, buildingId: "bld-1", number: "B02" },
      ],
    }),
  },
  {
    model: "Tenant",
    map: TENANT_MERGE_RELATIONS,
    merge: mergeTenants,
    base: (): FakeDb => ({
      tenant: [
        { id: SOURCE, societyId: SOCIETY_ID, entityType: "PERSONNE_PHYSIQUE" },
        { id: TARGET, societyId: SOCIETY_ID, entityType: "PERSONNE_PHYSIQUE" },
      ],
    }),
  },
] as const;

describe("fusions — exhaustivité des relations du schéma", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
  });

  for (const { model, map } of CASES) {
    it(`${model} : chaque clé étrangère du schéma est transférée, fusionnée ou exclue avec justification`, () => {
      const inSchema = foreignKeysTo(model);
      const declared = Object.keys(map).sort();
      const missing = inSchema.filter((k) => !declared.includes(k));
      const stale = declared.filter((k) => !inSchema.includes(k));
      expect(missing, `relations à traiter dans src/lib/merge-relations.ts et src/actions/merge.ts`).toEqual([]);
      expect(stale, `entrées qui ne correspondent plus au schéma`).toEqual([]);
      for (const [key, rule] of Object.entries(map)) {
        if (rule.action !== "transfert") expect(rule.regle, `${key} : règle ou justification manquante`).toBeTruthy();
      }
    });
  }

  for (const { model, map, merge, base } of CASES) {
    it(`${model} : après fusion, chaque donnée de la source est rattachée à la cible (ou laissée si exclue)`, async () => {
      const db = installFakeDb(seedOneRowPerRelation(map, base()));

      const result = await merge(SOCIETY_ID, SOURCE, TARGET);
      expect(result).toEqual({ success: true });

      for (const [key, rule] of Object.entries(map)) {
        const [relModel, fk] = key.split(".");
        const rows = db[lowerFirst(relModel)].filter((r) => r.id.startsWith(`${lowerFirst(relModel)}-`));
        const seeded = rows.filter((r) => fk in r);
        expect(seeded.length, `${key} : ligne perdue pendant la fusion`).toBeGreaterThan(0);
        for (const row of seeded) {
          expect(row[fk], `${key} (${row.id})`).toBe(rule.action === "exclu" ? SOURCE : TARGET);
        }
      }
    });
  }
});
