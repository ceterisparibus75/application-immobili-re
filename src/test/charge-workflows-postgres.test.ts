/// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { createChargeProvision, updateChargeProvision, deleteChargeProvision } from "@/actions/chargeProvision";
import { getLeaseById } from "@/actions/lease-queries";
import type { InvoiceStatus } from "@/generated/prisma/client";
import * as changes from "@/actions/charge-mutations";
import * as queries from "@/actions/charge-queries";
import { getChargeBudgetSummary } from "@/actions/charge-budget";

const state = vi.hoisted(() => ({ prisma: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.prisma; } }));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "agent" } }) }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const firms = [
  { id: "Azur", other: "Corail", rate: 50, theoretical: 140 },
  { id: "Corail", other: "Azur", rate: 25, theoretical: 120 },
];
const categories = [
  { name: "Eau", nature: "RECUPERABLE", amount: 100, isPaid: true },
  { name: "Entretien", nature: "MIXTE", amount: 80, isPaid: false },
  { name: "Honoraires", nature: "PROPRIETAIRE", amount: 30, isPaid: true },
] as const;
const fixtures: Record<string, { buildingId: string; categoryIds: string[]; ids: string[] }> = {};
let pg: PgliteDatabase;
const input = (firm: string, index: number) => ({
  buildingId: fixtures[firm].buildingId, categoryId: fixtures[firm].categoryIds[index],
  description: "Facture " + categories[index].name, supplierName: "Services du Parc",
  amount: categories[index].amount, date: "2028-03-0" + (index + 1),
  periodStart: "2028-01-01", periodEnd: "2028-12-31", isPaid: categories[index].isPaid,
});

beforeAll(async () => {
  pg = await createPgliteDatabase();
  state.prisma = pg.prisma;
  await pg.db.exec("SET session_replication_role = origin");
  const db = pg.prisma;
  const address = { addressLine1: "2 rue Exemple", city: "Lyon", postalCode: "69001" };
  await db.user.create({ data: { id: "agent", email: "agent@example.test", passwordHash: "fixture" } });
  for (const { id, rate } of firms) {
    await db.society.create({ data: {
      id, name: "SCI " + id, ...address, legalForm: "SCI", taxRegime: "IS", vatRegime: "TVA",
    } });
    await db.userSociety.create({ data: {
      userId: "agent", societyId: id, role: "GESTIONNAIRE", modulePermissions: { baux: ["read"], charges: ["read", "write", "delete"] },
    } });
    const { id: buildingId } = await db.building.create({ data: {
      societyId: id, name: "Les Lilas", ...address, country: "France", buildingType: "BUREAU",
    } });
    const { id: tenantId } = await db.tenant.create({ data: {
      societyId: id, entityType: "PERSONNE_MORALE", companyName: "Atelier", email: id + "@example.test",
    } });
    for (const number of ["01", "02"]) {
      const { id: lotId } = await db.lot.create({ data: {
        buildingId, number, area: 50, lotType: "BUREAUX", status: number === "01" ? "OCCUPE" : "VACANT",
      } });
      if (number === "01") await db.lease.create({ data: {
        societyId: id, lotId, tenantId, leaseType: "COMMERCIAL_369", status: "EN_COURS",
        startDate: new Date("2025-01-01"), endDate: new Date("2033-12-31"),
        baseRentHT: 800, currentRentHT: 800, depositAmount: 1600,
      } });
    }
    const ids: string[] = [], categoryIds: string[] = [];
    fixtures[id] = { buildingId, categoryIds, ids };
    for (const [index, { name, nature }] of categories.entries()) {
      const category = await changes.createChargeCategory(id, {
        buildingId, name, nature, allocationMethod: "NB_LOTS",
        recoverableRate: nature === "MIXTE" ? rate : nature === "RECUPERABLE" ? 100 : 0,
      });
      expect(category).toMatchObject({ success: true });
      categoryIds.push(category.data!.id);
      const charge = await changes.createCharge(id, input(id, index));
      expect(charge).toMatchObject({ success: true });
      ids.push(charge.data!.id);
    }
  }
}, 240_000);
afterAll(async () => { await pg?.close(); });

describe.each(firms)("Charges de $id", ({ id, other, rate, theoretical }) => {
  const filters: { criteria: Parameters<typeof queries.getChargesPaginated>[1]; indices: number[] }[] = [
    { criteria: { filters: { isPaid: "true" } }, indices: [2, 0] },
    { criteria: { filters: { isPaid: "false" } }, indices: [1] },
    { criteria: { filters: { nature: "MIXTE" } }, indices: [1] },
    { criteria: { filters: { nature: "PROPRIETAIRE" } }, indices: [2] },
    { criteria: { filters: { nature: "RECUPERABLE" } }, indices: [0] },
    { criteria: { search: "entretien" }, indices: [1] },
    { criteria: { search: "services du parc" }, indices: [2, 1, 0] },
    { criteria: { search: "absent" }, indices: [] },
  ];
  it.each(filters)("filtre les factures pour $criteria", async ({ criteria, indices }) => {
    const result = await queries.getChargesPaginated(id, criteria);
    expect(result.total).toBe(indices.length);
    expect(result.data.map(row => row.id)).toEqual(indices.map(i => fixtures[id].ids[i]));
  });

  it.each(["asc", "desc"] as const)("pagine par montant en ordre %s", async sortOrder => {
    const rows = [];
    for (const page of [1, 2, 3]) {
      const result = await queries.getChargesPaginated(id, { page, pageSize: 2, sortBy: "amount", sortOrder });
      expect(result.total).toBe(3);
      expect(result.data).toHaveLength(page === 1 ? 2 : page === 2 ? 1 : 0);
      rows.push(...result.data.map(row => row.amount));
    }
    expect(rows).toEqual(sortOrder === "asc" ? [30, 80, 100] : [100, 80, 30]);
  });

  it.each([2027, 2028, 2029])("impute la part du seul lot occupé en %i", async year => {
    const result = await getChargeBudgetSummary(id, year);
    const total = year === 2028 ? theoretical : 0;
    expect(result.data?.totals).toMatchObject({
      theoreticalCharges: total, actualCharges: total / 2, totalProvisions: 0, balance: total ? -total / 2 : 0,
    });
    expect(result.data?.buildings).toMatchObject([{
      buildingId: fixtures[id].buildingId, lots: [{ number: "01", amount: total / 2 }, { number: "02", amount: 0 }],
    }]);
  });

  it("signale la seconde saisie sans enregistrer une quatrième facture", async () => {
    const result = await changes.createCharge(id, input(id, 0));
    expect(result).toMatchObject({ success: false, duplicate: { id: fixtures[id].ids[0] } });
    expect(await queries.getCharges(id)).toHaveLength(3);
  });

  it("corrige et supprime une charge temporaire sans modifier le budget voisin", async () => {
    const budget = async (firm: string) => (await getChargeBudgetSummary(firm, 2028)).data!.totals;
    const before = await budget(other);
    const result = await changes.createCharge(id, {
      ...input(id, 1), description: "Intervention", amount: 40, date: "2028-04-01",
    });
    expect(result.success).toBe(true);
    const key = result.data!.id;
    try {
      expect((await budget(id)).theoreticalCharges).toBe(theoretical + 40 * rate / 100);
      expect(await changes.updateCharge(id, { id: key, amount: 60, isPaid: true })).toMatchObject({ success: true });
      expect(await queries.getChargeById(id, key)).toMatchObject({ amount: 60, isPaid: true });
      expect((await budget(id)).theoreticalCharges).toBe(theoretical + 60 * rate / 100);
      expect(await budget(other)).toEqual(before);
    } finally {
      expect(await changes.deleteCharge(id, key)).toMatchObject({ success: true });
    }
    expect((await budget(id)).theoreticalCharges).toBe(theoretical);
  });

  it.each([0, 60, 100])("recalcule le budget avec un taux mixte de %i %%", async next => {
    const categoryId = fixtures[id].categoryIds[1];
    const totals = async (firm: string) => (await getChargeBudgetSummary(firm, 2028)).data!.totals;
    const before = await totals(other);
    try {
      expect(await changes.updateChargeCategory(id, { id: categoryId, recoverableRate: next }))
        .toMatchObject({ success: true });
      const expected = 100 + 80 * next / 100;
      expect(await totals(id)).toMatchObject({ theoreticalCharges: expected, actualCharges: expected / 2 });
      expect(await totals(other)).toEqual(before);
    } finally {
      expect(await changes.updateChargeCategory(id, { id: categoryId, recoverableRate: rate }))
        .toMatchObject({ success: true });
    }
    expect((await totals(id)).theoreticalCharges).toBe(theoretical);
  });

  it.each([
    { start: "2029-12-31", end: "2030-01-01", amount: 40, split: [20, 20] },
    { start: "2029-12-30", end: "2030-01-03", amount: 100, split: [40, 60] },
  ])("répartit la facture du $start au $end sur deux exercices", async ({ start, end, amount, split }) => {
    const result = await changes.createCharge(id, {
      ...input(id, 0), date: end, periodStart: start, periodEnd: end, amount,
    });
    expect(result.success).toBe(true);
    try {
      for (const [index, part] of split.entries()) {
        const year = 2029 + index;
        expect((await getChargeBudgetSummary(id, year)).data?.totals)
          .toMatchObject({ theoreticalCharges: part, actualCharges: part / 2 });
        expect((await getChargeBudgetSummary(other, year)).data?.totals.theoreticalCharges).toBe(0);
      }
    } finally {
      expect(await changes.deleteCharge(id, result.data!.id)).toMatchObject({ success: true });
    }
  });

  it("maintient deux modèles homonymes avec des taux distincts", async () => {
    const create = (firm: string, recoverableRate: number) => changes.createSocietyChargeCategory(firm, {
      name: "Entretien local", nature: "MIXTE", recoverableRate, allocationMethod: "SURFACE",
    });
    const first = await create(id, 30);
    const second = await create(other, 70);
    const local = async (firm: string) => (await queries.getSocietyChargeCategories(firm))
      .filter(row => row.name === "Entretien local");
    expect(await changes.updateSocietyChargeCategory(id, { id: first.data!.id, recoverableRate: 45 }))
      .toMatchObject({ success: true });
    expect(await local(id)).toMatchObject([{ recoverableRate: 45 }]);
    expect(await changes.deleteSocietyChargeCategory(id, first.data!.id)).toMatchObject({ success: true });
    expect(await local(id)).toEqual([]);
    expect(await local(other)).toMatchObject([{ id: second.data!.id, recoverableRate: 70 }]);
    expect(await changes.deleteSocietyChargeCategory(other, second.data!.id)).toMatchObject({ success: true });
  });
});

describe.each(firms)("Provisions du bail commercial de $id", ({ id, other, theoretical }) => {
  const lease = (societyId: string) => pg.prisma.lease.findFirstOrThrow({ where: { societyId } });
  const monthlyAmount = id === "Azur" ? 75 : 125;
  const terms = { label: "Entretien courant", monthlyAmount, vatRate: 20, startDate: "2028-01-01" };
  const create = async (firm: string, amount: number) => {
    const { id: leaseId, lotId } = await lease(firm);
    const result = await createChargeProvision(firm, { ...terms, monthlyAmount: amount, leaseId, lotId });
    expect(result).toMatchObject({ success: true });
    return result.data!.id;
  };
  const read = async (firm: string) => (await getLeaseById(firm, (await lease(firm)).id))!.chargeProvisions;
  const budget = async (firm: string, year = 2028) => (await getChargeBudgetSummary(firm, year)).data!.totals;

  it.each([0, 5.5, 20])("modifie une provision à %s %% de TVA puis la désactive et la réactive", async vatRate => {
    const key = await create(id, monthlyAmount);
    const second = await create(other, 50);
    try {
      expect(await read(id)).toMatchObject([{ id: key, monthlyAmount, isActive: true }]);
      for (const isActive of [false, true]) {
        const input = { ...terms, id: key, vatRate, monthlyAmount: 88.75, isActive, endDate: "2028-02-29" };
        expect(await updateChargeProvision(id, input)).toMatchObject({ success: true });
        expect(await read(id)).toMatchObject([{
          id: key, vatRate, isActive, monthlyAmount: 88.75, endDate: new Date("2028-02-29"),
        }]);
        expect(await read(other)).toMatchObject([{ id: second, monthlyAmount: 50, vatRate: 20, isActive: true }]);
        expect((await budget(id)).totalProvisions).toBe(0);
      }
    } finally {
      expect(await deleteChargeProvision(id, key)).toMatchObject({ success: true });
      expect(await deleteChargeProvision(other, second)).toMatchObject({ success: true });
    }
    expect(await read(id)).toEqual([]);
  });

  it.each([0, -1])("refuse un montant mensuel de %s sans créer de provision", async amount => {
    const { id: leaseId, lotId } = await lease(id);
    const result = await createChargeProvision(id, { ...terms, leaseId, lotId, monthlyAmount: amount });
    expect(result).toMatchObject({ success: false, error: expect.stringContaining("supérieur à 0") });
    expect(await read(id)).toEqual([]);
  });

  const issue = async (status: InvoiceStatus, start: string, end: string, creditNoteForId?: string) => {
    const { id: leaseId, tenantId } = await lease(id);
    const line = (label: string, amount: number) => ({
      label, quantity: 1, unitPrice: amount, totalHT: amount, vatRate: 20,
      totalVAT: amount / 5, totalTTC: amount * 6 / 5,
    });
    const lines = creditNoteForId
      ? [line("Avoir : Entretien courant", -25)]
      : [line("Loyer", 800), line("Entretien courant", monthlyAmount)];
    const totalHT = lines.reduce((sum, item) => sum + item.totalHT, 0);
    return pg.prisma.invoice.create({ data: {
      societyId: id, leaseId, tenantId, status, creditNoteForId,
      invoiceType: creditNoteForId ? "AVOIR" : "APPEL_LOYER",
      invoiceNumber: creditNoteForId ? "AV-01" : "AP-01",
      issueDate: new Date(start), dueDate: new Date(end), periodStart: new Date(start), periodEnd: new Date(end),
      totalHT, totalVAT: totalHT / 5, totalTTC: totalHT * 6 / 5, lines: { create: lines },
    } });
  };
  const remove = (invoiceId: string) => pg.prisma.invoice.delete({ where: { id: invoiceId } });

  it.each(["BROUILLON", "ANNULEE", "VALIDEE", "ENVOYEE", "PARTIELLEMENT_PAYE", "PAYE"] as const)(
    "calcule la provision appelée hors loyer et TVA pour le statut %s", async status => {
      const key = await create(id, monthlyAmount);
      const invoice = await issue(status, "2028-02-01", "2028-02-29");
      try {
        const expected = status === "BROUILLON" || status === "ANNULEE" ? 0 : monthlyAmount;
        expect(await budget(id)).toMatchObject({
          totalProvisions: expected, actualCharges: theoretical / 2, balance: expected - theoretical / 2,
        });
        expect((await budget(other)).totalProvisions).toBe(0);
      } finally {
        await remove(invoice.id);
        await deleteChargeProvision(id, key);
      }
    });

  it("répartit un appel du 31 décembre au 1er janvier sur deux exercices", async () => {
    const key = await create(id, monthlyAmount);
    const invoice = await issue("VALIDEE", "2028-12-31", "2029-01-01");
    try {
      for (const year of [2028, 2029]) {
        expect((await budget(id, year)).totalProvisions).toBe(monthlyAmount / 2);
        expect((await budget(other, year)).totalProvisions).toBe(0);
      }
    } finally {
      await remove(invoice.id);
      await deleteChargeProvision(id, key);
    }
  });

  it.each(["BROUILLON", "VALIDEE", "ANNULEE"] as const)("traite un avoir partiel %s", async status => {
    const key = await create(id, monthlyAmount);
    const invoice = await issue("VALIDEE", "2028-12-31", "2028-12-31");
    const credit = await issue(status, "2028-12-31", "2028-12-31", invoice.id);
    try {
      expect((await budget(id)).totalProvisions).toBe(status === "VALIDEE" ? monthlyAmount - 25 : monthlyAmount);
      expect((await budget(other)).totalProvisions).toBe(0);
    } finally {
      await remove(credit.id);
      await remove(invoice.id);
      await deleteChargeProvision(id, key);
    }
  });
});
