// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requirePortalAuth, redirect } = vi.hoisted(() => ({
  requirePortalAuth: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
vi.mock("@/lib/portal-auth", () => ({ requirePortalAuth }));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("./timeline-section", () => ({ TimelineSection: () => null }));

import PortalDashboardPage from "./page";

const TENANT_ROW = { id: "tenant-1", societyId: "society-1", email: "tenant@test.fr", billingEmail: null, mandataires: [] };

function lease(overrides: Record<string, unknown> = {}) {
  return {
    id: "lease-1",
    startDate: new Date("2025-01-01"),
    currentRentHT: 3600,
    paymentFrequency: "TRIMESTRIEL",
    rentRevisions: [],
    amendments: [{ effectiveDate: new Date("2099-04-01"), previousRentHT: 3000, newRentHT: 3600 }],
    isThirdPartyManaged: false,
    managingContact: null,
    leaseFileUrl: null,
    leaseFileStoragePath: null,
    society: { name: "SCI Test" },
    lot: { number: "A1", building: { name: "Immeuble", addressLine1: "1 rue", city: "Lyon" } },
    ...overrides,
  };
}

function text(container: HTMLElement) {
  return (container.textContent ?? "").replace(/[  ]/g, " ");
}

describe("Portail — tableau de bord", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requirePortalAuth.mockResolvedValue({ tenantId: "tenant-1", societyId: "society-1", email: "tenant@test.fr" });
    prismaMock.tenant.findFirst.mockResolvedValue(TENANT_ROW as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
  });

  it("A218 — bail trimestriel à 3 000 € avec avenant futur à 3 600 € : loyer de l'échéance et équivalent mensuel", async () => {
    prismaMock.tenant.findMany.mockResolvedValue([
      { id: "tenant-1", entityType: "PERSONNE_PHYSIQUE", firstName: "Jeanne", lastName: "Martin", insuranceUploadedAt: null, leases: [lease()] },
    ] as never);

    const { container } = render(await PortalDashboardPage());
    const content = text(container);

    expect(content).toContain("3 000,00 € HT par trimestre");
    expect(content).toContain("soit 1 000,00 € HT par mois");
    expect(content).not.toContain("3 600");
    expect(content).not.toContain("Loyer mensuel");
  });

  it("A218 — bail mensuel : un seul montant, sans équivalent répété", async () => {
    prismaMock.tenant.findMany.mockResolvedValue([
      {
        id: "tenant-1", entityType: "PERSONNE_PHYSIQUE", firstName: "Jeanne", lastName: "Martin", insuranceUploadedAt: null,
        leases: [lease({ currentRentHT: 900, paymentFrequency: "MENSUEL", amendments: [] })],
      },
    ] as never);

    const { container } = render(await PortalDashboardPage());
    const content = text(container);

    expect(content).toContain("900,00 € HT par mois");
    expect(content).not.toContain("soit");
  });
});

it("accueil fictif · facture passée et paiement partiel, périmètre de la session",async()=>{
  requirePortalAuth.mockResolvedValue({tenantId:"tenant-1",societyId:"society-1",email:"tenant@test.fr"});
  prismaMock.tenant.findFirst.mockResolvedValue(TENANT_ROW as never);
  prismaMock.tenant.findMany.mockResolvedValue([{...TENANT_ROW,leases:[]}] as never);
  prismaMock.invoice.findMany.mockResolvedValue([{
    invoiceNumber:"FAC-TEST",invoiceType:"APPEL_LOYER",status:"ENVOYEE",totalTTC:100,
    dueDate:new Date("2000-01-01"),payments:[{amount:40}],creditNotes:[],
  }] as never);
  const {container}=render(await PortalDashboardPage());
  expect(text(container)).toContain("Dates passées60,00");
  expect(text(container)).toContain("Aucune connue");
  expect(text(container)).toContain("FAC-TEST");
  expect(prismaMock.invoice.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
    where:expect.objectContaining({societyId:"society-1",tenantId:{in:["tenant-1"]}}),
  }));
});
