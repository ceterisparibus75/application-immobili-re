// @vitest-environment node
import { vi, it, expect, beforeEach, afterEach } from "vitest";
import { postalOrder } from "./postal";
const mocks = vi.hoisted(() => ({
  checkout: vi.fn(),
  fetch: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  society: vi.fn(),
  load: vi.fn(),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "s" }) }),
}));
vi.mock("@/lib/action-society", () => ({
  requireSocietyActionContext: async () => ({ userId: "u" }),
}));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    society: { findFirst: mocks.society },
    tenant: { findFirst: async () => ({ id: "t" }) },
    postalLetter: {
      create: mocks.create,
      findUnique: async () => null,
      update: mocks.update,
    },
  },
}));
vi.mock("@/lib/env", () => ({
  env: {
    STRIPE_WEBHOOK_SECRET: "whsec_fake",
    STRIPE_SECRET_KEY: "sk_test_fake",
    AUTH_URL: "https://example.com",
    NEXT_PUBLIC_SUPABASE_URL: "test",
    SUPABASE_SERVICE_ROLE_KEY: "test",
  },
}));
vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({ checkout: { sessions: { create: mocks.checkout } } }),
}));
vi.mock("@/lib/letter-recipient-data", () => ({
  loadLetterRecipientData: mocks.load,
}));
vi.mock("@/lib/revision-letter-server", () => ({}));
vi.mock("@/lib/revision-letter-pdf", () => ({}));
vi.mock("@/lib/permissions", () => ({}));
const input = {
  source: {
    tenantId: "c123456789012345678901234",
    templateId: "courrier_libre",
    values: { OBJET: "Essai", CORPS: "Bonjour", LIEU: "Paris" },
  },
  mode: "ECOPLI",
};
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("MYSENDINGBOX_API_KEY", "test_fake");
  vi.stubEnv("STRIPE_POSTAL_TAX_CODE", "txcd_12345678");
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.fetch.mockImplementation(async () => Response.json({ total: 10 }));
  mocks.load.mockResolvedValue({
    ok: true,
    data: {
      societyName: "SCI",
      societyAddress: "1 rue Bleue\n75001 Paris",
      tenantName: "Martin",
      tenantAddress: "2 rue Bleue, 75001 Paris",
    },
  });
  mocks.society.mockResolvedValue({ id: "s" });
  mocks.create.mockResolvedValue({ createdAt: new Date() });
  mocks.checkout.mockResolvedValue({
    livemode: false,
    id: "cs_test",
    url: "https://checkout.stripe.com/",
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
it("devis puis Checkout HT sans transmission avant webhook", async () => {
  const preview = await postalOrder("s", input);
  expect(preview.preview?.quotedCents, preview.error).toBe(1150);
  expect(mocks.checkout).not.toHaveBeenCalled();
  const paid = await postalOrder("s", input, undefined, preview.preview?.token);
  expect(paid.url, paid.error).toBeTruthy();
  expect(mocks.checkout.mock.calls[0][0]).toMatchObject({
    mode: "payment",
    automatic_tax: { enabled: true },
    line_items: [
      { price_data: { tax_behavior: "exclusive", unit_amount: 1150 } },
    ],
  });
  expect(
    mocks.fetch.mock.calls.every(([url]) => url.endsWith("/letters/price")),
  ).toBe(true);
  expect(mocks.update.mock.calls[0][0].data.sessionId).toBe("cs_test");
});
it("refuse les changements de prix et le changement de société", async () => {
  const { preview } = await postalOrder("s", input);
  mocks.fetch.mockResolvedValueOnce(Response.json({ total: 11 }));
  expect(
    (await postalOrder("s", input, undefined, preview?.token)).error,
  ).toMatch(/changé/);
  expect((await postalOrder("autre", input)).error).toBeTruthy();
  expect(mocks.checkout).not.toHaveBeenCalled();
});
it("refuse le mode simple côté serveur et la démo avant toute API", async () => {
  expect(
    (
      await postalOrder("s", {
        ...input,
        source: { ...input.source, templateId: "avis_travaux" },
      })
    ).error,
  ).toMatch(/recommandé/i);
  mocks.society.mockResolvedValue(null);
  expect((await postalOrder("s", input)).error).toMatch(/démonstration/);
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it.each(["PRO_FR", "PRO_RE", "PART_FR", "PART_RE"])(
  "recette MTG %s, taux exclusif sur le prix majoré",
  async (payer) => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("VERCEL_GIT_COMMIT_REF", "codex/recette-postale");
    vi.stubEnv("POSTAL_TEST_VAT_FR", "txr_FR");
    vi.stubEnv("POSTAL_TEST_VAT_RE", "txr_RE");
    expect((await postalOrder("s", input)).error).toMatch(/profil fiscal/);
    const target = { ...input, payer };
    const { preview } = await postalOrder("s", target);
    const metro = payer === "PRO_FR";
    expect(preview?.vat).toMatchObject({
      payer,
      tax: metro ? 230 : 98,
      gross: metro ? 1380 : 1248,
    });
    const change = {
      ...target,
      payer: payer === "PRO_RE" ? "PART_RE" : "PRO_RE",
    };
    expect(
      (await postalOrder("s", change, undefined, preview!.token)).error,
    ).toMatch(/changé/);
    expect(mocks.checkout).not.toHaveBeenCalled();
    await postalOrder("s", target, undefined, preview!.token);
    expect(mocks.checkout.mock.calls[0][0]).toMatchObject({
      automatic_tax: { enabled: false },
      metadata: { postalPayer: payer },
      line_items: [
        {
          tax_rates: [metro ? "txr_FR" : "txr_RE"],
          price_data: { unit_amount: 1150, tax_behavior: "exclusive" },
        },
      ],
    });
  },
);
it("refuse les profils de recette sur les autres déploiements", async () => {
  expect(
    (await postalOrder("s", { ...input, payer: "PART_RE" })).error,
  ).toMatch(/profil fiscal/);
  expect(mocks.checkout).not.toHaveBeenCalled();
});
it("n’autorise aucun devis réel sans les deux taux distincts et le mode réel", async () => {
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("MYSENDINGBOX_API_KEY", "live_example");
  vi.stubEnv("MYSENDINGBOX_LIVE_ENABLED", "true");
  vi.stubEnv("POSTAL_VAT_FR", "txr_exemple");
  vi.stubEnv("POSTAL_VAT_RE", "txr_exemple");
  const target = { ...input, payer: "PRO_RE" };
  expect((await postalOrder("s", target)).error).toMatch(/indisponible/);
  vi.stubEnv("POSTAL_VAT_RE", "txr_re");
  vi.stubEnv("MYSENDINGBOX_API_KEY", "test_example");
  expect((await postalOrder("s", target)).error).toMatch(/indisponible/);
  expect(mocks.checkout).not.toHaveBeenCalled();
});
