import { describe, expect, it } from "vitest";
import { lastFeatureSpan } from "./features-grid";

/** Nombre de cellules occupées par la grille quand la dernière carte reçoit `span`. */
function cells(count: number, span: number) {
  return count - 1 + span;
}

describe("lastFeatureSpan", () => {
  it("remplit la dernière ligne à 2 et à 3 colonnes pour 7 à 15 cartes", () => {
    for (let n = 7; n <= 15; n++) {
      const cls = lastFeatureSpan(n);
      const md = /md:col-span-2/.test(cls) ? 2 : 1;
      const lgMatch = cls.match(/lg:col-span-(\d)/);
      const lg = lgMatch ? Number(lgMatch[1]) : md;
      expect(cells(n, md) % 2, `${n} cartes en md`).toBe(0);
      expect(cells(n, lg) % 3, `${n} cartes en lg`).toBe(0);
    }
  });
});
