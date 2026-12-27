"use server";

import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionResult } from "@/actions/society";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { assertLotsInSociety } from "@/lib/society-ownership";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import {
  disallowedAmendmentFields,
  disallowedAmendmentFieldsMessage,
  LEASE_AMENDMENT_TYPES,
  type LeaseAmendmentType,
} from "@/lib/lease-amendment-fields";
import { lotChangesRecord } from "@/lib/lease-state-at";
import { lockLotsForUpdate, lotsOccupiedByOtherLeases } from "@/lib/lot-availability";
import { toParisDay, toParisDayKey, formatDateFr } from "@/lib/paris-date";
import { validateDocumentUploadMetadata, verifyDocumentMagicBytes } from "@/lib/document-upload-security";
import type { Prisma } from "@/generated/prisma/client";

const idSchema = z.string().trim().min(1, "Identifiant invalide").max(64, "Identifiant invalide");

const createLeaseAmendmentSchema = z.object({
  leaseId: idSchema,
  effectiveDate: z
    .string()
    .min(1, "Date d'effet obligatoire")
    .refine((v) => !Number.isNaN(new Date(v).getTime()), "Date d'effet invalide"),
  description: z.string().trim().min(1, "Description obligatoire").max(5000, "Description trop longue"),
  amendmentType: z.enum(LEASE_AMENDMENT_TYPES, { errorMap: () => ({ message: "Type d'avenant invalide" }) }),
  newRentHT: z.number().finite().positive("Le loyer doit être positif").optional(),
  newEndDate: z
    .string()
    .refine((v) => !Number.isNaN(new Date(v).getTime()), "Date de fin invalide")
    .optional(),
  otherChanges: z.record(z.unknown()).optional(),
  documentId: idSchema.optional(),
  lotsToAdd: z.array(idSchema).max(200, "Trop de lots").optional(),
  lotsToRemove: z.array(idSchema).max(200, "Trop de lots").optional(),
  newPrimaryLotId: idSchema.optional(),
});

type CreateLeaseAmendmentInput = {
  leaseId: string;
  effectiveDate: string;
  description: string;
  amendmentType: string;
  newRentHT?: number;
  newEndDate?: string;
  otherChanges?: Record<string, unknown>;
  documentId?: string;
  lotsToAdd?: string[];
  lotsToRemove?: string[];
  newPrimaryLotId?: string;
};

/** Document signé téléversé à rattacher à l'avenant, créé dans la même transaction (A124). */
type SignedDocumentToCreate = {
  fileName: string;
  fileUrl: string;
  fileSize: number;
  mimeType: string;
  storagePath: string;
  sha256: string;
  tenantId: string;
  lotId: string;
};

/** Erreurs métier levées dans la transaction, converties en message. */
class AmendmentRuleError extends Error {}

async function lotNumbers(tx: Prisma.TransactionClient, lotIds: string[]): Promise<string> {
  const lots = await tx.lot.findMany({ where: { id: { in: lotIds } }, select: { number: true } });
  const numbers = (lots ?? []).map((l) => l.number).filter(Boolean);
  return numbers.length > 0 ? numbers.join(", ") : lotIds.join(", ");
}

function sameDay(a: Date | null | undefined, b: Date | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return toParisDay(new Date(a)).getTime() === toParisDay(new Date(b)).getTime();
}

/**
 * Enregistre et applique un avenant — implémentation unique de la saisie
 * manuelle, de l'écran des lots, du renouvellement et de l'avenant signé.
 *
 * - liste blanche des champs par type (A123) : un champ hors liste renseigné
 *   est REFUSÉ (jamais appliqué ni ignoré en silence) ;
 * - verrou de ligne sur le bail : numérotation sans collision et contrôle
 *   d'idempotence (empreinte du PDF signé ou avenant identique, A124) ;
 * - lot ajouté : verrou de ligne sur le lot puis contrôle qu'aucun autre bail
 *   actif ne l'occupe à la date d'effet (A91) ;
 * - historique des lots tracé dans `otherChanges` (`lotsAdded` / `lotsRemoved`)
 *   pour reconstituer la composition à une date (`lease-state-at.ts`, A90).
 */
async function persistLeaseAmendment(
  societyId: string,
  userId: string,
  rawInput: CreateLeaseAmendmentInput,
  signedDocument?: SignedDocumentToCreate,
  renewal?: { endDate: Date; tenantId: string },
): Promise<ActionResult<{ id: string; amendmentNumber: number; alreadyRecorded?: boolean }>> {
  const parsed = createLeaseAmendmentSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
  }
  const input = parsed.data;
  const amendmentType = input.amendmentType as LeaseAmendmentType;

  const disallowed = disallowedAmendmentFields(amendmentType, input);
  if (disallowed.length > 0) {
    return { success: false, error: disallowedAmendmentFieldsMessage(amendmentType, disallowed) };
  }

  const lease = await prisma.lease.findFirst({
    where: { id: input.leaseId, societyId },
    include: {
      _count: { select: { amendments: true } },
      leaseLots: { select: { lotId: true, isPrimary: true } },
    },
  });
  if (!lease) return { success: false, error: "Bail introuvable" };

  // Anti-IDOR : tout lot cité doit appartenir à la société (lot → immeuble → société).
  await assertLotsInSociety(societyId, [
    ...(input.lotsToAdd ?? []),
    ...(input.lotsToRemove ?? []),
    input.newPrimaryLotId,
  ]);

  const leaseLotIds = new Set((lease.leaseLots ?? []).map((l) => l.lotId));
  if (
    input.newPrimaryLotId &&
    !leaseLotIds.has(input.newPrimaryLotId) &&
    !(input.lotsToAdd ?? []).includes(input.newPrimaryLotId)
  ) {
    return { success: false, error: "Le nouveau lot principal doit être rattaché au bail" };
  }

  if (input.documentId) {
    const doc = await prisma.document.findFirst({
      where: { id: input.documentId, societyId, deletedAt: null },
    });
    if (!doc) return { success: false, error: "Document introuvable dans la GED" };
  }

  const effectiveDate = new Date(input.effectiveDate);
  const newEndDate = input.newEndDate ? new Date(input.newEndDate) : null;
  const lotsToAdd = (input.lotsToAdd ?? []).filter((id) => !leaseLotIds.has(id));
  const lotsToRemove = (input.lotsToRemove ?? []).filter((id) => {
    const ll = lease.leaseLots.find((l) => l.lotId === id);
    return !!ll && !ll.isPrimary; // lot non rattaché ou lot principal : rien à retirer
  });

  try {
    const result = await prisma.$transaction(async (tx) => {
      // Verrou du bail : sérialise les avenants concurrents du même bail.
      await tx.$queryRaw`SELECT "id" FROM "Lease" WHERE "id" = ${input.leaseId} FOR UPDATE`;

      if (renewal) {
        const current = await tx.lease.findFirst({
          where: { id: input.leaseId, societyId, deletedAt: null, status: "EN_COURS", exitDate: null,
            endDate: renewal.endDate, tenantId: renewal.tenantId,
            legalEvents: { none: { type: "CONGE", status: "EN_COURS" } } },
          select: { id: true },
        });
        if (!current) throw new AmendmentRuleError("Le bail a changé ou un congé est en cours. Actualisez le dossier.");
      }

      // Idempotence d'un avenant signé : même PDF déjà enregistré sur ce bail.
      if (signedDocument) {
        const already = await tx.leaseAmendment.findFirst({
          where: { leaseId: input.leaseId, otherChanges: { path: ["signedPdfSha256"], equals: signedDocument.sha256 } },
          select: { id: true, amendmentNumber: true },
        });
        if (already) return { amendment: already, alreadyRecorded: true };
      }

      // Avenant identique déjà enregistré (nouvel essai après une erreur) : refus.
      const identical = await tx.leaseAmendment.findFirst({
        where: {
          leaseId: input.leaseId,
          amendmentType,
          description: input.description,
          newRentHT: input.newRentHT ?? null,
        },
        select: { id: true, amendmentNumber: true, effectiveDate: true, newEndDate: true },
      });
      if (identical && sameDay(identical.effectiveDate, effectiveDate) && sameDay(identical.newEndDate, newEndDate)) {
        throw new AmendmentRuleError(`Cet avenant est déjà enregistré (avenant n° ${identical.amendmentNumber}).`);
      }

      if (lotsToAdd.length > 0) {
        await lockLotsForUpdate(tx, lotsToAdd);
        const occupied = await lotsOccupiedByOtherLeases(tx, lotsToAdd, { excludeLeaseId: input.leaseId, from: effectiveDate });
        if (occupied.length > 0) {
          throw new AmendmentRuleError(
            `Le(s) lot(s) ${await lotNumbers(tx, occupied)} sont déjà loués par un autre bail actif à cette date.`,
          );
        }
      }

      const max = await tx.leaseAmendment.aggregate({
        where: { leaseId: input.leaseId },
        _max: { amendmentNumber: true },
      });
      const amendmentNumber = Math.max(max?._max?.amendmentNumber ?? 0, lease._count.amendments) + 1;

      let documentId = input.documentId ?? null;
      if (signedDocument) {
        const doc = await tx.document.create({
          data: {
            societyId,
            fileName: signedDocument.fileName,
            fileUrl: signedDocument.fileUrl,
            fileSize: signedDocument.fileSize,
            mimeType: signedDocument.mimeType,
            category: "avenant",
            description: `Avenant ${amendmentNumber} signe`,
            leaseId: input.leaseId,
            tenantId: signedDocument.tenantId,
            lotId: signedDocument.lotId,
            storagePath: signedDocument.storagePath,
          },
          select: { id: true },
        });
        documentId = doc.id;
      }

      const otherChanges = {
        ...(input.otherChanges ?? {}),
        ...lotChangesRecord(lotsToAdd, lotsToRemove),
        // Changement de lot principal tracé par le serveur (lu par `primaryLotIdAt`, A125).
        ...(input.newPrimaryLotId && input.newPrimaryLotId !== lease.lotId
          ? { newPrimaryLot: input.newPrimaryLotId, previousPrimaryLot: lease.lotId }
          : {}),
        ...(signedDocument ? { signedPdfSha256: signedDocument.sha256 } : {}),
      };

      const created = await tx.leaseAmendment.create({
        data: {
          leaseId: input.leaseId,
          amendmentNumber,
          effectiveDate,
          description: input.description,
          amendmentType,
          previousRentHT: input.newRentHT ? lease.currentRentHT : null,
          newRentHT: input.newRentHT ?? null,
          previousEndDate: newEndDate ? lease.endDate : null,
          newEndDate,
          otherChanges: Object.keys(otherChanges).length > 0 ? (otherChanges as Prisma.InputJsonValue) : undefined,
          documentId,
        },
      });

      // Appliquer les modifications financieres et de date au bail (champs
      // autorisés par le type uniquement, contrôlés plus haut).
      const updates: Record<string, unknown> = {};
      if (input.newRentHT) updates.currentRentHT = input.newRentHT;
      if (newEndDate) updates.endDate = newEndDate;

      // Gestion des lots : ajout (lot verrouillé et contrôlé libre ci-dessus)
      for (const lotId of lotsToAdd) {
        await tx.leaseLot.upsert({
          where: { leaseId_lotId: { leaseId: input.leaseId, lotId } },
          create: { leaseId: input.leaseId, lotId, isPrimary: false },
          update: {},
        });
        await tx.lot.update({ where: { id: lotId }, data: { status: "OCCUPE" } });
      }

      // Gestion des lots : suppression (lots secondaires uniquement)
      for (const lotId of lotsToRemove) {
        await tx.leaseLot.deleteMany({
          where: { leaseId: input.leaseId, lotId },
        });
        const remaining = await tx.leaseLot.count({
          where: { lotId, lease: { status: "EN_COURS", deletedAt: null } },
        });
        if (remaining === 0) {
          await tx.lot.update({ where: { id: lotId }, data: { status: "VACANT" } });
        }
      }

      // Changement de lot principal
      if (input.newPrimaryLotId) {
        await tx.leaseLot.updateMany({
          where: { leaseId: input.leaseId },
          data: { isPrimary: false },
        });
        await tx.leaseLot.update({
          where: { leaseId_lotId: { leaseId: input.leaseId, lotId: input.newPrimaryLotId } },
          data: { isPrimary: true },
        });
        updates.lotId = input.newPrimaryLotId;
      }

      if (Object.keys(updates).length > 0) {
        await tx.lease.update({ where: { id: input.leaseId }, data: updates });
      }

      return { amendment: created, alreadyRecorded: false };
    });

    if (!result.alreadyRecorded) {
      await createAuditLog({
        societyId,
        userId,
        action: "CREATE",
        entity: "LeaseAmendment",
        entityId: result.amendment.id,
        details: {
          leaseId: input.leaseId,
          amendmentType,
          amendmentNumber: result.amendment.amendmentNumber,
          ...(signedDocument ? { signedPdfSha256: signedDocument.sha256 } : {}),
        },
      });
    }

    revalidatePath("/baux");
    revalidatePath(`/baux/${input.leaseId}`);
    revalidateSocietyAnalytics(societyId);
    return {
      success: true,
      data: {
        id: result.amendment.id,
        amendmentNumber: result.amendment.amendmentNumber,
        ...(result.alreadyRecorded ? { alreadyRecorded: true } : {}),
      },
    };
  } catch (error) {
    if (error instanceof AmendmentRuleError) return { success: false, error: error.message };
    throw error;
  }
}

/**
 * Cree un avenant pour un bail existant.
 */
export async function createLeaseAmendment(
  societyId: string,
  input: CreateLeaseAmendmentInput
): Promise<ActionResult<{ id: string; amendmentNumber: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });
    return await persistLeaseAmendment(societyId, context.userId, input);
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createLeaseAmendment]", error);
    return { success: false, error: "Erreur lors de la création de l'avenant" };
  }
}

function getStorage() {
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return null;
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY).storage.from(
    env.SUPABASE_STORAGE_BUCKET ?? "documents",
  );
}

/**
 * Avenant signé (A124) : le PDF est d'abord téléversé dans le stockage, puis
 * l'avenant est créé, appliqué et lié à son document dans UNE transaction.
 * Si la transaction échoue, le fichier téléversé est supprimé (compensation).
 * L'empreinte SHA-256 du PDF (`otherChanges.signedPdfSha256`) rend l'envoi
 * idempotent : un nouvel essai avec le même PDF renvoie l'avenant existant
 * au lieu d'en créer un second.
 *
 * `formData` : `file` (PDF), `payload` (JSON des champs de l'avenant).
 */
export async function createSignedLeaseAmendment(
  societyId: string,
  formData: FormData,
): Promise<ActionResult<{ id: string; amendmentNumber: number; alreadyRecorded?: boolean }>> {
  let uploadedPath: string | null = null;
  const storage = getStorage();
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });

    const file = formData.get("file");
    if (!(file instanceof File)) return { success: false, error: "Ajoutez le PDF signé de l'avenant" };
    let input: CreateLeaseAmendmentInput;
    try {
      input = JSON.parse(String(formData.get("payload") ?? "{}")) as CreateLeaseAmendmentInput;
    } catch {
      return { success: false, error: "Données de l'avenant illisibles" };
    }

    const metadata = validateDocumentUploadMetadata({ fileName: file.name, fileSize: file.size, mimeType: file.type });
    if (!metadata.ok) return { success: false, error: metadata.error };
    if (metadata.mimeType !== "application/pdf") return { success: false, error: "L'avenant signé doit être un PDF" };
    const buffer = Buffer.from(await file.arrayBuffer());
    if (!verifyDocumentMagicBytes(new Uint8Array(buffer.subarray(0, 16)), metadata.mimeType)) {
      return { success: false, error: "Le contenu du fichier ne correspond pas au type déclaré" };
    }
    const sha256 = createHash("sha256").update(buffer).digest("hex");

    const lease = await prisma.lease.findFirst({
      where: { id: input.leaseId, societyId, deletedAt: null },
      select: { id: true, tenantId: true, lotId: true },
    });
    if (!lease) return { success: false, error: "Bail introuvable" };

    // Nouvel essai avec le même PDF : avenant déjà enregistré, rien à téléverser.
    const already = await prisma.leaseAmendment.findFirst({
      where: { leaseId: lease.id, otherChanges: { path: ["signedPdfSha256"], equals: sha256 } },
      select: { id: true, amendmentNumber: true },
    });
    if (already) return { success: true, data: { id: already.id, amendmentNumber: already.amendmentNumber, alreadyRecorded: true } };

    if (!storage) return { success: false, error: "Stockage non configuré" };
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const storagePath = `documents/${societyId}/leases/${lease.id}/${Date.now()}_${safeName}`;
    const { error: uploadError } = await storage.upload(storagePath, buffer, { contentType: metadata.mimeType, upsert: false });
    if (uploadError) {
      console.error("[createSignedLeaseAmendment] upload", uploadError);
      return { success: false, error: "Archivage du PDF signé impossible : l'avenant n'a pas été enregistré" };
    }
    uploadedPath = storagePath;

    const result = await persistLeaseAmendment(societyId, context.userId, { ...input, documentId: undefined }, {
      fileName: file.name,
      fileUrl: storagePath,
      fileSize: file.size,
      mimeType: metadata.mimeType,
      storagePath,
      sha256,
      tenantId: lease.tenantId,
      lotId: lease.lotId,
    });

    // Échec ou avenant déjà enregistré par un envoi concurrent : le fichier ne sert pas.
    if (!result.success || result.data?.alreadyRecorded) {
      await storage.remove([storagePath]).catch(() => null);
      uploadedPath = null;
    }
    return result;
  } catch (error) {
    if (uploadedPath && storage) await storage.remove([uploadedPath]).catch(() => null);
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createSignedLeaseAmendment]", error);
    return { success: false, error: "Erreur lors de l'enregistrement de l'avenant signé : rien n'a été enregistré" };
  }
}

/**
 * Retourne les lots disponibles pour etre ajoutes a un bail :
 * lots VACANT de la societe + lots deja sur ce bail.
 */
export async function getAvailableLotsForLease(societyId: string, leaseId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "baux", permission: "read" });
  if (!context) return [];

  return prisma.lot.findMany({
    where: {
      building: { societyId },
      OR: [
        { status: "VACANT" },
        { leaseLots: { some: { leaseId } } },
      ],
    },
    include: {
      building: { select: { id: true, name: true, city: true } },
      leaseLots: { where: { leaseId }, select: { id: true, isPrimary: true } },
    },
    orderBy: [{ building: { name: "asc" } }, { number: "asc" }],
  });
}

/**
 * Renouvelle un bail : cree un avenant de type RENOUVELLEMENT,
 * etend la date de fin et optionnellement ajuste le loyer.
 */
export async function renewLease(
  societyId: string,
  input: {
    leaseId: string;
    newEndDate: string;
    expected?: { endDate: string; tenantId: string };
    newRentHT?: number;
    description?: string;
  }
): Promise<ActionResult<{ id: string; amendmentId: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });

    const lease = await prisma.lease.findFirst({
      where: { id: input.leaseId, societyId, status: "EN_COURS", deletedAt: null, exitDate: null },
    });
    if (!lease) return { success: false, error: "Bail introuvable ou inactif" };

    const newEnd = new Date(input.newEndDate);
    if (input.expected && (input.expected.endDate !== toParisDayKey(lease.endDate) || input.expected.tenantId !== lease.tenantId)) {
      return { success: false, error: "Le bail a changé. Actualisez le dossier." };
    }
    if (Number.isNaN(newEnd.getTime()) || !/^\d{4}-\d{2}-\d{2}$/.test(input.newEndDate) ||
        newEnd.toISOString().slice(0, 10) !== input.newEndDate) {
      return { success: false, error: "Date de fin invalide" };
    }
    if (input.newEndDate <= toParisDayKey(lease.endDate)) {
      return { success: false, error: "La nouvelle date de fin doit être postérieure à l'actuelle" };
    }

    const result = await persistLeaseAmendment(societyId, context.userId, {
      leaseId: input.leaseId,
      effectiveDate: lease.endDate.toISOString(),
      description: input.description || `Renouvellement du bail jusqu'au ${formatDateFr(newEnd)}`,
      amendmentType: "RENOUVELLEMENT",
      newRentHT: input.newRentHT,
      newEndDate: input.newEndDate,
    }, undefined, { endDate: lease.endDate, tenantId: lease.tenantId });

    if (!result.success) return { success: false as const, error: result.error };
    revalidatePath("/a-traiter");
    return { success: true, data: { id: input.leaseId, amendmentId: result.data!.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[renewLease]", error);
    return { success: false, error: "Erreur lors du renouvellement" };
  }
}

/**
 * Recupere l'historique des avenants d'un bail.
 */
export async function getLeaseAmendments(societyId: string, leaseId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "baux", permission: "read" });
  if (!context) return [];

  return prisma.leaseAmendment.findMany({
    where: { leaseId, lease: { societyId } },
    orderBy: { amendmentNumber: "desc" },
  });
}