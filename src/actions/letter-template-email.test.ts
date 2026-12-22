import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";
import { createAuditLog } from "@/lib/audit";

const sendLetterEmail = vi.hoisted(() => vi.fn());
const generateLetterPdf = vi.hoisted(() => vi.fn());
const mockUpload = vi.hoisted(() => vi.fn());
const mockSignedUrlDoc = vi.hoisted(() => vi.fn());

vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/email", () => ({ sendLetterEmail }));
vi.mock("@/lib/letter-pdf", () => ({ generateLetterPdf }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: vi.fn(), logNonBlocking: vi.fn() }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    storage: {
      from: vi.fn(() => ({ upload: mockUpload, createSignedUrl: mockSignedUrlDoc, remove: vi.fn().mockResolvedValue({ error: null }) })),
    },
  })),
}));
vi.mock("@/lib/env", () => ({ env: process.env }));

import { sendLetterByEmail, sendLetterToBuilding } from "./letter-template-email";

const SOCIETY_ID = "cm8m6m6m6000008l2a1bcdefg";
const TENANT_ID = "cm8m6m6m6000008l2a1bcdefh";
const BUILDING_ID = "cm8m6m6m6000008l2a1bcdefi";
const LEASE_ID = "cm8m6m6m6000008l2a1bcdefj";

const VALUES = {
  BAILLEUR_NOM: "Ma Société",
  BAILLEUR_ADRESSE: "1 rue de Paris",
  DATE: "20/04/2026",
  LIEU: "Paris",
  OBJET: "Information",
  CORPS: "Bonjour",
};

const alice = {
  id: TENANT_ID,
  entityType: "PERSONNE_PHYSIQUE",
  companyName: null as string | null,
  companyAddress: null as string | null,
  firstName: "Alice" as string | null,
  lastName: "Durand" as string | null,
  email: "alice@example.com" as string | null,
  personalAddress: "2 avenue Victor Hugo, 75016 Paris" as string | null,
};

function lease(overrides: Record<string, unknown> = {}) {
  return {
    id: LEASE_ID,
    tenantId: TENANT_ID,
    leaseType: "HABITATION",
    status: "EN_COURS",
    startDate: new Date("2024-01-01T00:00:00.000Z"),
    endDate: null,
    durationMonths: 36,
    exitDate: null,
    currentRentHT: 900,
    destination: "HABITATION",
    tenant: alice,
    lot: { building: { addressLine1: "10 rue des Lilas", city: "Paris", postalCode: "75011" } },
    chargeProvisions: [{ monthlyAmount: 40 }],
    ...overrides,
  };
}

function setup(options: { tenant?: Partial<typeof alice>; lease?: Record<string, unknown> | null; society?: Record<string, unknown> | null } = {}) {
  const tenant = { ...alice, ...options.tenant };
  const leaseRow = options.lease === null ? null : lease({ tenant, ...options.lease });
  prismaMock.society.findUnique.mockResolvedValue(
    (options.society === null
      ? null
      : { ownerId: null, proprietaireId: null, name: "Ma Société", siret: "12345678900011", addressLine1: "1 rue de Paris", addressLine2: null, city: "Paris", postalCode: "75001", ...options.society }) as never,
  );
  prismaMock.tenant.findFirst.mockResolvedValue({ ...tenant, leases: leaseRow ? [{ id: LEASE_ID, isThirdPartyManaged: false }] : [] } as never);
  prismaMock.lease.findFirst.mockResolvedValue(leaseRow as never);
  prismaMock.document.create.mockResolvedValue({ id: "doc-1" } as never);
  prismaMock.emailDeliveryProof.updateMany.mockResolvedValue({ count: 1 } as never);
}

function configureStorage(on: boolean) {
  if (on) {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.example.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
  } else {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  }
}

describe("sendLetterByEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    generateLetterPdf.mockResolvedValue(Buffer.from("pdf-buffer"));
    sendLetterEmail.mockResolvedValue({ success: true, emailId: "email-1", proofId: "proof-1" });
    mockUpload.mockResolvedValue({ error: null });
    mockSignedUrlDoc.mockResolvedValue({ data: { signedUrl: "https://cdn.example.com/doc.pdf" } });
    configureStorage(false);
    setup();
  });

  it("retourne une erreur si le locataire n'a pas d'email", async () => {
    setup({ tenant: { email: null } });
    const result = await sendLetterByEmail(SOCIETY_ID, { templateId: "courrier_libre", tenantId: TENANT_ID, values: VALUES });
    expect(result).toEqual({ success: false, error: "Le locataire n'a pas d'adresse email" });
  });

  it("envoie le courrier, compte l'archivage à part et écrit l'audit", async () => {
    const result = await sendLetterByEmail(SOCIETY_ID, { templateId: "courrier_libre", tenantId: TENANT_ID, values: VALUES });

    // Stockage non configuré : envoyé mais non archivé, signalé.
    expect(result.success).toBe(true);
    expect(result.data?.archived).toBe(false);
    expect(result.data?.warning).toMatch(/envoyé mais non archivé/);
    expect(sendLetterEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "alice@example.com",
        tenantName: "Alice Durand",
        subject: "Courrier",
        attachment: expect.objectContaining({
          filename: expect.stringMatching(/^courrier-courrier-libre-\d{4}-\d{2}-\d{2}\.pdf$/),
          content: Buffer.from("pdf-buffer"),
        }),
      })
    );
    expect(generateLetterPdf).toHaveBeenCalledWith(
      expect.objectContaining({ recipientName: "Alice Durand", recipientAddress: "2 avenue Victor Hugo, 75016 Paris" })
    );
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ entity: "Letter", details: expect.objectContaining({ action: "email_sent" }) })
    );
  });

  it("archive le PDF et le rattache à la preuve d'envoi", async () => {
    configureStorage(true);
    const result = await sendLetterByEmail(SOCIETY_ID, { templateId: "courrier_libre", tenantId: TENANT_ID, values: VALUES });

    expect(result).toEqual({ success: true, data: { archived: true } });
    expect(prismaMock.document.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ fileUrl: expect.stringContaining(`documents/${SOCIETY_ID}/courriers/`), category: "courrier" }) })
    );
    expect(prismaMock.emailDeliveryProof.updateMany).toHaveBeenCalledWith({
      where: { id: "proof-1", societyId: SOCIETY_ID },
      data: { attachmentStoragePath: expect.stringContaining(`documents/${SOCIETY_ID}/courriers/`) },
    });
  });

  it("fileUrl = chemin de stockage quand aucune URL signée n'est rendue", async () => {
    configureStorage(true);
    mockSignedUrlDoc.mockResolvedValueOnce({ data: null });
    await sendLetterByEmail(SOCIETY_ID, { templateId: "courrier_libre", tenantId: TENANT_ID, values: VALUES });
    expect(prismaMock.document.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ fileUrl: expect.stringContaining(`documents/${SOCIETY_ID}/courriers/`) }) })
    );
  });

  it("dépôt du PDF refusé : courrier non envoyé, motif rendu", async () => {
    configureStorage(true);
    mockUpload.mockResolvedValueOnce({ error: { message: "Upload failed" } });
    const result = await sendLetterByEmail(SOCIETY_ID, { templateId: "courrier_libre", tenantId: TENANT_ID, values: VALUES });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/archivage du PDF impossible \(Upload failed\)/);
    expect(sendLetterEmail).not.toHaveBeenCalled();
  });

  it("utilise la raison sociale d'une personne morale", async () => {
    setup({ tenant: { entityType: "PERSONNE_MORALE", companyName: "BL Associés", companyAddress: "5 rue du Port, 13002 Marseille", firstName: null, lastName: null, email: "contact@bl-associes.test" } });
    const result = await sendLetterByEmail(SOCIETY_ID, { templateId: "courrier_libre", tenantId: TENANT_ID, values: VALUES });
    expect(result.success).toBe(true);
    expect(sendLetterEmail).toHaveBeenCalledWith(expect.objectContaining({ tenantName: "BL Associés" }));
    expect(generateLetterPdf).toHaveBeenCalledWith(expect.objectContaining({ recipientAddress: "5 rue du Port, 13002 Marseille" }));
  });

  it("refuse un locataire géré par un tiers", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ ...alice, leases: [{ id: LEASE_ID, isThirdPartyManaged: true }] } as never);
    const result = await sendLetterByEmail(SOCIETY_ID, { templateId: "courrier_libre", tenantId: TENANT_ID, values: VALUES });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/géré par un tiers/);
  });

  it("génération du PDF en échec : non envoyé, motif rendu", async () => {
    generateLetterPdf.mockRejectedValueOnce(new Error("PDF error"));
    const result = await sendLetterByEmail(SOCIETY_ID, { templateId: "courrier_libre", tenantId: TENANT_ID, values: VALUES });
    expect(result).toEqual({ success: false, error: "Alice Durand : non envoyé, PDF error" });
    expect(sendLetterEmail).not.toHaveBeenCalled();
  });

  it("utilise le sujet et le corps d'un modèle personnalisé", async () => {
    prismaMock.letterTemplate.findFirst.mockResolvedValue({ id: "custom-1", subject: "Objet perso", bodyHtml: "<p>{{LOCATAIRE_NOM}}</p>", variables: ["LOCATAIRE_NOM"] } as never);
    const result = await sendLetterByEmail(SOCIETY_ID, { templateId: "custom-1", tenantId: TENANT_ID, values: { ...VALUES, LOCATAIRE_NOM: "Quelqu'un d'autre" } });
    expect(result.success).toBe(true);
    expect(sendLetterEmail).toHaveBeenCalledWith(expect.objectContaining({ subject: "Objet perso" }));
    expect(generateLetterPdf).toHaveBeenCalledWith(expect.objectContaining({ bodyHtml: "<p>Alice Durand</p>" }));
  });

  it("modèle introuvable", async () => {
    prismaMock.letterTemplate.findFirst.mockResolvedValue(null);
    const result = await sendLetterByEmail(SOCIETY_ID, { templateId: "inconnu", tenantId: TENANT_ID, values: VALUES });
    expect(result).toEqual({ success: false, error: "Modèle introuvable" });
  });

  it("date de fin du bail = terme après reconduction tacite (lease-term.ts)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-16T10:00:00.000Z"));
    try {
      setup({ lease: { leaseType: "MEUBLE", startDate: new Date("2023-12-31T12:00:00.000Z"), endDate: new Date("2025-12-31T12:00:00.000Z"), durationMonths: 12 } });
      const result = await sendLetterByEmail(SOCIETY_ID, {
        templateId: "conge_bailleur_vente",
        tenantId: TENANT_ID,
        leaseId: LEASE_ID,
        values: { ...VALUES, PRIX_VENTE: "200 000 €", SURFACE: "45", NOMBRE_PIECES: "2" },
      });
      expect(result.success).toBe(true);
      const body = (generateLetterPdf.mock.calls[0][0] as { bodyHtml: string }).bodyHtml;
      expect(body).toContain("31/12/2026");
      expect(body).not.toContain("31/12/2025");
    } finally {
      vi.useRealTimers();
    }
  });

  it("non authentifié", async () => {
    mockUnauthenticated();
    const result = await sendLetterByEmail(SOCIETY_ID, { templateId: "courrier_libre", tenantId: TENANT_ID, values: VALUES });
    expect(result).toEqual({ success: false, error: "Non authentifié" });
  });

  it("rôle insuffisant", async () => {
    mockAuthSession(UserRole.LECTURE, SOCIETY_ID);
    const result = await sendLetterByEmail(SOCIETY_ID, { templateId: "courrier_libre", tenantId: TENANT_ID, values: VALUES });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("modèle vide refusé par la validation", async () => {
    const result = await sendLetterByEmail(SOCIETY_ID, { templateId: "", tenantId: TENANT_ID, values: {} });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/requis/i);
  });
});

describe("sendLetterToBuilding", () => {
  const BOB_ID = "cm8m6m6m6000008l2a1bcdefl";
  const BOB_LEASE = "cm8m6m6m6000008l2a1bcdefk";
  const bob = { ...alice, id: BOB_ID, firstName: "Bob", lastName: "Martin", email: "bob@example.com", personalAddress: "3 rue des Fleurs, 75012 Paris" };

  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    generateLetterPdf.mockResolvedValue(Buffer.from("pdf-buffer"));
    sendLetterEmail.mockResolvedValue({ success: true, proofId: "proof-1" });
    configureStorage(false);
    setup();
    prismaMock.building.findFirst.mockResolvedValue({
      name: "Immeuble A",
      lots: [
        { leases: [{ id: LEASE_ID, tenant: alice }] },
        { leases: [{ id: BOB_LEASE, tenant: bob }] },
      ],
    } as never);
    prismaMock.lease.findFirst.mockImplementation(((args: { where?: { id?: string } }) =>
      Promise.resolve(args?.where?.id === BOB_LEASE ? lease({ id: BOB_LEASE, tenantId: BOB_ID, tenant: bob, currentRentHT: 850 }) : lease())) as never);
  });

  it("envoie un courrier par bail et remonte l'échec d'un locataire avec son motif", async () => {
    sendLetterEmail
      .mockResolvedValueOnce({ success: true, proofId: "proof-1" })
      .mockRejectedValueOnce(new Error("SMTP indisponible"));

    const result = await sendLetterToBuilding(SOCIETY_ID, {
      templateId: "quittance_loyer",
      buildingId: BUILDING_ID,
      commonValues: { ...VALUES, PERIODE: "avril 2026", TOTAL_MONTANT: "940,00 €", DATE_PAIEMENT: "20/04/2026" },
    });

    expect(result.success).toBe(true);
    expect(result.data?.sent).toBe(1);
    expect(result.data?.archived).toBe(0);
    expect(result.data?.errors).toEqual(["Bob Martin : non envoyé, SMTP indisponible"]);
    expect(result.data?.warnings).toEqual(["Alice Durand : envoyé mais non archivé (stockage des documents non configuré)."]);
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ details: expect.objectContaining({ action: "building_email_sent", sent: 1, errors: 1 }) })
    );
  });

  it("n'envoie qu'aux baux transmis par la sélection et signale ceux qui ne sont plus éligibles", async () => {
    const result = await sendLetterToBuilding(SOCIETY_ID, {
      templateId: "courrier_libre",
      buildingId: BUILDING_ID,
      commonValues: VALUES,
      leaseIds: [BOB_LEASE, "cm8m6m6m6000008l2a1bcdezz"],
    });

    expect(sendLetterEmail).toHaveBeenCalledTimes(1);
    expect(sendLetterEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "bob@example.com" }));
    expect(result.data?.errors[0]).toMatch(/1 bail sélectionné n'est plus éligible/);
  });

  it("utilise le sujet d'un modèle personnalisé", async () => {
    prismaMock.letterTemplate.findFirst.mockResolvedValue({ id: "custom-1", subject: "Objet groupé", bodyHtml: "<p>Bonjour</p>", variables: [] } as never);
    const result = await sendLetterToBuilding(SOCIETY_ID, { templateId: "custom-1", buildingId: BUILDING_ID, commonValues: VALUES });
    expect(result.data?.sent).toBe(2);
    expect(sendLetterEmail).toHaveBeenCalledWith(expect.objectContaining({ subject: "Objet groupé" }));
  });

  it("immeuble introuvable", async () => {
    prismaMock.building.findFirst.mockResolvedValue(null);
    const result = await sendLetterToBuilding(SOCIETY_ID, { templateId: "courrier_libre", buildingId: BUILDING_ID, commonValues: VALUES });
    expect(result).toEqual({ success: false, error: "Immeuble introuvable" });
  });

  it("aucun locataire avec email", async () => {
    prismaMock.building.findFirst.mockResolvedValue({ name: "Immeuble B", lots: [{ leases: [{ id: LEASE_ID, tenant: { ...alice, email: null } }] }] } as never);
    const result = await sendLetterToBuilding(SOCIETY_ID, { templateId: "courrier_libre", buildingId: BUILDING_ID, commonValues: VALUES });
    expect(result).toEqual({ success: false, error: "Aucun locataire avec email dans cet immeuble" });
  });

  it("modèle introuvable", async () => {
    prismaMock.letterTemplate.findFirst.mockResolvedValue(null);
    const result = await sendLetterToBuilding(SOCIETY_ID, { templateId: "inconnu", buildingId: BUILDING_ID, commonValues: VALUES });
    expect(result).toEqual({ success: false, error: "Modèle introuvable" });
  });

  it("erreur de base : message générique", async () => {
    prismaMock.building.findFirst.mockRejectedValue(new Error("DB error"));
    const result = await sendLetterToBuilding(SOCIETY_ID, { templateId: "courrier_libre", buildingId: BUILDING_ID, commonValues: VALUES });
    expect(result).toEqual({ success: false, error: "Erreur lors de l'envoi groupé" });
  });

  it("non authentifié", async () => {
    mockUnauthenticated();
    const result = await sendLetterToBuilding(SOCIETY_ID, { templateId: "courrier_libre", buildingId: BUILDING_ID, commonValues: VALUES });
    expect(result).toEqual({ success: false, error: "Non authentifié" });
  });

  it("rôle insuffisant", async () => {
    mockAuthSession(UserRole.LECTURE, SOCIETY_ID);
    const result = await sendLetterToBuilding(SOCIETY_ID, { templateId: "courrier_libre", buildingId: BUILDING_ID, commonValues: VALUES });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });
});
