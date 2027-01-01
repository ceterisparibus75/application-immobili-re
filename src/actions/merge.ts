"use server";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { MergeConflictError } from "@/lib/merge-relations";
import { activeTenantIds, lockContactsOfTenants, lockLeasesOfTenants, lockTenants } from "@/lib/tenant-locks";
import {
  describeContactMerge,
  planContactMerge,
  type TenantContactMergeOutcome,
} from "@/lib/tenant-contact-merge";
import type { Prisma } from "@/generated/prisma/client";

type Tx = Prisma.TransactionClient;

/** Délai des transactions de fusion (nombreuses écritures). */
const MERGE_TX_OPTIONS = { timeout: 30_000, maxWait: 10_000 };

/**
 * Garde-fou avant la suppression de la source : aucune donnée ne doit plus
 * la référencer (une suppression en cascade la détruirait). Lève une erreur,
 * donc annule toute la transaction, si un compteur n'est pas nul.
 */
async function assertNothingLeft(checks: Array<[string, Promise<number> | number | undefined]>) {
  const left: string[] = [];
  for (const [label, pending] of checks) {
    const count = (await pending) ?? 0;
    if (count > 0) left.push(`${label} (${count})`);
  }
  if (left.length > 0) {
    throw new Error(`Fusion interrompue : données encore rattachées à la source — ${left.join(", ")}`);
  }
}

function mergeErrorResult<T = void>(error: unknown, scope: string, fallback: string): ActionResult<T> {
  if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
  if (error instanceof ForbiddenError) return { success: false, error: error.message };
  if (error instanceof MergeConflictError) return { success: false, error: error.message };
  console.error(scope, error);
  return { success: false, error: fallback };
}

/** Nombre de lignes d'un `updateMany` (0 si le client de test ne renvoie rien). */
function countOf(result: { count: number } | undefined): number {
  return result?.count ?? 0;
}

/**
 * Fusionne un immeuble source dans un immeuble cible.
 * Chaque relation de l'immeuble est transférée ou fusionnée selon
 * `BUILDING_MERGE_RELATIONS` (src/lib/merge-relations.ts), puis la source,
 * vérifiée vide, est supprimée dans la même transaction.
 */
export async function mergeBuildings(
  societyId: string,
  sourceId: string,
  targetId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, {
      minRole: "ADMIN_SOCIETE", module: "patrimoine", permission: "write",
    });
    await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "patrimoine", permission: "delete" });

    if (sourceId === targetId) return { success: false, error: "Impossible de fusionner un immeuble avec lui-même" };

    const [source, target] = await Promise.all([
      prisma.building.findFirst({ where: { id: sourceId, societyId } }),
      prisma.building.findFirst({ where: { id: targetId, societyId } }),
    ]);

    if (!source) return { success: false, error: "Immeuble source introuvable" };
    if (!target) return { success: false, error: "Immeuble cible introuvable" };

    await prisma.$transaction(async (tx: Tx) => {
      // Transférer avant les documents. Les contraintes uniques arbitrent
      // aussi les conflits concurrents et annulent toute la transaction.
      const syndicMove = { where: { societyId, buildingId: sourceId }, data: { buildingId: targetId } };
      try {
        await tx.syndicSource.updateMany({...syndicMove,data:{buildingId:targetId,account:null,secret:null,resume:"",message:"",checkedAt:null,revision:crypto.randomUUID()}});
        await tx.syndicEvidence.updateMany(syndicMove);
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "P2002") {
          throw new MergeConflictError("Fusion interrompue. Vérifiez les connexions syndic et les justificatifs identiques sur les deux immeubles.");
        }
        throw error;
      }

      // Lots : un même numéro dans les deux immeubles violerait la clé
      // unique (immeuble, numéro). Refus explicite plutôt qu'un écrasement.
      const [sourceLots, targetLots] = await Promise.all([
        tx.lot.findMany({ where: { buildingId: sourceId }, select: { number: true } }),
        tx.lot.findMany({ where: { buildingId: targetId }, select: { number: true } }),
      ]);
      const targetNumbers = new Set((targetLots ?? []).map((l) => l.number));
      const duplicates = (sourceLots ?? []).map((l) => l.number).filter((n) => targetNumbers.has(n));
      if (duplicates.length > 0) {
        throw new MergeConflictError(
          `Fusion impossible : ${duplicates.length > 1 ? "les lots" : "le lot"} ${duplicates.join(", ")} ${duplicates.length > 1 ? "existent" : "existe"} dans les deux immeubles. Fusionnez d'abord ces lots (section « Lots ») ou renumérotez-les.`
        );
      }

      // Catégories de charges : une catégorie de même nom dans la cible
      // absorbe celle de la source (clé unique immeuble + nom).
      const [sourceCategories, targetCategories] = await Promise.all([
        tx.chargeCategory.findMany({ where: { buildingId: sourceId }, select: { id: true, name: true } }),
        tx.chargeCategory.findMany({ where: { buildingId: targetId }, select: { id: true, name: true } }),
      ]);
      const targetCategoryByName = new Map((targetCategories ?? []).map((c) => [c.name, c.id]));
      for (const category of sourceCategories ?? []) {
        const targetCategoryId = targetCategoryByName.get(category.name);
        if (!targetCategoryId) continue;
        await tx.charge.updateMany({ where: { categoryId: category.id }, data: { categoryId: targetCategoryId } });
        await tx.allocationKey.updateMany({ where: { categoryId: category.id }, data: { categoryId: targetCategoryId } });
        await tx.supplierInvoice.updateMany({ where: { categoryId: category.id }, data: { categoryId: targetCategoryId } });
        await tx.thirdPartyStatementLine.updateMany({ where: { categoryId: category.id }, data: { categoryId: targetCategoryId } });
        await tx.chargeCategory.delete({ where: { id: category.id } });
      }
      await tx.chargeCategory.updateMany({ where: { buildingId: sourceId }, data: { buildingId: targetId } });

      const move = { where: { buildingId: sourceId }, data: { buildingId: targetId } };
      await tx.lot.updateMany(move);
      await tx.diagnostic.updateMany(move);
      await tx.maintenance.updateMany(move);
      await tx.charge.updateMany(move);
      await tx.invoice.updateMany(move);
      await tx.document.updateMany(move);
      await tx.loan.updateMany(move);
      await tx.additionalAcquisition.updateMany(move);
      await tx.propertyValuation.updateMany(move);
      await tx.thirdPartyStatement.updateMany(move);
      await tx.supplierInvoice.updateMany(move);
      await tx.fixedAsset.updateMany(move);
      await tx.transfer.updateMany({ where: { societyId, buildingId: sourceId }, data: { buildingId: targetId } });

      // Copropriété : reprise par la cible si elle n'en a pas.
      if (source.coproprieteId && !target.coproprieteId) {
        await tx.building.update({ where: { id: targetId }, data: { coproprieteId: source.coproprieteId } });
      }

      const where = { buildingId: sourceId };
      await assertNothingLeft([
        ["connexions syndic", tx.syndicSource.count({ where })],
        ["justificatifs syndic", tx.syndicEvidence.count({ where })],
        ["lots", tx.lot.count({ where })],
        ["diagnostics", tx.diagnostic.count({ where })],
        ["interventions", tx.maintenance.count({ where })],
        ["catégories de charges", tx.chargeCategory.count({ where })],
        ["charges", tx.charge.count({ where })],
        ["acquisitions complémentaires", tx.additionalAcquisition.count({ where })],
        ["valorisations", tx.propertyValuation.count({ where })],
        ["relevés de tiers", tx.thirdPartyStatement.count({ where })],
        ["immobilisations", tx.fixedAsset.count({ where })],
      ]);

      // En dernier : suppression de l'immeuble source, désormais vide.
      await tx.building.delete({ where: { id: sourceId } });
    }, MERGE_TX_OPTIONS);

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Building",
      entityId: targetId,
      details: {
        action: "merge",
        mergedFrom: { id: sourceId, name: source.name },
        mergedInto: { id: targetId, name: target.name },
      },
    });

    revalidatePath("/patrimoine/immeubles");
    revalidatePath(`/patrimoine/immeubles/${targetId}`);
    revalidateSocietyAnalytics(societyId);

    return { success: true };
  } catch (error) {
    return mergeErrorResult(error, "[mergeBuildings]", "Erreur lors de la fusion des immeubles");
  }
}

/**
 * Fusionne un lot source dans un lot cible.
 * Chaque relation du lot est transférée ou fusionnée selon
 * `LOT_MERGE_RELATIONS` (src/lib/merge-relations.ts), puis la source,
 * vérifiée vide, est supprimée dans la même transaction. Refus si les deux
 * lots ont déjà des propriétaires.
 */
export async function mergeLots(
  societyId: string,
  sourceId: string,
  targetId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, {
      minRole: "ADMIN_SOCIETE", module: "patrimoine", permission: "write",
    });
    await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "patrimoine", permission: "delete" });

    if (sourceId === targetId) return { success: false, error: "Impossible de fusionner un lot avec lui-même" };

    const [source, target] = await Promise.all([
      prisma.lot.findFirst({ where: { id: sourceId, building: { societyId } }, include: { building: true } }),
      prisma.lot.findFirst({ where: { id: targetId, building: { societyId } }, include: { building: true } }),
    ]);

    if (!source) return { success: false, error: "Lot source introuvable" };
    if (!target) return { success: false, error: "Lot cible introuvable" };

    await prisma.$transaction(async (tx: Tx) => {
      // Propriété (propriétaires, quotes-parts, démembrement) : transférée,
      // jamais écrasée. Si les deux lots en ont, refus.
      const [sourceOwnerships, targetOwnerships] = await Promise.all([
        tx.lotOwnership.count({ where: { lotId: sourceId } }),
        tx.lotOwnership.count({ where: { lotId: targetId } }),
      ]);
      if ((sourceOwnerships ?? 0) > 0 && (targetOwnerships ?? 0) > 0) {
        throw new MergeConflictError(
          `Fusion impossible : les lots ${source.number} et ${target.number} ont chacun des propriétaires (quotes-parts, démembrement). Pour ne rien écraser, conservez la répartition voulue sur un seul des deux lots avant la fusion.`
        );
      }
      await tx.lotOwnership.updateMany({ where: { lotId: sourceId }, data: { lotId: targetId } });

      // Baux multi-lots : un bail déjà rattaché aux deux lots garde son
      // rattachement à la cible (clé unique bail + lot).
      const [sourceLeaseLots, targetLeaseLots] = await Promise.all([
        tx.leaseLot.findMany({ where: { lotId: sourceId }, select: { id: true, leaseId: true, isPrimary: true } }),
        tx.leaseLot.findMany({ where: { lotId: targetId }, select: { id: true, leaseId: true, isPrimary: true } }),
      ]);
      const targetLeaseLotByLease = new Map((targetLeaseLots ?? []).map((ll) => [ll.leaseId, ll]));
      for (const leaseLot of sourceLeaseLots ?? []) {
        const existing = targetLeaseLotByLease.get(leaseLot.leaseId);
        if (!existing) continue;
        if (leaseLot.isPrimary && !existing.isPrimary) {
          await tx.leaseLot.update({ where: { id: existing.id }, data: { isPrimary: true } });
        }
        await tx.leaseLot.delete({ where: { id: leaseLot.id } });
      }
      await tx.leaseLot.updateMany({ where: { lotId: sourceId }, data: { lotId: targetId } });

      // Clés de répartition : si une clé contient les deux lots, les
      // pourcentages sont additionnés sur la cible (clé unique clé + lot).
      const [sourceEntries, targetEntries] = await Promise.all([
        tx.allocationKeyEntry.findMany({ where: { lotId: sourceId }, select: { id: true, allocationKeyId: true, percentage: true } }),
        tx.allocationKeyEntry.findMany({ where: { lotId: targetId }, select: { id: true, allocationKeyId: true, percentage: true } }),
      ]);
      const targetEntryByKey = new Map((targetEntries ?? []).map((e) => [e.allocationKeyId, e]));
      for (const entry of sourceEntries ?? []) {
        const existing = targetEntryByKey.get(entry.allocationKeyId);
        if (!existing) continue;
        await tx.allocationKeyEntry.update({
          where: { id: existing.id },
          data: { percentage: Math.round((existing.percentage + entry.percentage) * 1e6) / 1e6 },
        });
        await tx.allocationKeyEntry.delete({ where: { id: entry.id } });
      }
      await tx.allocationKeyEntry.updateMany({ where: { lotId: sourceId }, data: { lotId: targetId } });

      const move = { where: { lotId: sourceId }, data: { lotId: targetId } };
      await tx.lease.updateMany(move);
      await tx.chargeProvision.updateMany(move);
      await tx.meterReading.updateMany(move);
      await tx.announcement.updateMany(move);
      await tx.document.updateMany(move);
      await tx.maintenance.updateMany(move);
      await tx.message.updateMany(move);
      await tx.ticket.updateMany(move);
      await tx.seasonalProperty.updateMany(move);
      await tx.candidate.updateMany(move);
      await tx.transfer.updateMany({ where: { societyId, unitId: sourceId }, data: { unitId: targetId } });

      const where = { lotId: sourceId };
      await assertNothingLeft([
        ["propriétaires", tx.lotOwnership.count({ where })],
        ["baux", tx.lease.count({ where })],
        ["rattachements de baux", tx.leaseLot.count({ where })],
        ["clés de répartition", tx.allocationKeyEntry.count({ where })],
        ["provisions de charges", tx.chargeProvision.count({ where })],
        ["relevés de compteurs", tx.meterReading.count({ where })],
        ["annonces", tx.announcement.count({ where })],
      ]);

      // En dernier : suppression du lot source, désormais vide.
      await tx.lot.delete({ where: { id: sourceId } });
    }, MERGE_TX_OPTIONS);

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Lot",
      entityId: targetId,
      details: {
        action: "merge",
        mergedFrom: { id: sourceId, number: source.number },
        mergedInto: { id: targetId, number: target.number },
      },
    });

    revalidatePath("/patrimoine/lots");
    revalidatePath(`/patrimoine/immeubles/${target.buildingId}`);
    revalidateSocietyAnalytics(societyId);

    return { success: true };
  } catch (error) {
    return mergeErrorResult(error, "[mergeLots]", "Erreur lors de la fusion des lots");
  }
}

function tenantLabel(tenant: {
  entityType: string;
  companyName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}): string {
  return tenant.entityType === "PERSONNE_MORALE"
    ? (tenant.companyName ?? "")
    : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim();
}

/**
 * Fusionne un locataire source dans un locataire cible.
 * Chaque relation est transférée ou fusionnée selon `TENANT_MERGE_RELATIONS`
 * (src/lib/merge-relations.ts), accès au portail et fiche d'annuaire compris
 * (D1, src/lib/tenant-contact-merge.ts), puis le locataire source est
 * archivé — le tout dans une seule transaction. `data.annuaire` décrit ce que
 * la fiche d'annuaire conservée a repris (absent : aucune fiche).
 */
export async function mergeTenants(
  societyId: string,
  sourceId: string,
  targetId: string
): Promise<ActionResult<{ annuaire: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, {
      minRole: "ADMIN_SOCIETE", module: "locataires", permission: "write",
    });
    await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "locataires", permission: "delete" });

    if (sourceId === targetId) return { success: false, error: "Impossible de fusionner un locataire avec lui-même" };

    const [source, target] = await Promise.all([
      prisma.tenant.findFirst({ where: { id: sourceId, societyId, deletedAt: null } }),
      prisma.tenant.findFirst({ where: { id: targetId, societyId, deletedAt: null } }),
    ]);

    if (!source) return { success: false, error: "Locataire source introuvable" };
    if (!target) return { success: false, error: "Locataire cible introuvable" };

    let contactOutcome: TenantContactMergeOutcome = { kind: "aucune" };
    await prisma.$transaction(async (tx: Tx) => {
      // Concurrence (A587-A588) : les deux locataires puis leurs baux sont
      // verrouillés FOR NO KEY UPDATE par identifiant croissant (ordre unique
      // de src/lib/tenant-locks.ts, quel que soit le sens de la fusion), puis
      // relus sous verrou. Une fusion en sens inverse, un archivage ou une
      // autre fusion validés depuis la lecture initiale font refuser celle-ci ;
      // un ajout de mandataire (même verrou) attend ou est refusé.
      await lockTenants(tx, [sourceId, targetId]);
      await lockLeasesOfTenants(tx, [sourceId, targetId]);
      const stillActive = await activeTenantIds(tx, societyId, [sourceId, targetId]);
      const gone = [source, target].filter((t) => !stillActive.has(t.id));
      if (gone.length > 0) {
        throw new MergeConflictError(
          `Fusion impossible : ${gone.map((t) => `le locataire « ${tenantLabel(t)} »`).join(" et ")} ${gone.length > 1 ? "ont été archivés ou fusionnés" : "a été archivé ou fusionné"} entre-temps (autre fusion ou archivage en cours). Rechargez la page et vérifiez la fiche conservée avant de recommencer.`
        );
      }

      const move = { where: { tenantId: sourceId }, data: { tenantId: targetId } };
      await tx.lease.updateMany(move);
      await tx.leaseTenantHistory.updateMany(move);
      await tx.invoice.updateMany(move);
      await tx.tenantBalanceAdjustment.updateMany(move);
      await tx.guarantee.updateMany(move);
      await tx.tenantContact.updateMany(move);
      await tx.tenantDocument.updateMany(move);
      await tx.document.updateMany(move);
      await tx.reminder.updateMany(move);
      await tx.chargeStatementDelivery.updateMany(move);
      await tx.emailDeliveryProof.updateMany(move);
      await tx.postalLetter.updateMany({ where: { societyId, tenantId: sourceId }, data: move.data });
      await tx.sepaMandate.updateMany(move);
      await tx.ticket.updateMany(move);
      await tx.supplierInvoice.updateMany(move);
      await tx.signatureRequest.updateMany(move);
      // Traces de brouillons automatiques supprimés (décision du 16/12/2026) : titulaire à jour.
      await tx.rentCallDraftDeletion.updateMany(move);
      await tx.message.updateMany({ where: { linkedTenantId: sourceId }, data: { linkedTenantId: targetId } });
      await tx.candidate.updateMany({ where: { convertedTenantId: sourceId }, data: { convertedTenantId: targetId } });

      // Mandataires : clé unique (locataire, courriel). Le mandataire de la
      // cible est conservé ; les liens de connexion de la source lui sont
      // rattachés avant la suppression du doublon.
      const [sourceMandataires, targetMandataires] = await Promise.all([
        tx.tenantMandataire.findMany({ where: { tenantId: sourceId }, select: { id: true, email: true } }),
        tx.tenantMandataire.findMany({ where: { tenantId: targetId }, select: { id: true, email: true } }),
      ]);
      const targetMandataireByEmail = new Map((targetMandataires ?? []).map((m) => [m.email, m.id]));
      for (const mandataire of sourceMandataires ?? []) {
        const targetMandataireId = targetMandataireByEmail.get(mandataire.email);
        if (!targetMandataireId) continue;
        await tx.portalMagicLink.updateMany({ where: { mandataireId: mandataire.id }, data: { mandataireId: targetMandataireId } });
        await tx.tenantMandataire.delete({ where: { id: mandataire.id } });
      }
      await tx.tenantMandataire.updateMany(move);

      // Liens de connexion : conservés (traçabilité), mais ceux encore
      // valides sont expirés — ils avaient été émis pour la source.
      const now = new Date();
      await tx.portalMagicLink.updateMany({
        where: { tenantId: sourceId, usedAt: null, expiresAt: { gt: now } },
        data: { expiresAt: now },
      });
      await tx.portalMagicLink.updateMany(move);

      // Accès au portail (un seul par locataire) : transféré si la cible
      // n'en a pas, sinon celui de la source est supprimé. Dans la
      // transaction : un échec de la fusion ne retire aucun accès.
      const [sourcePortal, targetPortal] = await Promise.all([
        tx.tenantPortalAccess.findUnique({ where: { tenantId: sourceId }, select: { id: true } }),
        tx.tenantPortalAccess.findUnique({ where: { tenantId: targetId }, select: { id: true } }),
      ]);
      if (sourcePortal) {
        if (targetPortal) {
          await tx.tenantPortalAccess.delete({ where: { id: sourcePortal.id } });
        } else {
          await tx.tenantPortalAccess.update({ where: { id: sourcePortal.id }, data: { tenantId: targetId } });
        }
      }

      // Fiche de l'annuaire (une par locataire), décision D1 du 17/12/2026 :
      // verrouillées après les locataires (même ordre que la mise à jour d'un
      // locataire et de sa fiche), puis relues.
      await lockContactsOfTenants(tx, [sourceId, targetId]);
      const contactSelect = { id: true, name: true, notes: true, addressLine1: true, city: true, postalCode: true } as const;
      const [sourceContact, targetContact] = await Promise.all([
        tx.contact.findUnique({ where: { tenantId: sourceId }, select: contactSelect }),
        tx.contact.findUnique({ where: { tenantId: targetId }, select: contactSelect }),
      ]);
      if (sourceContact && !targetContact) {
        // La cible n'en a pas : la fiche de la source lui est rattachée.
        await tx.contact.update({ where: { id: sourceContact.id }, data: { tenantId: targetId } });
        contactOutcome = { kind: "rattachee", sourceName: sourceContact.name };
      } else if (sourceContact && targetContact) {
        // Les deux en ont une : ce qui est rattaché à la fiche de la source
        // passe sur celle de la cible (TENANT_CONTACT_MERGE_RELATIONS), notes
        // libres ajoutées, adresse reprise seulement si la cible n'en a pas.
        // La fiche de la source reste liée au locataire archivé, retirée de
        // l'annuaire actif (A589) : un seul contact actif par locataire actif.
        const moveContact = { where: { contactId: sourceContact.id }, data: { contactId: targetContact.id } };
        const moved = {
          notes: countOf(await tx.contactNote.updateMany(moveContact)),
          maintenances: countOf(await tx.maintenance.updateMany(moveContact)),
          managedLeases: countOf(await tx.lease.updateMany({
            where: { managingContactId: sourceContact.id },
            data: { managingContactId: targetContact.id },
          })),
          statements: countOf(await tx.thirdPartyStatement.updateMany(moveContact)),
        };
        const { data: contactData, ...plan } = planContactMerge(targetContact, sourceContact);
        if (Object.keys(contactData).length > 0) {
          await tx.contact.update({ where: { id: targetContact.id }, data: contactData });
        }
        await tx.contact.update({ where: { id: sourceContact.id }, data: { isActive: false } });
        contactOutcome = { kind: "fusionnee", sourceName: sourceContact.name, targetName: targetContact.name, moved, plan };
      }

      // Ne transférer ni habilitations ni consentements au titulaire conservé.
      const withdrawn = { where: { societyId, tenantId: sourceId, revokedAt: null }, data: { revokedAt: now } };
      await tx.portalDocumentGrant.updateMany(withdrawn);
      await tx.tenantPurposeDecision.updateMany(withdrawn);

      // En dernier : archivage du locataire source (RGPD + piste d'audit).
      await tx.tenant.update({
        where: { id: sourceId },
        data: {
          deletedAt: now,
          deletedBy: context.userId,
          archivedReason: `Fusion vers le locataire ${targetId}`,
          isActive: false,
        },
      });
    }, MERGE_TX_OPTIONS);

    // Effets externes (journal, caches) après validation de la transaction.
    // La fusion n'envoie aucun courriel et ne touche à aucun compte
    // d'authentification externe (le portail s'authentifie par code).
    const sourceName = tenantLabel(source);
    const targetName = tenantLabel(target);
    const annuaire = describeContactMerge(contactOutcome);

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Tenant",
      entityId: targetId,
      details: {
        action: "merge",
        mergedFrom: { id: sourceId, name: sourceName },
        mergedInto: { id: targetId, name: targetName },
        ...(annuaire ? { annuaire } : {}),
      },
    });

    revalidatePath("/locataires");
    revalidatePath(`/locataires/${targetId}`);
    revalidatePath("/contacts");
    revalidateSocietyAnalytics(societyId);

    // `data` seulement si une fiche d'annuaire a été rattachée ou fusionnée.
    return annuaire ? { success: true, data: { annuaire } } : { success: true };
  } catch (error) {
    return mergeErrorResult<{ annuaire: string }>(error, "[mergeTenants]", "Erreur lors de la fusion des locataires");
  }
}

/**
 * Recherche des entités similaires pour la fusion.
 */
export async function searchDuplicates(
  societyId: string,
  entityType: "building" | "lot" | "tenant",
  query: string
) {
  if (!(await getOptionalSocietyActionContext(societyId, { module: entityType === "tenant" ? "locataires" : "patrimoine", permission: "read" }))) return [];

  if (!query || query.length < 2) return [];

  switch (entityType) {
    case "building":
      return prisma.building.findMany({
        where: {
          societyId,
          OR: [
            { name: { contains: query, mode: "insensitive" } },
            { addressLine1: { contains: query, mode: "insensitive" } },
            { city: { contains: query, mode: "insensitive" } },
          ],
        },
        select: { id: true, name: true, addressLine1: true, city: true },
        take: 10,
      });

    case "lot":
      return prisma.lot.findMany({
        where: {
          building: { societyId },
          OR: [
            { number: { contains: query, mode: "insensitive" } },
          ],
        },
        select: {
          id: true,
          number: true,
          lotType: true,
          building: { select: { name: true } },
        },
        take: 10,
      });

    case "tenant":
      return prisma.tenant.findMany({
        where: {
          societyId,
          OR: [
            { companyName: { contains: query, mode: "insensitive" } },
            { lastName: { contains: query, mode: "insensitive" } },
            { firstName: { contains: query, mode: "insensitive" } },
            { email: { contains: query, mode: "insensitive" } },
            { siret: { contains: query } },
          ],
        },
        select: {
          id: true,
          entityType: true,
          companyName: true,
          firstName: true,
          lastName: true,
          email: true,
        },
        take: 10,
      });

    default:
      return [];
  }
}
