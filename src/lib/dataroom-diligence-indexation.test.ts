import { beforeEach, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { auditIndexations } from "./dataroom-diligence-indexation";
import { indexationDetail, indexationMetrics } from "./dataroom-diligence-report";
import { diligencePdf } from "./dataroom-diligence-pdf";
import { readPdfPages } from "./document-fulltext";
import type { Prisma } from "@/generated/prisma/client";

const now = new Date("2026-12-08T12:00:00Z");
const base = {
  id: "l1",
  societyId: "s",
  leaseNumber: "BAIL-123",
  leaseType: "COMMERCIAL_369",
  status: "EN_COURS",
  indexType: "ILC",
  baseIndexValue: 100,
  baseIndexQuarter: "T1 2023",
  initialIndexValue: 100,
  initialIndexQuarter: "T1 2023",
  currentRentHT: 1000,
  baseRentHT: 1000,
  startDate: new Date("2023-07-01"),
  revisionFrequency: 12,
  revisionDateBasis: "DATE_SIGNATURE",
  paymentFrequency: "TRIMESTRIEL",
  lot: { number: "1", dpeClass: "A", building: { name: "Maison", postalCode: "75003", diagnostics: [] } },
  rentRevisions: [],
  amendments: [],
  rentSteps: [],
  tenant: { lastName: "Strictement confidentiel" },
};
const indices = [100, 102, 105, 108].map((value, i) => ({
  quarter: 1,
  year: 2023 + i,
  value,
  releasedAt: null,
}));
beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.inseeIndex.findMany.mockResolvedValue(indices as never);
});
async function run(leases: unknown[], ids = ["l1"], property = true) {
  prismaMock.lease.findMany.mockResolvedValue(leases as never);
  return auditIndexations(prismaMock as unknown as Prisma.TransactionClient, "s", ids, property, now);
}
it.each(["IRL", "ILAT", "ILC", "ICC"])(
  "calcule l’écart %s une seule fois par bail, en HT annuel",
  async (indexType) => {
    const lease = { ...base, indexType };
    const r = await run([lease, lease], ["l1", "l1"]);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({
      actual: 1000,
      expected: 1080,
      annualHT: 320,
      due: true,
      lastDue: "2026-07-01",
    });
    expect(r.annualHT).toBe(320);
    expect(r.positive).toBe(320);
    expect(r.negative).toBe(0);
    expect(prismaMock.inseeIndex.findMany).toHaveBeenCalledOnce();
    expect(prismaMock.lease.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          societyId: "s",
          deletedAt: null,
          id: { in: ["l1"] },
          tenant: { societyId: "s", deletedAt: null },
        }),
      }),
    );
    expect(JSON.stringify(r)).not.toContain("Strictement confidentiel");
  },
);
it("n’attribue aucun gain à un indice absent, ni aux autres sociétés et baux non liés", async () => {
  prismaMock.inseeIndex.findMany.mockResolvedValue(indices.slice(0, 3) as never);
  const r = await run(
    [base, { ...base, id: "absent" }, { ...base, id: "autre", societyId: "X" }],
    ["l1", "autre"],
    false,
  );
  expect(r.rows).toHaveLength(1);
  expect(r.rows[0]).toMatchObject({ incomplete: true, asset: null, expected: null, annualHT: null });
  expect(r.annualHT).toBeNull();
  expect(indexationDetail(r.rows[0]).join(" ")).toContain("T1 2026");
  expect(indexationMetrics(r).at(-1)?.value).toBe("Non chiffré");
});
it("distingue la révision validée future de la dernière hausse appliquée", async () => {
  const revision = {
    id: "r1",
    status: "VALIDEE",
    scheduledDate: new Date("2024-07-01"),
    effectiveDate: new Date("2024-08-01"),
    previousRentHT: 1000,
    newRentHT: 1020,
    newIndexValue: 102,
    referenceQuarter: 1,
    referenceYear: 2024,
  };
  const future = {
    ...revision,
    id: "r2",
    scheduledDate: new Date("2026-07-01"),
    effectiveDate: new Date("2027-01-01"),
    previousRentHT: 1020,
    newRentHT: 1080,
    newIndexValue: 108,
    referenceYear: 2026,
  };
  const r = await run([
    {
      ...base,
      currentRentHT: 1080,
      baseIndexQuarter: "T1 2026",
      baseIndexValue: 108,
      rentRevisions: [future, revision],
    },
  ]);
  expect(r.rows[0]).toMatchObject({
    lastScheduled: "2024-07-01",
    lastEffective: "2024-08-01",
    actual: 1020,
    future: "2027-01-01",
    futureRent: 1080,
    annualHT: null,
    recoverableAnnualHT: null,
    lostAnnualHT: null,
  });
  expect(r).toMatchObject({ measured: 0, annualHT: null, recoverableAnnualHT: null, lostAnnualHT: null });
});
it("suspend le chiffrage d’une proposition en attente même si le moteur ne vérifie pas encore le DPE", async () => {
  const pending = {
    id: "p",
    status: "PROPOSEE",
    scheduledDate: new Date("2026-07-01"),
    effectiveDate: new Date("2026-12-01"),
    previousRentHT: 1000,
    newRentHT: 1028.57,
  };
  const r = await run([{
    ...base,
    leaseType: "HABITATION",
    indexType: "IRL",
    lot: { ...base.lot, dpeClass: "F" },
    rentRevisions: [pending],
  }]);
  expect(r.rows[0]).toMatchObject({
    state: "Validation en attente",
    actual: 1000,
    pendingRent: 1028.57,
    annualHT: null,
    recoverableAnnualHT: null,
    lostAnnualHT: null,
  });
  expect(r).toMatchObject({ measured: 0, annualHT: null, recoverableAnnualHT: null, lostAnnualHT: null });
});
it("isole la part non récupérable du différentiel théorique en habitation", async () => {
  const r = await run([{ ...base, leaseType: "HABITATION", indexType: "IRL" }]);
  const figures = { annualHT: 320, recoverableAnnualHT: 114.28, lostAnnualHT: 205.72 };
  expect(r.rows[0]).toMatchObject(figures);
  expect(r).toMatchObject(figures);
});
it("sépare les écarts négatifs et positifs sans additionner les échéances successives", async () => {
  const r = await run(
    [base, { ...base, id: "l2", currentRentHT: 1100 }, { ...base, id: "l3", indexType: null }],
    ["l1", "l2", "l3"],
  );
  expect(r).toMatchObject({
    active: 3,
    unindexed: 1,
    measured: 2,
    positive: 320,
    negative: -80,
    annualHT: 240,
  });
  expect(prismaMock.inseeIndex.findMany).toHaveBeenCalledOnce();
});
it("restitue au PDF le bail, le loyer et l’écart sans identité ni identifiant technique", async () => {
  const indexation = await run([base]);
  const bytes = await diligencePdf({
    name: "Vente",
    date: now.toISOString(),
    template: "Vente",
    leases: true,
    property: true,
    checks: [],
    matched: 0,
    pieces: [],
    compared: 0,
    indexation,
  });
  const text = (await readPdfPages(Buffer.from(bytes), 18000)).join(" ");
  expect(text).toContain("BAIL-123");
  expect(text).toContain("320,00");
  expect(text).not.toContain("Strictement confidentiel");
}, 25000);
