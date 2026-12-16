import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  env: {
    POWENS_DOMAIN: "mygestia",
    POWENS_CLIENT_ID: "client-123",
    POWENS_CLIENT_SECRET: "secret-abc",
  },
}));

import { buildPowensWebviewUrl, getPowensTransactions } from "./powens";

describe("buildPowensWebviewUrl", () => {
  it("construit l'URL de base avec les paramètres obligatoires", () => {
    const url = buildPowensWebviewUrl({
      code: "auth-code-xyz",
      state: "state-abc",
      redirectUri: "https://app.mygestia.immo/api/banking/powens/callback",
    });

    expect(url).toContain("https://webview.powens.com/fr/connect");
    expect(url).toContain("code=auth-code-xyz");
    expect(url).toContain("state=state-abc");
    // Powens attend le FQDN complet dans ?domain=, pas juste le sous-domaine.
    expect(url).toContain("domain=mygestia.biapi.pro");
    expect(url).toContain("client_id=client-123");
  });

  it("inclut connector_ids si connectorId est fourni", () => {
    const url = buildPowensWebviewUrl({
      code: "code",
      state: "state",
      redirectUri: "https://example.com/callback",
      connectorId: 42,
    });

    expect(url).toContain("connector_ids=42");
  });

  it("n'inclut pas connector_ids si connectorId est absent", () => {
    const url = buildPowensWebviewUrl({
      code: "code",
      state: "state",
      redirectUri: "https://example.com/callback",
    });

    expect(url).not.toContain("connector_ids");
  });

  it("encode correctement l'URI de redirection", () => {
    const url = buildPowensWebviewUrl({
      code: "code",
      state: "state",
      redirectUri: "https://example.com/callback?foo=bar",
    });

    // L'URL doit contenir l'URI encodée
    expect(url).toContain("redirect_uri=");
    expect(url).toContain("example.com");
  });

  it("construit une URL /fr/reconnect quand powensConnectionId est fourni", () => {
    const url = buildPowensWebviewUrl({
      code: "code",
      state: "state",
      redirectUri: "https://example.com/callback",
      powensConnectionId: "4242",
      connectorId: 42, // doit être ignoré en mode reconnect
    });

    expect(url).toContain("https://webview.powens.com/fr/reconnect");
    expect(url).toContain("connection_id=4242");
    expect(url).not.toContain("connector_ids");
  });
});

describe("getPowensTransactions — pagination complète (A245)", () => {
  /** Powens simulé : `total` mouvements, pages de 500 (limit/offset). */
  function stubPowens(total: number) {
    const fetchMock = vi.fn(async (url: string) => {
      const params = new URL(url).searchParams;
      const offset = Number(params.get("offset"));
      const limit = Number(params.get("limit"));
      const count = Math.max(0, Math.min(limit, total - offset));
      const transactions = Array.from({ length: count }, (_, i) => ({
        id: offset + i + 1,
        id_account: 42,
        date: "2026-12-01",
        value: 1,
      }));
      return { ok: true, status: 200, json: async () => ({ transactions }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("récupère les 20 250 mouvements d'un compte (l'ancien plafond s'arrêtait à 20 000)", async () => {
    const fetchMock = stubPowens(20_250);
    const result = await getPowensTransactions(7, 42, "token", "2026-09-01");
    const list = Array.isArray(result) ? result : result.transactions;
    expect(list).toHaveLength(20_250);
    expect(result.truncated).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(41);
    vi.unstubAllGlobals();
  });

  it("signale la troncature quand le plafond de sécurité est atteint", async () => {
    stubPowens(1_500);
    const result = await getPowensTransactions(7, 42, "token", "2026-09-01", 2);
    expect(result.transactions).toHaveLength(1_000);
    expect(result.truncated).toBe(true);
    vi.unstubAllGlobals();
  });

  it("signale la troncature si Powens renvoie toujours la même page pleine", async () => {
    const page = Array.from({ length: 500 }, (_, i) => ({ id: i + 1, id_account: 42, date: "2026-12-01", value: 1 }));
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ transactions: page }) })));
    const result = await getPowensTransactions(7, 42, "token");
    expect(result.transactions).toHaveLength(500);
    expect(result.truncated).toBe(true);
    vi.unstubAllGlobals();
  });

  it("A284 — source qui a toujours une page suivante : le plafond renvoie le décalage de reprise, et la reprise lit de nouveaux identifiants", async () => {
    const fetchMock = stubPowens(Number.MAX_SAFE_INTEGER);
    const first = await getPowensTransactions(7, 42, "token", "2026-09-01", 3);
    expect(first).toMatchObject({ truncated: true, nextOffset: 1_500 });
    const second = await getPowensTransactions(7, 42, "token", "2026-09-01", 3, first.nextOffset!);
    expect(second).toMatchObject({ truncated: true, nextOffset: 3_000 });
    const firstIds = new Set(first.transactions.map((t) => t.id));
    expect(second.transactions.filter((t) => !firstIds.has(t.id))).toHaveLength(1_500);
    expect(new URL(fetchMock.mock.calls[3][0] as string).searchParams.get("offset")).toBe("1500");
    vi.unstubAllGlobals();
  });

  it("A284 — liste complète : aucun décalage de reprise", async () => {
    stubPowens(700);
    expect(await getPowensTransactions(7, 42, "token")).toMatchObject({ truncated: false, nextOffset: null });
    vi.unstubAllGlobals();
  });
});
