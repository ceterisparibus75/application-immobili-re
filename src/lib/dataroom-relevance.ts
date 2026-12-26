import { maskIbansInText } from "./iban-text-mask";

export type SearchHit = {
  markers?: import("./dataroom-indexation-assistant").IndexPage[];
  id: string;
  score: number;
  readable: boolean;
};

const stop = new Set(
  "avec dans des pour par sur aux les une est sont que qui quand quoi quels quel quelle quelles comment combien entre peut aussi selon cette ces dont nous vous leur leurs elle être avoir plus tous tout dossier document documents pièce pièces fichier fichiers pdf the and for from which what where how are does this about"
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .split(" "),
);

function terms(text: string) {
  const tokens =
    maskIbansInText(text)
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .match(/[a-z0-9]+/g) ?? [];
  return tokens
    .filter((term) => (term.length >= 3 || /^\d+$/.test(term)) && !stop.has(term))
    .map((term) => (term.length > 4 ? term.replace(/s$/, "") : term));
}

// Never return page text from the search pass. Only the final query can release verified citations.
export function relevance(pages: string[], title: string, question: string, previous: string[]) {
  const current = new Set(terms(question));
  const history = new Set(terms(previous.join(" ")).filter((term) => !current.has(term)));
  const score = (values: string[]) => {
    let count = 0;
    for (const word of new Set(values)) count += current.has(word) ? 5 : history.has(word) ? 1 : 0;
    return count;
  };
  const pageScores = pages.map((page) => score(terms(page)));
  return Math.max(0, ...pageScores) * 3 + pageScores.filter((n) => n > 0).length / 60 + score(terms(title));
}

export function bestMatches(hits: SearchHit[], recent: string[]) {
  return hits
    .filter((h) => h.readable && (h.score > 0 || recent.includes(h.id)))
    .sort((a, b) => b.score + (recent.includes(b.id) ? 2 : 0) - (a.score + (recent.includes(a.id) ? 2 : 0)))
    .slice(0, 4)
    .map((hit) => hit.id);
}
