/// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { centerData } from "@/lib/signature-center";

const fixture = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fixture.db;
  },
}));
let pg: PgliteDatabase;
const createdAt = new Date("2026-01-31T23:59:59Z");
beforeAll(async () => {
  pg = await createPgliteDatabase();
  fixture.db = pg.prisma;
  for (const id of ["one", "two"]) {
    await pg.prisma.society.create({
      data: {
        id,
        name: id,
        legalForm: "SCI",
        addressLine1: "X",
        city: "City",
        postalCode: "75001",
        taxRegime: "IS",
        vatRegime: "TVA",
      },
    });
    await pg.prisma.dataroom.create({ data: { id, societyId: id, name: id, shareToken: "hidden" + id } });
    await pg.prisma.dataroomSignature.create({
      data: {
        dataroomId: id,
        signer: id,
        email: "test@example.invalid",
        signedAt: createdAt,
        challengeHash: "check" + id,
        seal: "hidden",
        agreement: "hidden",
      },
    });
    await pg.prisma.dataroomEnvelope.create({
      data: {
        societyId: id,
        dataroomId: id,
        revision: "v1",
        title: id,
        signer: id,
        email: "test@example.invalid",
        circuit: [],
        templateId: "t",
        invitationId: id,
        createdAt,
        envelopeId: id,
        status: "COMPLETED",
        original: Buffer.from("hidden"),
        originalHash: "hidden",
        integrityValid: false,
      },
    });
    const base = {
      societyId: id,
      createdAt,
      documentName: id,
      signerName: id,
      signerEmail: "test@example.invalid",
    };
    await pg.prisma.signatureRequest.createMany({
      data: [
        { ...base, status: "SENT", documentType: "BAIL", envelopeId: "lease" + id },
        { ...base, status: "DECLINED", documentType: "MANDAT", envelopeId: "mandate" + id },
        { ...base, status: "FAILED", documentType: "AUTRE" },
        {
          ...base,
          status: "SENT",
          documentType: "AUTRE",
          createdAt: new Date("2026-02-01T00:00:00Z"),
          envelopeId: "later" + id,
        },
      ],
    });
  }
}, 90000);
afterAll(async () => pg?.close());

it("isole la société et la période, sans compter les échecs sans enveloppe ni les accords simples", async () => {
  const data = await centerData("one", true, "2026-01", "all", 0, true);
  expect(data).toMatchObject({ agreements: 1, documents: 2, simple: 1 });
  expect(data.lines).toHaveLength(5);
  expect(data.lines.every((l) => l.signer === "one")).toBe(true);
  expect(JSON.stringify(data)).not.toMatch(/hidden|example.invalid/);
});
it("écarte les baux de la liste et du compteur sans droit de lecture", async () => {
  const data = await centerData("two", false, "2026-01", "all", 0, false);
  expect(data.documents).toBe(1);
  expect(data.lines).toHaveLength(4);
  expect(data.lines.some((l) => l.kind === "BAIL")).toBe(false);
  expect(data.settings).toBeNull();
});
it("isole les anomalies du coffre sans modifier les compteurs", async () => {
  const data = await centerData("two", true, "2026-01", "review", 0, false);
  expect(data.lines).toHaveLength(1);
  expect(data.lines[0]).toMatchObject({ origin: "agreement", target: "two" });
  expect(data.documents).toBe(2);
});

it("croise état et circuit sans modifier les compteurs ni élargir les droits", async () => {
  const data = await centerData("one", true, "2026-01", "signed", 0, true, "simple");
  expect(data.lines.map((l) => l.origin)).toEqual(["simple"]);
  expect(data).toMatchObject({ agreements: 1, documents: 2, simple: 1 });
  const denied = await centerData("one", false, "2026-01", "waiting", 0, false, "document");
  expect(denied.lines).toHaveLength(0);
  const review = await centerData("one", false, "2026-01", "review", 0, false, "agreement");
  expect(review.lines.map((l) => l.origin)).toEqual(["agreement"]);
});
