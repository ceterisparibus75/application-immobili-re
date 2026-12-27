// @vitest-environment node
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { fulfillPostal } from "./payment";
import {
  prixClientCentimes,
  tarifPostal,
  validerAdresse,
} from "./mysendingbox-client";
import { registeredReason } from "./rules";

const db = vi.hoisted(() => ({
  findUnique: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
  tenant: vi.fn(),
  access: vi.fn(),
}));
vi.mock("./archive", () => ({ archivePostal: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: { postalLetter: db, tenant: { findFirst: db.tenant } },
}));
vi.mock("@/lib/permissions", () => ({ requireSocietyAccess: db.access }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));

const paid = {
  id: "cs_1",
  payment_status: "paid",
  metadata: { postalId: "abc" },
  mode: "payment",
  amount_subtotal: 1150,
  amount_total: 1380,
  currency: "eur",
  livemode: false,
  automatic_tax: { status: "complete" },
} as unknown as Stripe.Checkout.Session;
const address = {
  name: "Martin",
  address_line1: "1 rue des Prés",
  address_postalcode: "75001",
  address_city: "Paris",
};
const fetchMock = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("MYSENDINGBOX_API_KEY", "test_fake");
  vi.stubGlobal("fetch", fetchMock);
  db.findUnique.mockResolvedValue({
    sessionId: "cs_1",
    environment: "test",
    mode: "LRAR",
    quotedCents: 1150,
    state: "PENDING",
    societyId: "s",
    actorId: "a",
    source: "avis_travaux",
    addresses: { from: address, to: address },
    pdf: Buffer.from("pdf"),
  });
  db.tenant.mockResolvedValue({ id: "t" });
  db.updateMany
    .mockResolvedValueOnce({ count: 1 })
    .mockResolvedValue({ count: 0 });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it("calcule 15 % sur le total fourni, y compris au demi-centime", async () => {
  fetchMock.mockResolvedValue(Response.json({ total: 10 }));
  expect(prixClientCentimes(await tarifPostal("ECOPLI", 2, "France"))).toBe(
    1150,
  );
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
    page_count: 2,
    postage_type: "ecopli",
  });
  expect(prixClientCentimes(1.1)).toBe(127);
  expect(() => prixClientCentimes(NaN)).toThrow();
  expect(() =>
    validerAdresse({ ...address, address_postalcode: "" }),
  ).toThrow();
});
it.each([
  "conge_bailleur_vente",
  "conge_bailleur_reprise",
  "mise_en_demeure",
  "relance_formelle",
  "avis_travaux",
  "renouvellement_bail",
])("verrouille %s", (templateId) => {
  expect(
    registeredReason({
      templateId,
      values: { NOUVEAU_LOYER: "500" },
      tenantId: "t",
    }),
  ).toBeTruthy();
});
it("distingue demande triennale et révision ordinaire", () => {
  expect(registeredReason({ revisionId: "r" })).toBeTruthy();
  expect(
    registeredReason({
      templateId: "revision_loyer",
      values: {},
      tenantId: "t",
    }),
  ).toBeNull();
});
it("ignore les paiements incomplets ou incohérents", async () => {
  await fulfillPostal({ ...paid, payment_status: "unpaid" });
  for (const override of [
    { id: "cs_2" },
    { amount_subtotal: 500 },
    { livemode: true },
    { currency: "usd" },
    { automatic_tax: { status: "failed" } },
  ]) {
    await expect(
      fulfillPostal({ ...paid, ...override } as Stripe.Checkout.Session),
    ).rejects.toThrow();
  }
  expect(fetchMock).not.toHaveBeenCalled();
});
it("bloque les dossiers indisponibles et les changements de droits", async () => {
  db.tenant.mockResolvedValue(null);
  await expect(fulfillPostal(paid)).rejects.toThrow();
  db.updateMany.mockResolvedValueOnce({ count: 1 });
  db.access.mockRejectedValue(new Error());
  await expect(fulfillPostal(paid)).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
});
it("réserve une seule fois malgré deux webhooks", async () => {
  fetchMock.mockResolvedValue(
    Response.json({ _id: "p", price: { total: 10 } }),
  );
  await Promise.all([fulfillPostal(paid), fulfillPostal(paid)]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][1].body.get("postage_type")).toBe("lrar");
  expect(db.updateMany.mock.calls[0][0]).toMatchObject({
    where: { state: "PENDING", societyId: "s", sessionId: "cs_1" },
    data: { priceCents: 1380 },
  });
  expect(db.update.mock.calls[0][0].data).toMatchObject({
    state: "SENT",
    providerId: "p",
  });
});
it("isole un paiement dont la réponse postale est perdue", async () => {
  fetchMock.mockRejectedValue(new Error());
  await expect(fulfillPostal(paid)).rejects.toThrow();
  expect(db.updateMany.mock.calls[1][0].data.state).toBe("CHECK");
});
it("conserve le paiement à rapprocher lorsque les expéditions viennent d’être suspendues", async () => {
  vi.stubEnv("MYSENDINGBOX_API_KEY", "live_fake");
  vi.stubEnv("MYSENDINGBOX_LIVE_ENABLED", "false");
  db.findUnique.mockResolvedValue({
    sessionId: "cs_1",
    environment: "production",
    quotedCents: 1150,
    state: "PENDING",
    societyId: "s",
    actorId: "a",
  });
  await expect(fulfillPostal({ ...paid, livemode: true })).rejects.toThrow();
  expect(db.updateMany.mock.calls[0][0].data.priceCents).toBe(1380);
  expect(db.updateMany.mock.calls[1][0].data.state).toBe("CHECK");
  expect(fetchMock).not.toHaveBeenCalled();
});
it("isole un paiement de test au mauvais taux sans transmettre le pli", async () => {
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("VERCEL_GIT_COMMIT_REF", "codex/recette-postale");
  vi.stubEnv("POSTAL_TEST_VAT_RE", "txr_RE");
  db.findUnique.mockResolvedValue({
    sessionId: "cs_1",
    environment: "test",
    mode: "LRAR",
    quotedCents: 1150,
    state: "PENDING",
    societyId: "s",
    actorId: "a",
    source: "avis_travaux",
    addresses: {
      from: address,
      to: address,
      vat: { payer: "PART_FR", rate: "txr_RE" },
    },
    pdf: Buffer.from("pdf"),
  });
  await expect(
    fulfillPostal({
      ...paid,
      metadata: {
        postalId: "abc",
        postalRate: "txr_RE",
        postalPayer: "PART_FR",
      },
      automatic_tax: { enabled: false },
      customer_details: { address: { country: "FR", postal_code: "75001" } },
      total_details: { amount_tax: 230 },
    } as unknown as Stripe.Checkout.Session),
  ).rejects.toThrow();
  expect(db.updateMany.mock.calls[1][0].data.state).toBe("CHECK");
  expect(fetchMock).not.toHaveBeenCalled();
});
