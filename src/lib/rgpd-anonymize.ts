import { prisma } from "@/lib/prisma";
import { extractSocietyStoragePath } from "@/lib/society-storage";
import { insuranceStoragePrefix, isTenantInsurancePath } from "@/lib/tenant-insurance";
import { enqueueStorageDeletions, flushStorageDeletions } from "@/lib/rgpd-storage-deletion";
import { escapeLikeWildcards } from "@/lib/prisma-like";

/**
 * Anonymisation RGPD d'un locataire (droit à l'effacement, purge de conservation).
 * Fonction interne sans contrôle d'accès : appelée par la route de traitement
 * des demandes (ADMIN_SOCIETE) et par le cron de conservation.
 *
 * - Préfixe unique `anonymized_` (l'ancien préfixe `anonymise-` de la route est
 *   reconnu comme déjà anonymisé) ; opération idempotente.
 * - Effacés : identité, coordonnées, représentant légal, raison sociale d'une
 *   personne physique, contacts secondaires, mandataires, accès et liens du
 *   portail, identité des garants, coordonnées bancaires des mandats SEPA,
 *   destinataires et copies HTML des preuves d'envoi, courriels dans le journal
 *   d'audit, documents non comptables et leurs fichiers, attestations
 *   d'assurance (dossier `insurance/<tenantId>/`, anciennes comprises), fiche
 *   Contact principale créée avec le locataire (`Contact.tenantId`, A251) —
 *   sauf si elle sert aussi ailleurs (voir `isContactUsedElsewhere`).
 * - Fichiers (A252) : chemins inscrits dans la file `RgpdStorageDeletion` dans
 *   la même transaction que l'effacement des références, puis supprimés ; un
 *   échec du Storage laisse la file pour la reprise du cron
 *   (`src/lib/rgpd-storage-deletion.ts`) et se lit dans `filesPending`.
 * - Conservés (obligations comptables et preuve, 10 ans) : factures, quittances,
 *   baux, avenants, états des lieux, pièces rattachées à une écriture.
 */

export const ANONYMIZED_EMAIL_PREFIX = "anonymized_";
const LEGACY_ANONYMIZED_EMAIL_PREFIX = "anonymise-";
const ANONYMIZED_EMAIL_DOMAIN = "purge.rgpd";
export const ANONYMIZED_LABEL = "Locataire anonymisé";

/** Catégories de documents conservées malgré l'effacement (pièces comptables et contractuelles). */
export const RETAINED_DOCUMENT_CATEGORIES = [
  "quittance",
  "facture",
  "bail",
  "avenant",
  "etat_des_lieux",
  "comptes_annuels",
  "liasse_fiscale",
];

export function anonymizedEmailFor(tenantId: string): string {
  return `${ANONYMIZED_EMAIL_PREFIX}${tenantId}@${ANONYMIZED_EMAIL_DOMAIN}`;
}

export function isAnonymizedEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const lower = email.toLowerCase();
  return lower.startsWith(ANONYMIZED_EMAIL_PREFIX) || lower.startsWith(LEGACY_ANONYMIZED_EMAIL_PREFIX);
}

/** « jean.dupont@exemple.fr » → « j***@exemple.fr » (journal après effacement). */
export function maskEmail(email: string): string {
  const [local, domain] = email.trim().split("@");
  if (!domain) return "***";
  return `${local.slice(0, 1)}***@${domain}`;
}

/** Filtre Prisma : locataires pas encore anonymisés (nouveau et ancien préfixe). */
export const NOT_ANONYMIZED_TENANT_FILTER = {
  NOT: [
    { email: { startsWith: ANONYMIZED_EMAIL_PREFIX } },
    { email: { startsWith: LEGACY_ANONYMIZED_EMAIL_PREFIX } },
  ],
};

/**
 * Clés du JSON d'une preuve d'envoi qui portent un nom ou un chemin de fichier (donc le nom du
 * locataire) : courrier de révision, facture, décompte de charges, courrier type.
 */
export const NOMINATIVE_EVIDENCE_KEYS = [
  "letterStoragePath",
  "pdfFileName",
  "fileName",
  "filename",
  "attachmentFileName",
  "attachmentFilename",
  "tenantName",
] as const;

/** Libellé qui remplace un chemin ou un nom de fichier effacé dans le journal d'audit. */
export const ERASED_FILE_LABEL = "[fichier effacé]";

/**
 * Termes à remplacer dans le journal d'audit à l'anonymisation d'un locataire (décision
 * « Preuve et journal » du 17/12/2026) : chemins et noms de fichiers effacés (le nom du
 * locataire y figure), puis son nom pour une personne physique (la raison sociale d'une personne
 * morale est conservée). Les plus longs d'abord (un chemin avant le nom qu'il contient) ;
 * termes trop courts (moins de 3 caractères) ou contenant un guillemet ou une barre oblique
 * inverse écartés, pour ne jamais casser le JSON.
 */
export function tenantTraceTerms(input: {
  isNaturalPerson: boolean;
  names: Array<string | null | undefined>;
  paths: Array<string | null | undefined>;
}): Array<{ term: string; replacement: string }> {
  const usable = (v: string | null | undefined): v is string => typeof v === "string" && v.trim().length >= 3 && !/["\\]/.test(v);
  const files = new Set<string>();
  for (const path of input.paths.filter(usable)) {
    files.add(path.trim());
    const base = path.trim().split("/").pop();
    if (base && usable(base)) files.add(base);
  }
  const terms = [...files].map((term) => ({ term, replacement: ERASED_FILE_LABEL }));
  if (input.isNaturalPerson) {
    for (const name of new Set(input.names.filter(usable).map((n) => n.trim()))) {
      if (name !== ANONYMIZED_LABEL) terms.push({ term: name, replacement: ANONYMIZED_LABEL });
    }
  }
  return terms.sort((a, b) => b.term.length - a.term.length);
}

/**
 * Remplace les termes (`tenantTraceTerms`) dans le journal d'audit de la société, dans les seules
 * entrées qui concernent le locataire : sa fiche, ses baux, ses révisions, ses preuves d'envoi et
 * ses documents supprimés. Une entrée d'un autre locataire ou d'une autre société n'est jamais
 * touchée, même si elle contient le même nom. Même méthode que pour les adresses électroniques.
 */
export async function rewriteTenantTracesInAuditLog(
  tx: { $executeRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<number> },
  input: {
    societyId: string;
    tenantId: string;
    leaseIds: string[];
    revisionIds: string[];
    proofIds: string[];
    documentIds: string[];
    terms: Array<{ term: string; replacement: string }>;
  }
): Promise<void> {
  const { societyId, tenantId, leaseIds, revisionIds, proofIds, documentIds } = input;
  for (const { term, replacement } of input.terms) {
    const pattern = escapePostgresRegex(term);
    const like = "%" + escapeLikeWildcards(term) + "%";
    await tx.$executeRaw`UPDATE "AuditLog" SET "details" = regexp_replace("details"::text, ${pattern}, ${replacement}, 'gi')::jsonb WHERE "societyId" = ${societyId} AND "details" IS NOT NULL AND "details"::text ILIKE ${like} AND (("entity" = 'Tenant' AND "entityId" = ${tenantId}) OR ("entity" = 'Lease' AND "entityId" = ANY(${leaseIds})) OR ("entity" = 'RentRevision' AND "entityId" = ANY(${revisionIds})) OR ("entity" = 'EmailDeliveryProof' AND "entityId" = ANY(${proofIds})) OR ("entity" = 'Document' AND "entityId" = ANY(${documentIds})))`;
  }
}

/** Échappe une valeur pour une expression régulière PostgreSQL (syntaxe ARE). */
export function escapePostgresRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function storagePathsFrom(values: Array<string | null | undefined>, societyId: string): string[] {
  const paths = new Set<string>();
  for (const value of values) {
    if (!value) continue;
    const path = extractSocietyStoragePath(value, societyId);
    if (path) paths.add(path);
  }
  return [...paths];
}

/** Usages d'une fiche Contact qui ne relèvent pas du rôle de locataire. */
const CONTACT_USAGE_SELECT = {
  id: true,
  contactType: true,
  _count: { select: { maintenances: true, managedLeases: true, thirdPartyStatements: true } },
} as const;

type ContactUsage = {
  id: string;
  contactType: string;
  _count: { maintenances: number; managedLeases: number; thirdPartyStatements: number };
};

/**
 * La fiche Contact sert-elle à autre chose qu'au locataire (A251) ? Type changé
 * (prestataire, agence…), intervenant d'une maintenance, gestionnaire d'un bail
 * ou tiers d'un relevé de gestion : ces usages ont leur propre base légale
 * (contrat avec le fournisseur, pièces de gestion). La fiche est alors
 * conservée, détachée du locataire effacé, et signalée pour revue manuelle.
 */
export function isContactUsedElsewhere(contact: ContactUsage): boolean {
  return (
    contact.contactType !== "LOCATAIRE" ||
    contact._count.maintenances > 0 ||
    contact._count.managedLeases > 0 ||
    contact._count.thirdPartyStatements > 0
  );
}

/** Valeurs d'une fiche Contact anonymisée (la fiche reste pour les liens historiques). */
export const ANONYMIZED_CONTACT_DATA = {
  name: ANONYMIZED_LABEL,
  company: null,
  specialty: null,
  email: null,
  phone: null,
  mobile: null,
  addressLine1: null,
  city: null,
  postalCode: null,
  notes: null,
  isActive: false,
};

export type TenantAnonymizationResult = {
  tenantId: string;
  alreadyAnonymized: boolean;
  documentsDeleted: number;
  filesDeleted: number;
  /** Fichiers ou dossiers restés dans la file de suppression (Storage en échec). */
  filesPending: number;
  /** Fiches Contact du locataire anonymisées. */
  contactsAnonymized: number;
  /** Fiches Contact conservées (utilisées ailleurs), détachées du locataire. */
  contactsKept: number;
};

export type AnonymizeTenantOptions = {
  /** Demande RGPD à l'origine de l'effacement (suivi des fichiers restants). */
  gdprRequestId?: string | null;
};

/**
 * Anonymise un locataire de la société. `knownEmails` : adresses à effacer en
 * plus de celles du locataire (ex. adresse de la demande RGPD).
 */
export async function anonymizeTenant(
  societyId: string,
  tenantId: string,
  knownEmails: string[] = [],
  options: AnonymizeTenantOptions = {}
): Promise<TenantAnonymizationResult | null> {
  const tenant = await prisma.tenant.findFirst({
    where: { id: tenantId, societyId },
    select: {
      id: true,
      entityType: true,
      displayName: true,
      firstName: true,
      lastName: true,
      email: true,
      billingEmail: true,
      legalRepEmail: true,
      idDocumentUrl: true,
      kbisFileUrl: true,
      insuranceFileUrl: true,
      insuranceStoragePath: true,
      secondaryContacts: { select: { email: true } },
      mandataires: { select: { email: true } },
      guarantees: { select: { guarantorIdUrl: true, deedFileUrl: true } },
      documentChecklist: { select: { fileUrl: true } },
    },
  });
  if (!tenant) return null;

  const alreadyAnonymized = isAnonymizedEmail(tenant.email);
  const emails = [
    ...knownEmails,
    tenant.email,
    tenant.billingEmail,
    tenant.legalRepEmail,
    ...tenant.secondaryContacts.map((c) => c.email),
    ...tenant.mandataires.map((m) => m.email),
  ]
    .filter((email): email is string => !!email && email.includes("@") && !isAnonymizedEmail(email))
    .map((email) => email.trim().toLowerCase());
  const uniqueEmails = [...new Set(emails)];
  const anonymizedEmail = anonymizedEmailFor(tenant.id);
  const isNaturalPerson = tenant.entityType !== "PERSONNE_MORALE";

  // Documents non comptables du locataire (et non rattachés à une écriture, un relevé, un avenant…)
  const deletableDocuments = await prisma.document.findMany({
    where: {
      societyId,
      tenantId: tenant.id,
      OR: [{ category: null }, { category: { notIn: RETAINED_DOCUMENT_CATEGORIES } }],
      journalEntries: { none: {} },
      leaseAmendments: { none: {} },
      leaseTenantHistoryTransfers: { none: {} },
      versions: { none: {} },
      thirdPartyStatement: { is: null },
    },
    select: { id: true, storagePath: true, fileUrl: true },
  });

  // Courriers de révision envoyés au locataire (décision « Effacer le lien » de l'utilisateur du
  // 17/12/2026, relectures R20 et R21) : chemins réunis depuis trois sources — ses preuves d'envoi
  // de révision, ses documents supprimables placés sous le préfixe des courriers, et les révisions
  // de ses baux (bail cédé depuis : la preuve et le document restent à son nom). Les PDF partent
  // avec les autres fichiers ; ces chemins sont vidés sur toute révision (`notificationFileUrl`)
  // et toute preuve (`attachmentStoragePath`) de la société. Les empreintes sont gardées.
  const revisionLetterPrefix = `leases/${societyId}/revisions/`;
  const tenantRevisionProofs =
    (await prisma.emailDeliveryProof.findMany({
      where: { societyId, tenantId: tenant.id, entityType: "RentRevision", attachmentStoragePath: { startsWith: revisionLetterPrefix } },
      select: { entityId: true, attachmentStoragePath: true },
    })) ?? [];
  const tenantLeases = (await prisma.lease.findMany({ where: { societyId, tenantId: tenant.id }, select: { id: true } })) ?? [];
  const revisionLetters =
    (await prisma.rentRevision.findMany({
      where: { lease: { societyId, tenantId: tenant.id }, notificationFileUrl: { not: null } },
      select: { id: true, notificationFileUrl: true },
    })) ?? [];
  const revisionLetterPaths = storagePathsFrom(
    [
      ...tenantRevisionProofs.map((p) => p.attachmentStoragePath),
      ...deletableDocuments.flatMap((d) => [d.storagePath, d.fileUrl]),
      ...revisionLetters.map((r) => r.notificationFileUrl),
    ],
    societyId
  ).filter((path) => path.startsWith(revisionLetterPrefix));
  // Révisions concernées par ce locataire (journal) : celles de ses baux et celles de ses preuves.
  const tenantRevisionIds = [
    ...new Set([
      ...revisionLetters.map((r) => r.id),
      ...tenantRevisionProofs.map((p) => p.entityId).filter((id): id is string => Boolean(id)),
    ]),
  ];

  const filePaths = storagePathsFrom(
    [
      tenant.idDocumentUrl,
      isNaturalPerson ? tenant.kbisFileUrl : null,
      tenant.insuranceFileUrl,
      ...tenant.guarantees.flatMap((g) => [g.guarantorIdUrl, g.deedFileUrl]),
      ...tenant.documentChecklist.map((d) => d.fileUrl),
      ...deletableDocuments.flatMap((d) => [d.storagePath, d.fileUrl]),
      ...revisionLetterPaths,
    ],
    societyId
  );
  // Attestation enregistrée + tout le dossier du locataire (anciennes versions).
  const storagePaths = [
    ...filePaths,
    ...(isTenantInsurancePath(tenant.insuranceStoragePath, tenant.id) ? [tenant.insuranceStoragePath] : []),
  ];
  const queuedPaths = [...new Set([...storagePaths, insuranceStoragePrefix(tenant.id)])];

  // Fiche Contact principale (créée avec le locataire, lien unique Contact.tenantId).
  const linkedContacts: ContactUsage[] = await prisma.contact.findMany({
    where: { tenantId: tenant.id },
    select: CONTACT_USAGE_SELECT,
  });
  const contactsToAnonymize = linkedContacts.filter((c) => !isContactUsedElsewhere(c)).map((c) => c.id);
  const contactsToKeep = linkedContacts.filter(isContactUsedElsewhere).map((c) => c.id);

  await prisma.$transaction(async (tx) => {
    await tx.tenant.update({
      where: { id: tenant.id },
      data: {
        displayName: ANONYMIZED_LABEL,
        firstName: null,
        lastName: null,
        birthDate: null,
        birthPlace: null,
        personalAddress: null,
        idDocumentUrl: null,
        idExpiresAt: null,
        email: anonymizedEmail,
        billingEmail: null,
        phone: null,
        mobile: null,
        notes: null,
        defaultInvoiceNote: null,
        legalRepName: null,
        legalRepTitle: null,
        legalRepEmail: null,
        legalRepPhone: null,
        insuranceFileUrl: null,
        insuranceStoragePath: null,
        ...(isNaturalPerson
          ? {
              companyName: null,
              companyAddress: null,
              siret: null,
              siren: null,
              vatNumber: null,
              autoEntrepreneurSiret: null,
              kbisFileUrl: null,
            }
          : {}),
        isActive: false,
      },
    });

    if (contactsToAnonymize.length > 0) {
      await tx.contact.updateMany({ where: { id: { in: contactsToAnonymize } }, data: ANONYMIZED_CONTACT_DATA });
      await tx.contactNote.deleteMany({ where: { contactId: { in: contactsToAnonymize } } });
    }
    if (contactsToKeep.length > 0) {
      await tx.contact.updateMany({ where: { id: { in: contactsToKeep } }, data: { tenantId: null } });
    }

    await tx.tenantContact.deleteMany({ where: { tenantId: tenant.id } });
    await tx.portalMagicLink.deleteMany({ where: { tenantId: tenant.id } });
    await tx.tenantMandataire.deleteMany({ where: { tenantId: tenant.id } });
    await tx.tenantPortalAccess.deleteMany({ where: { tenantId: tenant.id } });

    await tx.guarantee.updateMany({
      where: { tenantId: tenant.id },
      data: { guarantorName: null, guarantorAddress: null, guarantorIdUrl: null, deedFileUrl: null, depositAccountInfo: null },
    });
    await tx.sepaMandate.updateMany({
      where: { tenantId: tenant.id, societyId },
      data: { ibanLast4: null, bankName: null },
    });
    await tx.tenantDocument.updateMany({
      where: { tenantId: tenant.id },
      data: { fileUrl: null, notes: null },
    });

    // Preuves d'envoi : destinataire et copie HTML effacés, empreintes conservées.
    const proofWhere = {
      societyId,
      OR: [
        { tenantId: tenant.id },
        ...uniqueEmails.map((email) => ({ recipientEmail: { equals: escapeLikeWildcards(email), mode: "insensitive" as const } })),
      ],
    };
    const proofs = await tx.emailDeliveryProof.findMany({ where: proofWhere, select: { id: true } });
    await tx.emailDeliveryProof.updateMany({
      where: proofWhere,
      data: { recipientEmail: anonymizedEmail, recipientName: null, htmlSnapshot: null },
    });

    if (deletableDocuments.length > 0) {
      await tx.document.deleteMany({ where: { id: { in: deletableDocuments.map((d) => d.id) }, societyId } });
    }
    if (revisionLetterPaths.length > 0) {
      await tx.rentRevision.updateMany({
        where: { lease: { societyId }, notificationFileUrl: { in: revisionLetterPaths } },
        data: { notificationFileUrl: null },
      });
      await tx.emailDeliveryProof.updateMany({
        where: { societyId, attachmentStoragePath: { in: revisionLetterPaths } },
        data: { attachmentStoragePath: null },
      });
    }

    // Décision « Preuve et journal » de l'utilisateur du 17/12/2026 (relecture R21) : le nom du
    // locataire figure dans le nom des fichiers joints. Ses preuves perdent les clés nominatives
    // du JSON et le nom du fichier joint ; les empreintes restent intactes.
    const tenantProofIds = proofs.map((p) => p.id);
    if (tenantProofIds.length > 0) {
      await tx.$executeRaw`UPDATE "EmailDeliveryProof" SET "evidence" = CASE WHEN "evidence" IS NULL THEN NULL ELSE ("evidence"::jsonb - ${[...NOMINATIVE_EVIDENCE_KEYS]}::text[]) END, "attachmentFileName" = NULL WHERE "societyId" = ${societyId} AND "id" = ANY(${tenantProofIds})`;
    }

    // Journal d'audit : nom du locataire et noms ou chemins de ses courriers remplacés, dans les
    // seules entrées qui le concernent (sa fiche, ses baux, ses révisions, ses preuves, ses
    // documents supprimés) ; aucune autre entrée n'est touchée.
    const traceTerms = tenantTraceTerms({
      isNaturalPerson,
      names: [tenant.displayName, tenant.firstName && tenant.lastName ? `${tenant.firstName} ${tenant.lastName}` : null, tenant.firstName && tenant.lastName ? `${tenant.lastName} ${tenant.firstName}` : null],
      paths: [...revisionLetterPaths, ...deletableDocuments.flatMap((d) => [d.storagePath, d.fileUrl])],
    });
    await rewriteTenantTracesInAuditLog(tx, {
      societyId,
      tenantId: tenant.id,
      leaseIds: tenantLeases.map((l) => l.id),
      revisionIds: tenantRevisionIds,
      proofIds: tenantProofIds,
      documentIds: deletableDocuments.map((d) => d.id),
      terms: traceTerms,
    });

    // Courriels de la personne dans le journal d'audit et les événements de remise.
    for (const email of uniqueEmails) {
      const pattern = escapePostgresRegex(email);
      await tx.$executeRaw`UPDATE "AuditLog" SET "details" = regexp_replace("details"::text, ${pattern}, ${anonymizedEmail}, 'gi')::jsonb WHERE "societyId" = ${societyId} AND "details" IS NOT NULL AND "details"::text ILIKE ${"%" + email + "%"}`;
      if (proofs.length > 0) {
        const proofIds = proofs.map((p) => p.id);
        await tx.$executeRaw`UPDATE "EmailDeliveryEvent" SET "payload" = regexp_replace("payload"::text, ${pattern}, ${anonymizedEmail}, 'gi')::jsonb WHERE "proofId" = ANY(${proofIds}) AND "payload" IS NOT NULL`;
      }
    }

    // Les références disparaissent de la base : la liste des fichiers à
    // supprimer est enregistrée dans la même transaction (A252).
    await enqueueStorageDeletions(
      tx,
      queuedPaths.map((storagePath) => ({
        storagePath,
        societyId,
        tenantId: tenant.id,
        gdprRequestId: options.gdprRequestId ?? null,
      }))
    );
  });

  const storage = await flushStorageDeletions(queuedPaths);

  return {
    tenantId: tenant.id,
    alreadyAnonymized,
    documentsDeleted: deletableDocuments.length,
    filesDeleted: storage.filesDeleted,
    filesPending: storage.pending,
    contactsAnonymized: contactsToAnonymize.length,
    contactsKept: contactsToKeep.length,
  };
}

/**
 * Efface les données d'une personne qui n'est pas locataire en titre mais
 * figure comme mandataire ou contact secondaire d'un locataire de la société,
 * ainsi que les fiches Contact « Locataire » orphelines de cette adresse
 * (locataire supprimé : `Contact.tenantId` remis à null), sauf si elles
 * servent ailleurs (`isContactUsedElsewhere`).
 */
export async function eraseTenantRelatedPerson(societyId: string, email: string): Promise<number> {
  const insensitive = { equals: escapeLikeWildcards(email.trim()), mode: "insensitive" as const };
  const orphanContacts: ContactUsage[] = await prisma.contact.findMany({
    where: { societyId, tenantId: null, contactType: "LOCATAIRE", email: insensitive },
    select: CONTACT_USAGE_SELECT,
  });
  const orphanIds = orphanContacts.filter((c) => !isContactUsedElsewhere(c)).map((c) => c.id);
  const [mandataires, contacts, orphans] = await prisma.$transaction([
    prisma.tenantMandataire.deleteMany({ where: { email: insensitive, tenant: { societyId } } }),
    prisma.tenantContact.deleteMany({ where: { email: insensitive, tenant: { societyId } } }),
    prisma.contact.updateMany({ where: { id: { in: orphanIds }, societyId }, data: ANONYMIZED_CONTACT_DATA }),
    prisma.contactNote.deleteMany({ where: { contactId: { in: orphanIds } } }),
  ]);
  return mandataires.count + contacts.count + orphans.count;
}
