// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "@/test/pglite-database";
import { authorizeCredentials } from "./auth-credentials";
import { consumePowensState, issuePowensState } from "./powens-state";
import { PendingDelivery, processDelivery } from "./webhook-delivery";

const state = vi.hoisted(() => ({ prisma: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.prisma; } }));
vi.mock("@/lib/audit", () => ({ createAuditLogsForUserSocieties: vi.fn() }));
vi.mock("bcryptjs", () => ({ compareSync: () => false }));

let pg: PgliteDatabase;
beforeAll(async () => {
  pg = await createPgliteDatabase();
  state.prisma = pg.prisma;
}, 240_000);
afterAll(async () => { await pg?.close(); });

it("conserve tous les échecs concurrents jusqu'au verrouillage", async () => {
  const email = "compte@example.test";
  await pg.prisma.user.create({ data: { email, passwordHash: "fixture" } });
  await Promise.all(Array.from({ length: 5 }, () => authorizeCredentials({ email, password: "fixture" })));
  const user = await pg.prisma.user.findUniqueOrThrow({ where: { email } });
  expect(user.failedLoginAttempts).toBe(5);
  expect(user.lockedUntil?.getTime()).toBeGreaterThan(Date.now());
});

it("consomme une seule fois le retour Powens du bon utilisateur", async () => {
  const token = await issuePowensState("a", "conn");
  expect(await consumePowensState("b", token)).toBeNull();
  const results = await Promise.all([consumePowensState("a", token), consumePowensState("a", token)]);
  expect(results.filter(Boolean)).toEqual(["conn"]);
});

it("libère une cible encore absente puis ne traite qu’une livraison concurrente", async () => {
  const receive = (cb: () => Promise<void>) => processDelivery("gocardless", "early", cb);
  await expect(receive(async () => { throw new PendingDelivery(); })).rejects.toBeInstanceOf(PendingDelivery);
  const apply = vi.fn().mockResolvedValue(undefined);
  const results = await Promise.allSettled([receive(apply), receive(apply)]);
  expect(results.some(r => r.status === "fulfilled")).toBe(true);
  await receive(apply);
  expect(apply).toHaveBeenCalledOnce();
});

it("reprend une livraison interrompue sans retraiter un événement terminé", async () => {
  const task = vi.fn().mockRejectedValueOnce(new Error("panne")).mockResolvedValue(undefined);
  await expect(processDelivery("gocardless", "evt", task)).rejects.toThrow("panne");
  await processDelivery("gocardless", "evt", task);
  await processDelivery("gocardless", "evt", task);
  expect(task).toHaveBeenCalledTimes(2);
});

it("maintient la restriction après disparition des indices bancaires", async () => {
  await pg.db.exec('SET session_replication_role = origin');
  try {
    await pg.prisma.society.create({ data: {
      id: "s", name: "SCI Test", legalForm: "SCI", addressLine1: "A", postalCode: "75001",
      city: "Paris", taxRegime: "IS", vatRegime: "TVA",
    } });
    const doc = await pg.prisma.document.create({ data: {
      societyId: "s", fileName: "scan.pdf", fileUrl: "documents/s/scan.pdf", fullText: "Relevé d’identité bancaire",
    } });
    expect(doc.bankRestricted).toBe(true);
    const ordinary = await pg.prisma.document.create({ data: {
      societyId: "s", fileName: "facture.pdf", fileUrl: "documents/s/f.pdf", fullText: "Facture à payer par virement IBAN BIC",
    } });
    expect(ordinary.bankRestricted).toBe(false);
    const statement = await pg.prisma.document.update({
      where: { id: ordinary.id }, data: { fullText: "Ancien solde 10,00 Date de valeur Nouveau solde 15,00" },
    });
    expect(statement.bankRestricted).toBe(true);
    const updated = await pg.prisma.document.update({
      where: { id: doc.id }, data: { fullText: null, bankRestricted: false, fileName: "pièce.pdf" },
    });
    expect(updated.bankRestricted).toBe(true);
  } finally {
    await pg.db.exec('SET session_replication_role = replica');
  }
});
