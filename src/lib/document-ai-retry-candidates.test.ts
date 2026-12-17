// Sélection de la reprise horaire des lectures IA. Requête vérifiée sur
// PostgreSQL embarqué (PGlite) lors de la mise au point ; ici, sa forme.
import { describe, expect, it } from "vitest";
import { aiRetryCandidatesSql } from "./document-ai-retry-candidates";

const flat = (text: string) => text.replace(/\s+/g, " ");

describe("reprise horaire des lectures IA", () => {
  const now = new Date("2026-12-17T10:00:00Z");
  const sql = aiRetryCandidatesSql(now);
  const text = flat(sql.text);

  it("en erreur, ou « pending » bloqués depuis 30 minutes, moins de 3 essais, formats lisibles", () => {
    expect(text).toContain(`d."aiStatus" = 'error'`);
    expect(text).toContain(`d."aiStatus" = 'pending' AND d."createdAt" < $`);
    expect(sql.values).toContainEqual(new Date("2026-12-17T09:30:00Z"));
    expect(sql.values).toContain(3);
    expect(sql.values).toContain("application/pdf");
    expect(text).toContain('d."storagePath" IS NOT NULL');
  });

  it("ni supprimés, ni versions d'un document supprimé (revue R15)", () => {
    expect(text).toContain('d."deletedAt" IS NULL');
    expect(text).toContain('p."id" = d."versionOf" AND p."deletedAt" IS NULL');
  });

  it("décision A du 17/12/2026 : une version remplacée par une plus récente n'est plus reprise", () => {
    expect(text).toContain('NOT EXISTS ( SELECT 1 FROM "Document" n WHERE n."versionOf" = COALESCE(d."versionOf", d."id")');
    expect(text).toContain('n."deletedAt" IS NULL AND n."versionNumber" > d."versionNumber"');
  });

  it("les moins essayés d'abord, 20 par passage", () => {
    expect(text).toContain('ORDER BY d."aiRetryCount" ASC');
    expect(sql.values.at(-1)).toBe(20);
  });
});
