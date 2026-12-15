import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { verifyManagementStatement } from "./third-party-statement";
import { verifyStatementLines, type LeaseForVerification } from "./third-party-statement-shared";

const SOCIETY_ID = "society-1";
const STATEMENT_ID = "statement-1";

const lease = (id: string, overrides: Partial<LeaseForVerification> = {}): LeaseForVerification => ({
  id,
  leaseNumber: `B-${id}`,
  paymentFrequency: "MENSUEL",
  currentRentHT: 1000,
  vatApplicable: false,
  vatRate: null,
  managementFeeType: null,
  managementFeeValue: null,
  managementFeeBasis: null,
  managementFeeVatRate: null,
  chargeProvisions: [],
  lot: { number: id.toUpperCase() },
  tenant: { firstName: "Locataire", lastName: id.toUpperCase(), companyName: null },
  ...overrides,
});

type Line = { id: string; leaseId: string | null; lineType: string; label: string; amount: number };

function mockStatement(input: { leases: LeaseForVerification[]; lines: Line[]; periodStart: Date; periodEnd: Date }) {
  const multi = input.leases.length > 1;
  prismaMock.thirdPartyStatement.findFirst.mockResolvedValue({
    id: STATEMENT_ID,
    societyId: SOCIETY_ID,
    type: "DECOMPTE_GESTION",
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    lines: input.lines,
    leases: multi ? input.leases.map((l) => ({ lease: l })) : [],
    lease: multi ? null : input.leases[0],
  } as never);
  prismaMock.$transaction.mockImplementation(async (callback) => callback(prismaMock as never));
  prismaMock.thirdPartyStatement.update.mockResolvedValue({} as never);
  prismaMock.thirdPartyStatementLine.update.mockResolvedValue({} as never);
}

describe("verifyManagementStatement — montants attendus (A34, A35)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
  });

  it("A34 : bail trimestriel de 3 000 €, honoraires 5 % HT + TVA 20 % → attend 3 000 € et 180 €, décompte conforme", async () => {
    mockStatement({
      leases: [
        lease("a", {
          paymentFrequency: "TRIMESTRIEL",
          currentRentHT: 3000,
          managementFeeType: "POURCENTAGE",
          managementFeeValue: 5,
          managementFeeBasis: "LOYER_HT",
          managementFeeVatRate: 20,
        }),
      ],
      lines: [
        { id: "l-loyer", leaseId: null, lineType: "ENCAISSEMENT", label: "Loyer T1 2026", amount: 3000 },
        { id: "l-hono", leaseId: null, lineType: "HONORAIRES", label: "Honoraires de gestion", amount: 180 },
      ],
      periodStart: new Date(2026, 0, 1),
      periodEnd: new Date(2026, 2, 31),
    });

    const result = await verifyManagementStatement(SOCIETY_ID, STATEMENT_ID);

    expect(result.success).toBe(true);
    if (!result.success) return;
    const { verification } = result.data!;
    expect(verification.lines.map((l) => l.expectedAmount)).toEqual([3000, 180]);
    expect(verification.overallStatus).toBe("CONFORME");
  });

  it("A35 : provisions sans TVA et honoraires sur le total TTC → attend 72,00 € comme la facturation", async () => {
    mockStatement({
      leases: [
        lease("a", {
          managementFeeType: "POURCENTAGE",
          managementFeeValue: 5,
          managementFeeBasis: "TOTAL_TTC",
          managementFeeVatRate: 20,
          chargeProvisions: [{ monthlyAmount: 200, vatRate: 0 }],
        }),
      ],
      lines: [
        { id: "l-loyer", leaseId: null, lineType: "ENCAISSEMENT", label: "Loyer janvier", amount: 1000 },
        { id: "l-prov", leaseId: null, lineType: "ENCAISSEMENT", label: "Provisions sur charges", amount: 200 },
        { id: "l-hono", leaseId: null, lineType: "HONORAIRES", label: "Honoraires", amount: 72 },
      ],
      periodStart: new Date(2026, 0, 1),
      periodEnd: new Date(2026, 0, 31),
    });

    const result = await verifyManagementStatement(SOCIETY_ID, STATEMENT_ID);

    expect(result.success).toBe(true);
    if (!result.success) return;
    const hono = result.data!.verification.lines.find((l) => l.lineId === "l-hono");
    expect(hono?.expectedAmount).toBe(72);
    expect(hono?.verificationStatus).toBe("OK");
  });
});

describe("verifyManagementStatement — rattachement des résultats par identifiant (A36)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
  });

  it("décompte multi-baux dont les lignes ne suivent pas l'ordre des baux : chaque ligne reçoit son propre diagnostic", async () => {
    mockStatement({
      leases: [lease("a", { currentRentHT: 1000 }), lease("b", { currentRentHT: 2000 })],
      // Ordre des lignes : bail B puis bail A (inverse de l'ordre des baux).
      lines: [
        { id: "line-b", leaseId: "b", lineType: "ENCAISSEMENT", label: "Loyer B", amount: 2000 },
        { id: "line-a", leaseId: "a", lineType: "ENCAISSEMENT", label: "Loyer A", amount: 500 },
      ],
      periodStart: new Date(2026, 0, 1),
      periodEnd: new Date(2026, 0, 31),
    });

    const result = await verifyManagementStatement(SOCIETY_ID, STATEMENT_ID);

    expect(result.success).toBe(true);
    expect(prismaMock.thirdPartyStatementLine.update).toHaveBeenCalledWith({
      where: { id: "line-b" },
      data: { expectedAmount: 2000, verificationStatus: "OK" },
    });
    expect(prismaMock.thirdPartyStatementLine.update).toHaveBeenCalledWith({
      where: { id: "line-a" },
      data: { expectedAmount: 1000, verificationStatus: "ANOMALIE" },
    });
  });
});

describe("verifyStatementLines — exhaustivité, doublons et cumul (A37)", () => {
  const period = 1;

  it("deux baux dont l'un n'a aucune ligne d'encaissement : anomalie, plus jamais conforme", () => {
    const result = verifyStatementLines({
      leases: [lease("a"), lease("b")],
      lines: [{ id: "line-a", leaseId: "a", lineType: "ENCAISSEMENT", label: "Loyer", amount: 1000 }],
      months: period,
    });

    expect(result.overallStatus).toBe("ANOMALIE");
    const missing = result.lines.find((l) => l.leaseId === "b" && !l.lineId);
    expect(missing?.verificationStatus).toBe("ANOMALIE");
    expect(missing?.expectedAmount).toBe(1000);
    expect(missing?.message).toContain("Aucune ligne d'encaissement de loyer pour le bail");
    expect(result.byLease?.find((b) => b.leaseId === "b")?.status).toBe("ANOMALIE");
    expect(result.byLease?.find((b) => b.leaseId === "a")?.status).toBe("CONFORME");
  });

  it("le même loyer attendu présent deux fois : doublon signalé et cumul en anomalie", () => {
    const result = verifyStatementLines({
      leases: [lease("a")],
      lines: [
        { id: "l1", leaseId: null, lineType: "ENCAISSEMENT", label: "Loyer janvier", amount: 1000 },
        { id: "l2", leaseId: null, lineType: "ENCAISSEMENT", label: "Loyer janvier", amount: 1000 },
      ],
      months: period,
    });

    expect(result.overallStatus).toBe("ANOMALIE");
    const duplicate = result.lines.find((l) => l.lineId === "l2");
    expect(duplicate?.verificationStatus).toBe("ANOMALIE");
    expect(duplicate?.message).toMatch(/^Doublon : même bail, même période et même nature \(loyer\)/);
    const first = result.lines.find((l) => l.lineId === "l1");
    expect(first?.verificationStatus).toBe("ANOMALIE");
    expect(first?.message).toContain("Cumul de 2 lignes de loyer");
  });

  it("un loyer par mois sur un décompte trimestriel : lignes additionnées, total conforme", () => {
    const result = verifyStatementLines({
      leases: [lease("a")],
      lines: [
        { id: "l1", leaseId: null, lineType: "ENCAISSEMENT", label: "Loyer janvier", amount: 1000 },
        { id: "l2", leaseId: null, lineType: "ENCAISSEMENT", label: "Loyer février", amount: 1000 },
        { id: "l3", leaseId: null, lineType: "ENCAISSEMENT", label: "Loyer mars", amount: 1000 },
      ],
      months: 3,
    });

    expect(result.overallStatus).toBe("CONFORME");
    expect(result.lines.every((l) => l.verificationStatus === "OK")).toBe(true);
  });

  it("cumul inférieur au total attendu : anomalie", () => {
    const result = verifyStatementLines({
      leases: [lease("a")],
      lines: [
        { id: "l1", leaseId: null, lineType: "ENCAISSEMENT", label: "Loyer janvier", amount: 1000 },
        { id: "l2", leaseId: null, lineType: "ENCAISSEMENT", label: "Loyer février", amount: 1000 },
      ],
      months: 3,
    });

    expect(result.overallStatus).toBe("ANOMALIE");
  });
});
