/// @vitest-environment node
// Les sessions sont simulées. Les actions et les routes lisent les droits et les
// relations dans la même base PostgreSQL éphémère, avec les clés étrangères actives.
import { beforeAll, beforeEach, afterAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import bcrypt from "bcryptjs";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { getBankAccounts } from "@/actions/bank";
import { updateContact, getContacts } from "@/actions/contact";
import { markSupplierInvoicePaid, getSupplierInvoiceById } from "@/actions/supplier-invoice";
import { getBudgetLines } from "@/actions/loan-queries";
import { upsertBudgetLine } from "@/actions/loan-mutations";
import { GET as chorus } from "@/app/api/chorus-pro/test-connection/route";
import { GET as share } from "@/app/api/dataroom/[token]/route";
import { generateDataroomShareToken } from "@/lib/dataroom-share-token";

const fixture = vi.hoisted(() => ({
  db: null as unknown, user: "", company: "", configured: vi.fn(), oauth: vi.fn(),
  sign: vi.fn(), audit: vi.fn(), network: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ get prisma() { return fixture.db; } }));
vi.mock("@/lib/auth", () => ({ auth: async () => fixture.user ? { user: { id: fixture.user } } : null }));
vi.mock("next/headers", () => ({ cookies: async () => ({
  get: (name: string) => name === "active-society-id" && fixture.company ? { value: fixture.company } : undefined,
}) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: {
  NEXT_PUBLIC_SUPABASE_URL: "https://storage.invalid", SUPABASE_SERVICE_ROLE_KEY: "fixture",
  SUPABASE_STORAGE_BUCKET: "test", AUTH_URL: "https://example.invalid",
} }));
vi.mock("@/lib/audit", () => ({ createAuditLog: fixture.audit }));
vi.mock("@/lib/email", () => ({ sendDataroomAccessEmail: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ getApiRatelimit: () => ({ limit: async () => ({ success: true }) }) }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({
  storage: { from: () => ({ createSignedUrl: fixture.sign }) },
}) }));
vi.mock("@/lib/piste", () => ({ isPisteConfigured: fixture.configured, getPisteToken: fixture.oauth }));

let pg: PgliteDatabase;
const db = () => pg.prisma;
const bank: Record<string, string> = {};
const account: Record<string, string> = {};
const contact: Record<string, string> = {};
const shareKey = generateDataroomShareToken();
let room: string;
const password = "partage-local-fictif";
const rights = ["read", "write"];
beforeAll(async () => {
  vi.stubGlobal("fetch", fixture.network.mockRejectedValue(new Error("Réseau exclu")));
  pg = await createPgliteDatabase();
  fixture.db = pg.prisma;
  await pg.db.exec("SET session_replication_role = origin");
  for (const id of ["gestion", "compta", "admin", "sans-societe"]) {
    await db().user.create({ data: { id, email: id + "@example.test", passwordHash: "fixture" } });
  }
  for (const societyId of ["A", "B"]) {
    await db().society.create({ data: {
      id: societyId, name: "SCI " + societyId, addressLine1: "2 rue Exemple", city: "Lyon",
      postalCode: "69001", legalForm: "SCI", taxRegime: "IS", vatRegime: "TVA",
    } });
    await db().userSociety.createMany({ data: [
      { societyId, userId: "gestion", role: "GESTIONNAIRE", modulePermissions: {
        banque: rights, contacts: rights, parametres: rights,
      } },
      { societyId, userId: "compta", role: "COMPTABLE", modulePermissions: { banque: rights, charges: ["read"] } },
      { societyId, userId: "admin", role: "ADMIN_SOCIETE", modulePermissions: {
        parametres: societyId === "A" ? rights : ["read"], banque: rights, charges: ["read"],
      } },
    ] });
    bank[societyId] = (await db().bankAccount.create({ data: {
      societyId, ibanEncrypted: "fixture", bankName: "Banque fictive", accountName: "Courant " + societyId,
    } })).id;
    contact[societyId] = (await db().contact.create({ data: {
      societyId, name: "Initial", contactType: "AUTRE",
    } })).id;
    await db().fiscalYear.create({ data: { societyId, year: 2026,
      startDate: new Date("2026-01-01"), endDate: new Date("2026-12-31") } });
    for (const code of ["401000", "512000", "613000"]) {
      const created = await db().accountingAccount.create({ data: {
        societyId, code, label: code + societyId, type: code[0],
      } });
      if (code === "613000") account[societyId] = created.id;
    }
  }
  room = (await db().dataroom.create({ data: { societyId: "A", name: "Partage local",
    password: await bcrypt.hash(password, 4), shareToken: shareKey.hash, status: "ACTIF",
    expiresAt: new Date(Date.now()+86400000), allowDownload: false,
  } })).id;
  for (const [i, allowDownload] of [null, true, false, true].entries()) {
    const fileName = "piece" + i + ".pdf";
    const document = await db().document.create({ data: {
      societyId: "A", fileName, fileUrl: "https://storage.invalid/" + fileName,
      storagePath: "documents/A/general/" + fileName, mimeType: "application/pdf",
    } });
    await db().dataroomDocument.create({ data: { dataroomId: room, documentId: document.id,
      sortOrder: i, allowDownload, accessLevel: i === 3 ? "HIDDEN" : "INHERIT",
    } });
  }
}, 240_000);

beforeEach(() => {
  fixture.company = "A"; fixture.user = "admin";
  fixture.sign.mockReset().mockResolvedValue({ data: { signedUrl: "https://storage.invalid/lecture" } });
  fixture.audit.mockReset();
  fixture.configured.mockReset().mockReturnValue(true);
  fixture.oauth.mockReset().mockResolvedValue("reponse-fictive");
});
afterAll(async () => {
  await pg?.close();
  vi.unstubAllGlobals();
  expect(fixture.network).not.toHaveBeenCalled();
});

it("révocation en A, droits conservés en B, puis rétablissement en A", async () => {
  fixture.user = "gestion";
  const set = (banque: string[], contacts: string[]) => db().userSociety.updateMany({
    where: { userId: "gestion", societyId: "A" }, data: { modulePermissions: { banque, contacts, parametres: rights } },
  });
  const rename = (s: string) => updateContact(s, { id: contact[s], name: "Modifié" });
  expect((await getBankAccounts("A")).map(x => x.id)).toEqual([bank.A]);
  await set([], ["read"]);
  try {
    expect(await getBankAccounts("A")).toEqual([]);
    expect((await getContacts("A")).map(x => x.id)).toEqual([contact.A]);
    expect(await rename("A")).toMatchObject({ success: false, error: "Permissions insuffisantes pour cette action" });
    expect((await db().contact.findUniqueOrThrow({ where: { id: contact.A } })).name).toBe("Initial");
    expect((await getBankAccounts("B")).map(x => x.id)).toEqual([bank.B]);
    expect(await rename("B")).toMatchObject({ success: true });
    expect((await db().contact.findUniqueOrThrow({ where: { id: contact.B } })).name).toBe("Modifié");
  } finally { await set(rights, rights); }
  expect((await getBankAccounts("A")).map(x => x.id)).toEqual([bank.A]);
  expect(await rename("A")).toMatchObject({ success: true });
});

it.each(["A", "B"])("paiement en %s : refus sans effet, règlement local unique et équilibré", async s => {
  fixture.user = "compta";
  fixture.company = s;
  const invoice = await db().supplierInvoice.create({ data: {
    societyId: s, status: "VALIDATED", fileUrl: "https://storage.invalid/fictive.pdf", storagePath: "test/fictive.pdf", fileName: "fictive.pdf", amountTTC: 120, supplierName: "Test",
  } });
  const pay = (bankAccountId: string) => markSupplierInvoicePaid(s, {
    invoiceId: invoice.id, bankAccountId, paidAt: "2026-05-01",
  });
  const entries = () => db().journalEntry.findMany({ where: { societyId: s }, include: { lines: true } });
  expect(await pay(bank[s === "A" ? "B" : "A"])).toMatchObject({
    success: false, error: "Compte bancaire introuvable dans cette société",
  });
  expect(await db().supplierInvoice.findUnique({ where: { id: invoice.id } })).toEqual(invoice);
  expect(await entries()).toEqual([]);
  expect(await pay(bank[s])).toMatchObject({ success: true });
  expect(await pay(bank[s])).toMatchObject({ success: false });
  const result = await entries();
  expect(result).toHaveLength(1);
  expect(result[0].lines.map(l => Number(l.debit)-Number(l.credit)).sort((a,b)=>a-b)).toEqual([-120,120]);
  fixture.user = "admin";
  expect(await getSupplierInvoiceById(s, invoice.id)).toMatchObject({ status: "PAID", bankAccount: { id: bank[s] } });
});

it.each(["A", "B"])("budget en %s : création et modification réservées au compte local", async s => {
  fixture.user = "compta";
  fixture.company = s;
  const write = (accountId: string, budgetAmount: number) => upsertBudgetLine(s, {
    accountId, year: 2026, month: 5, budgetAmount,
  });
  const other = account[s === "A" ? "B" : "A"];
  expect(await write(other, 50)).toEqual({ error: "Accès refusé" });
  expect(await getBudgetLines(s, 2026)).toEqual([]);
  expect((await write(account[s], 100)).data).toBeTruthy();
  expect((await write(account[s], 120)).data).toBeTruthy();
  expect(await write(other, 999)).toEqual({ error: "Accès refusé" });
  const rows = await getBudgetLines(s, 2026);
  expect(rows).toHaveLength(1);
  expect(rows[0].account.id).toBe(account[s]);
  expect(Number(rows[0].budgetAmount)).toBe(120);
  expect(await db().budgetLine.count({ where: { societyId: s, year: 2026 } })).toBe(1);
});

it("les anciens rattachements incohérents sont exclus des lectures", async () => {
  const historical = await db().supplierInvoice.create({ data: {
    societyId: "A", fileUrl: "https://storage.invalid/historique.pdf", storagePath: "test/historique.pdf", fileName: "historique.pdf", bankAccountId: bank.B,
  } });
  await db().budgetLine.create({ data: { societyId: "A", accountId: account.B, year: 2025, budgetAmount: 10 } });
  expect(await getSupplierInvoiceById("A", historical.id)).toBeNull();
  expect(await getBudgetLines("A", 2025)).toEqual([]);
});

it.each([false, true])("dataroom : autorisation globale %s, héritage, exceptions et pièce masquée", async allowDownload => {
  await db().dataroom.update({ where: { id: room }, data: { allowDownload } });
  const result = await share(new NextRequest("https://example.invalid/partage", {
    headers: { "x-dataroom-password": password },
  }), { params: Promise.resolve({ token: shareKey.token }) });
  expect(result.status).toBe(200);
  const body = await result.json();
  expect(body.documents.map((d: {fileName: string}) => d.fileName)).toEqual(["piece0.pdf","piece1.pdf","piece2.pdf"]);
  for (const [i, doc] of body.documents.entries()) {
    const allowed = allowDownload && i < 2;
    expect(doc.allowDownload).toBe(allowed);
    expect(doc.signedUrl).toBe(allowed ? "https://storage.invalid/lecture" : null);
  }
  expect(fixture.sign.mock.calls.map(c => c[0])).toEqual(allowDownload ?
    ["documents/A/general/piece0.pdf","documents/A/general/piece1.pdf"] : []);
  expect(fixture.audit).toHaveBeenCalledWith(expect.objectContaining({
    details: expect.objectContaining({ signedUrlsIssued: allowDownload ? 2 : 0 }),
  }));
});

it.each([
  ["", "A", 401], ["admin", "", 400], ["sans-societe", "A", 403],
  ["gestion", "A", 403], ["admin", "B", 403],
] as const)("Chorus Pro : utilisateur %s, société %s, statut %s sans PISTE", async (user, company, status) => {
  fixture.user = user;
  fixture.company = company;
  expect((await chorus()).status).toBe(status);
  expect(fixture.configured).not.toHaveBeenCalled();
  expect(fixture.oauth).not.toHaveBeenCalled();
});

it("Chorus Pro autorisé : succès minimal sans données techniques", async () => {
  const result = await chorus();
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ ok: true });
  expect(fixture.oauth).toHaveBeenCalledTimes(1);
});

it("Chorus Pro absent : réponse fonctionnelle sans appel OAuth", async () => {
  fixture.configured.mockReturnValue(false);
  const result = await chorus();
  expect(result.status).toBe(400);
  expect(await result.json()).toEqual({ ok: false, message: "PISTE non configuré" });
  expect(fixture.oauth).not.toHaveBeenCalled();
});

it("Chorus Pro indisponible : la réponse omet les détails du prestataire", async () => {
  fixture.oauth.mockRejectedValue(new Error("Diagnostic technique fictif"));
  const result = await chorus();
  expect(result.status).toBe(500);
  expect(await result.json()).toEqual({ ok: false, message: "Échec de l'authentification PISTE" });
});
