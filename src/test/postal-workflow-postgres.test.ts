// @vitest-environment node
// Recette reproductible : PostgreSQL et SDK Stripe réels, interfaces réseau isolées.
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PDFDocument } from "pdf-lib";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { postalOrder, postalHistory, postalStatus } from "@/actions/postal";
import { getStripe } from "@/lib/stripe";
import { POST } from "@/app/api/webhooks/stripe/route";
import { GET } from "@/app/api/cron/postal-proofs/route";

const fixture = vi.hoisted(() => ({
  db: null as unknown,
  files: new Map<string, Uint8Array>(),
  secret: "whsec_fixture_postal",
  cron: "C".repeat(40),
}));
vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fixture.db;
  },
}));
vi.mock("@/lib/auth", () => ({
  auth: async () => ({ user: { id: "gestionnaire" } }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "societe" }) }),
}));
vi.mock("@/lib/env", () => ({
  env: {
    AUTH_URL: "https://example.test",
    STRIPE_SECRET_KEY: "sk_test_fixture_postal",
    STRIPE_WEBHOOK_SECRET: fixture.secret,
    CRON_SECRET: fixture.cron,
    NEXT_PUBLIC_SUPABASE_URL: "https://storage.test",
    SUPABASE_SERVICE_ROLE_KEY: "fixture",
  },
}));
vi.mock("@/lib/webhook-rate-limit", () => ({
  enforceWebhookRateLimit: async () => null,
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    storage: {
      from: () => ({
        upload: async (path: string, bytes: Uint8Array) => {
          fixture.files.set(path, bytes);
          return { error: null };
        },
        remove: async (paths: string[]) => {
          for (const path of paths) fixture.files.delete(path);
        },
      }),
    },
  }),
}));
let pg: PgliteDatabase;
let tenantId: string;
async function page(text: string) {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]).drawText(text);
  return new Uint8Array(await doc.save());
}
beforeAll(async () => {
  vi.stubEnv("MYSENDINGBOX_API_KEY", "test_fixture");
  vi.stubEnv("STRIPE_POSTAL_TAX_CODE", "txcd_20090028");
  pg = await createPgliteDatabase();
  fixture.db = pg.prisma;
  await pg.db.exec("SET session_replication_role = origin");
  const db = pg.prisma;
  await db.user.create({
    data: {
      id: "gestionnaire",
      email: "agent@example.test",
      passwordHash: "fixture",
    },
  });
  await db.society.create({
    data: {
      id: "societe",
      ownerId: "gestionnaire",
      name: "Bailleur fictif",
      legalForm: "SAS",
      taxRegime: "IS",
      vatRegime: "TVA",
      city: "Paris",
      postalCode: "75001",
      addressLine1: "2 rue Exemple",
    },
  });
  tenantId = (
    await db.tenant.create({
      data: {
        societyId: "societe",
        entityType: "PERSONNE_PHYSIQUE",
        email: "test@example.test",
        firstName: "Jean",
        lastName: "Fictif",
        personalAddress: "1 rue Exemple, 75001 Paris",
      },
    })
  ).id;
}, 240000);
afterAll(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await pg?.close();
});

it.each(["ECOPLI", "LRAR"])(
  "de la prévisualisation au dossier Documents : %s",
  async (mode) => {
    const db = pg.prisma;
    const registered = mode === "LRAR";
    const annex = registered
      ? new File([await page("Annexe")], "annexe.pdf", {
          type: "application/pdf",
        })
      : undefined;
    const amount = registered ? 1150 : 230;
    let sent = 0,
      phase = 0;
    const providerId = "test_" + mode;
    const details = { _id: providerId, price: { total: registered ? 10 : 2 } };
    const deposit = await page("Depot"),
      delivery = await page("AR");
    vi.stubGlobal("fetch", async (url: string, opts: RequestInit) => {
      if (url === "https://api.mysendingbox.fr/letters/price") {
        expect(JSON.parse(String(opts.body))).toMatchObject({
          postage_type: mode.toLowerCase(),
          page_count: registered ? 2 : 1,
        });
        return Response.json(details.price);
      }
      if (url === "https://api.mysendingbox.fr/letters") {
        sent++;
        const form = opts.body as FormData;
        expect(form.get("postage_type")).toBe(mode.toLowerCase());
        expect(form.get("to[address_postalcode]")).toBe("75001");
        const pdf = await PDFDocument.load(
          await (form.get("source_file") as File).arrayBuffer(),
        );
        expect(pdf.getPageCount()).toBe(registered ? 2 : 1);
        return Response.json(details);
      }
      if (url.endsWith("/letters/" + providerId))
        return Response.json({
          ...details,
          filing_proof:
            phase >= 1 ? { url: "https://test.amazonaws.com/depot" } : null,
          delivery_proof:
            phase >= 2 ? { url: "https://test.amazonaws.com/ar" } : null,
        });
      if (url === "https://test.amazonaws.com/depot")
        return new Response(deposit);
      if (url === "https://test.amazonaws.com/ar")
        return new Response(delivery);
      throw Error("Accès réseau inattendu");
    });
    const stripe = getStripe();
    const checkout = {
      id: "cs_test_" + mode,
      livemode: false,
      url: "https://checkout.stripe.com/test",
      status: "open",
    };
    const create = vi
      .spyOn(stripe.checkout.sessions, "create")
      .mockResolvedValue(checkout as never);
    vi.spyOn(stripe.checkout.sessions, "retrieve").mockResolvedValue(
      checkout as never,
    );
    const input = {
      mode,
      source: {
        templateId: "courrier_libre",
        tenantId,
        values: {
          LIEU: "Paris",
          OBJET: "Simulation " + mode,
          CORPS: "Courrier de recette.",
        },
      },
    };
    const quote = await postalOrder("societe", input, annex);
    expect(quote.preview?.quotedCents, quote.error).toBe(amount);
    expect(create).not.toHaveBeenCalled();
    const pay = () =>
      postalOrder("societe", input, annex, quote.preview!.token);
    const session = await pay();
    expect(session.url, session.error).toBe(checkout.url);
    Object.assign(checkout, { metadata: create.mock.calls[0][0]?.metadata });
    expect((await pay()).url).toBe(checkout.url);
    expect(create).toHaveBeenCalledTimes(1);
    const row = await db.postalLetter.findFirstOrThrow({
      where: { sessionId: checkout.id },
    });
    expect(row.state).toBe("PENDING");
    const event = async (paid: boolean) => {
      const payload = JSON.stringify({
        id: "evt_fixture",
        object: "event",
        type: "checkout.session.completed",
        livemode: false,
        data: {
          object: {
            ...checkout,
            metadata: { postalId: row.id },
            mode: "payment",
            payment_status: paid ? "paid" : "unpaid",
            currency: "eur",
            automatic_tax: { status: "complete" },
            amount_subtotal: amount,
            amount_total: amount * 1.2,
          },
        },
      });
      const signature = stripe.webhooks.generateTestHeaderString({
        payload,
        secret: fixture.secret,
      } as Parameters<typeof stripe.webhooks.generateTestHeaderString>[0]);
      return POST(
        new NextRequest("https://example.test/api/webhooks/stripe", {
          method: "POST",
          body: payload,
          headers: { "stripe-signature": signature },
        }),
      );
    };
    expect((await event(false)).status).toBe(200);
    expect(sent).toBe(0);
    expect((await event(true)).status).toBe(200);
    expect((await event(true)).status).toBe(200);
    expect(sent).toBe(1);
    const history = await postalHistory("societe", 0);
    const result = history.rows.find((r) => r.id === row.id);
    expect(result).toMatchObject({
      state: "SENT",
      priceCents: amount * 1.2,
      environment: "test",
    });
    const read = async () => {
      const doc = await db.document.findUniqueOrThrow({
        where: { id: result!.documentId! },
      });
      expect(doc.tenantId).toBe(tenantId);
      return PDFDocument.load(fixture.files.get(doc.storagePath!)!);
    };
    expect((await read()).getPageCount()).toBe(registered ? 2 : 1);
    expect((await pay()).error).toMatch(/déjà/);
    if (registered) {
      for (phase = 1; phase <= 2; phase++) {
        await db.postalLetter.update({
          where: { id: row.id },
          data: { nextCheck: new Date(0) },
        });
        const response = await GET(
          new Request("https://example.test/api/cron/postal-proofs", {
            headers: { authorization: "Bearer " + fixture.cron },
          }),
        );
        expect(response.status).toBe(200);
        expect((await read()).getPageCount()).toBe(2 + phase);
      }
      expect(
        (await postalStatus("societe", row.id, "delivery_proof")).pdf,
      ).toBe(Buffer.from(delivery).toString("base64"));
      expect((await postalStatus("societe", row.id, "filing_proof")).pdf).toBe(
        Buffer.from(deposit).toString("base64"),
      );
    }
    expect(
      (await db.postalLetter.findUniqueOrThrow({ where: { id: row.id } }))
        .nextCheck,
    ).toBeNull();
    expect((await postalStatus("societe", row.id, "pdf")).pdf).toBe(
      Buffer.from(row.pdf).toString("base64"),
    );
    expect(fixture.files.size).toBe(await db.document.count());
    vi.restoreAllMocks();
  },
);
