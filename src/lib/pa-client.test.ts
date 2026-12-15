import { beforeEach, describe, it, expect, vi } from "vitest";

const mockEnv = vi.hoisted(() => ({
  PA_API_BASE_URL: "" as string | undefined,
  PA_API_KEY: "" as string | undefined,
  PA_AUTH_CLIENT_ID: "" as string | undefined,
  PA_AUTH_CLIENT_SECRET: "" as string | undefined,
  PA_OAUTH_AUTHORIZE_URL: "" as string | undefined,
}));

vi.mock("@/lib/env", () => ({ env: mockEnv }));

import {
  advanceFlowStatus,
  flowStatusFromEvents,
  isEInvoicingConfigured,
  mapStatusToSuperPdp,
  mapSuperPdpStatusCode,
  PAClient,
  SUPER_PDP_STATUS_CODES,
  superPdpInvoiceId,
  type FlowStatus,
} from "./pa-client";

describe("isEInvoicingConfigured", () => {
  beforeEach(() => {
    mockEnv.PA_API_BASE_URL = "";
    mockEnv.PA_API_KEY = "";
    mockEnv.PA_AUTH_CLIENT_ID = "";
    mockEnv.PA_AUTH_CLIENT_SECRET = "";
    mockEnv.PA_OAUTH_AUTHORIZE_URL = "";
  });

  it("retourne false si PA_API_BASE_URL est absente", () => {
    mockEnv.PA_API_BASE_URL = "";
    mockEnv.PA_API_KEY = "some-key";
    expect(isEInvoicingConfigured()).toBe(false);
  });

  it("retourne false si PA_API_BASE_URL est présente mais aucun mécanisme d'auth", () => {
    mockEnv.PA_API_BASE_URL = "https://api.pa.example.com";
    expect(isEInvoicingConfigured()).toBe(false);
  });

  it("retourne true si PA_API_KEY est défini", () => {
    mockEnv.PA_API_BASE_URL = "https://api.pa.example.com";
    mockEnv.PA_API_KEY = "my-api-key";
    expect(isEInvoicingConfigured()).toBe(true);
  });

  it("retourne true si PA_AUTH_CLIENT_ID et PA_AUTH_CLIENT_SECRET sont définis", () => {
    mockEnv.PA_API_BASE_URL = "https://api.pa.example.com";
    mockEnv.PA_AUTH_CLIENT_ID = "client-id";
    mockEnv.PA_AUTH_CLIENT_SECRET = "client-secret";
    expect(isEInvoicingConfigured()).toBe(true);
  });

  it("retourne false si seulement PA_AUTH_CLIENT_ID est défini (sans SECRET)", () => {
    mockEnv.PA_API_BASE_URL = "https://api.pa.example.com";
    mockEnv.PA_AUTH_CLIENT_ID = "client-id";
    mockEnv.PA_AUTH_CLIENT_SECRET = "";
    expect(isEInvoicingConfigured()).toBe(false);
  });

  it("retourne true si PA_OAUTH_AUTHORIZE_URL est défini", () => {
    mockEnv.PA_API_BASE_URL = "https://api.pa.example.com";
    mockEnv.PA_OAUTH_AUTHORIZE_URL = "https://auth.pa.example.com/authorize";
    expect(isEInvoicingConfigured()).toBe(true);
  });
});

describe("mapStatusToSuperPdp — codes du cycle de vie (XP Z12-012)", () => {
  it("accuser réception d'une facture reçue n'émet pas « Encaissée » (212) mais « Prise en charge » (204)", () => {
    expect(mapStatusToSuperPdp("RECUE")).toBe("fr:204");
  });

  it.each([
    ["DEPOSEE", "fr:200"],
    ["VALIDEE", "fr:205"],
    ["REFUSEE", "fr:210"],
    ["EN_COURS_DE_PAIEMENT", "fr:211"],
    ["PAYEE", "fr:212"],
    ["REJETEE", "fr:213"],
  ] as const)("%s → %s", (status, code) => {
    expect(mapStatusToSuperPdp(status)).toBe(code);
  });

  it("n'utilise que des codes de la norme (200 à 213)", () => {
    const statuses = [
      "DEPOSEE", "EN_COURS_TRAITEMENT", "VALIDEE", "REJETEE", "TRANSMISE", "MISE_A_DISPOSITION",
      "RECUE", "REFUSEE", "EN_COURS_DE_PAIEMENT", "PAYEE", "ABANDONNER",
    ] as const;
    for (const status of statuses) {
      expect(mapStatusToSuperPdp(status)).toMatch(/^fr:2(0\d|1[0-3])$/);
    }
  });
});

describe("superPdpInvoiceId", () => {
  it("transmet un identifiant numérique comme entier (invoice_id de l'API)", () => {
    expect(superPdpInvoiceId("4242")).toBe(4242);
    expect(superPdpInvoiceId("abc-1")).toBe("abc-1");
  });
});

describe("A110 — correspondance exacte des statuts SUPER PDP", () => {
  const expected: Record<string, FlowStatus | null> = {
    "api:uploaded": "DEPOSEE",
    "api:invalid": "REJETEE",
    "api:validated": "EN_COURS_TRAITEMENT",
    "api:sent": "TRANSMISE",
    "api:rejected": "REJETEE",
    "api:received": "MISE_A_DISPOSITION",
    "api:acknowledged": "RECUE",
    "api:accepted": "VALIDEE",
    "fr:200": "DEPOSEE",
    "fr:201": "TRANSMISE",
    "fr:202": "MISE_A_DISPOSITION",
    "fr:203": "MISE_A_DISPOSITION",
    "fr:204": "RECUE",
    "fr:205": "VALIDEE",
    "fr:206": "VALIDEE",
    "fr:207": null,
    "fr:208": null,
    "fr:209": null,
    "fr:210": "REFUSEE",
    "fr:211": "EN_COURS_DE_PAIEMENT",
    "fr:212": "PAYEE",
    "fr:213": "REJETEE",
    "fr:501": "REJETEE",
    "ppf:validated": null,
    "ppf:validated-ack": null,
    "ppf:refused-ack-error": null,
    "ppf:payment-received": null,
    "ppf:payment-received-rejected": null,
    "ppf:rejected-ack": null,
    "ppf:flow-1": null,
    "ppf:flow-1-response-ok": null,
  };

  it.each(Object.entries(expected))("%s → %s", (code, status) => {
    expect(mapSuperPdpStatusCode(code)).toBe(status);
  });

  it("couvre tous les codes de la référence OpenAPI (status_code) et aucun autre", () => {
    const openApiCodes = [
      "api:uploaded", "api:invalid", "api:validated", "api:sent", "api:rejected", "api:received",
      "api:acknowledged", "api:accepted", "fr:200", "fr:201", "fr:202", "fr:203", "fr:204", "fr:205",
      "fr:206", "fr:207", "fr:208", "fr:209", "fr:210", "fr:211", "fr:212", "fr:213", "fr:501",
      ...["validated", "refused", "payment-received", "rejected"].flatMap((t) =>
        ["", "-ack", "-ack-error", "-rejected"].map((s) => `ppf:${t}${s}`)),
      "ppf:flow-1", "ppf:flow-1-ack", "ppf:flow-1-ack-error", "ppf:flow-1-response-ok", "ppf:flow-1-rejected",
    ];
    expect(Object.keys(SUPER_PDP_STATUS_CODES).sort()).toEqual([...openApiCodes].sort());
  });

  it("« unpaid » et tout code inconnu ne sont pas lus comme payés : statut inchangé, code journalisé", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(mapSuperPdpStatusCode("unpaid")).toBeUndefined();
    expect(mapSuperPdpStatusCode("paid")).toBeUndefined();
    const result = flowStatusFromEvents([
      { id: 1, status_code: "fr:204", created_at: "2026-12-01T08:00:00Z" },
      { id: 2, status_code: "unpaid", created_at: "2026-12-02T08:00:00Z" },
    ]);
    expect(result.status).toBe("RECUE");
    expect(result.unknown).toEqual(["unpaid"]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("inconnus"), "unpaid");
  });

  it("transitions monotones : jamais de retour de PAYEE vers un état non payé, sauf refus ou rejet explicite", () => {
    expect(advanceFlowStatus("PAYEE", "RECUE")).toBe("PAYEE");
    expect(advanceFlowStatus("PAYEE", "EN_COURS_DE_PAIEMENT")).toBe("PAYEE");
    expect(advanceFlowStatus("RECUE", "PAYEE")).toBe("PAYEE");
    expect(advanceFlowStatus("PAYEE", "REJETEE")).toBe("REJETEE");
    expect(advanceFlowStatus("REFUSEE", "PAYEE")).toBe("REFUSEE");
    expect(advanceFlowStatus(null, "RECUE")).toBe("RECUE");
  });

  it("lit les événements dans l'ordre chronologique et retient la date d'encaissement", () => {
    const result = flowStatusFromEvents([
      { id: 3, status_code: "fr:212", created_at: "2026-12-05T09:00:00Z" },
      { id: 1, status_code: "fr:203", created_at: "2026-12-01T08:00:00Z" },
      { id: 2, status_code: "fr:204", created_at: "2026-12-02T08:00:00Z" },
    ]);
    expect(result).toEqual({ status: "PAYEE", paidAt: "2026-12-05T09:00:00Z", unknown: [] });
  });
});

describe("searchFlows — curseur (A108) et destinataire (A107)", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    mockEnv.PA_API_BASE_URL = "https://api.superpdp.test";
    mockEnv.PA_API_KEY = "";
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  const invoice = (id: number, buyerSiret: string | null) => ({
    id,
    company_id: 7,
    created_at: "2026-12-01T08:00:00Z",
    direction: "in",
    en_invoice: {
      number: `F-${id}`,
      issue_date: "2026-12-01",
      currency_code: "EUR",
      totals: { total_with_vat: "1200.00" },
      seller: { name: "Plomberie Martin", legal_registration_identifier: { scheme: "0002", value: "555666777" } },
      buyer: buyerSiret
        ? { name: "SCI", identifiers: [{ scheme: "0009", value: buyerSiret }], electronic_address: { scheme: "0225", value: buyerSiret.slice(0, 9) } }
        : { name: "Inconnu" },
    },
    events: [{ id: id * 10, invoice_id: id, status_code: "fr:203", status_text: "", created_at: "2026-12-01T08:00:00Z" }],
  });

  it("transmet le jeton de la société, le vrai curseur et filtre le destinataire", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      data: [invoice(41, "12345678900011"), invoice(42, "99988877700015"), invoice(43, null)],
      count: 10, has_before: false, has_after: true,
    }), { status: 200, headers: { "Content-Type": "application/json" } }));

    const pa = new PAClient();
    const result = await pa.searchFlows({ siret: "12345678900011", direction: "in", startingAfterId: "40", limit: 3 }, "jeton-a");

    const [url, init] = fetchMock.mock.calls[0];
    const qs = new URL(url as string).searchParams;
    expect(qs.get("starting_after_id")).toBe("40");
    expect(qs.get("order")).toBe("asc");
    expect(qs.get("direction")).toBe("in");
    expect(qs.getAll("expand[]")).toEqual(["en_invoice", "en_invoice.seller", "en_invoice.buyer", "events"]);
    expect((init as RequestInit).headers).toMatchObject({ Authorization: "Bearer jeton-a" });

    expect(result.flows.map((f) => f.flowId)).toEqual(["41"]);
    expect(result.flows[0]).toMatchObject({
      invoiceNumber: "F-41", totalTTC: 1200, status: "MISE_A_DISPOSITION",
      seller: { siren: "555666777", name: "Plomberie Martin" },
      buyer: { siret: "12345678900011", siren: "123456789" },
    });
    expect(result.excluded.map((e) => e.flowId)).toEqual(["42", "43"]);
    // Curseur suivant = dernière facture de la page, même écartée.
    expect(result.nextCursor).toBe("43");
    expect(result.hasMore).toBe(true);
  });
});
