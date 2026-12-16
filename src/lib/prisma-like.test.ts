import { describe, expect, it } from "vitest";
import { escapeLikeWildcards } from "./prisma-like";

describe("escapeLikeWildcards (revue adverse du 16/12/2026)", () => {
  it("échappe % et _ (jokers d'ILIKE) et la barre oblique inverse", () => {
    expect(escapeLikeWildcards("LOT_1")).toBe("LOT\\_1");
    expect(escapeLikeWildcards("100%")).toBe("100\\%");
    expect(escapeLikeWildcards("a\\b")).toBe("a\\\\b");
    expect(escapeLikeWildcards("%_%")).toBe("\\%\\_\\%");
  });

  it("laisse intact un texte sans joker", () => {
    expect(escapeLikeWildcards("BAIL-12 Dupont")).toBe("BAIL-12 Dupont");
  });
});
