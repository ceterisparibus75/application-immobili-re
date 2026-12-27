// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "@/test/pglite-database";
import { countOpenWorkItems, fetchWorkItems, proveWorkItemInSociety } from "./work-queue";

const holder = vi.hoisted(() => ({ prisma: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return holder.prisma; } }));
vi.mock("@/lib/permissions", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/permissions")>();
  return { ...actual, getEffectivePermissions: async (user: string) => {
    const permissions = actual.getDefaultPermissions("ADMIN_SOCIETE");
    if (user === "relances") permissions.facturation = [];
    if (user === "lecture") permissions.locataires = ["read"];
    return { role: user === "gestion" ? "GESTIONNAIRE" : "ADMIN_SOCIETE", permissions };
  } };
});

let pg: PgliteDatabase;
beforeAll(async () => {
  pg = await createPgliteDatabase();
  holder.prisma = pg.prisma;
}, 240_000);
afterAll(async () => { await pg?.close(); });

const past = new Date("2020-01-01");
async function keys(society: string, user = "admin") {
  const items = await fetchWorkItems(society, user);
  expect(await countOpenWorkItems(society, user)).toBe(items.length);
  for (const item of items) {
    expect(await proveWorkItemInSociety(society, item.itemKey, user !== "relances")).toBeTruthy();
    expect(await proveWorkItemInSociety("autre", item.itemKey, true)).toBeNull();
  }
  return items.map(i => i.itemKey).sort();
}

it("suit la pièce sans double comptage et invalide chaque ancienne preuve", async () => {
  const db = pg.prisma;
  const societyId = "fact";
  await db.tenant.create({ data: { id: "t", societyId, entityType: "PERSONNE_PHYSIQUE", email: "t@example.org" } });
  await db.invoice.create({ data: { id: "f", societyId, tenantId: "t", invoiceType: "APPEL_LOYER",
    issueDate: past, dueDate: past, totalHT: 50, totalVAT: 10, totalTTC: 60, status: "BROUILLON" } });
  expect(await keys(societyId)).toEqual(["invoice_draft:f"]);
  await db.invoice.update({ where: { id: "f" }, data: { status: "VALIDEE" } });
  expect(await keys(societyId)).toEqual(["invoice_send:f"]);
  expect(await keys(societyId, "relances")).toEqual(["invoice_overdue:f"]);
  const proof = { invoiceId: "f", societyId, entityType: "Invoice", subject: "Facture", recipientEmail: "t@example.org" };
  await db.emailDeliveryProof.create({ data: { ...proof, id: "err", status: "FAILED", createdAt: past } });
  expect(await keys(societyId)).toEqual(["invoice_delivery:err"]);
  expect(await proveWorkItemInSociety(societyId, "invoice_send:f", true)).toBeNull();
  await db.emailDeliveryProof.create({ data: { ...proof, id: "ok", status: "DELIVERED" } });
  await db.invoice.update({ where: { id: "f" }, data: { sentAt: new Date(), status: "ENVOYEE" } });
  expect(await keys(societyId)).toEqual(["invoice_overdue:f"]);
  expect(await proveWorkItemInSociety(societyId, "invoice_delivery:err", true)).toBeNull();
  await db.invoice.update({ where: { id: "f" }, data: { status: "PAYE" } });
  expect(await keys(societyId)).toEqual([]);
});

it("retient uniquement les demandes à examiner ou reprendre, sans identité", async () => {
  const data = { societyId: "rg", requesterEmail: "secret@example.org", requesterName: "secret", requestType: "access" };
  await pg.prisma.gdprRequest.createMany({ data: [
    ...["pending", "processing", "interrupted", "completed", "files_pending"].map(status => ({ ...data, id: status, status, updatedAt: status === "processing" ? new Date() : past })),
    { ...data, id: "old", status: "processing", updatedAt: past },
  ] });
  expect(await keys("rg")).toEqual([`gdpr_request:interrupted~interrupted~${past.getTime()}`, `gdpr_request:old~processing~${past.getTime()}`, "gdpr_request:pending"]);
  expect(JSON.stringify(await fetchWorkItems("rg", "admin"))).not.toContain("secret");
  expect(await keys("rg", "gestion")).toEqual([]);
  await pg.prisma.workItemState.create({ data: { societyId: "rg", userId: "admin", itemType: "gdpr_request",
    itemKey: "gdpr_request:pending", status: "DONE" } });
  expect(await countOpenWorkItems("rg", "admin")).toBe(2);
  await pg.prisma.gdprRequest.update({ where: { id: "pending" }, data: { status: "interrupted" } });
  expect(await proveWorkItemInSociety("rg", "gdpr_request:pending")).toBeNull();
  expect(await countOpenWorkItems("rg", "admin")).toBe(3);
});

it("écarte les doublons seuls, les erreurs mal formées et les reprises sans écriture", async () => {
  const batch = { societyId: "imp", entityId: "imp", action: "CREATE" as const, entity: "BulkImport" };
  await pg.prisma.auditLog.createMany({ data: [
    ...["tenants", "contacts", "lots", "buildings"].map(entityType => ({ ...batch, id: entityType, details: { entityType, errorCount: 2 } })),
    { ...batch, details: { entityType: "tenants", errorCount: "1" } },
    ...[0, 1].map(errorCount => ({ ...batch, id: "j" + errorCount, entity: "JournalEntry",
      details: { action: "BULK_IMPORT_ECRITURES", skipped: 3, errorCount } })),
  ] });
  const expected = ["import_contact:contacts", "import_journal:j1", "import_property:buildings", "import_property:lots"];
  expect(await keys("imp")).toEqual([...expected, "import_tenant:tenants"]);
  expect(await keys("imp", "lecture")).toEqual(expected);
});

it("affiche le reliquat bancaire et le solde de charges jusqu’à finalisation", async () => {
  const db = pg.prisma;
  const societyId = "soldes";
  await db.bankAccount.create({ data: { id: "b", societyId, bankName: "B", accountName: "Courant", ibanEncrypted: "test" } });
  await db.bankTransaction.create({ data: { id: "tx", bankAccountId: "b", transactionDate: past, amount: 10.1, label: "Test" } });
  await db.bankReconciliation.create({ data: { transactionId: "tx", paymentId: "p", amount: 3.02 } });
  await db.tenantBalanceAdjustment.create({ data: { societyId, tenantId: "t2", label: "Reprise",
    amount: 1.03, dueDate: past, isReconciled: true, reconciledBankTransactionId: "tx" } });
  await db.lot.create({ data: { id: "lot", buildingId: "im", number: "1", lotType: "BUREAUX", area: 10 } });
  await db.lease.create({ data: { id: "bail", societyId, lotId: "lot", tenantId: "t2", leaseType: "HABITATION",
    startDate: past, endDate: past, baseRentHT: 20, currentRentHT: 20, depositAmount: 0 } });
  await db.chargeRegularization.create({ data: { id: "reg", societyId, leaseId: "bail", fiscalYear: 2020,
    periodStart: past, periodEnd: past, totalCharges: 10, totalProvisions: 11, balance: -1 } });
  expect(await keys(societyId)).toEqual(["bank_reconcile:tx", "charge_review:reg"]);
  expect(await fetchWorkItems(societyId, "admin")).toEqual(expect.arrayContaining([
    expect.objectContaining({ amountCents: 605, href: "/banque/b/rapprochement?transaction=tx" }),
    expect.objectContaining({ amountCents: -100, href: "/charges/comptes-rendus?buildingId=im&year=2020#rapport-reg" }),
  ]));
  await db.bankTransaction.update({ where: { id: "tx" }, data: { isReconciled: true } });
  await db.chargeRegularization.update({ where: { id: "reg" }, data: { isFinalized: true } });
  expect(await keys(societyId)).toEqual([]);
});

it("atteint la 501e preuve même si les 500 premières concernent des pièces annulées", async () => {
  const societyId = "volume";
  const ids = Array.from({ length: 501 }, (_, i) => "volume-" + String(i).padStart(3, "0"));
  await pg.prisma.invoice.createMany({ data: ids.map((id, i) => ({
    id, societyId, tenantId: "tv", invoiceType: "APPEL_LOYER" as const, issueDate: past, dueDate: past,
    totalHT: 50, totalVAT: 10, totalTTC: 60, status: i < 500 ? "ANNULEE" as const : "PAYE" as const,
  })) });
  await pg.prisma.emailDeliveryProof.createMany({ data: ids.map((invoiceId, i) => ({
    id: "proof-" + (500 - i), invoiceId, societyId, status: "BOUNCED" as const,
    entityType: "Invoice", subject: "Facture", recipientEmail: "tv@example.org",
  })) });
  expect(await keys(societyId)).toEqual(["invoice_delivery:proof-0"]);
}, 30_000);

it("réserve une seule relance et invalide le panneau après envoi", async () => {
  const { reserveWorkReminder } = await import("./work-reminder");
  const db = pg.prisma;
  const societyId = "rappel";
  const tenantId = "client";
  const leaseId = "contrat";
  const email = "client@example.org";
  await db.tenant.create({ data: { id: tenantId, societyId, entityType: "PERSONNE_PHYSIQUE", email } });
  await db.lease.create({ data: { id: leaseId, societyId, lotId: "local", tenantId, leaseType: "HABITATION",
    startDate: past, endDate: past, baseRentHT: 50, currentRentHT: 50, depositAmount: 0 } });
  await db.invoice.create({ data: { id: "piece", societyId, tenantId, leaseId, invoiceType: "APPEL_LOYER",
    issueDate: past, dueDate: past, totalHT: 50, totalVAT: 10, totalTTC: 60, status: "ENVOYEE" } });
  const reserve = () => reserveWorkReminder(societyId, "piece", { email, cents: 6000, lastId: null },
    { leaseId, tenantId, invoiceIds: ["piece"], level: "RELANCE_1", totalAmount: 60, channel: "email", subject: "Test", body: "Test" });
  const first = await reserve();
  await expect(reserve()).rejects.toThrow("déjà en cours");
  await db.reminder.update({ where: { id: first.id }, data: { emailStatus: "sent", isSent: true, sentAt: new Date() } });
  await expect(reserve()).rejects.toThrow("ont changé");
  expect(await db.reminder.count({ where: { leaseId } })).toBe(1);
});

it("rappelle une refacturation sans bail au destinataire de facturation et réserve un seul envoi", async () => {
  const { reserveRefacturationReminder, lastRefacturationReminder } = await import("./refacturation-reminder");
  const db = pg.prisma;
  const societyId = "hors-bail";
  const tenantId = "client-sans-bail";
  const email = "facturation@example.org";
  await db.society.create({ data: { id: societyId, name: "SCI Test", addressLine1: "2 rue Test", city: "Lyon",
    postalCode: "69001", legalForm: "SCI", taxRegime: "IS", vatRegime: "TVA" } });
  await db.tenant.create({ data: { id: tenantId, societyId, entityType: "PERSONNE_PHYSIQUE",
    email: "contact@example.org", billingEmail: email } });
  const id = "refact";
  await db.invoice.create({ data: { id, societyId, tenantId, invoiceType: "REFACTURATION", invoiceNumber: "TEST-0055",
    issueDate: past, dueDate: past, sentAt: past, totalHT: 1000, totalVAT: 200, totalTTC: 1200, status: "EN_RETARD" } });
  const snapshot = { tenantId, email, cents: 120000, lastId: null };
  const reserve = (change = {}) => reserveRefacturationReminder(societyId, id, "admin", { ...snapshot, ...change });
  await expect(reserve({ email: "contact@example.org" })).rejects.toThrow("changé");
  await expect(reserve({ cents: 119999 })).rejects.toThrow("changé");
  await expect(reserve({ tenantId: "autre" })).rejects.toThrow("changé");
  await expect(reserveRefacturationReminder("autre", id, "admin", snapshot)).rejects.toThrow("changé");
  const first = await reserve();
  expect(first.address).toBe(email);
  await expect(reserve()).rejects.toThrow("dernier rappel");
  await db.emailDeliveryProof.update({ where: { id: first.proofId }, data: { subject: "Rappel", status: "SENT" } });
  expect((await lastRefacturationReminder(societyId, id))?.id).toBe(first.proofId);
  await expect(reserve()).rejects.toThrow("dernier rappel");
  for (const data of [{ status: "PAYE" }, { status: "LITIGIEUX" }, { status: "EN_RETARD", sentAt: null },
    { sentAt: past, invoiceType: "APPEL_LOYER" }] as const) {
    await db.invoice.update({ where: { id }, data });
    await expect(reserve({ lastId: first.proofId })).rejects.toThrow("changé");
  }
  expect(await db.emailDeliveryProof.count({ where: { societyId } })).toBe(1);
});
