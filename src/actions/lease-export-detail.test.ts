// @vitest-environment node
import { expect, it, vi } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import { exportLeaseList } from "@/actions/lease-queries";

const access = vi.hoisted(() => vi.fn());
vi.mock("@/lib/action-society", () => ({ getOptionalSocietyActionContext: access }));

async function fixture(paymentFrequency: string, currentRentHT: number, future = false) {
  access.mockResolvedValue({ societyId: "s" });
  db.lease.findMany.mockResolvedValue([{
    id: "A", leaseNumber: "BA-01", startDate: new Date("2026-01-01"), leaseType: "HABITATION",
    status: "EN_COURS", currentRentHT, paymentFrequency,
    tenant: { entityType: "PERSONNE_PHYSIQUE", firstName: "Alice", lastName: "Essai", displayName: " Alice et Basile " },
    lot: { number: "1", building: { name: "Atlas" } }, leaseLots: [{ lot: { number: "1" } }, { lot: { number: "2" } }],
  }] as never);
  db.rentRevision.findMany.mockResolvedValue((future ? [{
    leaseId: "A", effectiveDate: new Date("2099-01-01"), previousRentHT: 3000, newRentHT: currentRentHT,
  }] : []) as never);
  db.leaseAmendment.findMany.mockResolvedValue([]);
  return (await exportLeaseList("s", {})).rows[0];
}
it.each([
  ["MENSUEL", 1200, 1200], ["TRIMESTRIEL", 3000, 1000],
  ["SEMESTRIEL", 5400, 900], ["ANNUEL", 9600, 800],
] as const)("conserve le terme et calcule le mensuel %s", async (frequency, amount, monthly) => {
  expect(await fixture(frequency, amount)).toMatchObject({
    leaseNumber: "BA-01", tenantName: "Alice Essai", displayName: "Alice et Basile", lotNumber: "1 + 2",
    currentRentHT: amount, monthlyRentHT: monthly, paymentFrequency: frequency,
  });
});
it("ne mensualise pas prématurément une révision future", async () => {
  expect(await fixture("TRIMESTRIEL", 3300, true)).toMatchObject({ currentRentHT: 3000, monthlyRentHT: 1000 });
});
it("sans droit, aucune requête de bail", async () => {
  access.mockResolvedValue(null);
  expect(await exportLeaseList("s", {})).toEqual({ rows: [], truncated: false });
  expect(db.lease.findMany).not.toHaveBeenCalled();
});
