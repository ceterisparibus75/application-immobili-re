// Décisions « Extraire chaque version » et « Dernière version stricte »
// (17/12/2026) : la recherche porte sur le texte de la dernière version, sans repli. Requête vérifiée sur PostgreSQL embarqué
// (PGlite) lors de la mise au point ; ici, sa forme et ses paramètres.
import { describe, expect, it } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { documentContentSearchSql, searchDocumentContent } from "./document-content-search";

const flat = (text: string) => text.replace(/\s+/g, " ");

describe("recherche dans le texte de la dernière version", () => {
  it("correspondance comparée en SQL, jokers échappés, société et documents de la liste seulement", () => {
    const sql = documentContentSearchSql({ societyId: "soc-1", q: "100%_x", limit: 501 });
    const text = flat(sql.text);
    expect(sql.values).toContain("%100\\%\\_x%");
    expect(text).toContain('h."fullText" ILIKE $');
    expect(text).toContain('r."versionOf" IS NULL');
    expect(text).toContain('r."deletedAt" IS NULL');
    expect(text).not.toContain('"tenantId"');
    expect(sql.values.filter((v) => v === "soc-1")).toHaveLength(3);
    expect(sql.values.at(-1)).toBe(501);
  });

  it("dernière version stricte : la version de plus haut numéro, avec ou sans texte, sans repli", () => {
    const text = flat(documentContentSearchSql({ societyId: "s", q: "loyer", limit: 10 }).text);
    expect(text).toMatch(/x\."deletedAt" IS NULL AND x\."societyId" = \$\d+\) ORDER BY x\."versionNumber" DESC/);
    expect(text).not.toContain('x."fullText" IS NOT NULL');
    expect(text).toContain('x."versionOf" = r."id" AND x."deletedAt" IS NULL');
    expect(text).toContain(') IN (SELECT "id" FROM hits)');
  });

  it("filtre locataire facultatif", () => {
    const sql = documentContentSearchSql({ societyId: "s", q: "loyer", limit: 10, tenantId: "t1" });
    expect(flat(sql.text)).toContain('r."tenantId" = $');
    expect(sql.values).toContain("t1");
  });

  it("renvoie les identifiants", async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ id: "d1" }, { id: "d2" }] as never);
    expect(await searchDocumentContent({ societyId: "s", q: "loyer", limit: 10 })).toEqual(["d1", "d2"]);
  });
});
