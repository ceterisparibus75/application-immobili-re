import { createClient } from "@supabase/supabase-js";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { extractSocietyStoragePath } from "@/lib/society-storage";
import { insuranceStoragePrefix, isTenantInsurancePath } from "@/lib/tenant-insurance";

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
 *   d'assurance (dossier `insurance/<tenantId>/`, anciennes comprises).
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

function storageBucketClient() {
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseKey) return null;
  return createClient(supabaseUrl, supabaseKey).storage.from(env.SUPABASE_STORAGE_BUCKET ?? "documents");
}

/**
 * Attestations d'assurance du locataire (A171, 17/12/2026) : rangées hors préfixe
 * société, sous `insurance/<tenantId>/`. Le chemin enregistré et TOUT le contenu du
 * dossier (attestations remplacées avant la suppression au remplacement) sont
 * effacés ; seuls les fichiers directs de ce dossier sont retenus.
 */
async function tenantInsurancePaths(tenantId: string, storedPath: string | null): Promise<string[]> {
  const paths = new Set<string>();
  if (isTenantInsurancePath(storedPath, tenantId)) paths.add(storedPath);
  const bucket = storageBucketClient();
  if (!bucket) return [...paths];
  const prefix = insuranceStoragePrefix(tenantId);
  try {
    const { data, error } = await bucket.list(prefix.slice(0, -1), { limit: 1000 });
    if (error) {
      console.error("[rgpd-anonymize] liste des attestations d'assurance impossible", error.message);
    }
    for (const object of data ?? []) {
      const path = `${prefix}${object.name}`;
      if (isTenantInsurancePath(path, tenantId)) paths.add(path);
    }
  } catch (error) {
    console.error("[rgpd-anonymize] liste des attestations d'assurance impossible", error);
  }
  return [...paths];
}

async function removeStorageObjects(paths: string[]): Promise<number> {
  if (paths.length === 0) return 0;
  const bucket = storageBucketClient();
  if (!bucket) return 0;
  try {
    const { data, error } = await bucket.remove(paths);
    if (error) {
      console.error("[rgpd-anonymize] suppression des fichiers échouée", error.message);
      return 0;
    }
    return data?.length ?? 0;
  } catch (error) {
    console.error("[rgpd-anonymize] suppression des fichiers échouée", error);
    return 0;
  }
}

export type TenantAnonymizationResult = {
  tenantId: string;
  alreadyAnonymized: boolean;
  documentsDeleted: number;
  filesDeleted: number;
};

/**
 * Anonymise un locataire de la société. `knownEmails` : adresses à effacer en
 * plus de celles du locataire (ex. adresse de la demande RGPD).
 */
export async function anonymizeTenant(
  societyId: string,
  tenantId: string,
  knownEmails: string[] = []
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
        ...uniqueEmails.map((email) => ({ recipientEmail: { equals: email, mode: "insensitive" as const } })),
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
  });

  const filesDeleted = await removeStorageObjects([
    ...filePaths,
    ...(await tenantInsurancePaths(tenant.id, tenant.insuranceStoragePath)),
  ]);

  return {
    tenantId: tenant.id,
    alreadyAnonymized,
    documentsDeleted: deletableDocuments.length,
    filesDeleted,
  };
}

/**
 * Efface les données d'une personne qui n'est pas locataire en titre mais
 * figure comme mandataire ou contact secondaire d'un locataire de la société.
 */
export async function eraseTenantRelatedPerson(societyId: string, email: string): Promise<number> {
  const insensitive = { equals: email.trim(), mode: "insensitive" as const };
  const [mandataires, contacts] = await prisma.$transaction([
    prisma.tenantMandataire.deleteMany({ where: { email: insensitive, tenant: { societyId } } }),
    prisma.tenantContact.deleteMany({ where: { email: insensitive, tenant: { societyId } } }),
  ]);
  return mandataires.count + contacts.count;
}
