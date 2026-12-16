// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { remove, list, createClient } = vi.hoisted(() => {
  const remove = vi.fn();
  const list = vi.fn();
  return { remove, list, createClient: vi.fn(() => ({ storage: { from: vi.fn(() => ({ remove, list })) } })) };
});
vi.mock("@supabase/supabase-js", () => ({ createClient }));
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "key" },
}));

import {
  anonymizeTenant,
  anonymizedEmailFor,
  eraseTenantRelatedPerson,
  escapePostgresRegex,
  isAnonymizedEmail,
  maskEmail,
} from "./rgpd-anonymize";

function mockTenant(overrides: Record<string, unknown> = {}) {
  prismaMock.tenant.findFirst.mockResolvedValue({
    id: "t-1",
    entityType: "PERSONNE_PHYSIQUE",
    email: "Alice@Example.com",
    billingEmail: "compta@alice.fr",
    legalRepEmail: null,
    idDocumentUrl: "documents/soc-1/tenants/cni.pdf",
    kbisFileUrl: null,
    insuranceFileUrl: null,
    insuranceStoragePath: "insurance/t-1/1766000000000_att.pdf",
    secondaryContacts: [{ email: "conjoint@example.com" }],
    mandataires: [{ email: "mandataire@cabinet.fr" }],
    guarantees: [{ guarantorIdUrl: "documents/autre-societe/garant.pdf", deedFileUrl: null }],
    documentChecklist: [],
    ...overrides,
  } as never);
}

describe("anonymizeTenant", () => {
  beforeEach(() => {
    prismaMock.document.findMany.mockResolvedValue([
      { id: "doc-1", storagePath: "documents/soc-1/courrier.pdf", fileUrl: "documents/soc-1/courrier.pdf" },
    ] as never);
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([{ id: "proof-1" }] as never);
    prismaMock.$executeRaw.mockResolvedValue(1 as never);
    remove.mockResolvedValue({ data: [{}, {}, {}], error: null });
    list.mockResolvedValue({ data: [], error: null });
    prismaMock.contact.findMany.mockResolvedValue([] as never);
    prismaMock.rgpdStorageDeletion.createMany.mockResolvedValue({ count: 0 } as never);
    prismaMock.rgpdStorageDeletion.deleteMany.mockResolvedValue({ count: 0 } as never);
    prismaMock.rgpdStorageDeletion.updateMany.mockResolvedValue({ count: 0 } as never);
    prismaMock.$queryRaw.mockResolvedValue([{ isActive: false, deletedAt: new Date("2020-01-01T00:00:00Z") }] as never);
  });

  it("A251 — anonymise la fiche Contact principale liée au locataire (Contact.tenantId)", async () => {
    mockTenant();
    prismaMock.contact.findMany.mockResolvedValue([
      { id: "c-1", contactType: "LOCATAIRE", _count: { maintenances: 0, managedLeases: 0, thirdPartyStatements: 0 } },
    ] as never);

    const result = await anonymizeTenant("soc-1", "t-1");

    expect(prismaMock.contact.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: "t-1" } }));
    expect(prismaMock.contact.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["c-1"] } },
      data: expect.objectContaining({
        name: "Locataire anonymisé",
        email: null,
        phone: null,
        mobile: null,
        company: null,
        notes: null,
        isActive: false,
      }),
    });
    expect(prismaMock.contactNote.deleteMany).toHaveBeenCalledWith({ where: { contactId: { in: ["c-1"] } } });
    expect(result).toMatchObject({ contactsAnonymized: 1, contactsKept: 0 });
  });

  it("A251 — une fiche Contact qui sert ailleurs (fournisseur) est conservée mais détachée du locataire", async () => {
    mockTenant();
    prismaMock.contact.findMany.mockResolvedValue([
      { id: "c-2", contactType: "PRESTATAIRE", _count: { maintenances: 3, managedLeases: 0, thirdPartyStatements: 0 } },
    ] as never);

    const result = await anonymizeTenant("soc-1", "t-1");

    expect(prismaMock.contact.updateMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.contact.updateMany).toHaveBeenCalledWith({ where: { id: { in: ["c-2"] } }, data: { tenantId: null } });
    expect(prismaMock.contactNote.deleteMany).not.toHaveBeenCalled();
    expect(result).toMatchObject({ contactsAnonymized: 0, contactsKept: 1 });
  });

  it("A252 — inscrit les fichiers dans la file DANS la transaction, avant toute suppression du stockage", async () => {
    mockTenant();
    const order: string[] = [];
    prismaMock.rgpdStorageDeletion.createMany.mockImplementation((async () => {
      order.push("queue");
      return { count: 4 };
    }) as never);
    remove.mockImplementation(async () => {
      order.push("remove");
      return { data: [{}, {}, {}], error: null };
    });

    await anonymizeTenant("soc-1", "t-1", [], { gdprRequestId: "req-9" });

    const queued = prismaMock.rgpdStorageDeletion.createMany.mock.calls[0][0]!;
    const paths = (queued.data as Array<{ storagePath: string; gdprRequestId: string | null; tenantId: string | null }>).map(
      (row) => row.storagePath
    );
    expect(paths).toEqual(
      expect.arrayContaining([
        "documents/soc-1/tenants/cni.pdf",
        "documents/soc-1/courrier.pdf",
        "insurance/t-1/1766000000000_att.pdf",
        "insurance/t-1/",
      ])
    );
    expect(paths).not.toContain("documents/autre-societe/garant.pdf");
    expect((queued.data as Array<{ gdprRequestId: string | null }>)[0].gdprRequestId).toBe("req-9");
    expect(order[0]).toBe("queue");
    expect(order).toContain("remove");
    // Succès : les lignes sortent de la file.
    expect(prismaMock.rgpdStorageDeletion.deleteMany).toHaveBeenCalled();
  });

  it("A252 — un échec du stockage laisse les fichiers dans la file et le signale (filesPending)", async () => {
    mockTenant();
    remove.mockResolvedValue({ data: null, error: { message: "Service indisponible" } });

    const result = await anonymizeTenant("soc-1", "t-1");

    expect(result?.filesPending).toBeGreaterThan(0);
    expect(result?.filesDeleted).toBe(0);
    const deleted = prismaMock.rgpdStorageDeletion.deleteMany.mock.calls.flatMap(
      (call) => (call[0]!.where!.storagePath as { in: string[] }).in
    );
    expect(deleted).not.toContain("documents/soc-1/tenants/cni.pdf");
    expect(prismaMock.rgpdStorageDeletion.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ attempts: { increment: 1 }, lastError: "Service indisponible" }),
      })
    );
  });

  it("efface l'identité, les coordonnées, les données liées et les fichiers de la société", async () => {
    mockTenant();
    const result = await anonymizeTenant("soc-1", "t-1", ["alice@example.com"]);

    expect(result).toMatchObject({ tenantId: "t-1", alreadyAnonymized: false, documentsDeleted: 1, filesDeleted: 3 });
    const update = prismaMock.tenant.update.mock.calls[0][0];
    expect(update.data).toMatchObject({
      email: "anonymized_t-1@purge.rgpd",
      billingEmail: null,
      firstName: null,
      lastName: null,
      legalRepName: null,
      legalRepEmail: null,
      legalRepPhone: null,
      companyName: null, // personne physique
      isActive: false,
    });
    expect(prismaMock.tenantContact.deleteMany).toHaveBeenCalledWith({ where: { tenantId: "t-1" } });
    expect(prismaMock.tenantMandataire.deleteMany).toHaveBeenCalledWith({ where: { tenantId: "t-1" } });
    expect(prismaMock.portalMagicLink.deleteMany).toHaveBeenCalledWith({ where: { tenantId: "t-1" } });
    expect(prismaMock.tenantPortalAccess.deleteMany).toHaveBeenCalledWith({ where: { tenantId: "t-1" } });
    expect(prismaMock.guarantee.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ guarantorName: null, guarantorAddress: null }) })
    );
    expect(prismaMock.sepaMandate.updateMany).toHaveBeenCalledWith({
      where: { tenantId: "t-1", societyId: "soc-1" },
      data: { ibanLast4: null, bankName: null },
    });
    // Preuves d'envoi : par locataire ET par adresse (casse ignorée)
    const proofUpdate = prismaMock.emailDeliveryProof.updateMany.mock.calls[0][0];
    expect(proofUpdate.where).toMatchObject({ societyId: "soc-1" });
    expect(proofUpdate.where!.OR).toEqual(
      expect.arrayContaining([
        { tenantId: "t-1" },
        { recipientEmail: { equals: "alice@example.com", mode: "insensitive" } },
        { recipientEmail: { equals: "mandataire@cabinet.fr", mode: "insensitive" } },
      ])
    );
    expect(proofUpdate.data).toEqual({ recipientEmail: "anonymized_t-1@purge.rgpd", recipientName: null, htmlSnapshot: null });
    // Documents non comptables supprimés, pièces comptables exclues du filtre
    const docWhere = prismaMock.document.findMany.mock.calls[0][0]!.where!;
    expect(JSON.stringify(docWhere)).toContain("quittance");
    expect(prismaMock.document.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["doc-1"] }, societyId: "soc-1" } });
    // Fichiers : seulement ceux de la société (pas le chemin d'une autre société)
    const removed = remove.mock.calls[0][0] as string[];
    expect(removed).toEqual(
      expect.arrayContaining(["documents/soc-1/tenants/cni.pdf", "insurance/t-1/1766000000000_att.pdf", "documents/soc-1/courrier.pdf"])
    );
    expect(removed).not.toContain("documents/autre-societe/garant.pdf");
    // Journal d'audit nettoyé pour chaque adresse (4 adresses distinctes × 2 requêtes)
    expect(prismaMock.$executeRaw).toHaveBeenCalled();
    const sqlTexts = prismaMock.$executeRaw.mock.calls.map((call) => (call[0] as unknown as string[]).join("?"));
    expect(sqlTexts.some((sql) => sql.includes('"AuditLog"'))).toBe(true);
  });

  it("A171 — supprime toutes les attestations d'assurance du locataire (chemin réel et anciennes versions)", async () => {
    mockTenant({
      insuranceFileUrl: "https://proj.supabase.co/storage/v1/object/sign/documents/insurance/t-1/1700000000000_v1.pdf?token=expire",
    });
    list.mockResolvedValue({
      data: [{ name: "1700000000000_v1.pdf" }, { name: "1750000000000_v2.pdf" }, { name: "1766000000000_att.pdf" }],
      error: null,
    });

    await anonymizeTenant("soc-1", "t-1");

    expect(list).toHaveBeenCalledWith("insurance/t-1", expect.objectContaining({ limit: expect.any(Number) }));
    const removed = remove.mock.lastCall?.[0] as string[];
    expect(removed).toEqual(
      expect.arrayContaining([
        "insurance/t-1/1700000000000_v1.pdf",
        "insurance/t-1/1750000000000_v2.pdf",
        "insurance/t-1/1766000000000_att.pdf",
      ])
    );
    // Jamais le dossier d'un autre locataire.
    expect(removed.some((path) => path.startsWith("insurance/") && !path.startsWith("insurance/t-1/"))).toBe(false);
  });

  it("conserve la raison sociale d'une personne morale mais efface son représentant légal", async () => {
    mockTenant({ entityType: "PERSONNE_MORALE", legalRepEmail: "gerant@sarl.fr" });
    await anonymizeTenant("soc-1", "t-1");
    const data = prismaMock.tenant.update.mock.calls[0][0].data as Record<string, unknown>;
    expect(data).not.toHaveProperty("companyName");
    expect(data.legalRepEmail).toBeNull();
  });

  it("est idempotent : un locataire déjà anonymisé (ancien préfixe compris) est signalé", async () => {
    mockTenant({ email: "anonymise-t-1@deleted.local", billingEmail: null, secondaryContacts: [], mandataires: [] });
    const result = await anonymizeTenant("soc-1", "t-1");
    expect(result?.alreadyAnonymized).toBe(true);
  });

  it("relecture adverse — prend le verrou FOR NO KEY UPDATE de la ligne avant d'écrire", async () => {
    mockTenant();
    await anonymizeTenant("soc-1", "t-1");
    const call = prismaMock.$queryRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    expect(call[0].join("?")).toMatch(/FROM "Tenant"[\s\S]*"societyId" = \?[\s\S]*FOR NO KEY UPDATE/);
    expect(call.slice(1)).toEqual(["t-1", "soc-1"]);
    const lockOrder = prismaMock.$queryRaw.mock.invocationCallOrder[0];
    expect(lockOrder).toBeLessThan(prismaMock.tenant.update.mock.invocationCallOrder[0]);
  });

  it("relecture adverse — purge de conservation : fiche restaurée entre la sélection et le verrou → sautée, rien d'écrit", async () => {
    mockTenant();
    remove.mockClear();
    // Restauration concurrente : isActive = true, deletedAt remis à nul.
    prismaMock.$queryRaw.mockResolvedValue([{ isActive: true, deletedAt: null }] as never);

    const result = await anonymizeTenant("soc-1", "t-1", [], {
      onlyIfStillArchived: { deletedAt: new Date("2020-01-01T00:00:00Z") },
    });

    expect(result?.skipped).toBe("restored");
    expect(prismaMock.tenant.update).not.toHaveBeenCalled();
    expect(prismaMock.rgpdStorageDeletion.createMany).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("relecture adverse — purge de conservation : deletedAt remis à nul seul suffit à sauter la fiche", async () => {
    mockTenant();
    prismaMock.$queryRaw.mockResolvedValue([{ isActive: false, deletedAt: null }] as never);
    const result = await anonymizeTenant("soc-1", "t-1", [], {
      onlyIfStillArchived: { deletedAt: new Date("2020-01-01T00:00:00Z") },
    });
    expect(result?.skipped).toBe("restored");
    expect(prismaMock.tenant.update).not.toHaveBeenCalled();
  });

  it("relecture adverse — purge de conservation : fiche toujours archivée → anonymisée", async () => {
    mockTenant();
    const result = await anonymizeTenant("soc-1", "t-1", [], {
      onlyIfStillArchived: { deletedAt: new Date("2020-01-01T00:00:00Z") },
    });
    expect(result?.skipped).toBeUndefined();
    expect(prismaMock.tenant.update).toHaveBeenCalled();
  });

  it("ne fait rien pour un locataire d'une autre société", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(null);
    expect(await anonymizeTenant("soc-1", "t-x")).toBeNull();
    expect(prismaMock.tenant.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "t-x", societyId: "soc-1" } }));
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
});

describe("eraseTenantRelatedPerson", () => {
  beforeEach(() => {
    prismaMock.contact.findMany.mockResolvedValue([] as never);
    prismaMock.contact.updateMany.mockResolvedValue({ count: 0 } as never);
    prismaMock.contactNote.deleteMany.mockResolvedValue({ count: 0 } as never);
  });

  it("A251 — anonymise les fiches Contact « Locataire » orphelines de cette adresse, pas celles qui servent ailleurs", async () => {
    prismaMock.tenantMandataire.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.tenantContact.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.contact.findMany.mockResolvedValue([
      { id: "c-orphan", contactType: "LOCATAIRE", _count: { maintenances: 0, managedLeases: 0, thirdPartyStatements: 0 } },
      { id: "c-gestion", contactType: "LOCATAIRE", _count: { maintenances: 0, managedLeases: 2, thirdPartyStatements: 0 } },
    ] as never);
    prismaMock.contact.updateMany.mockResolvedValue({ count: 1 } as never);

    expect(await eraseTenantRelatedPerson("soc-1", "Bob@Ex.fr")).toBe(1);
    expect(prismaMock.contact.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { societyId: "soc-1", tenantId: null, contactType: "LOCATAIRE", email: { equals: "Bob@Ex.fr", mode: "insensitive" } },
      })
    );
    expect(prismaMock.contact.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["c-orphan"] }, societyId: "soc-1" },
      data: expect.objectContaining({ name: "Locataire anonymisé", email: null, isActive: false }),
    });
  });

  it("supprime mandataires et contacts de cette adresse dans la société (casse ignorée)", async () => {
    prismaMock.tenantMandataire.deleteMany.mockResolvedValue({ count: 1 });
    prismaMock.tenantContact.deleteMany.mockResolvedValue({ count: 2 });
    expect(await eraseTenantRelatedPerson("soc-1", " Bob@Ex.fr ")).toBe(3);
    expect(prismaMock.tenantMandataire.deleteMany).toHaveBeenCalledWith({
      where: { email: { equals: "Bob@Ex.fr", mode: "insensitive" }, tenant: { societyId: "soc-1" } },
    });
  });
});

describe("helpers", () => {
  it("préfixe unique, reconnaissance de l'ancien préfixe, masquage et échappement", () => {
    expect(anonymizedEmailFor("t-9")).toBe("anonymized_t-9@purge.rgpd");
    expect(isAnonymizedEmail("ANONYMIZED_x@purge.rgpd")).toBe(true);
    expect(isAnonymizedEmail("anonymise-x@deleted.local")).toBe(true);
    expect(isAnonymizedEmail("alice@example.com")).toBe(false);
    expect(maskEmail("jean.dupont@exemple.fr")).toBe("j***@exemple.fr");
    expect(escapePostgresRegex("a.b+c@d.fr")).toBe("a\\.b\\+c@d\\.fr");
  });
});
