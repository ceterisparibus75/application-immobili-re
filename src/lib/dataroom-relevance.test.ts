import { expect, it } from "vitest";
import { bestMatches, relevance } from "./dataroom-relevance";
it("reconnaît les accents et pluriels et privilégie les mots de la question actuelle", () => {
  const question = "Quelles échéances ?",
    previous = ["Quels loyers ?"];
  const score = (texte: string) => relevance([texte], "", question, previous);
  expect(score("ECHEANCE")).toBeGreaterThan(score("loyer"));
  expect(score("loyer")).toBeGreaterThan(0);
  expect(score("échéance échéance")).toBe(score("échéance"));
  expect(score("bien vacant")).toBe(0);
});
it("sélectionne parmi tout le corpus et ignore les textes illisibles ou sans rapport", () => {
  const hits = Array.from({ length: 10 }, (_, i) => ({ id: String(i), score: i, readable: i !== 9 }));
  expect(bestMatches(hits, [])).toEqual(["8", "7", "6", "5"]);
  expect(bestMatches([hits[0]], [])).toEqual([]);
  expect(bestMatches([hits[0]], ["0"])).toEqual(["0"]);
});

import { indexationPages } from "./dataroom-indexation-assistant";
it("ne confond pas les familles d’indices et ignore une date sans clause", () => {
  expect(
    indexationPages([
      "IRL de référence et ILC",
      "Indice des loyers des activités tertiaires",
      "Indice du coût de la construction",
      "Date anniversaire",
    ]).map((p) => p.indices),
  ).toEqual([["IRL", "ILC"], ["ILAT"], ["ICC"]]);
});
