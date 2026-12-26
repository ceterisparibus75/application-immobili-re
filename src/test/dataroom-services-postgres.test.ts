/// @vitest-environment node
import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { collectGrant, confirmCollected } from "@/lib/transfer-collection";
import { recordHealth, checkProofs, loadIncidents } from "@/lib/dataroom-health";
import { GET as probe } from "@/app/api/dataroom-health/route";

const fixture = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return fixture.db; } }));
vi.mock("@/lib/transfer", () => ({
  transferLimits: async () => ({ maxBytes: 2_000_000_000 }),
  uploadGrant: async (path: string) => ({ path }),
  transferRevision: async () => "revision",
  TRANSFER_BUCKET: "fictif",
}));
let pg: PgliteDatabase;

beforeAll(async () => {
  pg = await createPgliteDatabase();
  fixture.db = pg.prisma;
}, 90000);
afterAll(async () => { await pg?.close(); });
afterEach(() => vi.unstubAllEnvs());

it("ne donne un signal sain que si chaque service actif a confirmé son état", async () => {
  vi.stubEnv("TRANSFERS_ENABLED", "true");
  const token = "local-probe".repeat(4);
  vi.stubEnv("MYGESTIA_PROBE_TOKEN", token);
  const call = () => probe(new Request("https://example.invalid/api/dataroom-health", {
    headers: { authorization: "Bearer " + token },
  }));
  await recordHealth("purge");
  await recordHealth("proofs");
  expect((await call()).status).toBe(503);
  await recordHealth("scanner");
  expect((await call()).status).toBe(204);
  await recordHealth("scanner", "space");
  await recordHealth("scanner");
  const response = await call();
  expect(response.status).toBe(503);
  expect(await response.text()).toBe("");
  expect(response.headers.get("cache-control")).toBe("no-store");
  await pg.prisma.dataroomHealth.update({ where: { id: "scanner" }, data: { failureAt: new Date(0) } });
  expect((await call()).status).toBe(204);
});

it("vérifie réellement les trois empreintes et écarte les signatures en cours", async () => {
  const part = (name: string) => Buffer.from("Pièce fictive " + name);
  const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
  const original = part("original"), signed = part("accord"), certificate = part("preuve");
  const base = {
    societyId: "test", dataroomId: "room", revision: "v1", signer: "Test", email: "test@example.invalid",
    circuit: [], title: "Test", templateId: "model", status: "COMPLETED", completedAt: new Date(),
    original, signed, certificate, originalHash: digest(original), signedHash: digest(signed),
    certificateHash: digest(certificate),
  };
  const table = pg.prisma.dataroomEnvelope;
  await table.createMany({ data: [
    { ...base, invitationId: "valid" },
    { ...base, invitationId: "pending", status: "CREATING", completedAt: null, signed: null },
  ] });
  expect(await checkProofs()).toBe(true);
  await table.createMany({ data: [
    { ...base, invitationId: "original", original: part("modifié") },
    { ...base, invitationId: "signed", signed: part("modifié") },
    { ...base, invitationId: "certificate", certificate: null },
  ] });
  expect(await checkProofs()).toBe(false);
  const rows = await table.findMany({ select: { invitationId: true, integrityValid: true } });
  expect(Object.fromEntries(rows.map(row => [row.invitationId, row.integrityValid]))).toEqual({
    valid: true, pending: null, original: false, signed: false, certificate: false,
  });
  expect((await loadIncidents("test")).invalid).toBe(3);
  expect((await loadIncidents("another")).invalid).toBe(0);
});

it("réserve le cumul une seule fois puis ferme la collecte dès la révocation", async () => {
  const db = pg.prisma;
  await db.society.create({ data: {
    id: "soc-test", name: "Essai", legalForm: "SAS", addressLine1: "Test", city: "Paris",
    postalCode: "75001", taxRegime: "IS", vatRegime: "TVA",
  } });
  const request = await db.transfer.create({ data: {
    societyId: "soc-test", userId: "test", senderEmail: "local@example.invalid", title: "Demande",
    collection: true, expiresAt: new Date(Date.now() + 3600000),
    recipients: { create: { email: "guest@example.invalid", tokenHash: "fixture", sentAt: new Date() } },
  }, include: { recipients: true } });
  const [recipient] = request.recipients;
  const deposit = { name: "acte.pdf", mime: "application/pdf", size: 1_100_000_000 };
  const submit = (name: string) => collectGrant(request, recipient, { ...deposit, name });
  const result = await Promise.allSettled([submit("acte.pdf"), submit("annexe.pdf")]);
  expect(result.filter(item => item.status === "fulfilled")).toHaveLength(1);
  const files = await db.transferFile.findMany({ where: { transferId: request.id } });
  expect(files).toHaveLength(1);
  const [file] = files;
  expect((await submit(file.name)).fileId).toBe(file.id);
  const confirm = () => confirmCollected(request, recipient, file.id);
  await Promise.all([confirm(), confirm()]);
  expect(await db.transferFile.findUnique({ where: { id: file.id } })).toMatchObject({
    status: "PENDING", storageRevision: "revision",
  });
  const nextScanAt = new Date(Date.now() + 120000);
  await db.transferFile.update({ where: { id: file.id }, data: { nextScanAt } });
  await confirm();
  expect((await db.transferFile.findUniqueOrThrow({ where: { id: file.id } })).nextScanAt).toEqual(nextScanAt);
  await db.transferFile.update({ where: { id: file.id }, data: { status: "CLEAN" } });
  await confirm();
  await db.transferFile.update({ where: { id: file.id }, data: { storageRevision: "autre" } });
  await expect(confirm()).rejects.toThrow();
  await db.transferFile.update({ where: { id: file.id }, data: { status: "REJECTED", storageRevision: "revision" } });
  await expect(confirm()).rejects.toThrow();
  await db.transferFile.update({ where: { id: file.id }, data: { status: "CLEAN" } });
  await db.transferRecipient.update({ where: { id: recipient.id }, data: { revokedAt: new Date() } });
  await expect(confirm()).rejects.toThrow();
  await expect(collectGrant(request, recipient, { ...deposit, name: "dernier.pdf", size: 128 })).rejects.toThrow();
  expect(await db.transferFile.count({ where: { transferId: request.id } })).toBe(1);
});
