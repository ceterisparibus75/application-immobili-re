"use server";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import type { IndexType } from "@/generated/prisma/client";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import {
  validateRevisionSchema,
  rejectRevisionSchema,
  createManualRevisionSchema,
  type CreateManualRevisionInput,
} from "@/validations/rent-revision";
import {
  calculateNewRent,
  parseBaseIndexQuarter,
  getNextRevisionDate,
  getDueRevisionDate,
  getApplicableIndexYear,
  getIndexForReferenceQuarter,
  isHabitationLeaseType,
  getLatestIndex,
  rotateRentStepsForRevision,
} from "@/actions/rent-revision-shared";
import { previewCatchUpRevisions } from "@/actions/rent-revision-queries";

export async function validateRevision(
  societyId: string,
  revisionId: string
): Promise<ActionResult<{ newRentHT: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const parsed = validateRevisionSchema.safeParse({ revisionId });
    if (!parsed.success)
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };

    const revision = await prisma.rentRevision.findFirst({
      where: { id: revisionId, lease: { societyId } },
      include: { lease: true },
    });

    if (!revision) return { success: false, error: "Révision introuvable" };
    if (revision.isValidated)
      return { success: false, error: "Cette révision est déjà validée" };

    // Trimestre du nouvel indice : d'abord celui inscrit dans la formule
    // ("[T3 2025]"), sinon recherche par valeur en privilégiant le trimestre
    // de référence du bail (plusieurs trimestres peuvent partager une valeur).
    const formulaQuarter = revision.formula?.match(/\[(T[1-4] \d{4})\]/)?.[1] ?? null;
    let newBaseIndexQuarter: string | null = formulaQuarter;
    if (!newBaseIndexQuarter) {
      const leaseQuarter = parseBaseIndexQuarter(revision.lease.baseIndexQuarter);
      const candidates = (await prisma.inseeIndex.findMany({
        where: {
          indexType: revision.indexType,
          value: revision.newIndexValue,
        },
        orderBy: { year: "desc" },
      })) ?? [];
      const matchingIndex =
        candidates.find((c) => leaseQuarter && c.quarter === leaseQuarter.quarter) ?? candidates[0];
      newBaseIndexQuarter = matchingIndex ? `T${matchingIndex.quarter} ${matchingIndex.year}` : null;
    }

    const revisionLabel = `Révision du ${new Date(revision.effectiveDate).toLocaleDateString("fr-FR")}`;
    await prisma.$transaction(async (tx) => {
      await tx.rentRevision.update({
        where: { id: revisionId },
        data: {
          isValidated: true,
          validatedAt: new Date(),
          validatedBy: context.userId,
        },
      });
      await tx.lease.update({
        where: { id: revision.leaseId },
        data: {
          currentRentHT: revision.newRentHT,
          baseIndexValue: revision.newIndexValue,
          ...(newBaseIndexQuarter ? { baseIndexQuarter: newBaseIndexQuarter } : {}),
        },
      });
      // Rotation des paliers : clôture l'actif, crée le nouveau palier à la
      // date d'effet pour que la génération d'appels de loyer post-révision
      // utilise bien le nouveau montant (sinon le palier obsolète prime
      // sur currentRentHT dans computeRentForPeriod).
      await rotateRentStepsForRevision(
        tx,
        revision.leaseId,
        new Date(revision.effectiveDate),
        revision.newRentHT,
        revisionLabel,
      );
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "RentRevision",
      entityId: revisionId,
      details: {
        action: "validate",
        leaseId: revision.leaseId,
        previousRentHT: revision.previousRentHT,
        newRentHT: revision.newRentHT,
        indexType: revision.indexType,
        baseIndex: revision.baseIndexValue,
        newIndex: revision.newIndexValue,
      },
    });

    revalidatePath("/baux");
    revalidatePath(`/baux/${revision.leaseId}`);
    revalidatePath("/baux/revisions");
    revalidatePath("/indices");

    return { success: true, data: { newRentHT: revision.newRentHT } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError)
      return { success: false, error: error.message };
    if (error instanceof ForbiddenError)
      return { success: false, error: error.message };
    console.error("[validateRevision]", error);
    return {
      success: false,
      error: "Erreur lors de la validation de la révision",
    };
  }
}

export async function rejectRevision(
  societyId: string,
  revisionId: string
): Promise<ActionResult<void>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const parsed = rejectRevisionSchema.safeParse({ revisionId });
    if (!parsed.success)
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };

    const revision = await prisma.rentRevision.findFirst({
      where: { id: revisionId, lease: { societyId } },
    });

    if (!revision) return { success: false, error: "Révision introuvable" };
    if (revision.isValidated)
      return {
        success: false,
        error: "Impossible de rejeter une révision déjà validée",
      };

    await prisma.rentRevision.delete({ where: { id: revisionId } });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "RentRevision",
      entityId: revisionId,
      details: {
        action: "reject",
        leaseId: revision.leaseId,
        indexType: revision.indexType,
      },
    });

    revalidatePath("/baux");
    revalidatePath("/baux/revisions");
    revalidatePath("/indices");

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError)
      return { success: false, error: error.message };
    if (error instanceof ForbiddenError)
      return { success: false, error: error.message };
    console.error("[rejectRevision]", error);
    return { success: false, error: "Erreur lors du rejet de la révision" };
  }
}

export async function createManualRevision(
  societyId: string,
  input: CreateManualRevisionInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const parsed = createManualRevisionSchema.safeParse(input);
    if (!parsed.success)
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };

    const lease = await prisma.lease.findFirst({
      where: { id: parsed.data.leaseId, societyId, status: "EN_COURS" },
    });

    if (!lease) return { success: false, error: "Bail introuvable ou inactif" };
    if (!lease.indexType)
      return { success: false, error: "Ce bail n’a pas de clause d’indexation" };
    if (!lease.baseIndexValue)
      return { success: false, error: "Aucun indice de base défini sur ce bail" };

    let newIndexValue = parsed.data.newIndexValue;
    let baseIdx = lease.baseIndexValue;
    const quarterInfo = parseBaseIndexQuarter(parsed.data.newIndexQuarter ?? null);
    if (quarterInfo && lease.indexType !== "POURCENTAGE_FIXE") {
      const indexType = lease.indexType as IndexType;
      const official = await getIndexForReferenceQuarter(indexType, quarterInfo.quarter, quarterInfo.year);
      if (!official) {
        return { success: false, error: `Indice ${indexType} T${quarterInfo.quarter} ${quarterInfo.year} introuvable` };
      }
      newIndexValue = official.value;
      if (isHabitationLeaseType(lease.leaseType)) {
        // Habitation : variation annuelle uniquement (art. 17-1), pas de cumul.
        const previousYear = await getIndexForReferenceQuarter(indexType, quarterInfo.quarter, quarterInfo.year - 1);
        if (!previousYear) {
          return { success: false, error: `Indice ${indexType} T${quarterInfo.quarter} ${quarterInfo.year - 1} introuvable` };
        }
        baseIdx = previousYear.value;
      }
    }

    const newRentHT = calculateNewRent(
      lease.currentRentHT,
      baseIdx,
      newIndexValue,
      lease.indexType ?? undefined
    );

    const variationPct = ((newIndexValue - baseIdx) / baseIdx) * 100;
    const quarterLabel = quarterInfo ? ` [T${quarterInfo.quarter} ${quarterInfo.year}]` : "";
    const formula = `${lease.currentRentHT.toFixed(2)} × (${newIndexValue}${quarterLabel} / ${baseIdx}) = ${newRentHT.toFixed(2)} [${variationPct >= 0 ? "+" : ""}${variationPct.toFixed(2)}%]`;

    const revision = await prisma.rentRevision.create({
      data: {
        leaseId: lease.id,
        effectiveDate: new Date(parsed.data.effectiveDate),
        previousRentHT: lease.currentRentHT,
        newRentHT,
        indexType: lease.indexType,
        baseIndexValue: baseIdx,
        newIndexValue,
        formula,
        isValidated: false,
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "RentRevision",
      entityId: revision.id,
      details: {
        leaseId: lease.id,
        previousRentHT: lease.currentRentHT,
        newRentHT,
        indexType: lease.indexType,
        formula,
      },
    });

    revalidatePath(`/baux/${lease.id}`);
    revalidatePath("/baux/revisions");
    revalidatePath("/indices");

    return { success: true, data: { id: revision.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError)
      return { success: false, error: error.message };
    if (error instanceof ForbiddenError)
      return { success: false, error: error.message };
    console.error("[createManualRevision]", error);
    return {
      success: false,
      error: "Erreur lors de la création de la révision",
    };
  }
}

export async function detectPendingRevisions(): Promise<{
  created: number;
  errors: string[];
}> {
  const results = { created: 0, errors: [] as string[] };

  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const in30Days = new Date();
    in30Days.setDate(in30Days.getDate() + 30);

    const leases = await prisma.lease.findMany({
      where: {
        status: "EN_COURS",
        indexType: { not: null },
        // Soit un indice INSEE avec son baseIndexValue, soit POURCENTAGE_FIXE
        // avec son taux annuel — sinon on ne peut rien calculer.
        OR: [
          { baseIndexValue: { not: null } },
          { AND: [{ indexType: "POURCENTAGE_FIXE" }, { fixedAnnualIndexationRate: { not: null } }] },
        ],
      },
      include: {
        rentRevisions: {
          orderBy: { effectiveDate: "desc" },
          take: 1,
        },
        tenant: {
          select: {
            entityType: true,
            companyName: true,
            firstName: true,
            lastName: true,
          },
        },
        lot: {
          select: {
            number: true,
            building: { select: { name: true } },
          },
        },
        society: {
          select: {
            id: true,
            userSocieties: {
              where: { role: { in: ["ADMIN_SOCIETE", "GESTIONNAIRE"] } },
              select: { userId: true },
            },
          },
        },
      },
    });

    for (const lease of leases) {
      try {
        if (!lease.indexType) continue;
        // Indices INSEE : requièrent baseIndexValue ; POURCENTAGE_FIXE : requiert
        // fixedAnnualIndexationRate. On laisse passer chaque cas valable.
        const isFixedRate = lease.indexType === "POURCENTAGE_FIXE";
        if (!isFixedRate && !lease.baseIndexValue) continue;
        if (isFixedRate && lease.fixedAnnualIndexationRate == null) continue;

        const nextRevisionDate = getNextRevisionDate(
          lease.startDate,
          lease.revisionFrequency ?? 12,
          lease.rentRevisions[0]?.effectiveDate,
          lease.entryDate,
          lease.revisionDateBasis,
          lease.revisionCustomMonth,
          lease.revisionCustomDay,
        );

        // Échéance à traiter : la plus récente non couverte avant J+30. Les
        // échéances manquées (même anciennes) sont rattrapées en une révision.
        const dueDate = getDueRevisionDate(nextRevisionDate, lease.revisionFrequency ?? 12, in30Days);
        if (!dueDate) continue;
        const isHabitation = isHabitationLeaseType(lease.leaseType);
        // Habitation (loi du 6 juillet 1989, art. 17-1) : pas de rétroactivité,
        // la révision prend effet au plus tôt à la date de la demande.
        const effectiveDate = isHabitation && dueDate < today ? today : dueDate;

        const existingPending = await prisma.rentRevision.findFirst({
          where: { leaseId: lease.id, isValidated: false },
        });
        if (existingPending) continue;

        // ── Branche taux fixe : pas d'indice INSEE à interroger ─────────────
        if (isFixedRate) {
          const rate = lease.fixedAnnualIndexationRate!;
          const baseRef = 100;
          const newRef = 100 + rate;
          const newRentHT = calculateNewRent(lease.currentRentHT, baseRef, newRef, "POURCENTAGE_FIXE");
          const formula = `${lease.currentRentHT.toFixed(2)} × (1 + ${rate}%) = ${newRentHT.toFixed(2)} [${rate >= 0 ? "+" : ""}${rate.toFixed(2)}%]`;

          await prisma.rentRevision.create({
            data: {
              leaseId: lease.id,
              effectiveDate,
              previousRentHT: lease.currentRentHT,
              newRentHT,
              indexType: "POURCENTAGE_FIXE",
              baseIndexValue: baseRef,
              newIndexValue: newRef,
              formula,
              isValidated: false,
            },
          });

          const tenantNameFR =
            lease.tenant.entityType === "PERSONNE_MORALE"
              ? (lease.tenant.companyName ?? "—")
              : `${lease.tenant.firstName ?? ""} ${lease.tenant.lastName ?? ""}`.trim() || "—";
          const buildingNameFR = lease.lot?.building?.name ?? "—";
          const lotNumberFR = lease.lot?.number ?? "—";
          for (const userSociety of lease.society.userSocieties) {
            await prisma.notification.create({
              data: {
                userId: userSociety.userId,
                societyId: lease.societyId,
                type: "RENT_REVISION",
                title: "Révision de loyer à valider",
                message: `${buildingNameFR} — Lot ${lotNumberFR} (${tenantNameFR}) : révision contractuelle +${rate}% le ${effectiveDate.toLocaleDateString("fr-FR")}. Nouveau loyer : ${newRentHT.toFixed(2)} € HT.`,
                link: "/baux/revisions",
              },
            });
          }
          results.created++;
          continue;
        }

        // ── Branche INSEE ───────────────────────────────────────────────────
        // Indice applicable : trimestre de référence du bail, dernière année
        // publiée à la date d'échéance (et non le dernier indice en base, qui
        // fausse les rattrapages en appliquant l'indice d'une année ultérieure).
        const baseQuarterInfo = parseBaseIndexQuarter(lease.baseIndexQuarter);
        const indexType = lease.indexType as IndexType;
        let newIndex: { value: number; year: number; quarter: number } | null = null;
        // Guard TS : la branche INSEE n'est atteinte que si baseIndexValue est non-null
        // (vérifié plus haut quand isFixedRate=false).
        let baseIdx = lease.baseIndexValue!;

        if (baseQuarterInfo) {
          const targetYear = getApplicableIndexYear(indexType, baseQuarterInfo.quarter, dueDate);
          // Indice de base déjà à jour (ou plus récent) : rien à réviser.
          if (targetYear <= baseQuarterInfo.year) continue;
          newIndex = await getIndexForReferenceQuarter(indexType, baseQuarterInfo.quarter, targetYear);
          if (!newIndex) {
            // Indice pas encore importé : nouvel essai au prochain passage.
            results.errors.push(`Bail ${lease.id} : indice ${indexType} T${baseQuarterInfo.quarter} ${targetYear} indisponible`);
            continue;
          }
          if (isHabitation) {
            // Habitation : variation annuelle uniquement — les années non
            // réclamées sont perdues (art. 17-1), pas de rattrapage cumulé.
            const previousYear = await getIndexForReferenceQuarter(indexType, baseQuarterInfo.quarter, targetYear - 1);
            if (!previousYear) {
              results.errors.push(`Bail ${lease.id} : indice ${indexType} T${baseQuarterInfo.quarter} ${targetYear - 1} indisponible`);
              continue;
            }
            baseIdx = previousYear.value;
          }
        } else {
          // Pas de trimestre de référence configuré : fallback dernier indice publié
          newIndex = await getLatestIndex(indexType);
        }

        if (!newIndex) {
          results.errors.push(`Bail ${lease.id} : aucun indice ${lease.indexType} disponible`);
          continue;
        }

        if (newIndex.value === baseIdx) continue;

        const newRentHT = calculateNewRent(lease.currentRentHT, baseIdx, newIndex.value, lease.indexType ?? undefined);
        const variationPct = ((newIndex.value - baseIdx) / baseIdx) * 100;
        const quarterLabel = `T${newIndex.quarter} ${newIndex.year}`;
        const formula = `${lease.currentRentHT.toFixed(2)} × (${newIndex.value} [${quarterLabel}] / ${baseIdx}) = ${newRentHT.toFixed(2)} [${variationPct >= 0 ? "+" : ""}${variationPct.toFixed(2)}%]`;

        await prisma.rentRevision.create({
          data: {
            leaseId: lease.id,
            effectiveDate,
            previousRentHT: lease.currentRentHT,
            newRentHT,
            indexType,
            baseIndexValue: baseIdx,
            newIndexValue: newIndex.value,
            formula,
            isValidated: false,
          },
        });

        const tenantName =
          lease.tenant.entityType === "PERSONNE_MORALE"
            ? (lease.tenant.companyName ?? "—")
            : `${lease.tenant.firstName ?? ""} ${lease.tenant.lastName ?? ""}`.trim() || "—";

        const buildingName = lease.lot?.building?.name ?? "—";
        const lotNumber = lease.lot?.number ?? "—";

        for (const userSociety of lease.society.userSocieties) {
          await prisma.notification.create({
            data: {
              userId: userSociety.userId,
              societyId: lease.societyId,
              type: "RENT_REVISION",
              title: "Révision de loyer à valider",
              message: `${buildingName} — Lot ${lotNumber} (${tenantName}) : révision prévue le ${effectiveDate.toLocaleDateString("fr-FR")}. Nouveau loyer proposé : ${newRentHT.toFixed(2)} € HT.`,
              link: "/baux/revisions",
            },
          });
        }

        results.created++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Erreur inconnue";
        results.errors.push(`Bail ${lease.id} : ${msg}`);
      }
    }
  } catch (error) {
    console.error("[detectPendingRevisions]", error);
    results.errors.push(error instanceof Error ? error.message : "Erreur globale");
  }

  return results;
}


export async function applyCatchUpRevisions(
  societyId: string,
  leaseId: string
): Promise<ActionResult<{ finalRent: number; stepsCount: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    // Recalculer le preview pour s'assurer de la cohérence
    const preview = await previewCatchUpRevisions(societyId, leaseId);
    if (!preview.success || !preview.data) return { success: false, error: preview.error ?? "Erreur" };

    const { steps, finalRent, finalIndexValue } = preview.data;

    // Vérifier qu'il n'y a pas de révision en attente
    const existing = await prisma.rentRevision.findFirst({
      where: { leaseId, isValidated: false },
    });
    if (existing) {
      return { success: false, error: "Une révision est déjà en attente. Validez-la ou rejetez-la d'abord." };
    }

    const lease = await prisma.lease.findFirst({
      where: { id: leaseId, societyId },
    });
    if (!lease || !lease.indexType) return { success: false, error: "Bail introuvable" };

    // Créer toutes les révisions chaînées + valider + mettre à jour le bail
    await prisma.$transaction(async (tx) => {
      for (const step of steps) {
        const formula = `${step.rentBefore.toFixed(2)} × (${step.toIndex.toFixed(2)} [T${step.quarter} ${step.year}] / ${step.fromIndex.toFixed(2)}) = ${step.rentAfter.toFixed(2)}`;
        await tx.rentRevision.create({
          data: {
            leaseId,
            effectiveDate: new Date(step.effectiveDate),
            previousRentHT: step.rentBefore,
            newRentHT: step.rentAfter,
            indexType: lease.indexType!,
            baseIndexValue: step.fromIndex,
            newIndexValue: step.toIndex,
            formula,
            isValidated: true,
            validatedAt: new Date(),
            validatedBy: context.userId,
          },
        });
        // Rotation des paliers à chaque révision chaînée pour que
        // computeRentForPeriod retourne le bon montant pour les périodes
        // intermédiaires (sinon seul le dernier palier serait pris en compte).
        const stepLabel = `Révision du ${new Date(step.effectiveDate).toLocaleDateString("fr-FR")}`;
        await rotateRentStepsForRevision(
          tx,
          leaseId,
          new Date(step.effectiveDate),
          step.rentAfter,
          stepLabel,
        );
      }

      // Mettre à jour le bail avec les valeurs finales + le trimestre de référence
      const lastStep = steps[steps.length - 1];
      await tx.lease.update({
        where: { id: leaseId },
        data: {
          currentRentHT: finalRent,
          baseIndexValue: finalIndexValue,
          baseIndexQuarter: `T${lastStep.quarter} ${lastStep.year}`,
        },
      });
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "RentRevision",
      entityId: leaseId,
      details: {
        action: "catch_up",
        stepsCount: steps.length,
        originalRent: steps[0].rentBefore,
        finalRent,
        originalIndex: steps[0].fromIndex,
        finalIndex: finalIndexValue,
      },
    });

    revalidatePath("/baux");
    revalidatePath(`/baux/${leaseId}`);
    revalidatePath("/indices");

    return { success: true, data: { finalRent, stepsCount: steps.length } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError)
      return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[applyCatchUpRevisions]", error);
    return { success: false, error: "Erreur lors de l'application du rattrapage" };
  }
}

/**
 * Notifie le locataire d'une révision de loyer par email. Le déclenchement
 * est explicitement manuel (laisser la main à l'utilisateur). La révision
 * doit avoir été validée au préalable.
 */
export async function sendRevisionNotification(
  societyId: string,
  revisionId: string
): Promise<ActionResult<{ sent: true }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const revision = await prisma.rentRevision.findFirst({
      where: { id: revisionId, lease: { societyId } },
      include: {
        lease: {
          include: {
            tenant: {
              select: {
                entityType: true,
                companyName: true,
                firstName: true,
                lastName: true,
                email: true,
                billingEmail: true,
              },
            },
            lot: { select: { number: true, building: { select: { name: true, addressLine1: true } } } },
            society: { select: { name: true, email: true } },
          },
        },
      },
    });

    if (!revision) return { success: false, error: "Révision introuvable" };
    if (!revision.isValidated) {
      return { success: false, error: "Validez la révision avant de notifier le locataire" };
    }

    const tenant = revision.lease.tenant;
    const to = tenant.billingEmail || tenant.email;
    if (!to) return { success: false, error: "Aucune adresse email pour ce locataire" };

    const tenantName =
      tenant.entityType === "PERSONNE_MORALE"
        ? (tenant.companyName ?? "—")
        : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim() || "—";
    const lotLabel = revision.lease.lot
      ? `${revision.lease.lot.building.name ?? revision.lease.lot.building.addressLine1 ?? "—"} — Lot ${revision.lease.lot.number}`
      : "Lot";
    const society = revision.lease.society;

    const { sendRevisionNotificationEmail } = await import("@/lib/email");
    const result = await sendRevisionNotificationEmail({
      to,
      tenantName,
      societyName: society?.name ?? "Bailleur",
      lotLabel,
      effectiveDate: revision.effectiveDate.toLocaleDateString("fr-FR"),
      previousRentHT: revision.previousRentHT,
      newRentHT: revision.newRentHT,
      indexType: revision.indexType,
      formula: revision.formula ?? `${revision.previousRentHT.toFixed(2)} → ${revision.newRentHT.toFixed(2)} HT`,
      contactEmail: society?.email ?? undefined,
      proofContext: {
        entityType: "RentRevision",
        entityId: revision.id,
        tenantId: revision.lease.tenantId,
        leaseId: revision.lease.id,
      },
    });

    if (!result.success) {
      return { success: false, error: `Envoi échoué : ${result.error ?? "erreur inconnue"}` };
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "SEND_EMAIL",
      entity: "RentRevision",
      entityId: revision.id,
      details: { to, type: "REVISION_NOTIFICATION", resendEmailId: result.emailId ?? null },
    });

    revalidatePath("/indices");
    revalidatePath("/baux/revisions");
    revalidatePath(`/baux/${revision.lease.id}`);

    return { success: true, data: { sent: true } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[sendRevisionNotification]", error);
    return { success: false, error: "Erreur lors de l'envoi de la notification" };
  }
}
