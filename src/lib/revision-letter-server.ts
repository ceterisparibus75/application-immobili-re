// Chargement et stockage du courrier de révision — serveur, pas de "use server".

import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import type { Prisma } from "@/generated/prisma/client";
import { getEffectiveRevisionFrequency, resolveIndexationRegime } from "@/lib/rent-revision-proposal";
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
export function buildRevisionLetterData(revision: RevisionLetterRecord, letterDate: Date = new Date()): RevisionLetterData {
  const lease = revision.lease;
  const regime = resolveIndexationRegime(lease);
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
    effectiveDate: resolveLetterEffectiveDate({
      regime,
      status: revision.status,
      scheduledDate: revision.scheduledDate,
      effectiveDate: revision.effectiveDate,
      notifiedAt: revision.notifiedAt,
      letterDate,
    }),
    scheduledDate: revision.scheduledDate,
    formula: revision.formula,
    lastFixationRentHT: lease.baseRentHT,
    isProposal: revision.status === "PROPOSEE",
  };
}

/**
 * Données du courrier avec le logo de la société (téléchargé depuis Supabase
 * Storage comme pour la facture PDF ; absent si non configuré ou en erreur).
 */
export async function buildRevisionLetterDataWithLogo(
  revision: RevisionLetterRecord,
  letterDate: Date = new Date(),
): Promise<RevisionLetterData> {
  const letter = buildRevisionLetterData(revision, letterDate);
  const logoDataUrl = await loadSocietyLogoDataUrl(revision.lease.society?.logoUrl);
  return logoDataUrl ? { ...letter, society: { ...letter.society, logoDataUrl } } : letter;
}

/** Charge une révision de la société pour son courrier (null si introuvable). */
export async function loadRevisionLetterRecord(societyId: string, revisionId: string): Promise<RevisionLetterRecord | null> {
  return prisma.rentRevision.findFirst({
    where: { id: revisionId, lease: { societyId } },
    select: revisionLetterSelect,
  });
}

/** Courrier déposé pour UN envoi : document GED et chemin Storage qui lui sont propres. */
export type StoredRevisionLetter = { storagePath: string; documentId: string };

function revisionLetterStorage() {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return { supabase: createClient(url, key), bucket: env.SUPABASE_STORAGE_BUCKET ?? "documents" };
}

/**
 * Dépose le courrier dans Supabase Storage et dans la GED (Documents) si le
 * stockage est configuré. Retourne le chemin Storage et le document, ou null
 * (stockage non configuré ou dépôt en échec : non bloquant).
 *
 * A537 (audit du 16/12/2026) : chemin UNIQUE par envoi (horodatage + identifiant
 * aléatoire) et jamais de remplacement (`upsert: false`) — un renvoi ne réécrit plus
 * le PDF lié à la preuve d'un envoi précédent.
 */
export async function storeRevisionLetter(input: {
  societyId: string;
  leaseId: string;
  tenantId: string;
  fileName: string;
  buffer: Buffer;
  description: string;
}): Promise<StoredRevisionLetter | null> {
  const storage = revisionLetterStorage();
  if (!storage) return null;
  const { supabase, bucket } = storage;
  const storagePath = `leases/${input.societyId}/revisions/${new Date().getFullYear()}/${Date.now()}_${randomUUID()}_${input.fileName}`;
  try {
    const { error } = await supabase.storage
      .from(bucket)
      .upload(storagePath, input.buffer, { contentType: "application/pdf", upsert: false });
    if (error) throw error;
  } catch (error) {
    console.error("[storeRevisionLetter] Dépôt du courrier échoué (non bloquant):", error);
    return null;
  }
  try {
    const document = await prisma.document.create({
      data: {
        societyId: input.societyId,
        leaseId: input.leaseId,
        tenantId: input.tenantId,
        fileName: input.fileName,
        fileUrl: storagePath,
        storagePath,
        fileSize: input.buffer.length,
        mimeType: "application/pdf",
        category: "courrier",
        description: input.description,
      },
      select: { id: true },
    });
    return { storagePath, documentId: document.id };
  } catch (error) {
    // Pas de fichier orphelin : le PDF déposé est retiré si le document n'a pas été créé.
    await Promise.resolve(supabase.storage.from(bucket).remove([storagePath])).catch(() => undefined);
    console.error("[storeRevisionLetter] Dépôt du courrier échoué (non bloquant):", error);
    return null;
  }
}

/** Retire le courrier déposé pour un envoi que la messagerie a refusé (aucun doublon au nouvel essai). */
export async function removeRevisionLetter(societyId: string, stored: StoredRevisionLetter): Promise<void> {
  await prisma.document.deleteMany({ where: { id: stored.documentId, societyId } });
  const storage = revisionLetterStorage();
  if (!storage) return;
  await storage.supabase.storage.from(storage.bucket).remove([stored.storagePath]);
}
