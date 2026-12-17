// @vitest-environment node
/**
 * Relecture R18 : jeton DocuSign (JWT Grant) avec une clé RSA générée ici,
 * aux formats PKCS#1 et PKCS#8. Aucun appel à DocuSign, aucune vraie clé :
 * `fetch` est remplacé par une fonction qui refuse tout appel (elle ne fait
 * que noter la requête), sauf réponses locales construites dans un test.
 */
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { jwtVerify } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { env } = vi.hoisted(() => ({ env: {} as Record<string, string | undefined> }));
vi.mock("@/lib/env", () => ({ env }));

import { findEnvelopeIdByCustomField, getEnvelopeStatus, parseDocuSignPrivateKey } from "@/lib/docusign";
import {
  classifyEnvelopeReadError,
  DocuSignConfigError,
  docuSignFailureNature,
  docuSignOutageLabel,
  isDefiniteEnvelopeRejection,
  isDocuSignAccessRefused,
  isDocuSignUnavailableError,
} from "@/lib/docusign-errors";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const der = (type: "pkcs1" | "pkcs8") => privateKey.export({ type, format: "der" }).toString("base64");
const pem = (type: "pkcs1" | "pkcs8") => privateKey.export({ type, format: "pem" }).toString();

const refusedFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
  void url;
  void init;
  throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
});

beforeEach(() => {
  refusedFetch.mockClear();
  vi.stubGlobal("fetch", refusedFetch);
  Object.assign(env, {
    DOCUSIGN_API_KEY: "cle-integration",
    DOCUSIGN_ACCOUNT_ID: "compte",
    DOCUSIGN_USER_ID: "utilisateur",
    DOCUSIGN_BASE_URL: "https://docusign-api.invalid/restapi/v2.1",
    DOCUSIGN_AUTH_URL: "https://docusign-auth.invalid",
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Le jeton est signé puis présenté à DocuSign (appel refusé) : on vérifie sa signature. */
async function expectSignedAssertion(raw: string, key: KeyObject = publicKey) {
  env.DOCUSIGN_PRIVATE_KEY = raw;
  const error = await findEnvelopeIdByCustomField("mygestiaSignatureRequestId", "r1", new Date()).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(TypeError);
  expect((error as Error).message).toBe("fetch failed");
  expect(refusedFetch).toHaveBeenCalledTimes(1);
  const [url, init] = refusedFetch.mock.calls[0];
  expect(String(url)).toBe("https://docusign-auth.invalid/oauth/token");
  expect(init?.signal).toBeInstanceOf(AbortSignal);
  const assertion = new URLSearchParams(String(init?.body)).get("assertion") ?? "";
  const { payload, protectedHeader } = await jwtVerify(assertion, key, { audience: "docusign-auth.invalid" });
  expect(protectedHeader.alg).toBe("RS256");
  expect(payload).toMatchObject({ iss: "cle-integration", sub: "utilisateur", scope: "signature impersonation" });
}

describe("clé privée DocuSign (relecture R18)", () => {
  it("PKCS#1 en base64 seul (sans en-têtes)", async () => {
    await expectSignedAssertion(der("pkcs1"));
  });

  it("PKCS#8 en base64 seul (sans en-têtes)", async () => {
    await expectSignedAssertion(der("pkcs8"));
  });

  it("PEM complets PKCS#1 et PKCS#8, retours à la ligne réels", async () => {
    await expectSignedAssertion(pem("pkcs1"));
    refusedFetch.mockClear();
    await expectSignedAssertion(pem("pkcs8"));
  });

  it("PEM avec « \\n » échappés (variable d'environnement sur une ligne)", async () => {
    await expectSignedAssertion(pem("pkcs1").trim().replace(/\n/g, "\\n"));
    refusedFetch.mockClear();
    await expectSignedAssertion(pem("pkcs8").trim().replace(/\n/g, "\\n"));
  });

  it("base64 seul découpé en lignes, et base64 d'un PEM complet", async () => {
    await expectSignedAssertion((der("pkcs1").match(/.{1,64}/g) ?? []).join("\n"));
    refusedFetch.mockClear();
    await expectSignedAssertion(Buffer.from(pem("pkcs8")).toString("base64"));
  });

  it("clé illisible : erreur de configuration, aucun appel, la clé n'apparaît pas dans le message", async () => {
    for (const raw of ["pas-une-cle", der("pkcs1").slice(0, 200), "-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED PRIVATE KEY-----"]) {
      env.DOCUSIGN_PRIVATE_KEY = raw;
      const error = await getEnvelopeStatus("e1").catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DocuSignConfigError);
      expect((error as Error).message).not.toContain(raw.slice(0, 40));
      expect(isDefiniteEnvelopeRejection(error)).toBe(true);
      expect(classifyEnvelopeReadError(error)).toBe("general");
      // Décision « Troisième libellé » : DocuSign n'a pas été contacté.
      expect(isDocuSignAccessRefused(error)).toBe(false);
      expect(docuSignFailureNature(error)).toBe("configuration");
      expect(docuSignOutageLabel(error)).toBe("Configuration DocuSign absente ou illisible : contactez le support");
    }
    expect(refusedFetch).not.toHaveBeenCalled();
  });

  it("clé qui n'est pas RSA : erreur de configuration", async () => {
    const ec = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    expect(() => parseDocuSignPrivateKey(ec)).toThrow(DocuSignConfigError);
  });
});

describe("réponse illisible et délai maximal (relecture R18)", () => {
  it("une page HTML en 200 est une erreur DocuSign « panne générale », pas une SyntaxError", async () => {
    env.DOCUSIGN_PRIVATE_KEY = der("pkcs8");
    // Réponses locales, construites ici : aucune requête ne part.
    refusedFetch
      .mockImplementationOnce(async () => new Response(JSON.stringify({ access_token: "jeton", expires_in: 3600 }), { status: 200 }))
      .mockImplementationOnce(async () => new Response("<html>Portail</html>", { status: 200 }));
    const error = await findEnvelopeIdByCustomField("f", "v", new Date()).catch((e: unknown) => e);
    expect((error as Error).name).toBe("DocuSignApiError");
    expect(classifyEnvelopeReadError(error)).toBe("general");
    expect(isDocuSignUnavailableError(error)).toBe(true);
    expect(isDefiniteEnvelopeRejection(error)).toBe(false);
    const apiCall = refusedFetch.mock.calls[1];
    expect(apiCall[1]?.signal).toBeInstanceOf(AbortSignal);
  });
});
