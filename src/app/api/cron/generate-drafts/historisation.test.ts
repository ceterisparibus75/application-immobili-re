// Audit Codex du 17/12/2026 — A88, A92, A93 sur la génération automatique.
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { sendDraftsReadyEmail } = vi.hoisted(() => ({
  sendDraftsReadyEmail: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@/lib/email", () => ({ sendDraftsReadyEmail }));

import { GET } from "./route";

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);

function baseLease(overrides: Record<string, unknown> = {}) {
  return {
    id: "lease-1",
    societyId: "society-1",
    tenantId: "cedant",
    startDate: d(2024, 1, 1),
    entryDate: null,
    endDate: d(2033, 1, 1),
    exitDate: null,
    status: "EN_COURS",
    paymentFrequency: "MENSUEL",
    billingTerm: "A_ECHOIR",
    billingAnchorMonth: null,
    billingAnchorDay: null,
    currentRentHT: 1000,
    vatApplicable: false,
    vatRate: 0,
    rentFreeMonths: 0,
    progressiveRent: null,
    rentSteps: [],
    rentRevisions: [],
    amendments: [],
    chargeProvisions: [],
    tenantHistories: [],
    lot: { number: "1", building: { name: "Immeuble" } },
    tenant: { entityType: "PERSONNE_MORALE", companyName: "Cédant SARL", firstName: null, lastName: null },
    ...overrides,
  };
}

const cessionnaire = { entityType: "PERSONNE_MORALE", companyName: "Cessionnaire SAS", firstName: null, lastName: null };

async function runCron() {
  const response = await GET(
    new Request("http://localhost/api/cron/generate-drafts", { headers: { Authorization: "Bearer cron-secret" } }) as never,
  );
  return response.json();
}


/**
 * Pièces déjà émises vues par la garde de chevauchement (relecture R13) : la tâche
 * relit, sous verrou, les appels qui chevauchent chaque période candidate.
 */
function existingPieces(pieces: Array<{ periodStart: Date; periodEnd: Date }>): (args: { where?: Record<string, unknown> }) => Promise<unknown[]> {
  return (async (args: { where?: Record<string, unknown> }) => {
    const where = (args?.where ?? {}) as { periodStart?: { lte?: Date }; periodEnd?: { gte?: Date } };
    const lte = where.periodStart?.lte;
    const gte = where.periodEnd?.gte;
    if (!lte || !gte) return [];
    return pieces.filter((p) => p.periodStart <= lte && p.periodEnd >= gte);
  });
}

describe("generate-drafts — état du bail à la période facturée", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // 22/12/2026 : le brouillon de janvier 2027 entre dans l'horizon de 15 jours.
    vi.setSystemTime(new Date(2026, 11, 22, 12));
    process.env.CRON_SECRET = "cron-secret";
    prismaMock.invoice.findMany.mockImplementation(existingPieces([{ periodStart: d(2026, 12, 1), periodEnd: d(2026, 12, 31) }]) as never);
    // Bail facturé jusqu'en décembre 2026 (décision du 16/12/2026 : départ après la dernière pièce).
    (prismaMock.invoice.groupBy as unknown as Mock).mockResolvedValue([{ leaseId: "lease-1", _max: { periodEnd: d(2026, 12, 31) } }] as never);
    prismaMock.invoiceGenerationExclusion.findMany.mockResolvedValue([] as never);
    prismaMock.invoice.create.mockResolvedValue({ id: "invoice-1", invoiceNumber: null } as never);
    prismaMock.society.findUnique.mockResolvedValue({ id: "society-1", name: "Société" } as never);
    prismaMock.userSociety.findMany.mockResolvedValue([] as never);
  });

  it("A88 — transfert enregistré le 22/12/2026 avec effet au 01/03/2027 : janvier 2027 facturé au cédant", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      baseLease({
        // Même si le titulaire courant avait été remplacé, la facture suit l'historique.
        tenantId: "cessionnaire",
        tenantHistories: [
          { tenantId: "cedant", startDate: d(2024, 1, 1), endDate: d(2027, 3, 1), tenant: { entityType: "PERSONNE_MORALE", companyName: "Cédant SARL", firstName: null, lastName: null } },
          { tenantId: "cessionnaire", startDate: d(2027, 3, 1), endDate: null, tenant: cessionnaire },
        ],
      }),
    ] as never);

    const body = await runCron();

    expect(body).toMatchObject({ created: 1 });
    expect(prismaMock.invoice.create).toHaveBeenCalledTimes(1);
    expect(prismaMock.invoice.create.mock.calls[0]![0].data).toMatchObject({ tenantId: "cedant", totalHT: 1000 });
  });

  it("A88 — période à cheval sur la date d'effet : un appel proratisé par titulaire", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      baseLease({
        tenantHistories: [
          { tenantId: "cedant", startDate: d(2024, 1, 1), endDate: d(2027, 1, 16), tenant: null },
          { tenantId: "cessionnaire", startDate: d(2027, 1, 16), endDate: null, tenant: cessionnaire },
        ],
      }),
    ] as never);

    // Chaque part a son échéance (A519, 16/12/2026) : le 22/12, seule la part du
    // cédant (exigible le 01/01) entre dans les 15 jours ; celle du cessionnaire
    // (exigible le 16/01) est créée au passage du 01/01.
    const body = await runCron();
    expect(body).toMatchObject({ created: 1 });
    vi.setSystemTime(new Date(2027, 0, 1, 12));
    (prismaMock.invoice.groupBy as unknown as Mock).mockResolvedValue([{ leaseId: "lease-1", _max: { periodEnd: d(2027, 1, 15) } }] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      { id: "invoice-1", invoiceNumber: null, status: "BROUILLON", totalTTC: 483.87, leaseId: "lease-1", periodStart: d(2027, 1, 1), periodEnd: d(2027, 1, 15), creditNotes: [] },
    ] as never);
    expect(await runCron()).toMatchObject({ created: 1 });

    const [first, second] = prismaMock.invoice.create.mock.calls.map((c) => c[0].data);
    expect(first).toMatchObject({ tenantId: "cedant", totalHT: 483.87, periodStart: d(2027, 1, 1), periodEnd: d(2027, 1, 15) });
    expect(second).toMatchObject({ tenantId: "cessionnaire", totalHT: 516.13, periodStart: d(2027, 1, 16), periodEnd: d(2027, 1, 31) });
  });

  it("A92 — une période marquée « facturée ailleurs » n'est pas générée", async () => {
    prismaMock.lease.findMany.mockResolvedValue([baseLease()] as never);
    prismaMock.invoiceGenerationExclusion.findMany.mockResolvedValue([
      { id: "excl-1", leaseId: "lease-1", periodStart: d(2027, 1, 1), periodEnd: d(2027, 1, 31), reason: "Autre logiciel" },
    ] as never);

    const body = await runCron();

    expect(body).toMatchObject({ created: 0, excluded: 1 });
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  it("A93 — provision de 120 € applicable en avril 2027 : janvier 2027 facturé 1 000 € et non 1 120 €", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      baseLease({
        chargeProvisions: [{ monthlyAmount: 120, vatRate: 0, label: "Provision sur charges", startDate: d(2027, 4, 1), endDate: null }],
      }),
    ] as never);

    await runCron();

    expect(prismaMock.invoice.create.mock.calls[0]![0].data).toMatchObject({ totalHT: 1000, totalTTC: 1000 });
  });
});
