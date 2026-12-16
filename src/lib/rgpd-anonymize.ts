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
  /**
   * Fiche laissée intacte : restaurée (ou réactivée) entre la sélection et le
   * verrou (option `onlyIfStillArchived`, cron de conservation).
   */
  skipped?: "restored";
};

export type AnonymizeTenantOptions = {
  /** Demande RGPD à l'origine de l'effacement (suivi des fichiers restants). */
  gdprRequestId?: string | null;
  /**
   * Purge de conservation : état lu à la sélection. Sous le verrou de la ligne,
   * la fiche est sautée si elle est redevenue active (`isActive = true`) ou si
   * elle était archivée (`deletedAt`) et ne l'est plus — restauration
   * concurrente (`restoreTenant`). Absent : l'effacement a lieu quel que soit
   * l'état (demande RGPD).
   */
  onlyIfStillArchived?: { deletedAt: Date | null };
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

  const filePaths = storagePathsFrom(
    [
      tenant.idDocumentUrl,
      isNaturalPerson ? tenant.kbisFileUrl : null,
      tenant.insuranceFileUrl,
      ...tenant.guarantees.flatMap((g) => [g.guarantorIdUrl, g.deedFileUrl]),
      ...tenant.documentChecklist.map((d) => d.fileUrl),
      ...deletableDocuments.flatMap((d) => [d.storagePath, d.fileUrl]),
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

  const written = await prisma.$transaction(async (tx) => {
    // Verrou de la ligne (FOR NO KEY UPDATE, incompatible avec le FOR UPDATE de
    // `restoreTenant`) : une restauration en cours se termine avant cette
    // relecture, une restauration lancée ensuite attend la fin de l'effacement
    // puis le refuse (courriel anonymisé).
    const locked = await tx.$queryRaw<Array<{ isActive: boolean; deletedAt: Date | null }>>`
      SELECT "isActive", "deletedAt" FROM "Tenant"
      WHERE "id" = ${tenant.id} AND "societyId" = ${societyId}
      FOR NO KEY UPDATE`;
    if (options.onlyIfStillArchived) {
      const row = locked?.[0];
      const wasArchived = options.onlyIfStillArchived.deletedAt !== null;
      if (!row || row.isActive || (wasArchived && row.deletedAt === null)) return false;
    }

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
    return true;
  });

  if (written === false) {
    return {
      tenantId: tenant.id,
      alreadyAnonymized,
      documentsDeleted: 0,
      filesDeleted: 0,
      filesPending: 0,
      contactsAnonymized: 0,
      contactsKept: 0,
      skipped: "restored",
    };
  }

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
