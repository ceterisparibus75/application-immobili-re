import { describe, expect, it } from "vitest";
import {
  RESET_LINK_SCOPE,
  RESET_TOKEN_HASH_PREFIX,
  hashResetToken,
  isResetLinkTokenFormat,
  resetTokenLookupValues,
  resetTokenMatches,
  signupCodeScope,
} from "./reset-token";

const LINK = "a".repeat(64);

describe("jetons de réinitialisation (revue de sécurité du 20/12/2026)", () => {
  it("ne stocke jamais la valeur envoyée", () => {
    const stored = hashResetToken("123456", signupCodeScope("a@b.fr"));
    expect(stored.startsWith(RESET_TOKEN_HASH_PREFIX)).toBe(true);
    expect(stored).not.toContain("123456");
  });

  it("dépend du secret de l'application (HMAC, pas une simple empreinte)", () => {
    const before = hashResetToken(LINK, RESET_LINK_SCOPE);
    const previous = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = "autre-secret";
    try {
      expect(hashResetToken(LINK, RESET_LINK_SCOPE)).not.toBe(before);
    } finally {
      process.env.AUTH_SECRET = previous;
    }
  });

  it("accepte le jeton envoyé et refuse un autre jeton", () => {
    const stored = hashResetToken(LINK, RESET_LINK_SCOPE);
    expect(resetTokenMatches(stored, LINK, RESET_LINK_SCOPE)).toBe(true);
    expect(resetTokenMatches(stored, "b".repeat(64), RESET_LINK_SCOPE)).toBe(false);
  });

  it("sépare les usages : un code d'inscription ne vaut pas lien de réinitialisation", () => {
    const stored = hashResetToken("123456", signupCodeScope("a@b.fr"));
    expect(resetTokenMatches(stored, "123456", RESET_LINK_SCOPE)).toBe(false);
    expect(resetTokenMatches(stored, "123456", signupCodeScope("A@B.fr "))).toBe(true);
  });

  it("deux inscriptions au même code n'ont pas la même empreinte (index unique)", () => {
    expect(hashResetToken("123456", signupCodeScope("a@b.fr"))).not.toBe(
      hashResetToken("123456", signupCodeScope("c@d.fr")),
    );
  });

  it("reconnaît la forme d'un lien (64 caractères hexadécimaux)", () => {
    expect(isResetLinkTokenFormat(LINK)).toBe(true);
    expect(isResetLinkTokenFormat("123456")).toBe(false);
    expect(isResetLinkTokenFormat("A".repeat(64))).toBe(false);
  });

  it("refuse de rejouer l'empreinte lue dans la table", () => {
    const stored = hashResetToken(LINK, RESET_LINK_SCOPE);
    expect(resetTokenMatches(stored, stored, RESET_LINK_SCOPE)).toBe(false);
    expect(resetTokenLookupValues(stored, RESET_LINK_SCOPE)).toEqual([]);
  });

  it("accepte pendant la transition une valeur stockée en clair avant le correctif", () => {
    expect(resetTokenMatches(LINK, LINK, RESET_LINK_SCOPE)).toBe(true);
    expect(resetTokenLookupValues(LINK, RESET_LINK_SCOPE)).toEqual([hashResetToken(LINK, RESET_LINK_SCOPE), LINK]);
  });

  it("refuse une valeur stockée vide", () => {
    expect(resetTokenMatches(null, LINK, RESET_LINK_SCOPE)).toBe(false);
    expect(resetTokenMatches("", "", RESET_LINK_SCOPE)).toBe(false);
  });
});
