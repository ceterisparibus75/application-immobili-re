import { describe, expect, it } from "vitest";
import {
  VIEWER_CHALLENGE_TTL_MS,
  VIEWER_TOKEN_TTL_MS,
  createViewerChallenge,
  generateViewerCode,
  issueViewerToken,
  verifyViewerChallenge,
  verifyViewerToken,
} from "./dataroom-viewer";

const scope = { dataroomId: "dr1", shareTokenHash: "s1:abc" };
const NOW = Date.UTC(2026, 11, 20, 10);

describe("vérification de l'adresse d'un visiteur de dataroom (revue du 20/12/2026, constat 6)", () => {
  it("code à 6 chiffres", () => {
    for (let i = 0; i < 50; i++) expect(generateViewerCode()).toMatch(/^\d{6}$/);
  });

  it("le défi n'accepte que le bon code, pour la même adresse, avant l'échéance", () => {
    const challenge = createViewerChallenge(scope, "Jean@Exemple.fr ", "123456", NOW);
    expect(challenge).not.toContain("123456");
    expect(verifyViewerChallenge(scope, "jean@exemple.fr", "123456", challenge, NOW + 1000)).toBe(true);
    expect(verifyViewerChallenge(scope, "jean@exemple.fr", "123457", challenge, NOW + 1000)).toBe(false);
    expect(verifyViewerChallenge(scope, "autre@exemple.fr", "123456", challenge, NOW + 1000)).toBe(false);
    expect(verifyViewerChallenge(scope, "jean@exemple.fr", "123456", challenge, NOW + VIEWER_CHALLENGE_TTL_MS)).toBe(false);
  });

  it("refuse un défi dont l'échéance a été prolongée à la main", () => {
    const challenge = createViewerChallenge(scope, "a@b.fr", "123456", NOW);
    const forged = challenge.replace(/^\d+/, String(NOW + 10 * VIEWER_CHALLENGE_TTL_MS));
    expect(verifyViewerChallenge(scope, "a@b.fr", "123456", forged, NOW + VIEWER_CHALLENGE_TTL_MS + 1)).toBe(false);
  });

  it("le jeton de visiteur porte l'adresse vérifiée, 24 h, pour cette dataroom et ce lien seulement", () => {
    const token = issueViewerToken(scope, "Jean@Exemple.fr", NOW);
    expect(verifyViewerToken(scope, token, NOW + 1000)).toBe("jean@exemple.fr");
    expect(verifyViewerToken(scope, token, NOW + VIEWER_TOKEN_TTL_MS)).toBeNull();
    expect(verifyViewerToken({ ...scope, dataroomId: "dr2" }, token, NOW)).toBeNull();
    // Lien de partage renouvelé : les jetons en cours ne valent plus.
    expect(verifyViewerToken({ ...scope, shareTokenHash: "s1:nouveau" }, token, NOW)).toBeNull();
  });

  it("refuse un jeton dont l'adresse a été remplacée", () => {
    const token = issueViewerToken(scope, "jean@exemple.fr", NOW);
    const [, exp, sig] = token.split(".");
    const forged = `${Buffer.from("pdg@exemple.fr").toString("base64url")}.${exp}.${sig}`;
    expect(verifyViewerToken(scope, forged, NOW)).toBeNull();
  });

  it("refuse un jeton absent ou mal formé", () => {
    expect(verifyViewerToken(scope, null, NOW)).toBeNull();
    expect(verifyViewerToken(scope, "pirate@exemple.fr", NOW)).toBeNull();
  });
});

it.each(["ceremony", "signed", "completed"])("limite la session %s à 30 minutes", (kind) => {
  const confidential = { ...scope, shareTokenHash: scope.shareTokenHash + ":" + kind + ":ref" };
  const token = issueViewerToken(confidential, "a@b.fr", NOW);
  expect(verifyViewerToken(confidential, token, NOW + 1_799_999)).toBe("a@b.fr");
  expect(verifyViewerToken(confidential, token, NOW + 1_800_000)).toBeNull();
  expect(verifyViewerToken(scope, token, NOW)).toBeNull();
});
