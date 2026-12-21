// Chargement et stockage du courrier de révision — serveur, pas de "use server".

import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import type { Prisma } from "@/generated/prisma/client";
import { getEffectiveRevisionFrequency, resolveIndexationRegime } from "@/lib/rent-revision-proposal";
import { isDatedDemandCase } from "@/lib/revision-dated-demand";
import { toParisDay } from "@/lib/paris-date";
import { quarterLabel, resolveLetterEffectiveDate, type RevisionLetterData } from "@/lib/revision-letter";
import { loadSocietyLogoDataUrl } from "@/lib/society-logo";

export const revisionLetterSelect = {
  id: true,
  leaseId: true,
  status: true,
  scheduledDate: true,
  effectiveDate: true,
  previousRentHT: true,
  newRentHT: true,
  indexType: true,
  baseIndexValue: true,
  newIndexValue: true,
  baseQuarter: true,
  baseYear: true,
  referenceQuarter: true,
  referenceYear: true,
  formula: true,
  notifiedAt: true,
  notificationFileUrl: true,
  lease: {
    select: {
      id: true,
      societyId: true,
      tenantId: true,
      leaseType: true,
      indexationRegime: true,
      startDate: true,
      baseRentHT: true,
      fixedAnnualIndexationRate: true,
      fixedRateMode: true,
      revisionFrequency: true,
      tenant: {
        select: {
          entityType: true,
          companyName: true,
          firstName: true,
          lastName: true,
          email: true,
          billingEmail: true,
          companyAddress: true,
          personalAddress: true,
        },
      },
      lot: {
        select: {
          number: true,
          building: { select: { name: true, addressLine1: true, addressLine2: true, postalCode: true, city: true } },
        },
      },
      society: {
        select: {
          name: true,
          addressLine1: true,
          addressLine2: true,
          postalCode: true,
          city: true,
          email: true,
          phone: true,
          siret: true,
          signatoryName: true,
          logoUrl: true,
        },
      },
    },
  },
} satisfies Prisma.RentRevisionSelect;

export type RevisionLetterRecord = Prisma.RentRevisionGetPayload<{ select: typeof revisionLetterSelect }>;

export function revisionTenantName(tenant: {
  entityType: string;
  companyName: string | null;
  firstName: string | null;
  lastName: string | null;
}): string {
  return tenant.entityType === "PERSONNE_MORALE"
    ? (tenant.companyName ?? "—")
    : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim() || "—";
}

/** Données du courrier à partir de la révision chargée (pure). */
/**
 * Version du courrier : `information` (défaut) ou `demande`. Seule la révision triennale
 * sans demande enregistrée en dépend : par défaut, courrier d'information sans date
 * d'effet chiffrée (envoi par courriel, aperçu) ; `demande` = version à remettre par lettre
 * recommandée avec AR ou par acte, qui vaut demande (décision du 16/12/2026).
 */
export type RevisionLetterVersion = "information" | "demande";

export function buildRevisionLetterData(
  revision: RevisionLetterRecord,
  letterDate: Date = new Date(),
  version: RevisionLetterVersion = "information",
): RevisionLetterData {
  const lease = revision.lease;
  const regime = resolveIndexationRegime(lease);
  // Décision B du 17/12/2026 : habitation validée, effet passé sans demande → le courrier
  // est une nouvelle demande datée, avec effet au jour du courrier (art. 17-1, I).
  const datedDemand = isDatedDemandCase(
    { regime, status: revision.status, effectiveDate: revision.effectiveDate, notifiedAt: revision.notifiedAt },
    letterDate,
  );
  const effectiveDate = datedDemand
    ? toParisDay(letterDate)
    : resolveLetterEffectiveDate({
        regime,
        status: revision.status,
        scheduledDate: revision.scheduledDate,
        effectiveDate: revision.effectiveDate,
        notifiedAt: revision.notifiedAt,
        letterDate,
      });
  const building = lease.lot?.building ?? null;
  const propertyAddressLines = building
    ? [building.addressLine1, building.addressLine2, `${building.postalCode} ${building.city}`.trim()].filter(
        (l): l is string => Boolean(l && l.trim()),
      )
    : [];
  const tenantAddress =
    lease.tenant.entityType === "PERSONNE_MORALE" ? lease.tenant.companyAddress : lease.tenant.personalAddress;
  const society = lease.society;
  const isFixed = revision.indexType === "POURCENTAGE_FIXE";

  return {
    letterDate,
    society: {
      name: society?.name ?? "Le bailleur",
      addressLines: society
        ? [society.addressLine1, society.addressLine2, `${society.postalCode ?? ""} ${society.city ?? ""}`.trim()].filter(
            (l): l is string => Boolean(l && l.trim()),
          )
        : [],
      email: society?.email ?? null,
      phone: society?.phone ?? null,
      siret: society?.siret ?? null,
      signatoryName: society?.signatoryName ?? null,
    },
    tenant: {
      name: revisionTenantName(lease.tenant),
      // Sans adresse connue, le courrier est adressé au bien loué.
      addressLines: tenantAddress ? [tenantAddress] : propertyAddressLines,
    },
    propertyLabel: building ? `${building.name || building.addressLine1} — Lot ${lease.lot.number}` : `Lot ${lease.lot?.number ?? "—"}`,
    propertyAddress: propertyAddressLines.length > 0 ? propertyAddressLines.join(", ") : null,
    regime,
    leaseStartDate: lease.startDate,
    indexType: revision.indexType,
    fixedRatePct: isFixed ? (lease.fixedAnnualIndexationRate ?? null) : null,
    revisionFrequencyMonths: isFixed ? getEffectiveRevisionFrequency(regime, lease.revisionFrequency) : null,
    fixedRateMode: isFixed ? lease.fixedRateMode : null,
    base: isFixed ? null : { value: revision.baseIndexValue, quarter: quarterLabel(revision.baseQuarter, revision.baseYear) },
    reference: isFixed
      ? null
      : {
          value: revision.newIndexValue,
          quarter:
            quarterLabel(revision.referenceQuarter, revision.referenceYear) ??
            revision.formula?.match(/\[(T[1-4] \d{4})\]/)?.[1] ??
            null,
        },
    previousRentHT: revision.previousRentHT,
    newRentHT: revision.newRentHT,
    effectiveDate,
    scheduledDate: revision.scheduledDate,
    formula: revision.formula,
    lastFixationRentHT: lease.baseRentHT,
    isProposal: revision.status === "PROPOSEE",
    triennialInformation: regime === "REVISION_TRIENNALE" && !revision.notifiedAt && version !== "demande",
    datedDemand,
    // Relecture R14 : triennale, version « Demande » à la date d'effet ou après, sans demande
    // enregistrée → effet = date de la demande (L. 145-38), jamais une date antérieure.
    effectOnDemandDate:
      regime === "REVISION_TRIENNALE" &&
      !revision.notifiedAt &&
      version === "demande" &&
      toParisDay(effectiveDate).getTime() <= toParisDay(letterDate).getTime(),
  };
}

/**
 * Données du courrier avec le logo de la société (téléchargé depuis Supabase
 * Storage comme pour la facture PDF ; absent si non configuré ou en erreur).
 */
export async function buildRevisionLetterDataWithLogo(
  revision: RevisionLetterRecord,
  letterDate: Date = new Date(),
  version: RevisionLetterVersion = "information",
): Promise<RevisionLetterData> {
  const letter = buildRevisionLetterData(revision, letterDate, version);
  const logoDataUrl = await loadSocietyLogoDataUrl(revision.lease.society?.logoUrl, revision.lease.societyId);
  return logoDataUrl ? { ...letter, society: { ...letter.society, logoDataUrl } } : letter;
}

/** Charge une révision de la société pour son courrier (null si introuvable). */
export async function loadRevisionLetterRecord(societyId: string, revisionId: string): Promise<RevisionLetterRecord | null> {
  return prisma.rentRevision.findFirst({
    where: { id: revisionId, lease: { societyId } },
    select: revisionLetterSelect,
  });
}

function revisionLetterStorage() {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return { supabase: createClient(url, key), bucket: env.SUPABASE_STORAGE_BUCKET ?? "documents" };
}

/** Préfixe des courriers de révision d'une société (contrôle des chemins reçus du navigateur). */
export function revisionLetterStoragePrefix(societyId: string): string {
  return `leases/${societyId}/revisions/`;
}

/**
 * Dépose le PDF d'UN envoi dans Supabase Storage, AVANT l'envoi. Retourne son chemin, ou
 * null (stockage non configuré ou dépôt en échec : non bloquant).
 *
 * A537 (audit du 16/12/2026) : chemin UNIQUE par envoi (horodatage + identifiant
 * aléatoire) et jamais de remplacement (`upsert: false`) — un renvoi ne réécrit plus
 * le PDF lié à la preuve d'un envoi précédent. Le document GED n'est créé qu'après
 * l'acceptation du courriel (`fileRevisionLetterDocument`, relecture R13).
 */
export async function uploadRevisionLetter(input: {
  societyId: string;
  fileName: string;
  buffer: Buffer;
}): Promise<string | null> {
  const storage = revisionLetterStorage();
  if (!storage) return null;
  const { supabase, bucket } = storage;
  const storagePath = `${revisionLetterStoragePrefix(input.societyId)}${new Date().getFullYear()}/${Date.now()}_${randomUUID()}_${input.fileName}`;
  try {
    const { error } = await supabase.storage
      .from(bucket)
      .upload(storagePath, input.buffer, { contentType: "application/pdf", upsert: false });
    if (error) throw error;
    return storagePath;
  } catch (error) {
    console.error("[uploadRevisionLetter] Dépôt du courrier échoué (non bloquant):", error);
    return null;
  }
}

/** Espace des verrous consultatifs du classement des courriers (distinct de celui des envois, 74535). */
const REVISION_LETTER_FILING_LOCK_NAMESPACE = 74536;

/**
 * Classe dans la GED le courrier d'un envoi ACCEPTÉ par la messagerie. Idempotent et sans
 * doublon par chemin de stockage (relectures R17 et R19) : dans une transaction courte, un
 * verrou consultatif sur le chemin (`pg_advisory_xact_lock(74536, hashtext(société:chemin))`)
 * sérialise les appels ; un courrier déjà classé sous ce chemin n'est pas classé une seconde
 * fois (envoi d'origine, reprise « Renvoyer », « Reprendre l'enregistrement », « Classer le
 * courrier »). Renvoie l'identifiant du document et s'il vient d'être créé.
 */
export async function fileRevisionLetterDocument(input: {
  societyId: string;
  leaseId: string;
  tenantId: string;
  fileName: string;
  storagePath: string;
  fileSize: number;
  description: string;
}): Promise<string> {
  return (await fileRevisionLetterDocumentOnce(input)).id;
}

export async function fileRevisionLetterDocumentOnce(input: {
  societyId: string;
  leaseId: string;
  tenantId: string;
  fileName: string;
  storagePath: string;
  fileSize: number;
  description: string;
}): Promise<{ id: string; created: boolean }> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${REVISION_LETTER_FILING_LOCK_NAMESPACE}::int, hashtext(${`${input.societyId}:${input.storagePath}`}))`;
      // Relecture R20 (décision « Repasser « à classer » ») : un document mis à la corbeille ne
      // compte pas ; un nouveau document actif est créé, celui de la corbeille n'est pas touché.
      const existing = await tx.document.findFirst({
        where: { societyId: input.societyId, storagePath: input.storagePath, deletedAt: null },
        select: { id: true },
      });
      if (existing) return { id: existing.id, created: false };
      const document = await tx.document.create({
        data: {
          societyId: input.societyId,
          leaseId: input.leaseId,
          tenantId: input.tenantId,
          fileName: input.fileName,
          fileUrl: input.storagePath,
          storagePath: input.storagePath,
          fileSize: input.fileSize,
          mimeType: "application/pdf",
          category: "courrier",
          description: input.description,
        },
        select: { id: true },
      });
      return { id: document.id, created: true };
    },
    { maxWait: 5_000, timeout: 15_000 },
  );
}

/**
 * Courriers rattachés à une révision (`notificationFileUrl`) mais absents de la GED : état
 * « courrier à classer » (décision « Indicateur « à classer » » de l'utilisateur du 17/12/2026,
 * relecture R19), calculé à la lecture, sans colonne. Seuls les chemins des courriers de
 * révision de la société sont examinés ; un document mis à la corbeille ne compte pas comme
 * classé (décision « Repasser « à classer » » du 17/12/2026, relecture R20). Renvoie
 * l'ensemble des chemins à classer.
 */
export async function revisionLettersToFile(societyId: string, paths: Array<string | null>): Promise<Set<string>> {
  const prefix = revisionLetterStoragePrefix(societyId);
  const candidates = [...new Set(paths.filter((p): p is string => typeof p === "string" && p.startsWith(prefix)))];
  if (candidates.length === 0) return new Set();
  const filed = await prisma.document.findMany({
    where: { societyId, storagePath: { in: candidates }, deletedAt: null },
    select: { storagePath: true },
  });
  const filedPaths = new Set((filed ?? []).map((d) => d.storagePath));
  return new Set(candidates.filter((p) => !filedPaths.has(p)));
}

/**
 * Retire le PDF d'un envoi que la messagerie a refusé (aucun doublon au nouvel essai).
 * Contrôle la réponse du stockage : renvoie false (et journalise) si le retrait échoue.
 */
export async function removeRevisionLetterFile(storagePath: string): Promise<boolean> {
  const storage = revisionLetterStorage();
  if (!storage) return false;
  try {
    const { error } = await storage.supabase.storage.from(storage.bucket).remove([storagePath]);
    if (error) {
      console.error("[removeRevisionLetterFile] Retrait du courrier impossible :", storagePath, error);
      return false;
    }
    return true;
  } catch (error) {
    console.error("[removeRevisionLetterFile] Retrait du courrier impossible :", storagePath, error);
    return false;
  }
}

/**
 * Relit le PDF d'un envoi (« Renvoyer » un envoi incertain, relecture R15) : seulement sous le
 * préfixe des courriers de la société ; null si absent, hors préfixe ou illisible.
 */
export async function downloadRevisionLetterFile(societyId: string, storagePath: string): Promise<Buffer | null> {
  if (!storagePath.startsWith(revisionLetterStoragePrefix(societyId))) return null;
  const storage = revisionLetterStorage();
  if (!storage) return null;
  try {
    const { data, error } = await storage.supabase.storage.from(storage.bucket).download(storagePath);
    if (error || !data) return null;
    return Buffer.from(await data.arrayBuffer());
  } catch (error) {
    console.error("[downloadRevisionLetterFile] Courrier illisible :", storagePath, error);
    return null;
  }
}
