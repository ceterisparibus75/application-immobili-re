import { expect, it } from "vitest";
import { pageRequest, verifiedCitations } from "./dataroom-citations";

const question = "Quel montant ?";
function citation(text: string, quote: string) {
  const sources = [{ id: "piece", pages: [text] }];
  const raw = JSON.stringify([{ fichier: 1, page: 1, citation: quote, constat: "Observation" }]);
  const refs = [{ id: "piece", page: 1, quote }];
  const prompt = pageRequest(sources, question, [], refs).instructions;
  return [verifiedCitations(sources, raw).length, prompt.includes('"extraitsPrecedents":[{')];
}
it.each([
  ["Loyer 12000 €", "Loyer 1200"],
  ["Loyer 1 200,50 €", "Loyer 1 200"],
  ["Loyer 1 200,50 €", "200,50 €"],
  ["Indice 129.82", "Indice 129."],
  ["Échéance 01/06/2026", "06/2026"],
  ["Révision 2026-03-01", "Révision 2026"],
  ["Variation − 123,50 €", "123,50 €"],
])("rejette une valeur tronquée dans %s même en reprise de conversation", (text, quote) => {
  expect(citation(text, quote)).toEqual([0, false]);
});
it("accepte une autre occurrence entière et respecte les décimales", () => {
  expect(citation("Loyer 12000 €. Loyer 1200 €", "Loyer 1200")).toEqual([1, true]);
  expect(citation("Loyer 1 200,50 €", "Loyer 1 200,50")).toEqual([1, true]);
  expect(citation("Variation − 123,50 €", "− 123,50 €")).toEqual([1, true]);
});
