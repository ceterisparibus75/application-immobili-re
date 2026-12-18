// Audit A542 (16/12/2026) : une sortie PROGRAMMÉE (date future) ne termine pas le
// bail : le terme en cours issu de la reconduction tacite est conservé (fiche,
// courriers), la sortie prévue est exposée à part.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { getLeaseTermStatus } from "./lease-term";
import { isScheduledExit } from "./lease-exit-finalize";
import { loadLetterRecipientData } from "./letter-recipient-data";

const utc = (s: string) => new Date(`${s}T00:00:00.000Z`);
const now = new Date("2026-12-16T10:00:00Z");

const lease = {
  leaseType: "HABITATION", status: "EN_COURS", startDate: utc("2020-01-01"), endDate: utc("2023-01-01"),
  durationMonths: 36, naturalPersonLessor: true, isFurnished: null,
};

describe("A542 — sortie programmée et terme du bail", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
  });
  afterEach(() => vi.useRealTimers());

  it("sortie future : bail toujours reconduit jusqu'au 01/01/2029, sortie prévue exposée à part", () => {
    const exitDate = utc("2027-03-31");
    expect(isScheduledExit(exitDate, now)).toBe(true);
    const r = getLeaseTermStatus({ ...lease, exitDate }, now);
    expect(r.regime).toBe("RECONDUCTION");
    expect(r.isRunning).toBe(true);
    expect(r.currentTermEnd).toEqual(utc("2029-01-01"));
    expect(r.scheduledExit).toEqual(exitDate);
    expect(r.detail).toContain("Sortie du locataire programmée le 31/03/2027");
  });

  it("sortie du jour ou passée : bail terminé, comme avant", () => {
    for (const exitDate of [utc("2026-12-16"), utc("2026-11-30")]) {
      const r = getLeaseTermStatus({ ...lease, exitDate }, now);
      expect(r.regime).toBe("TERMINE");
      expect(r.isRunning).toBe(false);
      expect(r.scheduledExit).toBeNull();
    }
  });

  it("courrier : « Date de fin du bail » = terme reconduit (2029), sortie prévue dans son propre champ", async () => {
    const exitDate = utc("2027-03-31");
    const row = {
      ...lease, id: "lease-1", tenantId: "tenant-1", exitDate, currentRentHT: 900, destination: "HABITATION",
      tenant: { entityType: "PERSONNE_PHYSIQUE", firstName: "Jeanne", lastName: "Test", companyName: null },
      lot: { building: { addressLine1: "1 rue Test", city: "Lyon", postalCode: "69003" } },
      chargeProvisions: [], society: { naturalPersonLessor: true },
    };
    prismaMock.society.findUnique.mockResolvedValue({ name: "SCI Test", addressLine1: "", addressLine2: null, city: "", postalCode: "", siret: null } as never);
    prismaMock.lease.findFirst.mockResolvedValue(row as never);
    const letter = await loadLetterRecipientData("society-1", { leaseId: "lease-1" });
    expect(letter.ok).toBe(true);
    if (!letter.ok) return;
    expect(letter.data.leaseEnd).toBe("01/01/2029");
    expect(letter.data.leaseExit).toBe("31/03/2027");
  });
});
