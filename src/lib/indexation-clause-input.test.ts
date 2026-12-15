import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checkIndexationClauseInput, indexationClauseNumberRules } from "./indexation-clause-input";

describe("plancher et plafond d'indexation à l'envoi", () => {
  it("permet deux champs vides", () => {
    expect(checkIndexationClauseInput("", "")).toEqual([]);
    expect(checkIndexationClauseInput("  ", "")).toEqual([]);
  });

  it("accepte la virgule décimale et un seul champ rempli", () => {
    expect(checkIndexationClauseInput("-1,5", "")).toEqual([]);
    expect(checkIndexationClauseInput("", "2,5")).toEqual([]);
    expect(checkIndexationClauseInput("-2", "3")).toEqual([]);
    expect(checkIndexationClauseInput("2", "2")).toEqual([]);
  });

  it("refuse une saisie illisible (elle partait en null)", () => {
    expect(checkIndexationClauseInput("2a", "")).toEqual([
      { id: "indexationFloorPct", message: expect.stringContaining("saisissez un nombre") },
    ]);
    expect(checkIndexationClauseInput("", "1,2,3")).toEqual([
      { id: "indexationCapPct", message: expect.stringContaining("Plafond de variation") },
    ]);
  });

  it("refuse une valeur hors ±50 %", () => {
    expect(checkIndexationClauseInput("-51", "")[0]?.id).toBe("indexationFloorPct");
    expect(checkIndexationClauseInput("", "50,5")[0]?.id).toBe("indexationCapPct");
  });

  it("relève les deux champs illisibles", () => {
    expect(checkIndexationClauseInput("x", "y").map((e) => e.id)).toEqual(["indexationFloorPct", "indexationCapPct"]);
  });

  it("exige plancher ≤ plafond quand les deux sont remplis", () => {
    expect(checkIndexationClauseInput("3", "2")).toEqual([
      { id: "indexationFloorPct", message: expect.stringContaining("inférieur ou égal au plafond") },
    ]);
  });

  it("utilise les identifiants des champs du composant", () => {
    const ids = indexationClauseNumberRules("", "").map((r) => r.id);
    const source = readFileSync(resolve(__dirname, "../components/revisions/indexation-clause-fields.tsx"), "utf8");
    for (const id of ids) expect(source).toContain(`id="${id}"`);
  });

  it("bloque l'envoi des pages bail complet, bail rapide et modifier", () => {
    for (const page of [
      "../app/(app)/baux/nouveau/complet/page.tsx",
      "../app/(app)/baux/nouveau/rapide/page.tsx",
      "../app/(app)/baux/[id]/modifier/page.tsx",
    ]) {
      const source = readFileSync(resolve(__dirname, page), "utf8");
      expect(source).toMatch(/checkIndexationClauseInput\(indexationFloorPct, indexationCapPct\)/);
    }
  });
});
