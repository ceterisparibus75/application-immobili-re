// @vitest-environment node
const active = vi.hoisted(() => ({ value: "s1" as string | undefined }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => name === "active-society-id" && active.value ? { value: active.value } : undefined }) }));
// Revue R17 (17/12/2026) : comportement réel sur PostgreSQL embarqué (PGlite, toutes
// les migrations appliquées) de la modification d'une fiche sous valeurs attendues
// (B1, I1) et des deux requêtes SQL de la GED (M5) : recherche dans le texte de la
// dernière version et sélection de la reprise horaire des lectures IA.
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PgliteDatabase } from "@/test/pglite-database";

const holder = vi.hoisted(() => ({ prisma: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return holder.prisma;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/action-society", () => ({
  requireSocietyActionContext: vi.fn(async () => ({ userId: "u1", role: "GESTIONNAIRE" })),
  getOptionalSocietyActionContext: vi.fn(async () => ({ userId: "u1", role: "GESTIONNAIRE" })),
  UnauthenticatedActionError: class extends Error {},
}));

import { createPgliteDatabase } from "@/test/pglite-database";
import { updateDocument } from "./document";
import { documentContentSearchSql } from "@/lib/document-content-search";
import { aiRetryCandidatesSql } from "@/lib/document-ai-retry-candidates";
import { textBackfillCandidatesSql } from "@/lib/document-text-backfill";

let pg: PgliteDatabase;

beforeAll(async () => {
  pg = await createPgliteDatabase();
  holder.prisma = pg.prisma;
}, 240_000);

afterAll(async () => {
  await pg?.close();
});

type Row = Record<string, unknown>;
async function insert(row: Row) {
  const full: Row = { societyId: "s1", fileName: `${row.id}.pdf`, fileUrl: `/f/${row.id}`, ...row };
  const keys = Object.keys(full);
  await pg.db.query(
    `INSERT INTO "Document" (${keys.map((k) => `"${k}"`).join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(full),
  );
}
async function ids(sql: { text: string; values: unknown[] }) {
  return (await pg.db.query<{ id: string }>(sql.text, sql.values)).rows.map((r) => r.id).sort();
}

describe("revue R17 — modification d'une fiche sur PostgreSQL", () => {
  beforeEach(async () => {
    await pg.db.exec(`DELETE FROM "Document"`);
  });

  it("B1 — premier tag d'un document jamais édité (userTags NULL en base)", async () => {
    await insert({ id: "d1" });
    const raw = await pg.db.query<{ userTags: string[] | null }>(`SELECT "userTags" FROM "Document" WHERE id = 'd1'`);
    expect(raw.rows[0].userTags).toBeNull();
    const r = await updateDocument("s1", "d1", { userTags: ["bail"], expected: { userTags: [] } });
    expect(r).toMatchObject({ success: true });
    const after = await pg.db.query<{ userTags: string[] }>(`SELECT "userTags" FROM "Document" WHERE id = 'd1'`);
    expect(after.rows[0].userTags).toEqual(["bail"]);
  });

  it("B1 — catégorie NULL affichée « autre » : le changement passe", async () => {
    await insert({ id: "d1" });
    const r = await updateDocument("s1", "d1", { category: "bail", expected: { category: "autre" } });
    expect(r).toMatchObject({ success: true });
  });

  it("tags réellement changés ailleurs : conflit, rien d'écrit", async () => {
    await insert({ id: "d1", userTags: ["autre-tag"] });
    const r = await updateDocument("s1", "d1", { userTags: ["bail"], expected: { userTags: [] } });
    expect(r).toMatchObject({ success: false, data: { conflict: true } });
    const after = await pg.db.query<{ userTags: string[] }>(`SELECT "userTags" FROM "Document" WHERE id = 'd1'`);
    expect(after.rows[0].userTags).toEqual(["autre-tag"]);
  });

  it("I1 — description historique de 600 caractères raccourcie", async () => {
    await insert({ id: "d1", description: "x".repeat(600) });
    const r = await updateDocument("s1", "d1", { description: "Courte", expected: { description: "x".repeat(600) } });
    expect(r).toMatchObject({ success: true });
  });
});

describe("revue R17 — recherche dans le texte de la dernière version (PostgreSQL)", () => {
  beforeAll(async () => {
    await pg.db.exec(`DELETE FROM "Document"`);
    await insert({ id: "A", fullText: "loyer 800 euros" });
    await insert({ id: "A2", versionOf: "A", versionNumber: 2, fullText: "loyer 900 euros" });
    await insert({ id: "B", fullText: "taux 100% fixe", tenantId: "t1" });
    await insert({ id: "B2", versionOf: "B", versionNumber: 2, fullText: null });
    await insert({ id: "C", fullText: "ancien texte" });
    await insert({ id: "C2", versionOf: "C", versionNumber: 2, fullText: "nouveau texte", deletedAt: new Date() });
    await insert({ id: "D", societyId: "s2", fullText: "loyer 900 euros" });
    await insert({ id: "E", fullText: "taux 1000 fixe" });
    await insert({ id: "H", fullText: "bail fixe", tenantId: "t1" });
  });
  const search = (q: string, tenantId?: string) => ids(documentContentSearchSql({ societyId: "s1", q, tenantId, limit: 501 }));

  it("texte de la v2 trouvé, texte remplacé de la v1 non trouvé", async () => {
    expect(await search("900")).toEqual(["A"]);
    expect(await search("800")).toEqual([]);
  });

  it("v2 scannée (sans texte) et v1 texte : rien par le contenu", async () => {
    expect(await search("100% fixe")).toEqual([]);
  });

  it("v2 supprimée : la v1 est la dernière version", async () => {
    expect(await search("ancien")).toEqual(["C"]);
    expect(await search("nouveau")).toEqual([]);
  });

  it("autre société : rien ; jokers échappés ; filtre locataire", async () => {
    expect(await search("euros")).toEqual(["A"]);
    expect(await search("100%")).toEqual([]);
    expect(await search("fixe")).toEqual(["E", "H"]);
    expect(await search("fixe", "t1")).toEqual(["H"]);
  });
});

describe("revue R17 — reprise horaire des lectures IA (PostgreSQL)", () => {
  it("dernières versions seulement, ni supprimées ni orphelines, moins de 3 essais, « pending » récent exclu", async () => {
    await pg.db.exec(`DELETE FROM "Document"`);
    const old = new Date("2026-01-01");
    const now = new Date("2026-12-17T10:00:00Z");
    const base = { aiStatus: "error", storagePath: "x", mimeType: "application/pdf", createdAt: old };
    await insert({ ...base, id: "P" });
    await insert({ ...base, id: "P2", versionOf: "P", versionNumber: 2 });
    await insert({ ...base, id: "P3", versionOf: "P", versionNumber: 3 });
    await insert({ ...base, id: "Q" });
    await insert({ ...base, id: "Q2", versionOf: "Q", versionNumber: 2, aiStatus: "done", deletedAt: new Date() });
    await insert({ ...base, id: "R", aiStatus: "done", deletedAt: new Date() });
    await insert({ ...base, id: "R2", versionOf: "R", versionNumber: 2 });
    await insert({ ...base, id: "S", aiStatus: "pending" });
    await insert({ ...base, id: "S2", aiStatus: "pending", createdAt: now });
    await insert({ ...base, id: "T", aiRetryCount: 3 });
    await insert({ ...base, id: "U", mimeType: "text/plain" });
    expect(await ids(aiRetryCandidatesSql(now))).toEqual(["P3", "Q", "S"]);
  });
});

describe("décision « Extraire l'existant » — sélection de nuit (PostgreSQL)", () => {
  it("dernières versions PDF sans texte, déposées depuis plus d'une heure ; ni remplacées, ni supprimées, ni autres formats", async () => {
    await pg.db.exec(`DELETE FROM "Document"`);
    const old = new Date("2026-01-01");
    const now = new Date("2026-12-17T10:00:00Z");
    const base = { mimeType: "application/pdf", storagePath: "x", createdAt: old };
    await insert({ ...base, id: "V1" });
    await insert({ ...base, id: "V2", versionOf: "V1", versionNumber: 2 }); // dernière
    await insert({ ...base, id: "W1" });
    await insert({ ...base, id: "W2", versionOf: "W1", versionNumber: 2, deletedAt: new Date() }); // supprimée : W1 dernière
    await insert({ ...base, id: "X1", fullText: "" }); // déjà traité (marqueur)
    await insert({ ...base, id: "Y1", fullText: "texte" });
    await insert({ ...base, id: "Z1", mimeType: "image/png" });
    await insert({ ...base, id: "R1", createdAt: new Date("2026-12-17T09:30:00Z") }); // trop récent
    await insert({ ...base, id: "S1", deletedAt: new Date() });
    await insert({ ...base, id: "S2", versionOf: "S1", versionNumber: 2 }); // d'un document supprimé
    await insert({ ...base, id: "N1", storagePath: null });
    // Revue R19 : plus de 50 Mo exclus ; taille inconnue ou dans la limite retenue.
    await insert({ ...base, id: "G1", fileSize: 50 * 1024 * 1024 + 1 });
    await insert({ ...base, id: "G2", fileSize: 50 * 1024 * 1024 });
    expect(await ids(textBackfillCandidatesSql(now))).toEqual(["G2", "V2", "W1"]);
    await pg.db.exec(`DELETE FROM "Document" WHERE id IN ('G1', 'G2')`);
    expect(await ids(textBackfillCandidatesSql(now))).toEqual(["V2", "W1"]);
    // Documents déjà tentés pendant le passage : exclus du lot suivant (revue R18).
    expect(await ids(textBackfillCandidatesSql(now, 25, ["V2"]))).toEqual(["W1"]);
  });
});

describe("décision « Relire la nuit » — script de remise à NULL des textes à repères de page (PostgreSQL)", () => {
  it("seules les lignes « -- N of M -- » entières des documents que la nuit relira sont visées ; requête de contrôle alignée ; script idempotent", async () => {
    await pg.db.exec(`DELETE FROM "Document"`);
    const pdf = { mimeType: "application/pdf", storagePath: "x" };
    const marker = "-- 1 of 1 --";
    await insert({ ...pdf, id: "SCAN", fullText: marker });
    await insert({ ...pdf, id: "MULTI", fullText: "Bail commercial\n-- 1 of 2 --\n\nLoyer annuel\n-- 2 of 2 --" });
    await insert({ ...pdf, id: "DEBUT", fullText: "-- 1 of 3 --\nSuite", fileSize: 50 * 1024 * 1024 });
    await insert({ ...pdf, id: "DANS_LIGNE", fullText: "Montant -- 3 of 4 -- ici" });
    await insert({ ...pdf, id: "PRESQUE", fullText: "-- 1 sur 2 --\n--1 of 2--\n-- a of b --" });
    await insert({ ...pdf, id: "PROPRE", fullText: "Bonjour loyer" });
    await insert({ ...pdf, id: "VIDE", fullText: "" });
    await insert({ id: "NON_PDF", mimeType: "text/plain", storagePath: "x", fullText: marker });
    // Jamais relus la nuit : laissés intacts.
    await insert({ ...pdf, id: "GROS", fullText: marker, fileSize: 50 * 1024 * 1024 + 1 });
    await insert({ ...pdf, id: "SUPPR", fullText: marker, deletedAt: new Date() });
    await insert({ ...pdf, id: "SANS_FICHIER", fullText: marker, storagePath: null });
    await insert({ ...pdf, id: "V1", fullText: marker });
    await insert({ ...pdf, id: "V2", fullText: marker, versionOf: "V1", versionNumber: 2 }); // dernière : relue
    await insert({ ...pdf, id: "O1", fullText: marker, deletedAt: new Date() });
    await insert({ ...pdf, id: "O2", fullText: marker, versionOf: "O1", versionNumber: 2 }); // origine supprimée
    const script = readFileSync(path.join(process.cwd(), "scripts/20261217_relire_textes_reperes_pages.sql"), "utf8");
    // Requête de contrôle, lue dans l'en-tête du script (lignes commentées « --   »).
    const head = script.slice(script.indexOf("-- CONTRÔLE"), script.indexOf("-- Après exécution"));
    const control = head.split("\n").filter((l) => l.startsWith("--   ")).map((l) => l.replace(/^--\s?/, "")).join("\n").replace(/;\s*$/, "");
    const count = async () => Number((await pg.db.query<{ textes_a_relire: number | string }>(control)).rows[0].textes_a_relire);
    expect(await count()).toBe(4);
    await pg.db.exec(script);
    const nulls = await pg.db.query<{ id: string }>(`SELECT id FROM "Document" WHERE "fullText" IS NULL ORDER BY id`);
    expect(nulls.rows.map((r) => r.id)).toEqual(["DEBUT", "MULTI", "SCAN", "V2"]);
    expect(await count()).toBe(0);
    await pg.db.exec(script);
    const left = await pg.db.query<{ id: string }>(`SELECT id FROM "Document" WHERE "fullText" IS NOT NULL ORDER BY id`);
    expect(left.rows.map((r) => r.id)).toEqual(["DANS_LIGNE", "GROS", "NON_PDF", "O1", "O2", "PRESQUE", "PROPRE", "SANS_FICHIER", "SUPPR", "V1", "VIDE"]);
    // RESET lock_timeout : la session retrouve sa valeur par défaut.
    expect((await pg.db.query<{ lock_timeout: string }>("SHOW lock_timeout")).rows[0].lock_timeout).toBe("0");
  });
});
