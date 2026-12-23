// @vitest-environment node
// Audit Codex du 17/12/2026 — A88, A89, A91, A93 (actualisation), A123, A124.
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

const storage = vi.hoisted(() => ({
  upload: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ storage: { from: () => storage } }),
}));
vi.mock("@/lib/env", () => ({
  env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: "https://exemple.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "cle" },
}));

import { createLeaseAmendment, createSignedLeaseAmendment } from "./lease-amendment";
import { createLease, transferLeaseTenant } from "./lease";
import { generateInvoiceFromRegularization } from "./charge-regularization-invoice";
import { computeRentInvoiceDraft } from "./invoice-shared";

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);
const SOCIETY_ID = "society-1";
const LEASE_ID = "clh3x2z4k0000qh8g7z1y2v3a";
const CESSIONNAIRE_ID = "clh3x2z4k0001qh8g7z1y2v3b";

beforeEach(() => {
  mockAuthSession(UserRole.GESTIONNAIRE);
  storage.upload.mockReset().mockResolvedValue({ error: null });
  storage.remove.mockReset().mockResolvedValue({ error: null });
});

describe("A88 — transfert de bail à effet futur", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 22, 12));
  });

  it("enregistre l'historique sans remplacer le titulaire courant avant la date d'effet", async () => {
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: "cedant", status: "EN_COURS",
      startDate: d(2024, 1, 1), endDate: d(2033, 1, 1),
      tenant: { entityType: "PERSONNE_MORALE", companyName: "Cédant", firstName: null, lastName: null },
    } as never);
    prismaMock.tenant.findFirst.mockResolvedValue({
      id: CESSIONNAIRE_ID, entityType: "PERSONNE_MORALE", companyName: "Cessionnaire", firstName: null, lastName: null,
    } as never);
    prismaMock.leaseTenantHistory.findFirst.mockResolvedValue({ id: "h1", tenantId: "cedant", startDate: d(2024, 1, 1) } as never);

    const r = await transferLeaseTenant(SOCIETY_ID, {
      leaseId: LEASE_ID, newTenantId: CESSIONNAIRE_ID, effectiveDate: "2027-03-01", transferType: "CESSION_DROIT_BAIL",
    } as never);

    expect(r).toMatchObject({ success: true, data: { scheduled: true } });
    expect(prismaMock.leaseTenantHistory.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ tenantId: CESSIONNAIRE_ID, startDate: new Date("2027-03-01") }) }),
    );
    expect(prismaMock.lease.update).not.toHaveBeenCalled();
  });
});

describe("A89 — régularisation 2025 après un changement de locataire en mars 2026", () => {
  it("attribue le trop-perçu de 300 € au titulaire de 2025, pas au nouveau locataire", async () => {
    prismaMock.chargeRegularization.findFirst.mockResolvedValue({
      id: "reg-1", societyId: SOCIETY_ID, leaseId: LEASE_ID, fiscalYear: 2025,
      periodStart: d(2025, 1, 1), periodEnd: d(2025, 12, 31),
      totalCharges: 900, totalProvisions: 1200, balance: -300, isFinalized: true,
      details: { occupancyStart: "2025-01-01", occupancyEnd: "2025-12-31", categories: [{ categoryName: "Eau", tenantShare: 900, totalAmount: 900 }] },
      lease: {
        id: LEASE_ID, tenantId: "nouveau", leaseType: "COMMERCIAL_369", vatApplicable: false, vatRate: 0,
        startDate: d(2020, 1, 1), entryDate: null, endDate: d(2029, 1, 1), exitDate: null, status: "EN_COURS",
        tenantHistories: [
          { tenantId: "ancien", startDate: d(2020, 1, 1), endDate: d(2026, 3, 1), tenant: { entityType: "PERSONNE_MORALE", companyName: "Ancien SARL", firstName: null, lastName: null } },
          { tenantId: "nouveau", startDate: d(2026, 3, 1), endDate: null, tenant: { entityType: "PERSONNE_MORALE", companyName: "Nouveau SAS", firstName: null, lastName: null } },
        ],
        lot: { id: "lot-1", building: { id: "b-1" } },
      },
    } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.invoice.create.mockResolvedValue({ id: "avoir-1" } as never);

    prismaMock.building.findMany.mockResolvedValue([{ id: "b-1", name: "B" }] as never);
    prismaMock.chargeStatementDelivery.findMany.mockResolvedValue([]);
    prismaMock.leaseAmendment.findMany.mockResolvedValue([]);
    prismaMock.document.findMany.mockResolvedValue([
      { id: "lease", leaseId: LEASE_ID, category: "bail", versions: [], storagePath: "documents/" + SOCIETY_ID + "/bail.pdf", fullText: "Le preneur supporte les frais d’eau." },
      { id: "water", buildingId: "b-1", versions: [], storagePath: "documents/" + SOCIETY_ID + "/eau.pdf", fullText: "Facture eau du 01/01/2025 au 31/12/2025. Total TTC 900,00 €" },
    ] as never);
    prismaMock.charge.findMany.mockResolvedValue([{
      buildingId: "b-1", category: { name: "Eau" }, amount: 900, date: d(2025, 1, 1),
      invoiceUrl: "/documents?documentId=water", extraInvoiceUrls: [], periodStart: d(2025,1,1), periodEnd: d(2025,12,31),
    }] as never);
    const r = await generateInvoiceFromRegularization(SOCIETY_ID, "reg-1");

    expect(r).toMatchObject({ success: true, data: { invoiceType: "AVOIR" } });
    expect(prismaMock.invoice.create).toHaveBeenCalledTimes(1);
    const data = prismaMock.invoice.create.mock.calls[0]![0].data;
    expect(data).toMatchObject({ tenantId: "ancien", totalTTC: -300 });
    expect(data.note).toContain("Titulaire de la période : Ancien SARL");
  });
});

describe("A91 — disponibilité du lot sous verrou", () => {
  beforeEach(() => {
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, societyId: SOCIETY_ID, status: "EN_COURS", currentRentHT: 1000, endDate: d(2030, 1, 1),
      _count: { amendments: 0 }, leaseLots: [{ lotId: "lot-1", isPrimary: true }],
    } as never);
    prismaMock.lot.count.mockResolvedValue(1 as never);
    prismaMock.lot.findMany.mockResolvedValue([{ number: "B12" }] as never);
  });

  it("refuse d'ajouter par avenant un lot déjà loué par un autre bail actif", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      { id: "lease-2", lotId: "lot-2", startDate: d(2025, 1, 1), entryDate: null, endDate: d(2034, 1, 1), exitDate: null, status: "EN_COURS", leaseLots: [{ lotId: "lot-2" }] },
    ] as never);

    const r = await createLeaseAmendment(SOCIETY_ID, {
      leaseId: LEASE_ID, effectiveDate: "2027-03-01", description: "Ajout du lot B12", amendmentType: "AVENANT_LOT", lotsToAdd: ["lot-2"],
    });

    expect(r).toEqual({ success: false, error: "Le(s) lot(s) B12 sont déjà loués par un autre bail actif à cette date." });
    expect(prismaMock.$queryRaw).toHaveBeenCalled();
    expect(prismaMock.leaseLot.upsert).not.toHaveBeenCalled();
    expect(prismaMock.leaseAmendment.create).not.toHaveBeenCalled();
  });

  it("trace le lot ajouté dans l'historique de l'avenant (lotsAdded)", async () => {
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    prismaMock.leaseAmendment.create.mockResolvedValue({ id: "am-1", amendmentNumber: 1 } as never);

    const r = await createLeaseAmendment(SOCIETY_ID, {
      leaseId: LEASE_ID, effectiveDate: "2027-03-01", description: "Ajout du lot B12", amendmentType: "AVENANT_LOT", lotsToAdd: ["lot-2"],
    });

    expect(r.success).toBe(true);
    expect(prismaMock.leaseAmendment.create.mock.calls[0]![0].data.otherChanges).toEqual({ lotsAdded: ["lot-2"] });
  });

  it("la création de bail refait le contrôle sous verrou", async () => {
    prismaMock.lot.findMany.mockResolvedValue([{ id: "clh3x2z4k0000qh8g7z1y2v3t", buildingId: "b-1" }] as never);
    prismaMock.tenant.findFirst.mockResolvedValue({ id: "clh3x2z4k0001qh8g7z1y2v3u" } as never);
    prismaMock.leaseLot.findMany.mockResolvedValue([] as never);
    prismaMock.society.findUnique.mockResolvedValue({ legalForm: "SCI", subscriptionStatus: "ACTIVE" } as never);
    // Un autre gestionnaire vient de créer un bail sur ce lot (constaté sous verrou).
    prismaMock.lease.findMany.mockResolvedValue([
      { id: "lease-concurrent", lotId: "clh3x2z4k0000qh8g7z1y2v3t", startDate: d(2026, 12, 1), entryDate: null, endDate: d(2035, 12, 1), exitDate: null, status: "EN_COURS", leaseLots: [] },
    ] as never);

    const r = await createLease(SOCIETY_ID, {
      lotIds: ["clh3x2z4k0000qh8g7z1y2v3t"], tenantId: "clh3x2z4k0001qh8g7z1y2v3u", leaseType: "COMMERCIAL_369",
      startDate: "2027-01-01", durationMonths: 108, baseRentHT: 1500, depositAmount: 3000, paymentFrequency: "MENSUEL",
      vatApplicable: true, vatRate: 20, billingTerm: "A_ECHOIR", revisionFrequency: 12, rentFreeMonths: 0, entryFee: 0,
    } as never);

    expect(r.success).toBe(false);
    expect(prismaMock.lease.create).not.toHaveBeenCalled();
  });
});

describe("A93 — actualisation d'un brouillon : même filtre des provisions", () => {
  it("n'ajoute pas une provision applicable en avril au brouillon de janvier, proratise celle d'effet au 16", async () => {
    const lease = {
      id: LEASE_ID, tenantId: "t1", tenant: { defaultInvoiceNote: null },
      startDate: d(2024, 1, 1), entryDate: null, endDate: d(2033, 1, 1), exitDate: null, status: "EN_COURS",
      paymentFrequency: "MENSUEL", billingTerm: "A_ECHOIR", currentRentHT: 1000, vatApplicable: false, vatRate: 0,
      rentFreeMonths: 0, progressiveRent: null, rentSteps: [], rentRevisions: [], amendments: [],
      isThirdPartyManaged: false, tenantHistories: [],
      chargeProvisions: [
        { monthlyAmount: 120, vatRate: 0, label: "Provision avril", startDate: d(2027, 4, 1), endDate: null },
        { monthlyAmount: 62, vatRate: 0, label: "Provision ascenseur", startDate: d(2027, 1, 16), endDate: null },
      ],
      lot: { number: "1", building: { name: "Immeuble" } },
    };
    prismaMock.lease.findFirst.mockResolvedValue(lease as never);

    const draft = await computeRentInvoiceDraft(SOCIETY_ID, LEASE_ID, d(2027, 1, 1));

    expect(draft!.invoiceLines.map((l) => l.label)).toEqual([
      expect.stringContaining("Loyer"),
      expect.stringContaining("Provision ascenseur"),
    ]);
    expect(draft!.totalHT).toBe(1032);
  });
});

describe("A123 — liste blanche des champs par type d'avenant", () => {
  it("refuse un avenant divers qui porte un loyer de 1 250 € et une échéance au 01/04/2028", async () => {
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, currentRentHT: 900, endDate: d(2027, 12, 31), _count: { amendments: 0 }, leaseLots: [],
    } as never);

    const r = await createLeaseAmendment(SOCIETY_ID, {
      leaseId: LEASE_ID, effectiveDate: "2027-01-01", description: "Avenant divers", amendmentType: "AVENANT_DIVERS",
      newRentHT: 1250, newEndDate: "2028-04-01",
    });

    expect(r.success).toBe(false);
    expect(r.error).toContain("nouveau loyer, nouvelle date de fin");
    expect(prismaMock.leaseAmendment.create).not.toHaveBeenCalled();
    expect(prismaMock.lease.update).not.toHaveBeenCalled();
  });

  it("la lecture IA d'un avenant signé ne propose pas un loyer pour un avenant divers", async () => {
    const { keepAllowedAmendmentFields } = await import("@/lib/lease-amendment-fields");
    expect(keepAllowedAmendmentFields("AVENANT_DIVERS", { newRentHT: 1250, newEndDate: "2028-04-01" }))
      .toEqual({ newRentHT: null, newEndDate: null });
    expect(keepAllowedAmendmentFields("AVENANT_LOYER", { newRentHT: 1250, newEndDate: "2028-04-01" }))
      .toEqual({ newRentHT: 1250, newEndDate: null });
  });
});

describe("A124 — avenant signé : PDF archivé d'abord, transaction, compensation, idempotence", () => {
  const pdfBytes = new TextEncoder().encode("%PDF-1.7 avenant signé");
  const sha256 = createHash("sha256").update(pdfBytes).digest("hex");
  const formData = () => {
    const fd = new FormData();
    fd.append("file", new File([pdfBytes], "avenant.pdf", { type: "application/pdf" }));
    fd.append("payload", JSON.stringify({
      leaseId: LEASE_ID, effectiveDate: "2027-01-01", description: "Avenant de loyer", amendmentType: "AVENANT_LOYER", newRentHT: 1100,
    }));
    return fd;
  };

  beforeEach(() => {
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: "t1", lotId: "lot-1", currentRentHT: 1000, endDate: d(2030, 1, 1),
      _count: { amendments: 0 }, leaseLots: [],
    } as never);
  });

  it("supprime le PDF téléversé si la transaction échoue, sans avenant enregistré", async () => {
    prismaMock.leaseAmendment.findFirst.mockResolvedValue(null);
    prismaMock.document.create.mockResolvedValue({ id: "doc-1" } as never);
    prismaMock.leaseAmendment.create.mockRejectedValue(new Error("panne"));

    const r = await createSignedLeaseAmendment(SOCIETY_ID, formData());

    expect(r.success).toBe(false);
    expect(storage.upload).toHaveBeenCalledTimes(1);
    const uploadedPath = storage.upload.mock.calls[0]![0];
    expect(storage.remove).toHaveBeenCalledWith([uploadedPath]);
    expect(prismaMock.lease.update).not.toHaveBeenCalled();
  });

  it("crée l'avenant et son document dans la même transaction, empreinte du PDF enregistrée", async () => {
    prismaMock.leaseAmendment.findFirst.mockResolvedValue(null);
    prismaMock.document.create.mockResolvedValue({ id: "doc-1" } as never);
    prismaMock.leaseAmendment.create.mockResolvedValue({ id: "am-1", amendmentNumber: 1 } as never);

    const r = await createSignedLeaseAmendment(SOCIETY_ID, formData());

    expect(r).toMatchObject({ success: true, data: { id: "am-1" } });
    expect(prismaMock.leaseAmendment.create.mock.calls[0]![0].data).toMatchObject({
      documentId: "doc-1",
      otherChanges: { signedPdfSha256: sha256 },
    });
    expect(storage.remove).not.toHaveBeenCalled();
  });

  it("un nouvel essai avec le même PDF ne crée pas de second avenant", async () => {
    prismaMock.leaseAmendment.findFirst.mockResolvedValue({ id: "am-1", amendmentNumber: 1 } as never);

    const r = await createSignedLeaseAmendment(SOCIETY_ID, formData());

    expect(r).toEqual({ success: true, data: { id: "am-1", amendmentNumber: 1, alreadyRecorded: true } });
    expect(storage.upload).not.toHaveBeenCalled();
    expect(prismaMock.leaseAmendment.create).not.toHaveBeenCalled();
  });
});
