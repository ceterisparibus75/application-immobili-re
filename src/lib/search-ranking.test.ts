import { describe, expect, it } from "vitest";
import { matchRank, rankByRelevance } from "./search-ranking";

describe("search-ranking", () => {
  it("exact, puis début, puis contient, puis autre champ", () => {
    expect(matchRank("201", ["201"])).toBe(0);
    expect(matchRank("201", ["201A"])).toBe(1);
    expect(matchRank("201", ["1201"])).toBe(2);
    expect(matchRank("201", ["Dupont"])).toBe(3);
    expect(matchRank("ELEONORE", ["Éléonore"])).toBe(0);
  });

  it("fusionne, dédoublonne et classe en ordre naturel à rang égal", () => {
    const rows = (names: string[]) => names.map((n) => ({ id: n, n }));
    const result = rankByRelevance([rows(["201", "201B"]), rows(["1201", "201A", "201B", "201"])], "201", {
      limit: 3, fields: (r) => [r.n], label: (r) => r.n,
    });
    expect(result.map((r) => r.n)).toEqual(["201", "201A", "201B"]);
  });
});
