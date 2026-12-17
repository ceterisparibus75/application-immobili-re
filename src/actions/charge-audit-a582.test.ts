// Audit A582 à A586 (17/12/2026) : budget des charges, détail par locataire et
// approbation d'un budget de copropriété. Chaque scénario de l'audit est
// inversé : le défaut constaté ne doit plus se produire.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { UserRole } from "@/generated/prisma/client";
import { approveBudget } from "@/actions/copropriete";
import { getChargeBudgetSummary } from "@/actions/charge-budget";
import { getTenantChargeDetail } from "@/actions/charge-tenant-detail";
import { REGULARIZATION_LEASE_STATUSES, allocateCents, computeBuildingRegularization, sumCalledProvisions } from "@/actions/charge-shared";
import { parisMidnight } from "@/lib/accounting-dates";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));

const S = "society-1";
const B = "B";
const start = parisMidnight(2026, 1, 1);
const end = parisMidnight(2026, 12, 31);

type Reg = { leaseId: string; fiscalYear: number; isFinalized: boolean; totalCharges: number; totalProvisions: number; balance: number; periodStart?: Date; periodEnd?: Date; details?: unknown };

const person = (firstName: string, lastName: string) => ({ id: `t-${lastName}`, entityType: "PERSONNE_PHYSIQUE", firstName, lastName, companyName: null });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let lease: any;
let regs: Reg[];

/**
 * Évalue le périmètre des baux reçu par Prisma : statut, décompte finalisé
 * (`chargeRegularizations.some`), combinaisons AND / OR ; les autres critères
 * (société, lots, dates) sont supposés remplis.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function leaseMatches(where: any, l: any): boolean {
  if (!where || typeof where !== "object") return true;
  if (where.status?.in && !where.status.in.includes(l.status)) return false;
  if (where.chargeRegularizations?.some) {
    const some = where.chargeRegularizations.some;
    const ok = regs.some((r) => r.leaseId === l.id && (some.fiscalYear === undefined || r.fiscalYear === some.fiscalYear) && (some.isFinalized === undefined || r.isFinalized === some.isFinalized));
    if (!ok) return false;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  if (Array.isArray(where.AND) && !where.AND.every((w: any) => leaseMatches(w, l))) return false;
  if (Array.isArray(where.OR)) {
    // OR portant sur les lots : ignoré (toujours rempli) ; OR portant sur le statut : évalué.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const relevant = where.OR.filter((w: any) => "status" in w || "chargeRegularizations" in w);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (relevant.length > 0 && !relevant.some((w: any) => leaseMatches(w, l))) return false;
  }
  return true;
}

const budget = async () => {
  const r = await getChargeBudgetSummary(S, 2026, B);
  expect(r.success, r.success ? "" : r.error).toBe(true);
  return r.data!.totals;
};
const detail = async () => {
  const r = await getTenantChargeDetail(S, B, 2026);
  expect(r.success, r.success ? "" : r.error).toBe(true);
  return r.data!;
};

beforeEach(() => {
  mockAuthSession(UserRole.ADMIN_SOCIETE);
  lease = {
    id: "L",
    leaseType: "COMMERCIAL_369",
    status: "EN_COURS",
    startDate: new Date("2025-01-01"),
    entryDate: null,
    endDate: null,
    exitDate: null,
    lotId: "lot",
    leaseLots: [],
    amendments: [],
    lot: { id: "lot", number: "1", buildingId: B, building: { id: B } },
    tenantId: "new",
    tenant: person("Jean", "Nouveau"),
    tenantHistories: [],
    chargeProvisions: [{ label: "Provision sur charges" }],
  };
  regs = [];
  db.building.findMany.mockResolvedValue([{ id: B, name: "Est", city: "Paris" }] as never);
  db.lot.findMany.mockResolvedValue([{ id: "lot", area: 40, commonShares: 100, number: "1", buildingId: B }] as never);
  db.lease.findMany.mockImplementation((async ({ where }: { where: unknown }) => (leaseMatches(where, lease) ? [lease] : [])) as never);
  db.invoice.findMany.mockResolvedValue([]);
  db.chargeRegularization.findMany.mockImplementation((async () => regs) as never);
  db.charge.findMany.mockResolvedValue([]);
});
afterEach(() => vi.useRealTimers());

describe("A586 — approbation d'un budget de copropriété", () => {
  it("une seconde approbation est refusée : l'assemblée et la date de la première sont conservées", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const b: any = { id: "budget", coproprieteId: "copro", totalAmount: 12000, lines: [{ category: "Entretien", label: "Toiture", amount: 12000 }], status: "DRAFT" };
    db.coproBudget.findFirst.mockResolvedValue(b);
    // Écriture inconditionnelle (`update`) et conditionnelle (`updateMany` avec filtre de statut).
    db.coproBudget.update.mockImplementation((async ({ data }: { data: object }) => Object.assign(b, data)) as never);
    db.coproBudget.updateMany.mockImplementation((async ({ where, data }: { where: { status: string }; data: object }) => {
      // Écriture conditionnée au statut lu, comme PostgreSQL.
      if (where.status !== b.status) return { count: 0 };
      Object.assign(b, data);
      return { count: 1 };
    }) as never);
    db.coproAssembly.findFirst.mockImplementation((async ({ where }: { where: { id: string } }) => ({ id: where.id, coproprieteId: "copro", status: "COMPLETED" })) as never);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-01T10:00:00Z"));
    expect((await approveBudget(S, b.id, "AG1")).success).toBe(true);
    expect(b.approvedByAssemblyId).toBe("AG1");

    vi.setSystemTime(new Date("2026-04-01T10:00:00Z"));
    const second = await approveBudget(S, b.id, "AG2");
    expect(second.success).toBe(false);
    expect(second.error).toMatch(/déjà approuvé/);
    expect(b.approvedByAssemblyId).toBe("AG1");
    expect(b.approvedAt.toISOString().slice(0, 10)).toBe("2026-03-01");
    // La première écriture était bien conditionnée au statut lu (brouillon).
    expect(db.coproBudget.updateMany).toHaveBeenCalledTimes(1);
    expect(db.coproBudget.updateMany.mock.calls[0]![0]).toMatchObject({ where: { id: "budget", status: "DRAFT" } });
  });
});

describe("A583 — bail en contentieux", () => {
  it("le bail en contentieux reste au budget et au détail avec son décompte finalisé", async () => {
    regs = [{ leaseId: "L", fiscalYear: 2026, isFinalized: true, totalCharges: 1500, totalProvisions: 1200, balance: 300 }];
    expect((await budget()).totalProvisions).toBe(1200);
    expect(await detail()).toHaveLength(1);

    lease.status = "CONTENTIEUX";
    expect(REGULARIZATION_LEASE_STATUSES).toContain(lease.status);
    expect((await budget()).totalProvisions).toBe(1200);
    expect(await detail()).toMatchObject([{ totalProvisions: 1200, totalChargesAllocated: 1500, balance: 300 }]);
  });

  it("un décompte finalisé est conservé même si le statut du bail a changé depuis la clôture", async () => {
    regs = [{ leaseId: "L", fiscalYear: 2026, isFinalized: true, totalCharges: 1500, totalProvisions: 1200, balance: 300 }];
    lease.status = "EN_NEGOCIATION";
    expect((await budget()).totalProvisions).toBe(1200);
    expect(await detail()).toMatchObject([{ totalProvisions: 1200, balance: 300 }]);
  });

  it("le budget et le détail retiennent les mêmes statuts que la régularisation", async () => {
    await budget();
    await detail();
    for (const call of db.lease.findMany.mock.calls) {
      const text = JSON.stringify(call[0]);
      for (const status of REGULARIZATION_LEASE_STATUSES) expect(text).toContain(status);
      expect(text).toContain("\"deletedAt\":null");
    }
  });
});

describe("A582 — titulaires de la période dans le détail", () => {
  it("le décompte 2026 est affiché sous le nom du titulaire de 2026, pas du successeur arrivé en 2027", async () => {
    lease.tenantHistories = [
      { tenantId: "old", startDate: new Date("2025-01-01"), endDate: new Date("2027-01-01"), tenant: person("Paul", "Ancien") },
      { tenantId: "new", startDate: new Date("2027-01-01"), endDate: null, tenant: person("Jean", "Nouveau") },
    ];
    regs = [{ leaseId: "L", fiscalYear: 2026, isFinalized: true, totalCharges: 1500, totalProvisions: 1200, balance: 300 }];
    const rows = await detail();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tenantName: "Paul Ancien", balance: 300, totalProvisions: 1200, totalChargesAllocated: 1500 });
    expect(rows.map((r) => r.tenantName)).not.toContain("Jean Nouveau");
  });

  it("bail partagé dans l'année : une ligne par titulaire avec sa part (181 j. puis 184 j.)", async () => {
    lease.tenantHistories = [
      { tenantId: "old", startDate: new Date("2025-01-01"), endDate: new Date("2026-07-01"), tenant: person("Paul", "Ancien") },
      { tenantId: "new", startDate: new Date("2026-07-01"), endDate: null, tenant: person("Jean", "Nouveau") },
    ];
    regs = [{ leaseId: "L", fiscalYear: 2026, isFinalized: true, totalCharges: 3650, totalProvisions: 3285, balance: 365 }];
    const rows = await detail();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ tenantName: "Paul Ancien", totalChargesAllocated: 1810, balance: 181, totalProvisions: 1629 });
    expect(rows[1]).toMatchObject({ tenantName: "Jean Nouveau", totalChargesAllocated: 1840, balance: 184, totalProvisions: 1656 });
    expect(new Set(rows.map((r) => r.rowKey)).size).toBe(2);
    expect(rows.reduce((s, r) => s + r.balance, 0)).toBe(365);
  });
});

describe("A584 — appel du 31 décembre", () => {
  const callOn = (iso: string, amount: number) => {
    const date = new Date(iso);
    return { leaseId: "L", periodStart: date, periodEnd: date, invoiceType: "APPEL_LOYER", status: "EN_ATTENTE", lines: [{ label: "Provision sur charges", totalHT: amount }] };
  };
  const withBounds = (invoices: Array<ReturnType<typeof callOn>>) =>
    db.invoice.findMany.mockImplementation((async ({ where }: { where: { periodStart: { lte: Date }; periodEnd: { gte: Date } } }) =>
      invoices.filter((inv) => inv.periodStart <= where.periodStart.lte && inv.periodEnd >= where.periodEnd.gte)) as never);

  it("la provision appelée pour le seul 31/12 (minuit UTC) compte au budget et au détail", async () => {
    const invoice = callOn("2026-12-31T00:00:00Z", 35);
    withBounds([invoice]);
    expect(sumCalledProvisions([invoice], ["Provision sur charges"], start, end)).toBe(35);
    expect((await budget()).totalProvisions).toBe(35);
    expect((await detail())[0]!.totalProvisions).toBe(35);
  });

  it("l'appel du 1er janvier suivant (minuit UTC ou minuit Paris) ne compte pas dans l'exercice", async () => {
    withBounds([callOn("2027-01-01T00:00:00Z", 40), callOn("2026-12-31T23:00:00Z", 50), callOn("2025-12-31T00:00:00Z", 60)]);
    expect((await budget()).totalProvisions).toBe(0);
    expect((await detail())[0]!.totalProvisions).toBe(0);
  });
});

describe("A585 — part récupérable du budget", () => {
  const charge = (name: string, amount: number, extra: object = {}) => ({
    categoryId: name, buildingId: B, amount, periodStart: start, periodEnd: end, date: start,
    category: { id: name, name, nature: "RECUPERABLE", recoverableRate: 100, allocationMethod: "NB_LOTS", allocationKeys: [], ...extra },
  });

  it("taxe foncière d'un immeuble loué à 100 % en habitation : 0 € récupérable au budget, comme à la régularisation", async () => {
    lease.leaseType = "HABITATION";
    const tf = charge("Taxe foncière", 2400);
    db.charge.findMany.mockResolvedValue([tf] as never);
    const out = computeBuildingRegularization({ periodStart: start, periodEnd: end, buildingLots: [{ id: "lot", area: 40, commonShares: 100 }], leases: [{ ...lease, lotIds: ["lot"], calledProvisions: 0 }], charges: [tf] });
    expect(out.results[0]!.totalCharges).toBe(0);
    const r = await getChargeBudgetSummary(S, 2026, B);
    expect(r.data!.totals.actualCharges).toBe(0);
    expect(r.data!.buildings[0]!.theoreticalCharges).toBe(2400);
    expect(r.data!.buildings[0]!.warnings.join(" ")).toMatch(/taxe foncière/i);
  });

  it("la TEOM reste récupérable sur l'habitation, la taxe foncière sur un bail commercial", async () => {
    lease.leaseType = "HABITATION";
    db.charge.findMany.mockResolvedValue([charge("TEOM", 300), charge("Taxe foncière", 2400)] as never);
    expect((await budget()).actualCharges).toBe(300);
    lease.leaseType = "COMMERCIAL_369";
    expect((await budget()).actualCharges).toBe(2700);
  });

  it("lot vacant : sa part n'est pas imputable aux locataires (part théorique distincte)", async () => {
    db.lot.findMany.mockResolvedValue([
      { id: "lot", area: 40, commonShares: 100, number: "1", buildingId: B },
      { id: "lot2", area: 40, commonShares: 100, number: "2", buildingId: B },
    ] as never);
    db.charge.findMany.mockResolvedValue([charge("Entretien", 1000)] as never);
    const r = await getChargeBudgetSummary(S, 2026, B);
    expect(r.data!.buildings[0]).toMatchObject({ actualCharges: 500, theoreticalCharges: 1000 });
  });
});

describe("Relecture R17 — budget et détail identiques", () => {
  const charge = (name: string, amount: number, extra: object = {}) => ({
    categoryId: name, buildingId: B, amount, periodStart: start, periodEnd: end, date: start,
    category: { id: name, name, nature: "RECUPERABLE", recoverableRate: 100, allocationMethod: "NB_LOTS", allocationKeys: [], ...extra },
  });

  it("catégorie au compteur sans clé : imputée à personne au budget (la régularisation la refuse), avertissement exact", async () => {
    db.charge.findMany.mockResolvedValue([charge("Eau", 1000, { allocationMethod: "COMPTEUR" }), charge("Entretien", 200)] as never);
    const r = await getChargeBudgetSummary(S, 2026, B);
    expect(r.data!.buildings[0]).toMatchObject({ actualCharges: 200, theoreticalCharges: 1200 });
    expect(r.data!.buildings[0]!.warnings.join(" ")).toMatch(/Clé de répartition requise pour : Eau/);
  });

  it("décompte finalisé : le budget reprend les charges du décompte, même après correction d'une charge", async () => {
    regs = [{ leaseId: "L", fiscalYear: 2026, isFinalized: true, totalCharges: 1500, totalProvisions: 1200, balance: 300 }];
    db.charge.findMany.mockResolvedValue([charge("Entretien", 2000)] as never);
    const totals = await budget();
    const rows = await detail();
    expect(totals).toMatchObject({ actualCharges: 1500, totalProvisions: 1200, balance: -300 });
    expect(rows.reduce((s, r) => s + r.totalChargesAllocated, 0)).toBe(totals.actualCharges);
    expect(rows.reduce((s, r) => s + r.totalProvisions, 0)).toBe(totals.totalProvisions);
  });

  it("bail dont seul un lot secondaire est dans l'immeuble : même part au budget et au détail, provisions sur l'immeuble principal", async () => {
    lease.lotId = "autre";
    lease.lot = { id: "autre", number: "9", buildingId: "A", building: { id: "A" } };
    lease.leaseLots = [{ lotId: "lot" }];
    regs = [{
      leaseId: "L", fiscalYear: 2026, isFinalized: true, totalCharges: 900, totalProvisions: 1200, balance: -300,
      details: { buildings: [{ buildingId: "A", totalCharges: 600 }, { buildingId: B, totalCharges: 300 }] },
    }];
    const totals = await budget();
    const rows = await detail();
    expect(totals).toMatchObject({ actualCharges: 300, totalProvisions: 0 });
    expect(rows).toMatchObject([{ secondaryBuilding: true, totalChargesAllocated: 300, totalProvisions: 0 }]);
  });

  it("les avertissements du budget nomment le locataire", async () => {
    lease.leaseType = "HABITATION";
    db.charge.findMany.mockResolvedValue([charge("Taxe foncière", 2400)] as never);
    const r = await getChargeBudgetSummary(S, 2026, B);
    expect(r.data!.buildings[0]!.warnings.join(" ")).toContain("Jean Nouveau");
  });
});

describe("Décision « immeuble de lancement » (17/12/2026)", () => {
  it("ancien décompte sans détail par immeuble, lancé depuis l'immeuble du lot secondaire : compté sur cet immeuble", async () => {
    lease.lotId = "autre";
    lease.lot = { id: "autre", number: "9", buildingId: "A", building: { id: "A" } };
    lease.leaseLots = [{ lotId: "lot" }];
    regs = [{ leaseId: "L", fiscalYear: 2026, isFinalized: true, totalCharges: 300, totalProvisions: 1200, balance: -900, details: { buildingId: B } }];
    expect((await budget()).actualCharges).toBe(300);
    expect(await detail()).toMatchObject([{ secondaryBuilding: true, totalChargesAllocated: 300 }]);
  });

  it("sans immeuble de lancement enregistré : repli sur l'immeuble du lot principal", async () => {
    lease.lotId = "autre";
    lease.lot = { id: "autre", number: "9", buildingId: "A", building: { id: "A" } };
    lease.leaseLots = [{ lotId: "lot" }];
    regs = [{ leaseId: "L", fiscalYear: 2026, isFinalized: true, totalCharges: 300, totalProvisions: 1200, balance: -900 }];
    expect((await budget()).actualCharges).toBe(0);
  });
});

describe("Décision « provisions réelles » (17/12/2026) — bail partagé", () => {
  const monthCall = (tenantId: string, month: number, amount: number) => ({
    leaseId: "L", tenantId,
    periodStart: parisMidnight(2026, month, 1),
    periodEnd: parisMidnight(2026, month, new Date(Date.UTC(2026, month, 0)).getUTCDate()),
    lines: [{ label: "Provision sur charges", totalHT: amount }],
  });
  beforeEach(() => {
    lease.tenantHistories = [
      { tenantId: "old", startDate: new Date("2025-01-01"), endDate: new Date("2026-07-01"), tenant: person("Paul", "Ancien") },
      { tenantId: "new", startDate: new Date("2026-07-01"), endDate: null, tenant: person("Jeanne", "Nouvelle") },
    ];
    const calls = [
      ...[1, 2, 3, 4, 5, 6].map((m) => monthCall("old", m, 150)),
      ...[7, 8, 9, 10, 11, 12].map((m) => monthCall("new", m, 50)),
    ];
    db.invoice.findMany.mockResolvedValue(calls as never);
  });

  it("sans décompte : provisions réellement appelées à chacun (900 € et 300 €), pas le prorata des jours", async () => {
    const rows = await detail();
    expect(rows).toMatchObject([
      { tenantName: "Paul Ancien", totalProvisions: 900 },
      { tenantName: "Jeanne Nouvelle", totalProvisions: 300 },
    ]);
  });

  it("décompte provisoire : charges au prorata des jours, provisions réelles, solde = charges − provisions par titulaire", async () => {
    regs = [{ leaseId: "L", fiscalYear: 2026, isFinalized: false, totalCharges: 3650, totalProvisions: 1200, balance: 2450 }];
    const rows = await detail();
    expect(rows).toMatchObject([
      { totalChargesAllocated: 1810, totalProvisions: 900, balance: 910 },
      { totalChargesAllocated: 1840, totalProvisions: 300, balance: 1540 },
    ]);
  });

  it("décompte finalisé : total des provisions du décompte réparti selon les appels réels ; la facture de régularisation reste aux jours", async () => {
    regs = [{ leaseId: "L", fiscalYear: 2026, isFinalized: true, totalCharges: 3650, totalProvisions: 1200, balance: 2450 }];
    const rows = await detail();
    expect(rows).toMatchObject([
      { totalChargesAllocated: 1810, totalProvisions: 900, balance: 910 },
      { totalChargesAllocated: 1840, totalProvisions: 300, balance: 1540 },
    ]);
    expect(rows.reduce((s, r) => s + r.balance, 0)).toBe(2450);
    // La facturation de la régularisation n'est pas modifiée : solde réparti aux jours (181 / 184).
    const { regularizationHolderShares } = await import("@/lib/regularization-holders");
    const shares = regularizationHolderShares({ balance: 2450, periodStart: start, periodEnd: end, lease });
    expect(shares.map((h) => h.amount)).toEqual([1214.93, 1235.07]);
  });
});

describe("Décision « deux colonnes » (17/12/2026) — provisions réglées", () => {
  const call = (tenantId: string, month: number, amount: number, paid: number[]) => ({
    id: `inv-${tenantId}-${month}`, leaseId: "L", tenantId, invoiceType: "LOYER", creditNoteForId: null,
    periodStart: parisMidnight(2026, month, 1),
    periodEnd: parisMidnight(2026, month, new Date(Date.UTC(2026, month, 0)).getUTCDate()),
    // Appel de 600 € TTC dont 100 € de provision : un règlement est imputé à tout l'appel.
    lines: [{ label: "Loyer", totalHT: 600 - amount }, { label: "Provision sur charges", totalHT: amount }],
    totalTTC: 600, isThirdPartyManaged: false, expectedNetAmount: null,
    payments: paid.map((a) => ({ amount: a })), creditNotes: [],
  });

  it("règlement partiel et appel impayé : provisions réglées au prorata de l'appel réglé ; le solde reste sur les provisions appelées", async () => {
    lease.tenantHistories = [];
    db.invoice.findMany.mockResolvedValue([
      call("new", 1, 100, [600]), // réglé en entier → 100 €
      call("new", 2, 100, [200, 100]), // réglé pour moitié → 50 €
      call("new", 3, 100, []), // impayé → 0 €
    ] as never);
    regs = [{ leaseId: "L", fiscalYear: 2026, isFinalized: false, totalCharges: 500, totalProvisions: 300, balance: 200 }];
    const rows = await detail();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ totalProvisions: 300, paidProvisions: 150, balance: 200 });
  });

  it("bail partagé : provisions réglées rattachées au titulaire à qui l'appel a été adressé", async () => {
    lease.tenantHistories = [
      { tenantId: "old", startDate: new Date("2025-01-01"), endDate: new Date("2026-07-01"), tenant: person("Paul", "Ancien") },
      { tenantId: "new", startDate: new Date("2026-07-01"), endDate: null, tenant: person("Jeanne", "Nouvelle") },
    ];
    db.invoice.findMany.mockResolvedValue([call("old", 3, 100, [300]), call("new", 9, 100, [])] as never);
    const rows = await detail();
    expect(rows).toMatchObject([
      { tenantName: "Paul Ancien", totalProvisions: 100, paidProvisions: 50 },
      { tenantName: "Jeanne Nouvelle", totalProvisions: 100, paidProvisions: 0 },
    ]);
  });

  it("bail géré par un mandataire : relevé égal au net (552 € sur 600 € TTC) → appel réglé en entier, 100 € de provisions réglées", async () => {
    db.invoice.findMany.mockResolvedValue([
      { ...call("new", 1, 100, [552]), isThirdPartyManaged: true, expectedNetAmount: 552 },
      { ...call("new", 2, 100, [276]), isThirdPartyManaged: true, expectedNetAmount: 552 }, // moitié du net → 50 €
      { ...call("new", 3, 100, [300]), isThirdPartyManaged: true, expectedNetAmount: null }, // net non renseigné : TTC → 50 €
    ] as never);
    const rows = await detail();
    expect(rows[0]).toMatchObject({ totalProvisions: 300, paidProvisions: 200 });
  });

  it("appels sans montant ni règlement chargés : provisions réglées à 0, jamais NaN", async () => {
    db.invoice.findMany.mockResolvedValue([{ leaseId: "L", tenantId: "new", periodStart: parisMidnight(2026, 1, 1), periodEnd: parisMidnight(2026, 1, 31), lines: [{ label: "Provision sur charges", totalHT: 100 }] }] as never);
    const rows = await detail();
    expect(rows[0]!.paidProvisions).toBe(0);
  });
});

describe("Centime des titulaires (relecture R20)", () => {
  it("appels décalés du 15 au 14 : plus grands restes sur poids normalisés : 100,65 × 67,742 / 100,645 = 67,745 et 32,905 → 67,75 + 32,90", async () => {
    lease.tenantHistories = [
      { tenantId: "old", startDate: new Date("2025-01-01"), endDate: new Date("2026-07-01"), tenant: person("Paul", "Ancien") },
      { tenantId: "new", startDate: new Date("2026-07-01"), endDate: null, tenant: person("Jeanne", "Nouvelle") },
    ];
    const call = (tenantId: string, ps: Date, pe: Date, amount: number) => ({ leaseId: "L", tenantId, periodStart: ps, periodEnd: pe, lines: [{ label: "Provision sur charges", totalHT: amount }] });
    const calls = [
      call("old", parisMidnight(2025, 12, 15), parisMidnight(2026, 1, 14), 150),
      call("new", parisMidnight(2026, 12, 15), parisMidnight(2027, 1, 14), 60),
    ];
    db.invoice.findMany.mockResolvedValue(calls as never);
    const total = sumCalledProvisions(calls as never, ["Provision sur charges"], start, end);
    expect(total).toBe(100.65);
    const rows = await detail();
    expect(rows.map((r) => r.totalProvisions)).toEqual([67.75, 32.9]);
    expect(Math.round(rows.reduce((s, r) => s + r.totalProvisions, 0) * 100) / 100).toBe(total);
  });
});

describe("allocateCents — méthode des plus grands restes", () => {
  it("le centime va au plus grand reste, pas au dernier titulaire", () => {
    // 10 € en trois parts égales : 3,34 + 3,33 + 3,33 (l'ancienne méthode donnait 3,33 + 3,33 + 3,34).
    expect(allocateCents(10, [1, 1, 1], [0, 0, 0])).toEqual([3.34, 3.33, 3.33]);
    // 1 € selon 0,333 / 0,667 : 0,33 + 0,67.
    expect(allocateCents(1, [0.333, 0.667], [1, 1])).toEqual([0.33, 0.67]);
  });
  it("poids nuls : répartition aux jours ; jours nuls : tout au dernier ; poids négatif compté pour 0", () => {
    expect(allocateCents(100, [0, 0], [181, 184])).toEqual([49.59, 50.41]);
    expect(allocateCents(100, [0, 0], [0, 0])).toEqual([0, 100]);
    expect(allocateCents(100, [-20, 120], [1, 1])).toEqual([0, 100]);
    expect(allocateCents(-30, [1, 2], [1, 1])).toEqual([-10, -20]);
  });
});
