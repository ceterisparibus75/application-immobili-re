/// @vitest-environment node
import { describe, it, expect } from "vitest";
import type { Session } from "next-auth";
import type { JWT } from "next-auth/jwt";
import {
  createTwoFactorProof,
  verifyTwoFactorProof,
  isHalfLoggedSession,
  jwtCallback,
  sessionCallback,
  TWO_FACTOR_PROOF_TTL_MS,
} from "./auth-jwt";

function halfLoggedToken(): JWT {
  return jwtCallback({ token: {}, user: { id: "user-1", requires2FA: true } });
}

describe("jwtCallback — connexion", () => {
  it("marque le jeton comme en attente du second facteur avec un nonce aléatoire", () => {
    const a = halfLoggedToken();
    const b = halfLoggedToken();
    expect(a.id).toBe("user-1");
    expect(a.requires2FA).toBe(true);
    expect(a.twoFactorVerified).toBe(false);
    expect(a.twoFactorNonce).toMatch(/^[\w-]{20,}$/);
    expect(a.twoFactorNonce).not.toBe(b.twoFactorNonce);
  });

  it("sans 2FA : aucun drapeau", () => {
    const t = jwtCallback({ token: {}, user: { id: "user-2" } });
    expect(t.id).toBe("user-2");
    expect(t.requires2FA).toBeUndefined();
    expect(t.twoFactorNonce).toBeUndefined();
  });
});

describe("jwtCallback — mise à jour (POST /api/auth/session, contrôlable par le client)", () => {
  it("ignore requires2FA / twoFactorVerified envoyés par le client", () => {
    const token = halfLoggedToken();
    const out = jwtCallback({
      token,
      trigger: "update",
      session: { requires2FA: false, twoFactorVerified: true },
    });
    expect(out.requires2FA).toBe(true);
    expect(out.twoFactorVerified).toBe(false);
    expect(isHalfLoggedSession(out)).toBe(true);
  });

  it("n'accepte jamais requires2FA=false seul", () => {
    const out = jwtCallback({ token: halfLoggedToken(), trigger: "update", session: { requires2FA: false } });
    expect(out.requires2FA).toBe(true);
  });

  it("refuse une preuve forgée", () => {
    const out = jwtCallback({
      token: halfLoggedToken(),
      trigger: "update",
      session: { twoFactorProof: `${Date.now() + 10_000}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA` },
    });
    expect(out.twoFactorVerified).toBe(false);
  });

  it("refuse une preuve émise pour un autre utilisateur ou une autre session", () => {
    const token = halfLoggedToken();
    const otherUser = createTwoFactorProof("user-2", token.twoFactorNonce!);
    const otherSession = createTwoFactorProof("user-1", "autre-nonce");
    expect(jwtCallback({ token, trigger: "update", session: { twoFactorProof: otherUser } }).twoFactorVerified).toBe(false);
    expect(jwtCallback({ token, trigger: "update", session: { twoFactorProof: otherSession } }).twoFactorVerified).toBe(false);
  });

  it("accepte la preuve serveur liée à l'utilisateur et au nonce du jeton", () => {
    const token = halfLoggedToken();
    const proof = createTwoFactorProof("user-1", token.twoFactorNonce!);
    const out = jwtCallback({ token, trigger: "update", session: { twoFactorProof: proof } });
    expect(out.twoFactorVerified).toBe(true);
    expect(out.requires2FA).toBe(false);
    expect(out.twoFactorNonce).toBeUndefined();
    expect(isHalfLoggedSession(out)).toBe(false);
  });

  it("ne remet pas en cause une session complète", () => {
    const token: JWT = { id: "user-1", requires2FA: false, twoFactorVerified: true };
    const out = jwtCallback({ token, trigger: "update", session: { requires2FA: true, twoFactorVerified: false } });
    expect(out.twoFactorVerified).toBe(true);
    expect(out.requires2FA).toBe(false);
  });
});

describe("verifyTwoFactorProof", () => {
  it("refuse une preuve expirée", () => {
    const now = Date.now();
    const proof = createTwoFactorProof("user-1", "n", now);
    expect(verifyTwoFactorProof(proof, "user-1", "n", now)).toBe(true);
    expect(verifyTwoFactorProof(proof, "user-1", "n", now + TWO_FACTOR_PROOF_TTL_MS + 1)).toBe(false);
  });

  it("refuse une échéance modifiée", () => {
    const now = Date.now();
    const proof = createTwoFactorProof("user-1", "n", now);
    const [, sig] = proof.split(".");
    expect(verifyTwoFactorProof(`${now + 1000}.${sig}`, "user-1", "n", now)).toBe(false);
  });

  it("refuse les entrées invalides", () => {
    expect(verifyTwoFactorProof(undefined, "user-1", "n")).toBe(false);
    expect(verifyTwoFactorProof(true, "user-1", "n")).toBe(false);
    expect(verifyTwoFactorProof("abc", "user-1", "n")).toBe(false);
    expect(verifyTwoFactorProof(createTwoFactorProof("user-1", "n"), undefined, "n")).toBe(false);
    expect(verifyTwoFactorProof(createTwoFactorProof("user-1", "n"), "user-1", undefined)).toBe(false);
  });
});

describe("sessionCallback", () => {
  const base = (): Session => ({ user: { id: "" }, expires: "2099-01-01" }) as Session;

  it("expose le nonce uniquement pendant la saisie du second facteur", () => {
    const token = halfLoggedToken();
    const s = sessionCallback({ session: base(), token });
    expect(s.user.id).toBe("user-1");
    expect(s.requires2FA).toBe(true);
    expect(s.twoFactorVerified).toBe(false);
    expect(s.twoFactorNonce).toBe(token.twoFactorNonce);
  });

  it("session complète : pas de nonce", () => {
    const s = sessionCallback({ session: base(), token: { id: "user-1", requires2FA: false, twoFactorVerified: true } });
    expect(s.twoFactorNonce).toBeUndefined();
    expect(isHalfLoggedSession(s)).toBe(false);
  });
});
