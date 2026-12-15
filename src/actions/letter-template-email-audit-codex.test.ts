/**
 * Audit Codex du 16/12/2026 — courriers (A186 à A189), scénarios reproduits.
 *
 * A187 : un destinataire dont la fiche est incomplète recevait les coordonnées du précédent.
 * A186 : un refus de la messagerie était compté « envoyé ».
 * A189 : le courriel partait avant l'archivage ; un archivage en échec affichait « 0 envoyé ».
 * A188 : en mode propriétaire, le bail envoyé n'était pas celui présenté à la sélection.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

const sendLetterEmail = vi.hoisted(() => vi.fn());
const generateLetterPdf = vi.hoisted(() => vi.fn());
const mockUpload = vi.hoisted(() => vi.fn());
const mockRemove = vi.hoisted(() => vi.fn());
const mockSignedUrl = vi.hoisted(() => vi.fn());

vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/email", () => ({ sendLetterEmail }));
vi.mock("@/lib/letter-pdf", () => ({ generateLetterPdf }));
vi.mock("@/lib/email-quota", () => ({ consumeEmailQuota: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: vi.fn(), logNonBlocking: vi.fn() }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    storage: {
      from: vi.fn(() => ({ upload: mockUpload, remove: mockRemove, createSignedUrl: mockSignedUrl })),
    },
  })),
}));
vi.mock("@/lib/env", () => ({ env: process.env }));

import { sendLetterByEmail, sendLetterToBuilding, sendLetterToOwnerTenants } from "./letter-template-email";

const SOCIETY_ID = "cm8m6m6m6000008l2a1bcdefg";
const BUILDING_ID = "cm8m6m6m6000008l2a1bcdefi";
const TENANT_A = "cm8m6m6m6000008l2a1bcdea1";
const TENANT_B = "cm8m6m6m6000008l2a1bcdeb1";
const LEASE_A = "cm8m6m6m6000008l2a1bcdea2";
const LEASE_B = "cm8m6m6m6000008l2a1bcdeb2";
const LEASE_NEW = "cm8m6m6m6000008l2a1bcden2";
const LEASE_OLD = "cm8m6m6m6000008l2a1bcdeo2";

const ADDRESS_A = "12 rue des Lilas, 75011 Paris";

const tenantA: { id: string; entityType: string; companyName: string | null; companyAddress: string | null; firstName: string; lastName: string; email: string; personalAddress: string | null; isActive: boolean } = {
  id: TENANT_A,
  entityType: "PERSONNE_PHYSIQUE",
  companyName: null,
  companyAddress: null,
  firstName: "Alice",
  lastName: "Martin",
  email: "alice@example.test",
  personalAddress: ADDRESS_A,
  isActive: true,
};
const tenantB = {
  id: TENANT_B,
  entityType: "PERSONNE_PHYSIQUE",
  companyName: null,
  companyAddress: null,
  firstName: "Bruno",
  lastName: "Petit",
  email: "bruno@example.test",
  personalAddress: null,
  isActive: true,
};

function leaseRow(id: string, tenant: typeof tenantA, rent: number, startDate: string) {
  return {
    id,
    societyId: SOCIETY_ID,
    tenantId: tenant.id,
    leaseType: "HABITATION",
    status: "EN_COURS",
    startDate: new Date(startDate),
    endDate: null,
    durationMonths: 36,
    exitDate: null,
    currentRentHT: rent,
    destination: "HABITATION",
    isThirdPartyManaged: false,
    tenant,
    lot: { building: { addressLine1: "3 place du Marché", city: "Lyon", postalCode: "69001" } },
    chargeProvisions: [{ monthlyAmount: 50 }],
  };
}

const LEASES = [
  leaseRow(LEASE_A, tenantA, 900, "2024-01-01"),
  leaseRow(LEASE_B, tenantB, 700, "2024-02-01"),
];

/** Valeurs du formulaire restées sur le destinataire précédent (Alice). */
const LEAKED_VALUES = {
  BAILLEUR_NOM: "SCI Les Tilleuls",
  BAILLEUR_ADRESSE: "1 rue de la Paix, 75002 Paris",
  LOCATAIRE_NOM: "Alice Martin",
  LOCATAIRE_ADRESSE: ADDRESS_A,
  BIEN_ADRESSE: "3 place du Marché, 69001 Lyon",
  LOYER_MONTANT: "900,00 €",
  CHARGES_MONTANT: "50,00 €",
  DATE: "16/12/2026",
  LIEU: "Paris",
  PERIODE: "décembre 2026",
  TOTAL_MONTANT: "950,00 €",
  DATE_PAIEMENT: "05/12/2026",
};

function findLease(where: Record<string, unknown> | undefined, rows = LEASES) {
  return (
    rows.find((lease) => {
      if (where?.id && where.id !== lease.id) return false;
      if (where?.tenantId && where.tenantId !== lease.tenantId) return false;
      return true;
    }) ?? null
  );
}

function setupPrisma(leaseRows = LEASES) {
  prismaMock.society.findUnique.mockResolvedValue({
    id: SOCIETY_ID,
    ownerId: null,
    proprietaireId: null,
    name: "SCI Les Tilleuls",
    siret: null,
    addressLine1: "1 rue de la Paix",
    addressLine2: null,
    city: "Paris",
    postalCode: "75002",
  } as never);
  prismaMock.lease.findFirst.mockImplementation(((args: { where?: Record<string, unknown> }) =>
    Promise.resolve(findLease(args?.where, leaseRows))) as never);
  prismaMock.lease.findMany.mockImplementation(((args: { where?: { id?: { in?: string[] } } }) => {
    const ids = args?.where?.id?.in;
    return Promise.resolve(ids ? leaseRows.filter((lease) => ids.includes(lease.id)) : leaseRows);
  }) as never);
  prismaMock.tenant.findFirst.mockImplementation(((args: { where?: { id?: string } }) => {
    const tenant = [tenantA, tenantB].find((t) => t.id === args?.where?.id) ?? null;
    return Promise.resolve(
      tenant ? { ...tenant, leases: leaseRows.filter((l) => l.tenantId === tenant.id) } : null,
    );
  }) as never);
  prismaMock.building.findFirst.mockResolvedValue({
    name: "Résidence du Parc",
    lots: leaseRows.map((lease) => ({ leases: [lease] })),
  } as never);
  prismaMock.society.findMany.mockResolvedValue([{ id: SOCIETY_ID, name: "SCI Les Tilleuls", siret: null }] as never);
  prismaMock.document.create.mockResolvedValue({ id: "doc-1" } as never);
  prismaMock.document.deleteMany.mockResolvedValue({ count: 1 } as never);
  prismaMock.emailDeliveryProof.updateMany.mockResolvedValue({ count: 1 } as never);
}

function configureStorage(configured: boolean) {
  if (configured) {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.example.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
  } else {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
  generateLetterPdf.mockResolvedValue(Buffer.from("pdf"));
  sendLetterEmail.mockResolvedValue({ success: true, emailId: "email-1", proofId: "proof-1" });
  mockUpload.mockResolvedValue({ error: null });
  mockRemove.mockResolvedValue({ error: null });
  mockSignedUrl.mockResolvedValue({ data: { signedUrl: "https://cdn.example.test/doc.pdf" } });
  configureStorage(false);
  setupPrisma();
});

function pdfCallsFor(recipientName: string) {
  return generateLetterPdf.mock.calls
    .map(([arg]) => arg as { recipientName: string; recipientAddress: string; bodyHtml: string })
    .filter((arg) => arg.recipientName === recipientName);
}

describe("A187 — les champs du destinataire viennent de SA fiche", () => {
  it("envoi par immeuble : B, sans adresse, ne reçoit jamais l'adresse de A", async () => {
    const result = await sendLetterToBuilding(SOCIETY_ID, {
      templateId: "quittance_loyer",
      buildingId: BUILDING_ID,
      commonValues: LEAKED_VALUES,
    });

    expect(result.success).toBe(true);
    for (const call of generateLetterPdf.mock.calls) {
      const arg = call[0] as { recipientName: string; recipientAddress: string };
      if (arg.recipientName !== "Alice Martin") expect(arg.recipientAddress).not.toBe(ADDRESS_A);
    }
    // Aucun PDF n'est établi au nom de Bruno avec les données d'Alice.
    expect(pdfCallsFor("Alice Martin")).toHaveLength(1);
    // Bruno n'est pas servi (adresse manquante) et c'est signalé.
    expect(result.data?.sent).toBe(1);
    expect(result.data?.errors.join("\n")).toMatch(/Bruno Petit.*Adresse du locataire/);
    expect(sendLetterEmail).not.toHaveBeenCalledWith(expect.objectContaining({ to: "bruno@example.test" }));
  });

  it("envoi par immeuble : le loyer imprimé est celui du bail du destinataire", async () => {
    const leases = [LEASES[0], { ...LEASES[1], tenant: { ...tenantB, personalAddress: "8 allée des Pins, 69003 Lyon" } }];
    setupPrisma(leases);

    await sendLetterToBuilding(SOCIETY_ID, {
      templateId: "quittance_loyer",
      buildingId: BUILDING_ID,
      commonValues: LEAKED_VALUES,
    });

    const [bruno] = pdfCallsFor("Bruno Petit");
    expect(bruno.recipientAddress).toBe("8 allée des Pins, 69003 Lyon");
    expect(bruno.bodyHtml).toContain("700,00");
    expect(bruno.bodyHtml).not.toContain("900,00");
  });

  it("envoi individuel : les valeurs transmises pour A ne sont pas utilisées pour B", async () => {
    const result = await sendLetterByEmail(SOCIETY_ID, {
      templateId: "quittance_loyer",
      tenantId: TENANT_B,
      leaseId: LEASE_B,
      values: LEAKED_VALUES,
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Adresse du locataire/);
    expect(sendLetterEmail).not.toHaveBeenCalled();
    expect(pdfCallsFor("Alice Martin")).toHaveLength(0);
  });
});

describe("A186 — un refus de la messagerie est compté en échec, avec son motif", () => {
  const completeLeases = [LEASES[0]];

  it("envoi par immeuble", async () => {
    setupPrisma(completeLeases);
    sendLetterEmail.mockResolvedValue({ success: false, error: "Adresse refusée par le serveur destinataire" });

    const result = await sendLetterToBuilding(SOCIETY_ID, {
      templateId: "courrier_libre",
      buildingId: BUILDING_ID,
      commonValues: { ...LEAKED_VALUES, OBJET: "Information", CORPS: "Bonjour" },
    });

    expect(result.data?.sent).toBe(0);
    expect(result.data?.errors).toHaveLength(1);
    expect(result.data?.errors[0]).toContain("Adresse refusée par le serveur destinataire");
  });

  it("envoi aux locataires du propriétaire", async () => {
    setupPrisma(completeLeases);
    sendLetterEmail.mockResolvedValue({ success: false, error: "Quota du fournisseur dépassé" });

    const result = await sendLetterToOwnerTenants(SOCIETY_ID, {
      templateId: "courrier_libre",
      leaseIds: [LEASE_A],
      commonValues: { ...LEAKED_VALUES, OBJET: "Information", CORPS: "Bonjour" },
    });

    expect(result.data?.sent).toBe(0);
    expect(result.data?.errors[0]).toContain("Quota du fournisseur dépassé");
  });

  it("envoi individuel", async () => {
    sendLetterEmail.mockResolvedValue({ success: false, error: "Domaine expéditeur non vérifié" });

    const result = await sendLetterByEmail(SOCIETY_ID, {
      templateId: "courrier_libre",
      tenantId: TENANT_A,
      leaseId: LEASE_A,
      values: { ...LEAKED_VALUES, OBJET: "Information", CORPS: "Bonjour" },
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("Domaine expéditeur non vérifié");
  });
});

describe("A189 — archivage puis envoi, deux résultats distincts", () => {
  const input = {
    templateId: "courrier_libre",
    buildingId: BUILDING_ID,
    commonValues: { ...LEAKED_VALUES, OBJET: "Information", CORPS: "Bonjour" },
  };

  beforeEach(() => {
    configureStorage(true);
    setupPrisma([LEASES[0]]);
  });

  it("archive le PDF avant d'envoyer le courriel", async () => {
    await sendLetterToBuilding(SOCIETY_ID, input);

    expect(mockUpload).toHaveBeenCalledTimes(1);
    expect(sendLetterEmail).toHaveBeenCalledTimes(1);
    expect(mockUpload.mock.invocationCallOrder[0]).toBeLessThan(sendLetterEmail.mock.invocationCallOrder[0]);
  });

  it("archivage impossible : rien n'est envoyé, l'envoi peut être relancé", async () => {
    prismaMock.document.create.mockRejectedValue(new Error("connexion perdue"));

    const result = await sendLetterToBuilding(SOCIETY_ID, input);

    expect(sendLetterEmail).not.toHaveBeenCalled();
    expect(result.data?.sent).toBe(0);
    expect(result.data?.errors[0]).toMatch(/archivage/i);
  });

  it("envoi accepté puis rattachement en échec : compté envoyé, signalé à part", async () => {
    prismaMock.emailDeliveryProof.updateMany.mockRejectedValue(new Error("délai dépassé"));

    const result = await sendLetterToBuilding(SOCIETY_ID, input);

    expect(result.data?.sent).toBe(1);
    expect(result.data?.errors).toEqual([]);
    expect(result.data?.warnings?.[0]).toMatch(/envoyé/);
  });

  it("envoi refusé après archivage : le PDF archivé est retiré pour éviter un doublon", async () => {
    sendLetterEmail.mockResolvedValue({ success: false, error: "refusé" });

    const result = await sendLetterToBuilding(SOCIETY_ID, input);

    expect(result.data?.sent).toBe(0);
    expect(result.data?.archived).toBe(0);
    expect(prismaMock.document.deleteMany).toHaveBeenCalled();
    expect(mockRemove).toHaveBeenCalled();
  });

  it("stockage non configuré : envoyé mais non archivé", async () => {
    configureStorage(false);

    const result = await sendLetterToBuilding(SOCIETY_ID, input);

    expect(result.data?.sent).toBe(1);
    expect(result.data?.archived).toBe(0);
    expect(result.data?.warnings?.[0]).toMatch(/envoyé mais non archivé/);
  });
});

describe("A188 — mode propriétaire : le bail sélectionné est celui de l'envoi", () => {
  const leases = [
    leaseRow(LEASE_NEW, tenantA, 1200, "2025-06-01"),
    leaseRow(LEASE_OLD, tenantA, 600, "2019-01-01"),
  ];

  it("envoie sur le bail transmis, jamais sur un autre bail du même locataire", async () => {
    setupPrisma(leases);

    const result = await sendLetterToOwnerTenants(SOCIETY_ID, {
      templateId: "quittance_loyer",
      leaseIds: [LEASE_NEW],
      commonValues: LEAKED_VALUES,
    });

    expect(result.data?.sent).toBe(1);
    const leaseIds = sendLetterEmail.mock.calls.map(([arg]) => (arg as { proofContext: { leaseId: string } }).proofContext.leaseId);
    expect(leaseIds).toEqual([LEASE_NEW]);
    expect((generateLetterPdf.mock.calls[0][0] as { bodyHtml: string }).bodyHtml).toMatch(/1\s200,00/);
  });

  it("deux baux actifs sélectionnés : un courrier par bail", async () => {
    setupPrisma(leases);

    const result = await sendLetterToOwnerTenants(SOCIETY_ID, {
      templateId: "quittance_loyer",
      leaseIds: [LEASE_NEW, LEASE_OLD],
      commonValues: LEAKED_VALUES,
    });

    expect(result.data?.sent).toBe(2);
    const leaseIds = sendLetterEmail.mock.calls.map(([arg]) => (arg as { proofContext: { leaseId: string } }).proofContext.leaseId);
    expect(leaseIds.sort()).toEqual([LEASE_NEW, LEASE_OLD].sort());
  });
});
