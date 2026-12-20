import { tenantRetentionWhere, tenantRetentionCutoff } from "@/lib/tenant-retention";
import { prisma } from "@/lib/prisma";
import { extractSocietyStoragePath } from "@/lib/society-storage";
import { insuranceStoragePrefix, isTenantInsurancePath } from "@/lib/tenant-insurance";
import { enqueueStorageDeletions, flushStorageDeletions } from "@/lib/rgpd-storage-deletion";
import { escapeLikeWildcards } from "@/lib/prisma-like";
import { sanitizeStorageSegment, stripDiacritics } from "@/lib/storage-path";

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

/** Libellé qui remplace, dans le journal d'audit, le chemin ou le nom d'un fichier supprimé. */
export const ERASED_FILE_LABEL = "[fichier effacé]";
/**
 * Libellé qui remplace le nom d'une pièce conservée (pièce jointe d'une facture ou d'une
 * quittance, document gardé) : le fichier existe toujours, son nom ne figure plus au journal
 * (décision « Tous, deux libellés » de l'utilisateur, relecture R23).
 */
export const KEPT_FILE_LABEL = "[pièce conservée]";

type TraceTerm = { term: string; replacement: string };

/**
 * Termes à remplacer dans le journal d'audit à l'anonymisation d'un locataire (décision
 * « Preuve et journal » du 17/12/2026, relectures R21 à R23) :
 * - chemins et noms des fichiers supprimés (`paths`, `fileNames`) : « [fichier effacé] » ;
 * - chemins et noms des pièces conservées (`keptPaths`, `keptFileNames`) : « [pièce conservée] »
 *   (un nom présent dans les deux listes est un fichier supprimé) ;
 * - pour une personne physique, son nom sous chaque forme (« Alice Martin », « Martin Alice »),
 *   sa variante sans accents (« Elodie Dupre »), sa forme simplifiée des noms de fichiers
 *   (`sanitizeStorageSegment` : « Alice_Martin ») et sa forme à tirets bas avec accents
 *   (« Élodie_Dupré ») ; la raison sociale d'une personne morale est conservée.
 * Termes normalisés en NFC ; les plus longs d'abord ; moins de 3 caractères, guillemet ou barre
 * oblique inverse : écartés.
 */
export function tenantTraceTerms(input: {
  isNaturalPerson: boolean;
  names: Array<string | null | undefined>;
  paths: Array<string | null | undefined>;
  fileNames?: Array<string | null | undefined>;
  keptPaths?: Array<string | null | undefined>;
  keptFileNames?: Array<string | null | undefined>;
}): TraceTerm[] {
  const usable = (v: string | null | undefined): v is string => typeof v === "string" && v.trim().length >= 3 && !/["\\]/.test(v);
  const terms = new Map<string, string>();
  const addFiles = (values: Array<string | null | undefined>, replacement: string) => {
    for (const raw of values.filter(usable)) {
      const path = raw.trim().normalize("NFC");
      const base = path.split("/").pop();
      for (const form of [path, base]) if (form && usable(form) && !terms.has(form)) terms.set(form, replacement);
    }
  };
  addFiles([...input.paths, ...(input.fileNames ?? [])], ERASED_FILE_LABEL);
  addFiles([...(input.keptPaths ?? []), ...(input.keptFileNames ?? [])], KEPT_FILE_LABEL);
  if (input.isNaturalPerson) {
    for (const raw of input.names.filter(usable)) {
      const name = raw.trim().normalize("NFC").replace(/\s+/g, " ");
      if (name === ANONYMIZED_LABEL) continue;
      for (const form of [name, stripDiacritics(name), sanitizeStorageSegment(name), name.replace(/ /g, "_")]) {
        if (usable(form) && !terms.has(form)) terms.set(form, ANONYMIZED_LABEL);
      }
    }
  }
  return [...terms].map(([term, replacement]) => ({ term, replacement })).sort((a, b) => b.term.length - a.term.length);
}

/**
 * Remplacement des termes dans un texte, terme entier seulement : ni lettre, chiffre ou trait
 * d'union juste avant ou juste après (« rue Saint-Martin », « Martinez », « Martin-Pêcheur » ne
 * sont pas le nom « Martin ») ; le tiret bas sépare (« Lot_A1_Alice_Martin.pdf »). Casse et
 * casse ignorée ; texte et termes comparés en NFC (noms venus d'un Mac). Les
 * termes les plus longs l'emportent (« Anne De la Tour » avant « Anne De »). Limite : un nom
 * court suivi d'un autre mot (« Anne De » dans « Anne De Vries ») est remplacé, le reste demeure.
 */
export function buildTraceReplacer(terms: TraceTerm[]): (text: string) => string {
  const sorted = [...terms]
    .map((t) => ({ term: t.term.normalize("NFC"), replacement: t.replacement }))
    .filter((t) => t.term.length > 0)
    .sort((a, b) => b.term.length - a.term.length);
  if (sorted.length === 0) return (text) => text;
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const edge = "[\\p{L}\\p{N}\\p{M}-]";
  const re = new RegExp(`(?<!${edge})(?:${sorted.map((t) => escape(t.term)).join("|")})(?!${edge})`, "giu");
  const byLower = new Map<string, string>();
  for (const t of sorted) if (!byLower.has(t.term.toLowerCase())) byLower.set(t.term.toLowerCase(), t.replacement);
  const labelOf = (match: string) =>
    byLower.get(match.toLowerCase()) ??
    sorted.find((t) => new RegExp(`^${escape(t.term)}$`, "iu").test(match))?.replacement ??
    ANONYMIZED_LABEL;
  return (text) => {
    const normalized = text.normalize("NFC");
    const replaced = normalized.replace(re, labelOf);
    return replaced === normalized ? text : replaced;
  };
}

/** Applique `replace` à chaque chaîne d'une valeur JSON décodée (les clés sont gardées). */
export function rewriteJsonStrings(value: unknown, replace: (text: string) => string): unknown {
  if (typeof value === "string") return replace(value);
  if (Array.isArray(value)) return value.map((item) => rewriteJsonStrings(item, replace));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewriteJsonStrings(item, replace)]));
  }
  return value;
}

/**
 * Entités du journal d'audit qui désignent un objet du locataire (décision « Tous ses objets »
 * de l'utilisateur, relecture R22), avec les identifiants de ses objets.
 */
export type TenantAuditTargets = Partial<Record<string, string[]>>;

const AUDIT_TARGET_CHUNK = 1000;
const AUDIT_UPDATE_CHUNK = 500;

/**
 * Remplace les termes (`tenantTraceTerms`) dans le journal d'audit de la société, dans les seules
 * entrées qui désignent un objet du locataire (`targets`). Une entrée d'un autre locataire ou
 * d'une autre société n'est jamais touchée, même si elle contient le même nom.
 * Les entrées ciblées sont lues une seule fois (index `(societyId, entity, entityId)`, par lots),
 * les remplacements sont faits sur les valeurs JSON décodées (un nom en début de ligne, après un
 * saut de ligne, est remplacé) et seules les entrées modifiées sont réécrites, par lots
 * (relecture R23 : coût proportionnel au nombre d'entrées, non au nombre de termes × cibles).
 * Renvoie le nombre d'entrées modifiées.
 */
export async function rewriteTenantTracesInAuditLog(
  tx: {
    $queryRaw: <T = unknown>(query: TemplateStringsArray, ...values: unknown[]) => Promise<T>;
    $executeRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<number>;
  },
  input: {
    societyId: string;
    targets: TenantAuditTargets;
    terms: TraceTerm[];
  }
): Promise<number> {
  const pairs: Array<[string, string]> = [];
  for (const [entity, ids] of Object.entries(input.targets)) {
    for (const id of new Set(ids ?? [])) if (id) pairs.push([entity, id]);
  }
  if (pairs.length === 0 || input.terms.length === 0) return 0;
  const replace = buildTraceReplacer(input.terms);
  const { societyId } = input;
  let changed = 0;
  for (let i = 0; i < pairs.length; i += AUDIT_TARGET_CHUNK) {
    const chunk = pairs.slice(i, i + AUDIT_TARGET_CHUNK);
    const entities = chunk.map(([entity]) => entity);
    const entityIds = chunk.map(([, id]) => id);
    const rows =
      (await tx.$queryRaw<Array<{ id: string; details: unknown }>>`SELECT "id", "details" FROM "AuditLog" WHERE "societyId" = ${societyId} AND "details" IS NOT NULL AND ("entity", "entityId") IN (SELECT t.entity, t.entity_id FROM unnest(${entities}::text[], ${entityIds}::text[]) AS t(entity, entity_id))`) ??
      [];
    const updates: Array<{ id: string; details: string }> = [];
    for (const row of rows) {
      const before = JSON.stringify(row.details);
      const after = JSON.stringify(rewriteJsonStrings(row.details, replace));
      if (after !== before) updates.push({ id: row.id, details: after });
    }
    for (let j = 0; j < updates.length; j += AUDIT_UPDATE_CHUNK) {
      const batch = updates.slice(j, j + AUDIT_UPDATE_CHUNK);
      const ids = batch.map((u) => u.id);
      const texts = batch.map((u) => u.details);
      await tx.$executeRaw`UPDATE "AuditLog" AS a SET "details" = v.details::jsonb FROM unnest(${ids}::text[], ${texts}::text[]) AS v(id, details) WHERE a."id" = v.id AND a."societyId" = ${societyId}`;
    }
    changed += updates.length;
  }
  return changed;
}

/** Valeur texte d'une clé du JSON d'une preuve, ou null. */
function evidenceString(evidence: unknown, key: string): string | null {
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) return null;
  const value = (evidence as Record<string, unknown>)[key];
  return typeof value === "string" ? value : null;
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
  /**
   * Fiche laissée intacte : restaurée (ou réactivée) entre la sélection et le
   * verrou (option `onlyIfStillArchived`, cron de conservation).
   */
  skipped?: "restored";
};

/**
 * Délais de la transaction d'anonymisation (relecture R23) : un locataire ancien a beaucoup
 * d'objets et d'entrées de journal ; le délai par défaut de Prisma (5 s) annulerait tout.
 */
export const ANONYMIZE_TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 60_000 } as const;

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
      secondaryContacts: { select: { id: true, email: true } },
      mandataires: { select: { id: true, email: true } },
      guarantees: { select: { id: true, guarantorIdUrl: true, deedFileUrl: true } },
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
    select: { id: true, storagePath: true, fileUrl: true, fileName: true },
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
  // Relecture R22, m-2 : une révision de son bail peut avoir été envoyée au locataire précédent
  // (bail repris par cession). Ne sont retenus que les courriers adressés à ce locataire : ceux
  // de ses preuves et de ses documents, et ceux qu'aucune preuve ni aucun document d'un autre
  // locataire ne désigne.
  const ownLetterPaths = new Set(
    storagePathsFrom(
      [...tenantRevisionProofs.map((p) => p.attachmentStoragePath), ...deletableDocuments.flatMap((d) => [d.storagePath, d.fileUrl])],
      societyId
    )
  );
  const pathOfRevision = (r: { notificationFileUrl: string | null }) => storagePathsFrom([r.notificationFileUrl], societyId)[0];
  const unclaimedPaths = [
    ...new Set(revisionLetters.map(pathOfRevision).filter((path): path is string => !!path && !ownLetterPaths.has(path))),
  ];
  const lettersOfOthers = new Set<string>();
  if (unclaimedPaths.length > 0) {
    const [otherProofs, otherDocuments] = await Promise.all([
      prisma.emailDeliveryProof.findMany({
        where: { societyId, attachmentStoragePath: { in: unclaimedPaths }, tenantId: { not: tenant.id } },
        select: { attachmentStoragePath: true, tenantId: true },
      }),
      prisma.document.findMany({
        where: { societyId, storagePath: { in: unclaimedPaths }, tenantId: { not: tenant.id } },
        select: { storagePath: true, tenantId: true },
      }),
    ]);
    for (const p of otherProofs ?? []) if (p.tenantId && p.attachmentStoragePath) lettersOfOthers.add(p.attachmentStoragePath);
    for (const d of otherDocuments ?? []) if (d.tenantId && d.storagePath) lettersOfOthers.add(d.storagePath);
  }
  const ownRevisionLetters = revisionLetters.filter((r) => {
    const path = pathOfRevision(r);
    return !path || !lettersOfOthers.has(path);
  });
  const revisionLetterPaths = storagePathsFrom(
    [...ownLetterPaths, ...ownRevisionLetters.map((r) => r.notificationFileUrl)],
    societyId
  ).filter((path) => path.startsWith(revisionLetterPrefix));
  // Révisions concernées par ce locataire (journal) : celles de ses baux et celles de ses preuves.
  const tenantRevisionIds = [
    ...new Set([
      ...ownRevisionLetters.map((r) => r.id),
      ...tenantRevisionProofs.map((p) => p.entityId).filter((id): id is string => Boolean(id)),
    ]),
  ];

  // Objets du locataire dont les entrées du journal sont réécrites (décision « Tous ses objets »
  // de l'utilisateur, relectures R22 et R23) : baux dont il est titulaire et baux qu'il a cédés
  // (historique des titulaires), factures et quittances, paiements, garanties, mandats SEPA,
  // régularisations de solde, relances, documents, et pour ses baux les avenants, mouvements du
  // dépôt, régularisations de charges, états des lieux, paliers et provisions — d'un bail cédé,
  // ceux de la période où il en était titulaire.
  const tenantHistory =
    (await prisma.leaseTenantHistory.findMany({
      where: { societyId, tenantId: tenant.id },
      select: { leaseId: true, startDate: true, endDate: true },
    })) ?? [];
  const heldLeaseIds = tenantLeases.map((l) => l.id);
  const formerLeaseIds = [...new Set(tenantHistory.map((h) => h.leaseId))].filter((id) => !heldLeaseIds.includes(id));
  const byTenantLeases = { leaseId: { in: [...heldLeaseIds, ...formerLeaseIds] }, lease: { societyId } };
  const OPEN_END = new Date(8_640_000_000_000_000); // palier ou provision sans date de fin
  /** Objet d'un bail dont il est titulaire, ou d'un bail cédé pendant la période où il l'était. */
  const duringTenure = (leaseId: string, from: Date, to?: Date | null) =>
    heldLeaseIds.includes(leaseId) ||
    tenantHistory.some(
      (h) => h.leaseId === leaseId && (to ?? from) >= h.startDate && (!h.endDate || from <= h.endDate)
    );
  const [tenantInvoices, tenantDocuments, amendments, sepaMandates, balanceAdjustments, reminders, deposits, chargeRegularizations, inspections, rentSteps, provisions] =
    await Promise.all([
      prisma.invoice.findMany({ where: { societyId, tenantId: tenant.id }, select: { id: true } }),
      prisma.document.findMany({ where: { societyId, tenantId: tenant.id }, select: { id: true, storagePath: true, fileName: true } }),
      prisma.leaseAmendment.findMany({ where: byTenantLeases, select: { id: true, leaseId: true, effectiveDate: true } }),
      prisma.sepaMandate.findMany({ where: { societyId, tenantId: tenant.id }, select: { id: true } }),
      prisma.tenantBalanceAdjustment.findMany({ where: { societyId, tenantId: tenant.id }, select: { id: true } }),
      prisma.reminder.findMany({ where: { tenantId: tenant.id, lease: { societyId } }, select: { id: true } }),
      prisma.depositMovement.findMany({ where: byTenantLeases, select: { id: true, leaseId: true, createdAt: true } }),
      prisma.chargeRegularization.findMany({
        where: { societyId, leaseId: { in: [...heldLeaseIds, ...formerLeaseIds] } },
        select: { id: true, leaseId: true, periodStart: true, periodEnd: true },
      }),
      prisma.inspection.findMany({ where: byTenantLeases, select: { id: true, leaseId: true, performedAt: true } }),
      prisma.leaseRentStep.findMany({ where: byTenantLeases, select: { id: true, leaseId: true, startDate: true, endDate: true } }),
      prisma.chargeProvision.findMany({ where: byTenantLeases, select: { id: true, leaseId: true, startDate: true, endDate: true } }),
    ]);
  const invoiceIds = (tenantInvoices ?? []).map((i) => i.id);
  const payments =
    invoiceIds.length > 0
      ? ((await prisma.payment.findMany({ where: { invoiceId: { in: invoiceIds } }, select: { id: true } })) ?? [])
      : [];
  const amendmentIds = (amendments ?? []).filter((a) => duringTenure(a.leaseId, a.effectiveDate)).map((a) => a.id);
  const depositIds = (deposits ?? []).filter((d) => duringTenure(d.leaseId, d.createdAt)).map((d) => d.id);
  const regularizationIds = (chargeRegularizations ?? [])
    .filter((r) => duringTenure(r.leaseId, r.periodStart, r.periodEnd))
    .map((r) => r.id);
  const inspectionIds = (inspections ?? []).filter((i) => duringTenure(i.leaseId, i.performedAt)).map((i) => i.id);
  const rentStepIds = (rentSteps ?? []).filter((r) => duringTenure(r.leaseId, r.startDate, r.endDate ?? OPEN_END)).map((r) => r.id);
  const provisionIds = (provisions ?? []).filter((r) => duringTenure(r.leaseId, r.startDate, r.endDate ?? OPEN_END)).map((r) => r.id);
  const ids = (rows: Array<{ id: string }> | null | undefined) => (rows ?? []).map((r) => r.id);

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
      if (!row || row.isActive || row.deletedAt?.getTime() !== options.onlyIfStillArchived.deletedAt?.getTime()) return false;
      const eligible = await tx.tenant.findFirst({
        where: { id: tenant.id, societyId, ...tenantRetentionWhere(tenantRetentionCutoff()), ...NOT_ANONYMIZED_TENANT_FILTER },
        select: { id: true },
      });
      if (!eligible) return false;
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
    // Noms de fichiers des preuves lus avant leur nettoyage (termes du journal, relecture R22).
    const proofs =
      (await tx.emailDeliveryProof.findMany({
        where: proofWhere,
        select: { id: true, leaseId: true, attachmentFileName: true, attachmentStoragePath: true, evidence: true },
      })) ?? [];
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

    // Décision « Preuve et journal » de l'utilisateur du 17/12/2026 (relectures R21 et R22) : le
    // nom du locataire figure dans le nom des fichiers joints. Ses preuves perdent les clés
    // nominatives du JSON (s'il s'agit d'un objet JSON) et le nom du fichier joint ; les
    // empreintes restent intactes.
    const tenantProofIds = proofs.map((p) => p.id);
    if (tenantProofIds.length > 0) {
      await tx.$executeRaw`UPDATE "EmailDeliveryProof" SET "evidence" = CASE WHEN jsonb_typeof("evidence"::jsonb) = 'object' THEN ("evidence"::jsonb - ${[...NOMINATIVE_EVIDENCE_KEYS]}::text[]) ELSE "evidence" END, "attachmentFileName" = NULL WHERE "societyId" = ${societyId} AND "id" = ANY(${tenantProofIds})`;
    }

    // Journal d'audit : nom du locataire (toutes ses formes) et noms ou chemins de ses fichiers
    // effacés remplacés, dans les seules entrées qui désignent un de ses objets ; aucune entrée
    // d'un autre locataire ni d'une autre société n'est touchée.
    const fullNames =
      tenant.firstName && tenant.lastName
        ? [`${tenant.firstName} ${tenant.lastName}`, `${tenant.lastName} ${tenant.firstName}`]
        : [];
    // Décision « Tous, deux libellés » (relecture R23) : nom d'un fichier supprimé →
    // « [fichier effacé] » ; nom d'une pièce conservée (pièce jointe d'une facture ou d'une
    // quittance, document gardé) → « [pièce conservée] ».
    const deletedPaths = new Set(queuedPaths);
    const proofFileNames = (p: (typeof proofs)[number]) => [
      p.attachmentFileName,
      ...NOMINATIVE_EVIDENCE_KEYS.filter((key) => key !== "tenantName").map((key) => evidenceString(p.evidence, key)),
    ];
    const proofFileDeleted = (p: (typeof proofs)[number]) =>
      [p.attachmentStoragePath, evidenceString(p.evidence, "letterStoragePath")].some(
        (path) => !!path && storagePathsFrom([path], societyId).some((sp) => deletedPaths.has(sp))
      );
    const deletedDocumentIds = new Set(deletableDocuments.map((d) => d.id));
    const keptDocuments = (tenantDocuments ?? []).filter((d) => !deletedDocumentIds.has(d.id));
    const traceTerms = tenantTraceTerms({
      isNaturalPerson,
      names: [tenant.displayName, ...fullNames, ...proofs.map((p) => evidenceString(p.evidence, "tenantName"))],
      paths: [...queuedPaths, ...deletableDocuments.flatMap((d) => [d.storagePath, d.fileUrl])],
      fileNames: [...deletableDocuments.map((d) => d.fileName), ...proofs.filter(proofFileDeleted).flatMap(proofFileNames)],
      keptPaths: keptDocuments.map((d) => d.storagePath),
      keptFileNames: [...keptDocuments.map((d) => d.fileName), ...proofs.filter((p) => !proofFileDeleted(p)).flatMap(proofFileNames)],
    });
    await rewriteTenantTracesInAuditLog(tx, {
      societyId,
      targets: {
        Tenant: [tenant.id],
        Contact: contactsToAnonymize,
        TenantContact: tenant.secondaryContacts.map((c) => c.id),
        TenantMandataire: tenant.mandataires.map((m) => m.id),
        Lease: [...heldLeaseIds, ...formerLeaseIds, ...proofs.map((p) => p.leaseId).filter((id): id is string => !!id)],
        RentRevision: tenantRevisionIds,
        EmailDeliveryProof: tenantProofIds,
        Document: [...deletableDocuments.map((d) => d.id), ...ids(tenantDocuments)],
        Invoice: invoiceIds,
        Payment: ids(payments),
        Guarantee: tenant.guarantees.map((g) => g.id),
        LeaseAmendment: amendmentIds,
        SepaMandate: ids(sepaMandates),
        TenantBalanceAdjustment: ids(balanceAdjustments),
        Reminder: ids(reminders),
        DepositMovement: depositIds,
        ChargeRegularization: regularizationIds,
        Inspection: inspectionIds,
        LeaseRentStep: rentStepIds,
        ChargeProvision: provisionIds,
      },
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
    return true;
  }, ANONYMIZE_TRANSACTION_OPTIONS);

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
