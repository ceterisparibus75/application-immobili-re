/// @vitest-environment node
import * as journal from "@/actions/accounting-journal-entries";
import { getBalance, getGrandLivre } from "@/actions/accounting-reports";
import * as financing from "@/actions/loan";
import { reserveSeatUnderLock, SeatLimitError } from "@/lib/society-seat";
import { NextRequest } from "next/server";
import * as leases from "@/actions/lease-queries";
import * as invoices from "@/actions/invoice-queries";
import * as diagnostics from "@/actions/diagnostic";
import { parseLeaseListQuery } from "@/lib/lists/lease-list";
import { parseInvoiceListQuery } from "@/lib/lists/invoice-list";
import { GET as getLease } from "@/app/api/leases/[id]/route";
import { GET as getUsers } from "@/app/api/users/route";
import { GET as onboarding } from "@/app/api/onboarding/status/route";
import { GET as getDelivery } from "@/app/api/invoices/[id]/email-status/route";
import { POST as getDeliveries } from "@/app/api/invoices/email-status/route";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { parseBuildingListQuery } from "@/lib/lists/building-list";
import { parseLotListQuery } from "@/lib/lists/lot-list";
import * as buildings from "@/actions/building";
import * as lots from "@/actions/lot";
import * as changes from "@/actions/tenant-mutations";
import { sendPortalActivationEmail } from "@/lib/email";
import * as tenants from "@/actions/tenant-queries";
import { GET as listBuildings } from "@/app/api/buildings/route";
import { GET as getBuilding } from "@/app/api/buildings/[id]/route";
import { GET as listVacant } from "@/app/api/lots/vacant/route";
import { GET as getLot } from "@/app/api/lots/[id]/route";
import { GET as listActive } from "@/app/api/tenants/active/route";
import { GET as getTenant } from "@/app/api/tenants/[id]/route";

const state = vi.hoisted(() => ({ active: "", prisma: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.prisma; } }));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "agent" } }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: state.active }) }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/after-response", () => ({ runAfterResponse: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/bank-change", () => ({ verifyUserPassword: async (id: string, value: string) =>
  id === "agent" && value === "confirmation-fictive" ? null : "Confirmation requise" }));
vi.mock("@/lib/email", () => ({ sendPortalActivationEmail: vi.fn().mockResolvedValue({ success: true }) }));
vi.mock("@/lib/email-quota", () => ({ consumeEmailQuota: async () => null }));
vi.mock("@/lib/webhooks/delivery", () => ({ emitWebhookEvent: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { AUTH_URL: "https://app.test" } }));

let pg: PgliteDatabase;
const address = { addressLine1: "2 rue Exemple", city: "Lyon", postalCode: "69001" };
const building = { name: "Les Lilas", ...address, country: "France", buildingType: "BUREAU" as const };
const lot = { number: "01", lotType: "BUREAUX" as const, area: 48.5, status: "VACANT" as const };
const firms = ["A", "B"] as const;

beforeAll(async () => {
  pg = await createPgliteDatabase();
  // Ces parcours créent leurs relations complètes, y compris le membre et ses sociétés.
  await pg.db.exec("SET session_replication_role = origin");
  state.prisma = pg.prisma;
  const db = pg.prisma;
  await db.user.create({ data: { id: "agent", email: "agent@example.test", passwordHash: "fixture" } });
  for (const s of firms) {
    await db.society.create({ data: {
      id: s, name: "Société " + s, ...address, legalForm: "SAS", taxRegime: "IS", vatRegime: "TVA",
    } });
    await db.userSociety.create({ data: {
      userId: "agent", societyId: s, role: "ADMIN_SOCIETE",
      modulePermissions: { patrimoine: ["read", "write", "delete"], locataires: ["read", "write", "delete"], facturation: ["read", "write"] },
    } });
    await db.building.create({ data: { ...building, id: "imm" + s, societyId: s } });
    await db.lot.createMany({ data: [
      { ...lot, id: "lot" + s, buildingId: "imm" + s },
      { ...lot, id: "work" + s, number: "02", buildingId: "imm" + s, status: "EN_TRAVAUX" },
    ] });
    for (const isActive of [true, false]) {
      const id = (isActive ? "tenant" : "old") + s;
      await db.tenant.create({ data: {
        id, societyId: s, isActive, entityType: "PERSONNE_PHYSIQUE",
        email: id + "@example.test", firstName: "Lou", lastName: "Martin",
      } });
    }
  }
}, 240_000);
afterAll(async () => { await pg?.close(); });

const ids = (rows: { id: string }[]) => rows.map(row => row.id).sort();
const detail = (path: string, id: string) => [
  new Request("https://app.test/api/" + path + "/" + id), { params: Promise.resolve({ id }) },
] as const;

describe.each(firms)("Parcours du gestionnaire dans %s", s => {
  const b = "imm" + s, l = "lot" + s, t = "tenant" + s;

  for (const [path, handler, expected] of [
    ["buildings", listBuildings, b], ["lots/vacant", listVacant, l], ["tenants/active", listActive, t],
  ] as const) {
    it("GET " + path + " renvoie la liste attendue", async () => {
      state.active = s;
      const response = await handler();
      expect(response.status).toBe(200);
      expect(ids((await response.json()).data)).toEqual([expected]);
    });
  }

  for (const [path, handler, id, fields] of [
    ["buildings", getBuilding, b, { name: building.name, city: address.city }],
    ["lots", getLot, l, { area: lot.area, number: lot.number }],
    ["tenants", getTenant, t, { email: t + "@example.test", firstName: "Lou" }],
  ] as const) {
    it("GET " + path + "/[id] retrouve les données de la fiche", async () => {
      state.active = s;
      const response = await handler(...detail(path, id));
      expect(response.status).toBe(200);
      expect((await response.json()).data).toMatchObject({ id, ...fields });
    });
  }

  it("getBuildings calcule les indicateurs sans bail", async () => {
    const rows = await buildings.getBuildings(s);
    expect(ids(rows)).toEqual([b]);
    expect(rows[0]).toMatchObject({ totalLots: 2, occupiedLots: 0, annualRent: 0 });
  });
  it("getBuildingList renvoie un seul immeuble", async () => {
    const page = await buildings.getBuildingList(s, parseBuildingListQuery({}));
    expect(page).toMatchObject({ total: 1, data: [{ id: b }] });
  });
  it("getBuildingsPaginated recherche le nom", async () => {
    expect(await buildings.getBuildingsPaginated(s, { search: "Lilas" })).toMatchObject({ total: 1, data: [{ id: b }] });
  });
  it("getBuildingById restitue les deux lots", async () => {
    const row = await buildings.getBuildingById(s, b);
    expect(ids(row!.lots)).toEqual([l, "work" + s]);
  });
  it("getLots distingue le lot vacant des travaux", async () => {
    expect(ids(await lots.getLots(s))).toEqual([l, "work" + s]);
  });
  it("getBuildingLotOptions ordonne les numéros", async () => {
    expect((await lots.getBuildingLotOptions(s, b)).map(row => row.number)).toEqual(["01", "02"]);
  });
  it("getLotList calcule les totaux", async () => {
    const page = await lots.getLotList(s, parseLotListQuery({}));
    expect(page?.total).toBe(2);
    expect(ids(page!.data)).toEqual([l, "work" + s]);
  });
  it("getLotById restitue la surface", async () => {
    expect(await lots.getLotById(s, l)).toMatchObject({ buildingId: b, area: 48.5 });
  });
  it("getTenants inclut les dossiers inactifs non supprimés", async () => {
    expect(ids(await tenants.getTenants(s))).toEqual(["old" + s, t]);
  });
  it("getActiveTenants retient le dossier actif", async () => {
    expect(ids(await tenants.getActiveTenants(s))).toEqual([t]);
  });
  it("getTenantsForSelect prépare le sélecteur", async () => {
    state.active = s;
    expect(ids(await tenants.getTenantsForSelect())).toEqual([t]);
  });
  it("getTenantsPaginated revient à la taille par défaut pour une taille hors liste", async () => {
    const page = await tenants.getTenantsPaginated(s, { pageSize: 1 });
    expect(page).toMatchObject({ total: 2, pageSize: 25 });
    expect(ids(page.data)).toEqual(["old" + s, t]);
  });
  it("getTenantById renvoie la liste vide des baux", async () => {
    expect(await tenants.getTenantById(s, t)).toEqual({ id: t, leases: [] });
  });
  it("computeTenantBalance vaut zéro sans mouvements", async () => {
    expect(await tenants.computeTenantBalance(s, t)).toBe(0);
  });
  it("getTenantAccountStatement produit un relevé vide équilibré", async () => {
    expect(await tenants.getTenantAccountStatement(s, t)).toMatchObject({ invoices: [], adjustments: [], balance: 0 });
  });
});

it("crée, modifie et retire un immeuble temporaire, son acquisition et son lot", async () => {
  state.active = "A";
  const created = await buildings.createBuilding("A", { ...building, name: "Annexe" });
  expect(created).toMatchObject({ success: true });
  const buildingId = created.data!.id;
  expect(await buildings.updateBuilding("A", { ...building, id: buildingId, name: "Annexe Est" })).toMatchObject({ success: true });
  expect(await buildings.getBuildingById("A", buildingId)).toMatchObject({ name: "Annexe Est" });
  const acq = await buildings.createAdditionalAcquisition("A", buildingId, {
    label: "Extension", acquisitionDate: "2025-06-01", acquisitionPrice: 50000,
  });
  expect(acq).toMatchObject({ success: true });
  expect(await buildings.deleteAdditionalAcquisition("A", acq.data!.id)).toMatchObject({ success: true });
  const unit = await lots.createLot("A", { ...lot, buildingId });
  expect(unit).toMatchObject({ success: true });
  const id = unit.data!.id;
  expect(await lots.updateLot("A", { ...lot, id, area: 53.75 })).toMatchObject({ success: true });
  expect(await lots.getLotById("A", id)).toMatchObject({ area: 53.75 });
  expect(await lots.deleteLot("A", id)).toMatchObject({ success: true });
  expect(await buildings.deleteBuilding("A", buildingId)).toMatchObject({ success: true });
  expect(ids(await buildings.getBuildings("A"))).toEqual(["immA"]);
  expect(ids(await buildings.getBuildings("B"))).toEqual(["immB"]);
});

it("gère le dossier, le contact, la réinvitation simulée puis l’archivage", async () => {
  state.active = "A";
  vi.mocked(sendPortalActivationEmail).mockClear();
  const person = {
    entityType: "PERSONNE_PHYSIQUE" as const, firstName: "Noé", lastName: "Test",
    email: "noe@example.test", riskIndicator: "VERT" as const,
  };
  const creation = await changes.createTenant("A", person);
  expect(creation).toMatchObject({ success: true });
  const id = creation.data!.id;
  expect(await changes.updateTenant("A", { id, entityType: person.entityType, currentPassword: "confirmation-fictive", displayName: "Noé T." })).toMatchObject({ success: true });
  expect(await pg.prisma.tenant.findUnique({ where: { id } })).toMatchObject({ displayName: "Noé T.", societyId: "A" });
  expect(await changes.inviteOrReinviteTenant("A", id)).toMatchObject({ success: true });
  expect(sendPortalActivationEmail).toHaveBeenCalledTimes(2);
  expect(sendPortalActivationEmail).toHaveBeenLastCalledWith(expect.objectContaining({ to: person.email }));

  const info = { name: "Camille", role: "Gestion", email: "camille@example.test" };
  const added = await changes.createTenantContact("A", id, info);
  expect(added).toMatchObject({ success: true });
  const contactId = added.data!.id;
  expect(await changes.updateTenantContact("A", contactId, { ...info, role: "Suivi" })).toMatchObject({ success: true });
  expect(await pg.prisma.tenantContact.findUnique({ where: { id: contactId } })).toMatchObject({ role: "Suivi", tenantId: id });
  expect(await changes.deleteTenantContact("A", contactId)).toMatchObject({ success: true });
  expect(await pg.prisma.tenantContact.findUnique({ where: { id: contactId } })).toBeNull();

  expect(await changes.deactivateTenant("A", id)).toMatchObject({ success: true });
  expect(ids(await tenants.getActiveTenants("A"))).not.toContain(id);
  expect(await changes.deleteTenant("A", id)).toMatchObject({ success: true });
  expect(await tenants.getTenantById("A", id)).toBeNull();
  expect(await pg.prisma.tenant.findUnique({ where: { id } })).toMatchObject({ deletedAt: expect.any(Date) });
});

it("synchronise les locataires sans multiplier les contacts au second passage", async () => {
  const count = () => pg.prisma.contact.count({ where: { societyId: "B", tenantId: "tenantB" } });
  expect(await changes.syncTenantsToContacts("B")).toMatchObject({ success: true });
  expect(await count()).toBe(1);
  expect(await changes.syncTenantsToContacts("B")).toMatchObject({ success: true });
  expect(await count()).toBe(1);
});

it("rapproche le solde et le relevé après ajustement, import puis annulation", async () => {
  const { id: tenantId } = await pg.prisma.tenant.create({ data: {
    societyId: "B", entityType: "PERSONNE_PHYSIQUE", email: "releve@example.test", lastName: "Exemple",
  } });
  const checkBalance = async (expected: number) => {
    expect(await tenants.computeTenantBalance("B", tenantId)).toBe(expected);
    expect((await tenants.getTenantAccountStatement("B", tenantId))?.balance).toBe(expected);
  };
  const data = { tenantId, dueDate: "2025-01-03", label: "Frais", amount: "10,50", vatRate: 20 };
  expect(await changes.createManualDebit("B", data)).toMatchObject({ success: true });
  expect(await changes.createTenantBalanceAdjustment("B", {
    tenantId, dueDate: "2025-01-04", label: "Remise", amount: "-2,50",
  })).toMatchObject({ success: true });
  await checkBalance(10.1);
  const statement = { tenantId, lines: [
    { date: "2024-12-01", label: "Loyer décembre", debit: "1 000,50", credit: 0 },
    { date: "2024-12-05", label: "Règlement décembre", debit: 0, credit: "990,40" },
  ] };
  expect(await changes.previewTenantLedgerImport("B", statement)).toMatchObject({ success: true });
  await checkBalance(10.1);
  const imported = await changes.importTenantLedgerStatement("B", statement);
  expect(imported).toMatchObject({ success: true, data: { imported: 2 } });
  await checkBalance(20.2);
  const undo = await changes.cancelTenantLedgerImport("B", { tenantId, batchId: imported.data!.batchId });
  expect(undo).toMatchObject({ success: true, data: { deleted: 2 } });
  await checkBalance(10.1);
});

describe("Du bail à la facturation", () => {
  const societyId = "D", tenantId = "clientD", leaseId = "bailD", id = "appelD";
  let buildingId: string;
  beforeAll(async () => {
    const db = pg.prisma;
    await db.society.create({ data: {
      id: societyId, name: "Société D", ...address, legalForm: "SAS", taxRegime: "IS", vatRegime: "TVA",
    } });
    await db.userSociety.create({ data: {
      userId: "agent", societyId, role: "ADMIN_SOCIETE", modulePermissions: {
        dashboard: ["read"], utilisateurs: ["read"], baux: ["read"], facturation: ["read", "write"],
        patrimoine: ["read", "write", "delete"],
      },
    } });
    buildingId = (await db.building.create({ data: { ...building, societyId } })).id;
    const { id: lotId } = await db.lot.create({ data: { ...lot, buildingId, status: "OCCUPE" } });
    await db.tenant.create({ data: {
      id: tenantId, societyId, entityType: "PERSONNE_MORALE", companyName: "Atelier test", email: "atelier@example.test",
    } });
    await db.lease.create({ data: {
      id: leaseId, societyId, lotId, tenantId, leaseType: "COMMERCIAL_369", status: "EN_COURS",
      startDate: new Date("2025-01-01"), endDate: new Date("2033-12-31"),
      baseRentHT: 800, currentRentHT: 800, depositAmount: 1600,
    } });
    await db.invoice.create({ data: {
      id, societyId, tenantId, leaseId, invoiceType: "APPEL_LOYER", status: "VALIDEE",
      invoiceNumber: "TEST-001", issueDate: new Date("2025-02-01"), dueDate: new Date("2025-02-10"),
      totalHT: 800, totalVAT: 160, totalTTC: 960,
    } });
  });

  it("GET users renvoie le membre enregistré", async () => {
    const result = await getUsers(new Request("https://app.test/api/users?societyId=D"));
    expect(await result.json()).toEqual({ data: [{ userId: "agent" }] });
  });
  it("GET onboarding/status compte les objets créés", async () => {
    state.active = societyId;
    expect(await (await onboarding()).json()).toEqual({ data: {
      hasActiveSociety: true, memberCount: 1, buildingCount: 1, tenantCount: 1, leaseCount: 1, bankAccountCount: 0,
    } });
  });
  it("GET leases/[id] restitue le loyer", async () => {
    state.active = societyId;
    expect((await (await getLease(...detail("leases", leaseId))).json()).data).toMatchObject({ tenantId, currentRentHT: 800 });
  });
  it("getLeases", async () => expect(ids(await leases.getLeases(societyId))).toEqual([leaseId]));
  it("getLeaseList", async () => {
    expect(await leases.getLeaseList(societyId, parseLeaseListQuery({}))).toMatchObject({ total: 1, activeCount: 1 });
  });
  it("exportLeaseList", async () => {
    expect(await leases.exportLeaseList(societyId, {})).toMatchObject({
      truncated: false, rows: [{ tenantName: "Atelier test", building: building.name, lotNumber: "01" }],
    });
  });
  it("getLeasesPaginated", async () => {
    expect(await leases.getLeasesPaginated(societyId, { status: "EN_COURS" })).toMatchObject({ total: 1, data: [{ id: leaseId }] });
  });
  it("getLeaseById", async () => {
    expect(await leases.getLeaseById(societyId, leaseId)).toMatchObject({ id: leaseId, depositAmount: 1600 });
  });
  it("getLeaseFinancialSummary rapproche HT et TTC", async () => {
    expect(await leases.getLeaseFinancialSummary(societyId, leaseId)).toMatchObject({
      totalFactureHT: 800, totalFactureTTC: 960, totalEncaisse: 0, nbFactures: 1,
    });
  });
  it("getLeaseDocuments", async () => expect(await leases.getLeaseDocuments(societyId, leaseId)).toEqual([]));
  it("getRentSteps", async () => expect(await leases.getRentSteps(societyId, leaseId)).toEqual([]));
  it.each([
    { raw: { du: "2025-02-10", au: "2025-02-10" }, total: 1 },
    { raw: { au: "2025-02-09" }, total: 0 },
    { raw: { du: "2025-02-11" }, total: 0 },
    { raw: { q: "atelier Lilas" }, total: 1 },
    { raw: { q: "atelier absent" }, total: 0 },
    { raw: { q: "960,00" }, total: 1 },
    { raw: { q: "TEST-001", statut: "VALIDEE" }, total: 1 },
    { raw: { statut: "BROUILLON" }, total: 0 },
    { raw: { type: "APPEL_LOYER" }, total: 1 },
    { raw: { type: "AVOIR" }, total: 0 },
    { raw: { type: "QUITTANCE" }, total: 0 },
  ])("rapproche le registre et son export pour $raw", async ({ raw, total }) => {
    const list = await invoices.getInvoiceList(societyId, "factures", parseInvoiceListQuery(raw));
    expect(list.total).toBe(total);
    expect(list.totalTTC).toBe(total * 960);
    expect(ids(list.data)).toEqual(total ? [id] : []);
    const csv = await invoices.exportInvoiceList(societyId, "factures", raw);
    expect(csv.truncated).toBe(false);
    expect(csv.rows).toHaveLength(total);
    if (total) expect(csv.rows[0]).toMatchObject({
      invoiceNumber: "TEST-001", tenantName: "Atelier test", building: "Les Lilas",
      totalHT: 800, totalTTC: 960,
    });
  });

  it("getInvoices", async () => expect(ids(await invoices.getInvoices(societyId))).toEqual([id]));
  it("getInvoiceList sépare les factures des quittances", async () => {
    const query = parseInvoiceListQuery({});
    expect(await invoices.getInvoiceList(societyId, "factures", query)).toMatchObject({ total: 1, totalTTC: 960 });
    expect(await invoices.getInvoiceList(societyId, "quittances", query)).toMatchObject({ total: 0, totalTTC: 0 });
  });
  it("getFacturationOverview compte un envoi en attente", async () => {
    expect(await invoices.getFacturationOverview(societyId)).toMatchObject({ invoiceCount: 1, toSendCount: 1, draftsCount: 0 });
  });
  it("exportInvoiceList", async () => {
    const result = await invoices.exportInvoiceList(societyId, "factures", {});
    expect(result.truncated).toBe(false);
    expect(result.rows).toHaveLength(1);
  });
  it("getInvoicesPaginated", async () => {
    expect(await invoices.getInvoicesPaginated(societyId)).toMatchObject({ data: [{ id }], total: 1 });
  });
  it("getInvoiceById", async () => {
    expect(await invoices.getInvoiceById(societyId, id)).toMatchObject({ totalTTC: 960, totalVAT: 160, tenantId });
  });
  it("getActiveLeasesForInvoicing", async () => {
    expect(ids(await invoices.getActiveLeasesForInvoicing(societyId))).toEqual([leaseId]);
  });
  it("getLeaseForInvoice", async () => {
    expect(await invoices.getLeaseForInvoice(societyId, leaseId)).toMatchObject({ id: leaseId, currentRentHT: 800 });
  });
  it("GET et POST email-status donnent le même état avant envoi", async () => {
    state.active = societyId;
    const path = "https://app.test/api/invoices/";
    const single = await getDelivery(new NextRequest(path + id + "/email-status"), { params: Promise.resolve({ id }) });
    const batch = await getDeliveries(new NextRequest(path + "email-status", {
      method: "POST", body: JSON.stringify({ ids: [id] }), headers: { "content-type": "application/json" },
    }));
    expect(await single.json()).toEqual({ status: null, label: null });
    expect(await batch.json()).toEqual({ statuses: { [id]: { status: null, label: null } } });
  });
  it("crée, corrige puis supprime un diagnostic", async () => {
    const created = await diagnostics.createDiagnostic(societyId, { buildingId, type: "DPE", performedAt: "2025-05-01" });
    expect(created).toMatchObject({ success: true });
    const diagnosticId = created.data!.id;
    expect(await diagnostics.updateDiagnostic(societyId, { id: diagnosticId, result: "B" })).toMatchObject({ success: true });
    expect(await pg.prisma.diagnostic.findUnique({ where: { id: diagnosticId } })).toMatchObject({ result: "B", buildingId });
    expect(await diagnostics.deleteDiagnostic(societyId, diagnosticId)).toMatchObject({ success: true });
    expect(await pg.prisma.diagnostic.findUnique({ where: { id: diagnosticId } })).toBeNull();
  });
});

describe.each(firms)("Relevés de la société %s", societyId => {
  it.each([
    { ref: "equilibre", debit: "125,30", credit: "125,30", balance: 0 },
    { ref: "acompte", debit: "1 000,00", credit: "750,01", balance: 249.99 },
    { ref: "avance", debit: "99,99", credit: "100,00", balance: -0.01 },
    { ref: "centime", debit: "10,11", credit: "10,10", balance: 0.01 },
  ])("importe et annule un relevé $ref", async ({ ref, debit, credit, balance }) => {
    const { id: tenantId } = await pg.prisma.tenant.create({ data: {
      societyId, entityType: "PERSONNE_PHYSIQUE", lastName: "Rivière",
      email: `${ref}-${societyId}@example.test`,
    } });
    const statement = { tenantId, lines: [
      { date: "2024-02-29", label: "Échéance", debit, credit: 0 },
      { date: "2024-03-01", label: "Virement", debit: 0, credit },
    ] };
    const check = async (target: number) => {
      expect(await tenants.computeTenantBalance(societyId, tenantId)).toBe(target);
      expect((await tenants.getTenantAccountStatement(societyId, tenantId))?.balance).toBe(target);
    };
    expect(await changes.previewTenantLedgerImport(societyId, statement)).toMatchObject({ success: true });
    await check(0);
    const result = await changes.importTenantLedgerStatement(societyId, statement);
    expect(result).toMatchObject({ success: true, data: { imported: 2 } });
    await check(balance);
    const undo = await changes.cancelTenantLedgerImport(societyId, {
      tenantId, batchId: result.data!.batchId,
    });
    expect(undo).toMatchObject({ success: true, data: { deleted: 2 } });
    await check(0);
  });
});

describe("Gestion parallèle de deux portefeuilles homonymes", () => {
  const propertyIds: Record<string, { buildingId: string; lotId: string }> = {};
  const portfolios = [
    { societyId: "Est", area: 42, rent: 720, other: "Ouest", otherRent: 930 },
    { societyId: "Ouest", area: 65, rent: 930, other: "Est", otherRent: 720 },
  ];
  beforeAll(async () => {
    const db = pg.prisma;
    for (const { societyId, area, rent } of portfolios) {
      await db.society.create({ data: {
        id: societyId, name: "Foncière " + societyId, ...address, legalForm: "SAS", taxRegime: "IS", vatRegime: "TVA",
      } });
      await db.userSociety.create({ data: { userId: "agent", societyId, role: "ADMIN_SOCIETE" } });
      const { id: buildingId } = await db.building.create({ data: { ...building, societyId } });
      const { id: lotId } = await db.lot.create({ data: { ...lot, area, buildingId } });
      propertyIds[societyId] = { buildingId, lotId };
      const tenantId = "client" + societyId;
      await db.tenant.create({ data: {
        id: tenantId, societyId, entityType: "PERSONNE_PHYSIQUE", firstName: "Lou", lastName: "Martin",
        email: societyId + "@example.test",
      } });
      expect(await changes.createManualDebit(societyId, {
        tenantId, amount: String(rent), dueDate: "2026-03-01", label: "Mars",
      })).toMatchObject({ success: true });
    }
  });

  for (const { societyId, other, area, rent, otherRent } of portfolios) {
    describe(societyId, () => {
      it("alterne trois fois les sélecteurs de locataires et les lots vacants", async () => {
        for (const current of [societyId, other, societyId]) {
          state.active = current;
          expect(ids(await tenants.getTenantsForSelect())).toEqual(["client" + current]);
          const response = await listVacant();
          expect(response.status).toBe(200);
          expect(ids((await response.json()).data)).toEqual([propertyIds[current].lotId]);
        }
      });

      it("retrouve le bon immeuble et la surface du lot 01", async () => {
        const page = await buildings.getBuildingsPaginated(societyId, { search: "Lilas" });
        expect(page).toMatchObject({ total: 1, data: [{ id: propertyIds[societyId].buildingId }] });
        expect(await lots.getLots(societyId)).toMatchObject([{ number: "01", area }]);
      });

      it("rapproche les relevés avant et après annulation d'un règlement", async () => {
        const tenantId = "client" + societyId;
        const check = async (target: number) => {
          for (const [firm, amount] of [[societyId, target], [other, otherRent]] as const) {
            expect(await tenants.computeTenantBalance(firm, "client" + firm)).toBe(amount);
            expect((await tenants.getTenantAccountStatement(firm, "client" + firm))?.balance).toBe(amount);
          }
        };
        await check(rent);
        const result = await changes.importTenantLedgerStatement(societyId, { tenantId, lines: [
          { date: "2026-03-02", label: "Virement mars", debit: 0, credit: rent },
        ] });
        expect(result).toMatchObject({ success: true, data: { imported: 1 } });
        await check(0);
        expect(await changes.cancelTenantLedgerImport(societyId, {
          tenantId, batchId: result.data!.batchId,
        })).toMatchObject({ success: true, data: { deleted: 1 } });
        await check(rent);
      });

      it.each([
        { label: "Frais", debit: 12.35, credit: 0, delta: 12.35 },
        { label: "Acompte", debit: 0, credit: 100, delta: -100 },
        { label: "Régularisation", debit: 0, credit: 1000, delta: -1000 },
      ])("importe le même relevé dans les deux sociétés puis annule séparément — $label",
        async ({ label, debit, credit, delta }) => {
          const lines = [{ date: "2026-03-20", label, debit, credit }];
          const submit = (firm: string) => changes.importTenantLedgerStatement(firm, {
            tenantId: "client" + firm, lines,
          });
          const check = async (local: number, remote: number) => {
            for (const [firm, balance] of [[societyId, local], [other, remote]] as const) {
              expect(await tenants.computeTenantBalance(firm, "client" + firm)).toBe(balance);
              expect((await tenants.getTenantAccountStatement(firm, "client" + firm))?.balance).toBe(balance);
            }
          };
          const first = await submit(societyId);
          expect(first).toMatchObject({ success: true, data: { imported: 1 } });
          const batchId = first.data!.batchId;
          const undo = (firm: string) => changes.cancelTenantLedgerImport(firm, {
            tenantId: "client" + firm, batchId,
          });
          await check(rent + delta, otherRent);
          expect(await submit(societyId)).toMatchObject({ success: false });
          expect(await submit(other)).toMatchObject({ success: true, data: { imported: 1, batchId } });
          await check(rent + delta, otherRent + delta);
          expect(await undo(societyId)).toMatchObject({ success: true, data: { deleted: 1 } });
          await check(rent, otherRent + delta);
          expect(await undo(other)).toMatchObject({ success: true, data: { deleted: 1 } });
          await check(rent, otherRent);
        });

      it("modifie la surface d’un seul lot 01 puis restaure la valeur d’origine", async () => {
        const id = propertyIds[societyId].lotId;
        const otherId = propertyIds[other].lotId;
        const original = await lots.getLotById(other, otherId);
        expect(original?.area).toBe(other === "Est" ? 42 : 65);
        try {
          expect(await lots.updateLot(societyId, { ...lot, id, area: 51.25 })).toMatchObject({ success: true });
          expect(await lots.getLotById(societyId, id)).toMatchObject({ area: 51.25 });
          expect(await lots.getLotById(other, otherId)).toMatchObject({ area: original!.area });
        } finally {
          expect(await lots.updateLot(societyId, { ...lot, id, area })).toMatchObject({ success: true });
        }
      });

      it("met à jour et retire les contacts homonymes séparément", async () => {
        const info = { name: "Camille", role: "Gestion", email: "camille@example.test" };
        const add = (firm: string) => changes.createTenantContact(firm, "client" + firm, info);
        const first = await add(societyId);
        const second = await add(other);
        expect(first.success && second.success).toBe(true);
        const id = first.data!.id;
        const otherId = second.data!.id;
        const read = (key: string) => pg.prisma.tenantContact.findUnique({ where: { id: key } });
        expect(await changes.updateTenantContact(societyId, id, { ...info, role: "Comptabilité" }))
          .toMatchObject({ success: true });
        expect(await read(id)).toMatchObject({ tenantId: "client" + societyId, role: "Comptabilité" });
        expect(await changes.deleteTenantContact(societyId, id)).toMatchObject({ success: true });
        expect(await read(id)).toBeNull();
        expect(await read(otherId)).toMatchObject({ tenantId: "client" + other, role: "Gestion" });
        expect(await changes.deleteTenantContact(other, otherId)).toMatchObject({ success: true });
      });

      it("conserve le DPE de l’autre immeuble lors du remplacement d’un diagnostic", async () => {
        const add = (firm: string) => diagnostics.createDiagnostic(firm, {
          buildingId: propertyIds[firm].buildingId, type: "DPE", performedAt: "2026-01-01",
        });
        const first = await add(societyId);
        const second = await add(other);
        expect(first.success && second.success).toBe(true);
        const id = first.data!.id;
        const otherId = second.data!.id;
        expect(await diagnostics.updateDiagnostic(societyId, { id, result: "B" })).toMatchObject({ success: true });
        expect(await diagnostics.updateDiagnostic(other, { id: otherId, result: "D" })).toMatchObject({ success: true });
        expect(await pg.prisma.diagnostic.findUnique({ where: { id } })).toMatchObject({ result: "B" });
        expect(await diagnostics.deleteDiagnostic(societyId, id)).toMatchObject({ success: true });
        expect(await pg.prisma.diagnostic.findUnique({ where: { id: otherId } }))
          .toMatchObject({ result: "D", buildingId: propertyIds[other].buildingId });
        expect(await diagnostics.deleteDiagnostic(other, otherId)).toMatchObject({ success: true });
      });

      it.each([0, 1, 2])("compte les places dans la société avec un plafond de %i", async maxUsers => {
        const reserve = (userId: string | null) => pg.prisma.$transaction(tx =>
          reserveSeatUnderLock(tx, { userId, societyId, seatLimit: { limited: true, maxUsers, message: "Complet" } }));
        await expect(reserve("agent")).resolves.toEqual({ alreadyMember: true });
        if (maxUsers > 1) await expect(reserve(null)).resolves.toEqual({ alreadyMember: false });
        else await expect(reserve(null)).rejects.toThrow(SeatLimitError);
      });
    });
  }
});

describe("Financement de deux sociétés", () => {
  const firms = [
    { societyId: "Nord", capital: 1200, other: "Sud", counterpart: 2400 },
    { societyId: "Sud", capital: 2400, other: "Nord", counterpart: 1200 },
  ];
  const accounts: Record<string, string> = {};
  const create = async (societyId: string, loanType: string, amount: number) => {
    const result = await financing.createLoan(societyId, {
      label: "Rénovation", lender: "Banque fictive", loanType, amount,
      durationMonths: 3, startDate: "2028-01-31",
      interestRate: loanType === "AMORTISSABLE" ? 0 : 12, insuranceRate: 0,
    });
    expect(result).toHaveProperty("data.id");
    return result.data!.id;
  };
  beforeAll(async () => {
    for (const { societyId } of firms) {
      await pg.prisma.society.create({ data: {
        id: societyId, name: "SCI " + societyId, ...address, legalForm: "SCI", taxRegime: "IS", vatRegime: "TVA",
      } });
      await pg.prisma.userSociety.create({ data: {
        societyId, userId: "agent", role: "GESTIONNAIRE", modulePermissions: { banque: ["read", "write", "delete"] },
      } });
      const account = await pg.prisma.accountingAccount.create({ data: {
        societyId, code: "615000", label: "Entretien", type: "6",
      } });
      accounts[societyId] = account.id;
    }
  });

  for (const { societyId, capital, other, counterpart } of firms) {
    describe(societyId, () => {
      it.each(["AMORTISSABLE", "IN_FINE", "OBLIGATION", "BULLET"])(
        "calcule, pointe et supprime un emprunt %s indépendamment de son homonyme", async type => {
          const id = await create(societyId, type, capital);
          const otherId = await create(other, type, counterpart);
          const read = () => financing.getLoanById(societyId, id);
          try {
            expect(ids(await financing.getLoans(societyId))).toEqual([id]);
            expect(ids(await financing.getLoansForDebtProfile(other))).toEqual([otherId]);
            const lines = (await read())!.amortizationLines;
            expect(lines.map(line => line.dueDate.toISOString().slice(0, 10))).toEqual(
              type === "BULLET" ? ["2028-04-30"] : ["2028-02-29", "2028-03-31", "2028-04-30"],
            );
            const monthly = capital / 3;
            expect(lines.map(line => line.principalPayment)).toEqual(
              type === "BULLET" ? [capital] : type === "AMORTISSABLE" ? [monthly, monthly, monthly] : [0, 0, capital],
            );
            expect(lines.reduce((sum, line) => sum + line.totalPayment, 0))
              .toBe(type === "AMORTISSABLE" ? capital : capital + capital * 3 / 100);
            expect(lines.at(-1)?.remainingBalance).toBe(0);
            for (const paid of [true, false]) {
              expect(await financing.markAmortizationLinePaid(societyId, lines[0].id, paid))
                .toMatchObject({ success: true });
              expect((await read())!.amortizationLines[0]).toMatchObject({
                isPaid: paid, paidAt: paid ? expect.any(Date) : null,
              });
              const untouched = await financing.getLoanById(other, otherId);
              expect(untouched!.amortizationLines[0]).toMatchObject({ isPaid: false, paidAt: null });
            }
          } finally {
            expect(await financing.deleteLoan(societyId, id)).toMatchObject({ success: true });
            expect(await financing.getLoans(societyId)).toEqual([]);
            expect(ids(await financing.getLoans(other))).toEqual([otherId]);
            expect(await financing.deleteLoan(other, otherId)).toMatchObject({ success: true });
          }
        });

      it.each(["APPORT", "RETRAIT"])("corrige puis annule un mouvement %s", async type => {
        const id = await create(societyId, "COMPTE_COURANT", capital);
        const otherId = await create(other, "COMPTE_COURANT", counterpart);
        const sign = type === "APPORT" ? 1 : -1;
        const check = async (amount: number) => {
          expect((await financing.getLoanById(societyId, id))?.currentBalance).toBe(capital + sign * amount);
          expect((await financing.getLoanMovements(societyId, id))[0].balanceAfter).toBe(capital + sign * amount);
          expect(await financing.getLoanMovements(other, otherId)).toMatchObject([{ balanceAfter: counterpart }]);
        };
        try {
          expect(await financing.getLoansForDebtProfile(societyId)).toEqual([]);
          const movement = { date: "2028-02-29", type, amount: 125.25 };
          const added = await financing.addLoanMovement(societyId, { ...movement, loanId: id });
          expect(added).toHaveProperty("data.id");
          const key = added.data!.id;
          await check(125.25);
          expect(await financing.updateLoanMovement(societyId, key, { ...movement, amount: 75.5 }))
            .toHaveProperty("data.id", key);
          await check(75.5);
          expect(await financing.deleteLoanMovement(societyId, key)).toMatchObject({ success: true });
          await check(0);
        } finally {
          await financing.deleteLoan(societyId, id);
          await financing.deleteLoan(other, otherId);
        }
      });

      it.each([null, 1, 12])("révise le budget du compte 615000, mois %s", async month => {
        const year = (societyId === "Nord" ? 2026 : 2029) + (month === null ? 0 : month === 1 ? 1 : 2);
        const save = (firm: string, budgetAmount: number) => financing.upsertBudgetLine(firm, {
          accountId: accounts[firm], year, month, budgetAmount, label: "Travaux",
        });
        const first = await save(societyId, capital);
        expect(first).toHaveProperty("data.id");
        expect(await save(other, counterpart)).toHaveProperty("data.id");
        expect(await save(societyId, capital + 45.25)).toHaveProperty("data.id", first.data!.id);
        for (const [firm, budgetAmount] of [[societyId, capital + 45.25], [other, counterpart]] as const) {
          expect(await financing.getBudgetLines(firm, year)).toMatchObject([{
            month, year, budgetAmount, account: { id: accounts[firm], code: "615000" },
          }]);
        }
      });
    });
  }
});

describe("Journaux de deux sociétés aux mêmes références comptables", () => {
  const firms = [
    { societyId: "Rive", amount: 100.25 },
    { societyId: "Parc", amount: 270.75 },
  ];
  const books: Record<string, { bank: string; rent: string; year: string }> = {};
  const entry = (firm: string, entryDate: string, piece: string, amount: number) => ({
    journalType: "BANQUE", entryDate, piece, label: "Loyer encaissé",
    lines: [
      { accountId: books[firm].bank, debit: amount, credit: 0 },
      { accountId: books[firm].rent, debit: 0, credit: amount },
    ],
  });
  beforeAll(async () => {
    const db = pg.prisma;
    for (const { societyId, amount } of firms) {
      await db.society.create({ data: {
        id: societyId, name: "SCI " + societyId, ...address, legalForm: "SCI", taxRegime: "IS", vatRegime: "TVA",
      } });
      await db.userSociety.create({ data: { societyId, userId: "agent", role: "COMPTABLE",
        modulePermissions: { comptabilite: ["read", "write", "delete"] },
      } });
      const account = (code: string, label: string) => db.accountingAccount.create({
        data: { societyId, code, label, type: code[0] },
      });
      const bank = await account("512000", "Banque");
      const rent = await account("706000", "Loyers");
      for (const year of [2026, 2027, 2028, 2029]) {
        const period = await db.fiscalYear.create({ data: {
          societyId, year, isClosed: year === 2026, startDate: new Date(year + "-01-01"), endDate: new Date(year + "-12-31"),
        } });
        if (year === 2028) books[societyId] = { bank: bank.id, rent: rent.id, year: period.id };
      }
      for (const [date, piece, value] of [
        ["2028-02-28", "BQ-01", amount], ["2028-02-29", "BQ-02", 10.01], ["2028-03-01", "BQ-03", 15.24],
      ] as const) {
        const result = await journal.createJournalEntry(societyId, entry(societyId, date, piece, value));
        expect(result).toMatchObject({ success: true });
        expect(await journal.validateJournalEntry(societyId, result.data!.id)).toMatchObject({ success: true });
      }
    }
  });

  for (const { societyId, amount } of firms) {
    describe(societyId, () => {
      it.each([
        { start: "2028-02-28", end: "2028-02-28", expected: amount },
        { start: "2028-02-29", end: "2028-02-29", expected: 10.01 },
        { start: "2028-02-28", end: "2028-02-29", expected: amount + 10.01 },
        { start: "2028-02-29", end: "2028-03-01", expected: 25.25 },
        { start: "2028-01-01", end: "2028-12-31", expected: amount + 25.25 },
      ])("équilibre la balance du $start au $end inclus", async ({ start, end, expected }) => {
        const result = await getBalance(societyId, { dateFrom: start, dateTo: end });
        expect(result.data).toMatchObject([
          { accountId: books[societyId].bank, totalDebit: expected, totalCredit: 0, soldeDebiteur: expected },
          { accountId: books[societyId].rent, totalDebit: 0, totalCredit: expected, soldeCrediteur: expected },
        ]);
      });

      it.each(["bank", "rent"] as const)("reporte le solde du compte %s entre trois pages", async key => {
        const accountId = books[societyId][key];
        const sign = key === "bank" ? 1 : -1;
        const totals = [amount, amount + 10.01, amount + 25.25];
        for (const [index, total] of totals.entries()) {
          const result = await getGrandLivre(societyId, {
            accountId, fiscalYearId: books[societyId].year, pageSize: 1, page: index + 1,
          });
          expect(result.data).toMatchObject({ total: 3, data: [{
            accountId, piece: "BQ-0" + (index + 1), status: "VALIDEE", solde: sign * total,
          }] });
        }
      });

      it.each(["BANQUE", "BQUE", "OD"])("filtre le grand livre avec le journal %s", async journalType => {
        const result = await getGrandLivre(societyId, { journalType, fiscalYearId: books[societyId].year });
        expect(result.data?.total).toBe(journalType === "OD" ? 0 : 6);
        for (const line of result.data!.data) expect(line.journalType).toBe("BQUE");
      });

      it.each([
        { date: "2025-12-31", message: "Aucun exercice" },
        { date: "2026-03-01", message: "exercice clôturé" },
        { date: "2029-01-01", message: "hors de l'exercice 2028" },
      ])("refuse la date comptable $date avec le motif attendu", async ({ date, message }) => {
        const input = entry(societyId, date, "HORS-PERIODE", amount);
        const result = await journal.createJournalEntry(societyId, {
          ...input, fiscalYearId: date === "2029-01-01" ? books[societyId].year : undefined,
        });
        expect(result).toMatchObject({ success: false, error: expect.stringContaining(message) });
        expect(await pg.prisma.journalEntry.count({ where: { societyId, piece: input.piece } })).toBe(0);
      });

      it("valide deux brouillons une seule fois puis conserve un troisième en cas de lot mixte", async () => {
        const create = async (piece: string) => {
          const result = await journal.createJournalEntry(societyId, entry(societyId, "2027-12-01", piece, amount));
          expect(result.success).toBe(true);
          return result.data!.id;
        };
        const first = await create("LOT-1");
        const second = await create("LOT-2");
        const last = await create("LOT-3");
        expect(await journal.validateJournalEntries(societyId, [first, second, first]))
          .toMatchObject({ success: true, data: { validated: 2 } });
        expect(await journal.validateJournalEntries(societyId, [first, last]))
          .toMatchObject({ success: false, error: expect.stringContaining("brouillon") });
        const rows = await pg.prisma.journalEntry.findMany({
          where: { societyId, id: { in: [first, second, last] } }, orderBy: { piece: "asc" },
          select: { status: true, isValidated: true },
        });
        expect(rows).toEqual([
          { status: "VALIDEE", isValidated: true }, { status: "VALIDEE", isValidated: true },
          { status: "BROUILLON", isValidated: false },
        ]);
      });

      it("refuse un écart d’un centime sans enregistrer la pièce", async () => {
        const input = entry(societyId, "2029-06-15", "ECART", 10);
        input.lines[1].credit = 10.01;
        expect(await journal.createJournalEntry(societyId, input)).toMatchObject({ success: false });
        expect(await pg.prisma.journalEntry.count({ where: { societyId, piece: "ECART" } })).toBe(0);
      });

      it("corrige puis retire un brouillon sans changer la balance de l’exercice précédent", async () => {
        const input = (value: number) => entry(societyId, "2029-01-02", "BQ-01", value);
        const draft = await journal.createJournalEntry(societyId, input(amount));
        expect(draft.success).toBe(true);
        const id = draft.data!.id;
        expect(await journal.updateJournalEntry(societyId, id, input(48.95))).toMatchObject({ success: true });
        const filters = { dateFrom: "2029-01-01", classe: "5" };
        expect((await getBalance(societyId, filters)).data).toMatchObject([{ totalDebit: 48.95 }]);
        expect(await journal.deleteJournalEntry(societyId, id)).toMatchObject({ success: true });
        expect((await getBalance(societyId, filters)).data).toEqual([]);
        expect((await getBalance(societyId, { fiscalYearId: books[societyId].year, classe: "5" })).data)
          .toMatchObject([{ totalDebit: amount + 25.25 }]);
      });
    });
  }
});
