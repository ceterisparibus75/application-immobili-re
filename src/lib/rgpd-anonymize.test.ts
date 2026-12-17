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
  ANONYMIZED_LABEL,
  wholeTermPattern,
  ERASED_FILE_LABEL,
  NOMINATIVE_EVIDENCE_KEYS,
  anonymizeTenant,
  anonymizedEmailFor,
  tenantTraceTerms,
  eraseTenantRelatedPerson,
  escapePostgresRegex,
  isAnonymizedEmail,
  maskEmail,
} from "./rgpd-anonymize";

function mockTenant(overrides: Record<string, unknown> = {}) {
  prismaMock.tenant.findFirst.mockResolvedValue({
    id: "t-1",
    entityType: "PERSONNE_PHYSIQUE",
    displayName: "Alice Martin",
    firstName: "Alice",
    lastName: "Martin",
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

  it("courrier de révision envoyé au locataire : PDF effacé, lien de la révision et de la preuve vidés (empreintes gardées)", async () => {
    mockTenant();
    const letter = "leases/soc-1/revisions/2027/1798000000000_u_revision.pdf";
    prismaMock.rentRevision.findMany.mockResolvedValue([
      { id: "rev-1", notificationFileUrl: letter },
      { id: "rev-2", notificationFileUrl: "leases/autre-societe/revisions/2027/x.pdf" },
    ] as never);

    await anonymizeTenant("soc-1", "t-1");

    expect(prismaMock.rentRevision.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ lease: { societyId: "soc-1", tenantId: "t-1" } }) })
    );
    expect(prismaMock.rentRevision.updateMany).toHaveBeenCalledWith({
      where: { lease: { societyId: "soc-1" }, notificationFileUrl: { in: [letter] } },
      data: { notificationFileUrl: null },
    });
    expect(prismaMock.emailDeliveryProof.updateMany).toHaveBeenCalledWith({
      where: { societyId: "soc-1", attachmentStoragePath: { in: [letter] } },
      data: { attachmentStoragePath: null },
    });
    const proofUpdates = prismaMock.emailDeliveryProof.updateMany.mock.calls.map((c) => c[0]!.data as Record<string, unknown>);
    expect(proofUpdates.every((d) => !("attachmentSha256" in d))).toBe(true);
    const paths = (prismaMock.rgpdStorageDeletion.createMany.mock.calls[0][0]!.data as Array<{ storagePath: string }>).map((r) => r.storagePath);
    expect(paths).toContain(letter);
    expect(paths).not.toContain("leases/autre-societe/revisions/2027/x.pdf");
  });

  const LETTER_1 = "leases/soc-1/revisions/2027/1798000000000_a_revision-loyer_2027-01-01_Lot_A1_Alice_Martin.pdf";
  const LETTER_2 = "leases/soc-1/revisions/2027/1798100000000_b_revision-loyer_2027-01-01_Lot_A1_Alice_Martin.pdf";
  const queuedPaths = () =>
    (prismaMock.rgpdStorageDeletion.createMany.mock.calls[0][0]!.data as Array<{ storagePath: string }>).map((r) => r.storagePath);
  const sqlCalls = () =>
    prismaMock.$executeRaw.mock.calls.map((call) => ({ sql: (call[0] as unknown as string[]).join("?"), values: call.slice(1) }));
  // Cibles d'une réécriture du journal : couples « entité:identifiant » (tableaux parallèles).
  const journalTargets = (call: { values: unknown[] }) => {
    const arrays = call.values.filter((v): v is string[] => Array.isArray(v));
    const entities = arrays.find((a) => a.includes("Tenant"))!;
    const entityIds = arrays[arrays.indexOf(entities) + 1];
    return entities.map((e, i) => `${e}:${entityIds[i]}`);
  };
  const journalCalls = () => sqlCalls().filter((c) => c.sql.includes('"AuditLog"') && c.sql.includes("unnest("));
  // Preuves de révision du locataire (source 1) ; la recherche des preuves « du locataire » pour
  // l'effacement des destinataires renvoie la preuve proof-1.
  const revisionProofsOf = (rows: Array<{ entityId: string; attachmentStoragePath: string }>) =>
    prismaMock.emailDeliveryProof.findMany.mockImplementation((async (args: { where: Record<string, unknown> }) =>
      args.where.entityType === "RentRevision" ? rows : [{ id: "proof-1" }]) as never);

  it("C1 bail cédé : courrier retrouvé par la preuve du locataire, délié sur la révision du repreneur et mis en file", async () => {
    mockTenant();
    prismaMock.rentRevision.findMany.mockResolvedValue([] as never); // le bail appartient au repreneur
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    revisionProofsOf([{ entityId: "rev-cede", attachmentStoragePath: LETTER_1 }]);

    await anonymizeTenant("soc-1", "t-1");

    expect(prismaMock.emailDeliveryProof.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { societyId: "soc-1", tenantId: "t-1", entityType: "RentRevision", attachmentStoragePath: { startsWith: "leases/soc-1/revisions/" } },
      })
    );
    expect(queuedPaths()).toContain(LETTER_1);
    expect(prismaMock.rentRevision.updateMany).toHaveBeenCalledWith({
      where: { lease: { societyId: "soc-1" }, notificationFileUrl: { in: [LETTER_1] } },
      data: { notificationFileUrl: null },
    });
    expect(prismaMock.emailDeliveryProof.updateMany).toHaveBeenCalledWith({
      where: { societyId: "soc-1", attachmentStoragePath: { in: [LETTER_1] } },
      data: { attachmentStoragePath: null },
    });
    // Le journal de la révision cédée est réécrit (elle concerne ce locataire).
    const journal = journalCalls().filter((c) => c.values.includes(ERASED_FILE_LABEL));
    expect(journal.length).toBeGreaterThan(0);
    expect(journal.every((c) => journalTargets(c).includes("RentRevision:rev-cede"))).toBe(true);
  });

  it("C2 envois successifs : l'ancien et le nouveau courrier sont tous deux effacés et déliés", async () => {
    mockTenant();
    prismaMock.lease.findMany.mockResolvedValue([{ id: "lease-1" }] as never);
    prismaMock.rentRevision.findMany.mockResolvedValue([{ id: "rev-1", notificationFileUrl: LETTER_2 }] as never);
    revisionProofsOf([
      { entityId: "rev-1", attachmentStoragePath: LETTER_1 },
      { entityId: "rev-1", attachmentStoragePath: LETTER_2 },
    ]);

    await anonymizeTenant("soc-1", "t-1");

    expect(queuedPaths()).toEqual(expect.arrayContaining([LETTER_1, LETTER_2]));
    const proofUpdate = prismaMock.emailDeliveryProof.updateMany.mock.calls.find(
      (c) => (c[0]!.data as Record<string, unknown>).attachmentStoragePath === null
    )!;
    expect((proofUpdate[0]!.where as { attachmentStoragePath: { in: string[] } }).attachmentStoragePath.in.sort()).toEqual(
      [LETTER_1, LETTER_2].sort()
    );
  });

  it("C3 courrier joint seulement à la preuve (ni document ni révision) : mis en file et délié", async () => {
    mockTenant();
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findMany.mockResolvedValue([] as never);
    revisionProofsOf([{ entityId: "rev-x", attachmentStoragePath: LETTER_1 }]);

    await anonymizeTenant("soc-1", "t-1");

    expect(queuedPaths()).toContain(LETTER_1);
    expect(prismaMock.emailDeliveryProof.updateMany).toHaveBeenCalledWith({
      where: { societyId: "soc-1", attachmentStoragePath: { in: [LETTER_1] } },
      data: { attachmentStoragePath: null },
    });
  });

  it("preuves du locataire : clés nominatives retirées du JSON et nom du fichier joint vidé, empreintes intactes", async () => {
    mockTenant();
    await anonymizeTenant("soc-1", "t-1");
    const evidence = sqlCalls().find((c) => c.sql.includes('"EmailDeliveryProof"') && c.sql.includes('"evidence"'))!;
    expect(evidence.sql).toContain('"attachmentFileName" = NULL');
    // Un JSON qui n'est pas un objet (scalaire, tableau) est laissé tel quel, sans erreur.
    expect(evidence.sql).toContain(`jsonb_typeof("evidence"::jsonb) = 'object'`);
    expect(evidence.sql).not.toMatch(/Sha256|SizeBytes/);
    expect(evidence.values).toContainEqual([...NOMINATIVE_EVIDENCE_KEYS]);
    expect(evidence.values).toContainEqual(["proof-1"]);
    expect([...NOMINATIVE_EVIDENCE_KEYS]).toEqual(expect.arrayContaining(["letterStoragePath", "pdfFileName"]));
  });

  it("journal : réécriture limitée à la société et aux objets du locataire, baux cédés et pièces comptables compris", async () => {
    mockTenant({
      secondaryContacts: [{ id: "tc-1", email: "conjoint@example.com" }],
      mandataires: [{ id: "tm-1", email: "mandataire@cabinet.fr" }],
      guarantees: [{ id: "g-1", guarantorIdUrl: null, deedFileUrl: null }],
    });
    prismaMock.lease.findMany.mockResolvedValue([{ id: "lease-1" }] as never);
    prismaMock.rentRevision.findMany.mockResolvedValue([{ id: "rev-1", notificationFileUrl: LETTER_1 }] as never);
    revisionProofsOf([{ entityId: "rev-1", attachmentStoragePath: LETTER_1 }]);
    prismaMock.leaseTenantHistory.findMany.mockResolvedValue([
      { leaseId: "lease-1", startDate: new Date("2020-01-01"), endDate: null },
      { leaseId: "lease-cede", startDate: new Date("2018-01-01"), endDate: new Date("2021-06-30") },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([{ id: "inv-1" }, { id: "quit-1" }] as never);
    prismaMock.payment.findMany.mockResolvedValue([{ id: "pay-1" }] as never);
    prismaMock.leaseAmendment.findMany.mockResolvedValue([
      { id: "av-1", leaseId: "lease-1", effectiveDate: new Date("2023-01-01") },
      { id: "av-cede-pendant", leaseId: "lease-cede", effectiveDate: new Date("2020-01-01") },
      { id: "av-cede-apres", leaseId: "lease-cede", effectiveDate: new Date("2022-01-01") },
    ] as never);

    await anonymizeTenant("soc-1", "t-1");

    expect(prismaMock.invoice.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { societyId: "soc-1", tenantId: "t-1" } }));
    expect(prismaMock.payment.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { invoiceId: { in: ["inv-1", "quit-1"] } } }));
    const calls = journalCalls();
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.sql).toContain('"societyId" = ?');
      expect(call.values).toContain("soc-1");
      const targets = journalTargets(call);
      expect(targets).toEqual(
        expect.arrayContaining([
          "Tenant:t-1",
          "TenantContact:tc-1",
          "TenantMandataire:tm-1",
          "Lease:lease-1",
          "Lease:lease-cede",
          "RentRevision:rev-1",
          "EmailDeliveryProof:proof-1",
          "Document:doc-1",
          "Invoice:inv-1",
          "Invoice:quit-1",
          "Payment:pay-1",
          "Guarantee:g-1",
          "LeaseAmendment:av-1",
          "LeaseAmendment:av-cede-pendant",
        ])
      );
      // Avenant d'un bail cédé pris après son départ : objet du repreneur, non touché.
      expect(targets).not.toContain("LeaseAmendment:av-cede-apres");
    }
    const fileRewrites = calls.filter((c) => c.values.includes(ERASED_FILE_LABEL));
    expect(fileRewrites.some((c) => c.values.includes(wholeTermPattern(LETTER_1)))).toBe(true);
  });

  it("journal : noms de fichiers des documents supprimés et des preuves (lus avant nettoyage) et forme simplifiée du nom", async () => {
    mockTenant();
    prismaMock.document.findMany.mockResolvedValue([
      { id: "doc-1", storagePath: "documents/soc-1/1798_x_CNI_Alice_Martin.pdf", fileUrl: null, fileName: "CNI_Alice_Martin.pdf" },
    ] as never);
    prismaMock.emailDeliveryProof.findMany.mockImplementation((async (args: { where: Record<string, unknown> }) =>
      args.where.entityType === "RentRevision"
        ? []
        : [
            {
              id: "proof-1",
              leaseId: "lease-9",
              attachmentFileName: "revision-loyer_2027-01-01_Lot_A1_Alice_Martin.pdf",
              evidence: { pdfFileName: "revision-loyer_2027-01-01_Lot_A1_Alice_Martin.pdf", filename: "Relance_Alice_Martin.pdf", sender: "x" },
            },
          ]) as never);

    await anonymizeTenant("soc-1", "t-1");

    const patterns = journalCalls().map((c) => ({ pattern: c.values[0], replacement: c.values[1], targets: journalTargets(c) }));
    const replaced = (term: string) => patterns.find((p) => p.pattern === wholeTermPattern(term))?.replacement;
    expect(replaced("CNI_Alice_Martin.pdf")).toBe(ERASED_FILE_LABEL);
    expect(replaced("revision-loyer_2027-01-01_Lot_A1_Alice_Martin.pdf")).toBe(ERASED_FILE_LABEL);
    expect(replaced("Relance_Alice_Martin.pdf")).toBe(ERASED_FILE_LABEL);
    expect(replaced("Alice_Martin")).toBe(ANONYMIZED_LABEL);
    expect(replaced("Alice Martin")).toBe(ANONYMIZED_LABEL);
    expect(patterns[0].targets).toContain("Lease:lease-9");
  });

  it("C4 anonymisation du repreneur : le courrier adressé au cédant n'est ni effacé ni délié", async () => {
    const CEDANT_LETTER = "leases/soc-1/revisions/2026/1790000000000_c_revision-loyer_Bob_Durand.pdf";
    mockTenant();
    prismaMock.lease.findMany.mockResolvedValue([{ id: "lease-1" }] as never);
    prismaMock.rentRevision.findMany.mockResolvedValue([
      { id: "rev-cedant", notificationFileUrl: CEDANT_LETTER },
      { id: "rev-sans-preuve", notificationFileUrl: LETTER_1 },
    ] as never);
    prismaMock.emailDeliveryProof.findMany.mockImplementation((async (args: { where: Record<string, unknown> }) => {
      if (args.where.entityType === "RentRevision") return [];
      if (args.where.attachmentStoragePath) return [{ attachmentStoragePath: CEDANT_LETTER, tenantId: "t-cedant" }];
      return [{ id: "proof-1" }];
    }) as never);

    await anonymizeTenant("soc-1", "t-1");

    expect(prismaMock.emailDeliveryProof.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { societyId: "soc-1", attachmentStoragePath: { in: [CEDANT_LETTER, LETTER_1] }, tenantId: { not: "t-1" } },
      })
    );
    expect(queuedPaths()).not.toContain(CEDANT_LETTER);
    expect(queuedPaths()).toContain(LETTER_1);
    expect(prismaMock.rentRevision.updateMany).toHaveBeenCalledWith({
      where: { lease: { societyId: "soc-1" }, notificationFileUrl: { in: [LETTER_1] } },
      data: { notificationFileUrl: null },
    });
    for (const call of journalCalls()) expect(journalTargets(call)).not.toContain("RentRevision:rev-cedant");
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

describe("tenantTraceTerms", () => {
  it("chemins et noms de fichiers d'abord (les plus longs), puis le nom d'une personne physique", () => {
    const terms = tenantTraceTerms({
      isNaturalPerson: true,
      names: ["Alice Martin", "Martin Alice", null, "Al"],
      paths: ["leases/soc-1/revisions/2027/x_Alice_Martin.pdf"],
    });
    expect(terms[0]).toEqual({ term: "leases/soc-1/revisions/2027/x_Alice_Martin.pdf", replacement: ERASED_FILE_LABEL });
    expect(terms).toContainEqual({ term: "x_Alice_Martin.pdf", replacement: ERASED_FILE_LABEL });
    expect(terms).toContainEqual({ term: "Alice Martin", replacement: ANONYMIZED_LABEL });
    expect(terms.some((t) => t.term === "Al")).toBe(false);
  });

  it("personne morale : raison sociale conservée ; termes avec guillemet ou barre oblique inverse écartés", () => {
    const terms = tenantTraceTerms({ isNaturalPerson: false, names: ["SARL Dupont"], paths: ['leases/soc-1/revisions/a"b.pdf'] });
    expect(terms).toEqual([]);
  });

  it("nom accentué : forme d'origine, variante sans accents et forme simplifiée des noms de fichiers", () => {
    const terms = tenantTraceTerms({ isNaturalPerson: true, names: ["Élodie  Dupré-Léger"], paths: [], fileNames: ["CNI_Elodie_Dupre-Leger.pdf"] });
    expect(terms).toEqual(
      expect.arrayContaining([
        { term: "CNI_Elodie_Dupre-Leger.pdf", replacement: ERASED_FILE_LABEL },
        { term: "Élodie Dupré-Léger", replacement: ANONYMIZED_LABEL },
        { term: "Elodie Dupre-Leger", replacement: ANONYMIZED_LABEL },
        { term: "Elodie_Dupre-Leger", replacement: ANONYMIZED_LABEL },
      ])
    );
  });
});

describe("wholeTermPattern", () => {
  it("terme entier : ni lettre, chiffre ou trait d'union avant ou après ; le tiret bas sépare", () => {
    expect(wholeTermPattern("Martin")).toBe("(?<![[:alnum:]À-ÖØ-öø-ÿ-])Martin(?![[:alnum:]À-ÖØ-öø-ÿ-])");
    expect(wholeTermPattern("a.b")).toContain("a\\.b");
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
