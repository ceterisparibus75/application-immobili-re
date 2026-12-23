import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { createAuditLog } from "@/lib/audit";
import { exportTenantData } from "@/lib/rgpd-export";
import { anonymizeTenant, eraseTenantRelatedPerson, maskEmail } from "@/lib/rgpd-anonymize";
import { GDPR_FILES_PENDING_STATUS } from "@/lib/rgpd-storage-deletion";
import { GDPR_INTERRUPTED_STATUS } from "@/lib/labels/gdpr-request-status";
import { escapeLikeWildcards } from "@/lib/prisma-like";

/**
 * Traitement d'une demande RGPD (ADMIN_SOCIETE) : `{ action: "approve" | "refuse" | "close" }`.
 *
 * - Prise en charge exclusive (A253, 17/12/2026) : la demande passe de
 *   « pending » à « processing » (ou directement à « refused ») par un
 *   `updateMany` conditionnel sur le statut AVANT toute opération
 *   irréversible ; un second traitement concurrent reçoit 409. Une prise en
 *   charge restée « processing » plus de 15 min (fonction interrompue) peut
 *   être reprise ; l'anonymisation est idempotente. Un échec AVANT toute
 *   opération irréversible rend la demande « pending ».
 * - Irréversibilité (contre-audit A253, 16/12/2026) : un échec APRÈS le début
 *   de l'effacement (ou de l'opposition) passe la demande à « interrupted »
 *   (« Interrompue — à reprendre »), jamais « pending » : elle ne peut plus
 *   être refusée (refus seulement depuis « pending », condition en base, et
 *   message explicite si le traitement a commencé) ; seule la reprise
 *   (« approve ») est permise. Une prise en charge « processing » périmée
 *   d'un effacement / d'une opposition est traitée de même.
 * - Refus : motif obligatoire (`reason`, art. 12.4 RGPD), ajouté aux notes.
 * - Accès / portabilité sans aucune donnée trouvée (A254) : 409
 *   `EXPORT_EMPTY` tant que `confirmEmpty` n'est pas envoyé ; la clôture
 *   confirmée l'indique dans les notes.
 * - Effacement dont des fichiers restent à supprimer (A252) : statut
 *   « files_pending » ; le cron de conservation termine et passe à « completed ».
 *   Les suppressions en attente de la demande (`RgpdStorageDeletion`) sont
 *   RECOMPTÉES juste avant la clôture (contre-audit A252) : une reprise qui ne
 *   retrouve plus le locataire (déjà anonymisé) ne clôture pas une demande
 *   dont un fichier attend encore.
 * - Impasse d'une reprise (revue adverse du 16/12/2026) : effacement
 *   interrompu, puis un locataire de même adresse a un bail en cours → la
 *   reprise échouerait à chaque essai. La réponse (409
 *   `RESUME_BLOCKED_ACTIVE_LEASE`) en donne la cause et l'issue : clôture
 *   manuelle `{ action: "close", reason }`, motif obligatoire, réservée aux
 *   demandes « interrupted » (condition en base) ; statut final existant
 *   (« completed », ou « files_pending » si des fichiers attendent encore),
 *   note datée avec le motif, journal d'audit (`manualClosure: true`).
 */

const STALE_PROCESSING_MS = 15 * 60 * 1000;
const MAX_REASON_LENGTH = 2000;

class RgpdProcessError extends Error {}

/** Effacement impossible : un locataire de cette adresse a un bail en cours. */
class ActiveLeaseBlocksDeletionError extends RgpdProcessError {
  constructor(readonly tenantName: string) {
    super(`${tenantName} a un bail en cours — effacement impossible`);
  }
}

/** Statuts d'une demande dont le traitement a commencé : refus impossible. */
const STARTED_STATUSES = new Set<string>(["processing", GDPR_INTERRUPTED_STATUS, GDPR_FILES_PENDING_STATUS]);
/** Types dont le traitement modifie les données (effacement, archivage). */
const IRREVERSIBLE_TYPES = new Set<string>(["deletion", "opposition"]);

function appendNote(existing: string | null | undefined, line: string): string {
  return existing?.trim() ? `${existing.trim()}\n\n${line}` : line;
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const context = await requireActiveSocietyRouteContext({ access: { module: "rgpd", permission: "write" }, minRole: "ADMIN_SOCIETE" });
  if (context instanceof NextResponse) return context;

  const { id } = await params;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const action = body?.action;
  if (action !== "approve" && action !== "refuse" && action !== "close") {
    return NextResponse.json({ error: "Action inconnue" }, { status: 400 });
  }

  const gdprRequest = await prisma.gdprRequest.findFirst({
    where: { id, societyId: context.societyId },
  });
  if (!gdprRequest) {
    return NextResponse.json({ error: "Demande introuvable" }, { status: 404 });
  }

  if (action === "approve" && (!gdprRequest.identityVerifiedAt || !gdprRequest.identityVerifiedBy))
    return NextResponse.json({ error: "Consignez la vérification d’identité avant traitement." }, { status: 409 });
  const now = new Date();
  const staleBefore = new Date(now.getTime() - STALE_PROCESSING_MS);
  const alreadyHandled = () =>
    NextResponse.json(
      { error: "Cette demande a déjà été prise en charge. Rechargez la page pour voir son statut." },
      { status: 409 }
    );

  if (action === "refuse") {
    const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
    if (!reason) {
      return NextResponse.json({ error: "Indiquez le motif du refus." }, { status: 400 });
    }
    if (STARTED_STATUSES.has(gdprRequest.status)) {
      return NextResponse.json(
        {
          error:
            "Le traitement de cette demande a déjà commencé : elle ne peut plus être refusée. Reprenez le traitement pour le terminer.",
        },
        { status: 409 }
      );
    }
    const { count } = await prisma.gdprRequest.updateMany({
      where: { id, societyId: context.societyId, status: "pending" },
      data: {
        status: "refused",
        processedAt: now,
        processedBy: context.userId,
        notes: appendNote(gdprRequest.notes, `Motif du refus : ${reason.slice(0, MAX_REASON_LENGTH)}`),
      },
    });
    if (count === 0) return alreadyHandled();
    await createAuditLog({
      societyId: context.societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "GdprRequest",
      entityId: id,
      details: { type: gdprRequest.requestType, status: "refused" },
    });
    return NextResponse.json({ message: "Demande refusée", status: "refused" });
  }

  if (action === "close") {
    const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
    if (!reason) {
      return NextResponse.json({ error: "Indiquez le motif de la clôture." }, { status: 400 });
    }
    if (gdprRequest.status !== GDPR_INTERRUPTED_STATUS) {
      return NextResponse.json(
        { error: "Seule une demande interrompue peut être clôturée manuellement. Rechargez la page pour voir son statut." },
        { status: 409 }
      );
    }
    // Un fichier encore en file garde la demande ouverte jusqu'à sa suppression (A252).
    const queued = (await prisma.rgpdStorageDeletion.count({ where: { gdprRequestId: id } })) ?? 0;
    const finalStatus = queued > 0 ? GDPR_FILES_PENDING_STATUS : "completed";
    const { count } = await prisma.gdprRequest.updateMany({
      where: { id, societyId: context.societyId, status: GDPR_INTERRUPTED_STATUS },
      data: {
        status: finalStatus,
        processedAt: now,
        processedBy: context.userId,
        notes: appendNote(
          gdprRequest.notes,
          `Clôture manuelle le ${now.toLocaleDateString("fr-FR")} : ${reason.slice(0, MAX_REASON_LENGTH)}`
        ),
      },
    });
    if (count === 0) return alreadyHandled();
    await createAuditLog({
      societyId: context.societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "GdprRequest",
      entityId: id,
      details: {
        type: gdprRequest.requestType,
        email: gdprRequest.requestType === "deletion" ? maskEmail(gdprRequest.requesterEmail) : gdprRequest.requesterEmail,
        status: finalStatus,
        manualClosure: true,
        reason: reason.slice(0, MAX_REASON_LENGTH),
      },
    });
    return NextResponse.json({
      message:
        finalStatus === "completed"
          ? "Demande clôturée manuellement. Le motif est enregistré avec la demande."
          : `Demande clôturée manuellement. ${queued} fichier(s) restent à supprimer du stockage : la demande passera à « Traité » après leur suppression.`,
      status: finalStatus,
    });
  }

  const staleProcessing = gdprRequest.status === "processing" && gdprRequest.updatedAt < staleBefore;
  const claimable = gdprRequest.status === "pending" || gdprRequest.status === GDPR_INTERRUPTED_STATUS || staleProcessing;
  if (!claimable) return alreadyHandled();

  const isExport = gdprRequest.requestType === "access" || gdprRequest.requestType === "portability";
  let exportTenantCount = 0;
  if (isExport) {
    // Lecture seule : vérifiée avant la prise en charge.
    const exportData = await exportTenantData(context.societyId, gdprRequest.requesterEmail);
    exportTenantCount = exportData.tenants.length;
    if (exportTenantCount === 0 && body?.confirmEmpty !== true) {
      return NextResponse.json(
        {
          code: "EXPORT_EMPTY",
          error:
            "Aucune donnée n'a été trouvée pour cette adresse. Vérifiez l'adresse de la demande avant de la clôturer, ou confirmez pour répondre à la personne qu'aucune donnée la concernant n'est détenue.",
        },
        { status: 409 }
      );
    }
  }

  // Prise en charge exclusive AVANT toute opération irréversible.
  const { count: claimed } = await prisma.gdprRequest.updateMany({
    where: {
      id,
      societyId: context.societyId,
      OR: [
        { status: "pending" },
        { status: GDPR_INTERRUPTED_STATUS },
        { status: "processing", updatedAt: { lt: staleBefore } },
      ],
    },
    data: { status: "processing", processedBy: context.userId },
  });
  if (claimed === 0) return alreadyHandled();

  // Une demande interrompue (ou une prise en charge périmée) d'effacement /
  // d'opposition a peut-être déjà modifié les données.
  let irreversibleStarted =
    IRREVERSIBLE_TYPES.has(gdprRequest.requestType) &&
    (gdprRequest.status === GDPR_INTERRUPTED_STATUS || staleProcessing);
  const markIrreversible = () => {
    irreversibleStarted = true;
  };

  try {
    let finalStatus = "completed";
    let message = "Demande traitée avec succès";
    let notes = gdprRequest.notes;

    switch (gdprRequest.requestType) {
      case "deletion": {
        const outcome = await processDataDeletion(context.societyId, gdprRequest.requesterEmail, id, markIrreversible);
        // Recompte de la file juste avant la clôture (contre-audit A252) : une
        // reprise ne retrouve plus le locataire déjà anonymisé.
        const queued = (await prisma.rgpdStorageDeletion.count({ where: { gdprRequestId: id } })) ?? 0;
        const filesPending = Math.max(outcome.filesPending, queued);
        if (filesPending > 0) {
          finalStatus = GDPR_FILES_PENDING_STATUS;
          message = `Données anonymisées. ${filesPending} fichier(s) n'ont pas pu être supprimés du stockage : un nouvel essai est fait automatiquement chaque semaine, la demande passera alors à « Traité ».`;
        }
        if (outcome.contactsKept > 0) {
          const line = `${outcome.contactsKept} fiche(s) contact conservée(s) car utilisée(s) ailleurs (fournisseur, gestion…) : à revoir dans Contacts.`;
          notes = appendNote(notes, line);
          message = `${message} ${line}`;
        }
        break;
      }
      case "access":
      case "portability":
        await createAuditLog({
          societyId: context.societyId,
          userId: context.userId,
          action: "EXPORT",
          entity: "GdprRequest",
          entityId: id,
          details: {
            type: gdprRequest.requestType,
            email: gdprRequest.requesterEmail,
            tenantCount: exportTenantCount,
          },
        });
        if (exportTenantCount === 0) {
          notes = appendNote(notes, "Aucune donnée trouvée pour cette adresse : clôture confirmée.");
        }
        break;
      case "rectification":
        // La rectification est manuelle — marquer comme traitée
        break;
      case "opposition":
        markIrreversible();
        await processOpposition(context.societyId, gdprRequest.requesterEmail);
        break;
    }

    await prisma.gdprRequest.updateMany({
      where: { id, status: "processing" },
      data: {
        status: finalStatus,
        processedAt: new Date(),
        processedBy: context.userId,
        ...(notes !== gdprRequest.notes ? { notes } : {}),
      },
    });

    await createAuditLog({
      societyId: context.societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "GdprRequest",
      entityId: id,
      // Après un effacement, le journal ne reprend pas l'adresse en clair.
      details: {
        type: gdprRequest.requestType,
        email: gdprRequest.requestType === "deletion" ? maskEmail(gdprRequest.requesterEmail) : gdprRequest.requesterEmail,
        ...(finalStatus !== "completed" ? { status: finalStatus } : {}),
      },
    });

    return NextResponse.json({ message, status: finalStatus });
  } catch (err) {
    if (irreversibleStarted) {
      // Données déjà modifiées : la demande ne redevient PAS « En attente »
      // (un refus serait alors possible) ; seule la reprise est permise.
      await prisma.gdprRequest
        .updateMany({
          where: { id, status: "processing" },
          data: {
            status: GDPR_INTERRUPTED_STATUS,
            notes: appendNote(
              gdprRequest.notes,
              `Traitement interrompu le ${new Date().toLocaleDateString("fr-FR")} après le début de l'effacement : à reprendre.`
            ),
          },
        })
        .catch((releaseError: unknown) => console.error("[rgpd-process] passage à « interrompue » impossible", releaseError));
      if (err instanceof ActiveLeaseBlocksDeletionError) {
        // Impasse (revue adverse du 16/12/2026) : la reprise échouerait à
        // chaque essai tant que ce bail est en cours ; issue = clôture manuelle.
        return NextResponse.json(
          {
            code: "RESUME_BLOCKED_ACTIVE_LEASE",
            error:
              `L'effacement ne peut pas être terminé : ${err.tenantName}, locataire enregistré avec la même adresse électronique, a un bail en cours, ` +
              "et ses données doivent être conservées tant que ce bail s'exécute. Une nouvelle reprise échouera de la même façon. " +
              "Vérifiez s'il s'agit de la même personne : si oui, répondez-lui que ses données sont conservées pendant le bail ; sinon, corrigez l'adresse de ce locataire puis reprenez le traitement. " +
              "Pour terminer la demande sans effacer ce locataire, utilisez « Clôturer manuellement » en indiquant le motif (il est enregistré avec la demande).",
          },
          { status: 409 }
        );
      }
      const interrupted =
        "Le traitement a été interrompu alors que des données étaient déjà modifiées : la demande ne peut plus être refusée. Cliquez sur « Reprendre le traitement » pour le terminer.";
      if (err instanceof RgpdProcessError) {
        return NextResponse.json({ error: `${err.message}. ${interrupted}` }, { status: 409 });
      }
      console.error("[rgpd-process]", err);
      return NextResponse.json({ error: interrupted }, { status: 500 });
    }
    // Rien n'a été modifié : la demande redevient « En attente ».
    await prisma.gdprRequest
      .updateMany({ where: { id, status: "processing" }, data: { status: "pending", processedBy: null } })
      .catch((releaseError: unknown) => console.error("[rgpd-process] remise en attente impossible", releaseError));
    if (err instanceof RgpdProcessError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    console.error("[rgpd-process]", err);
    return NextResponse.json({ error: "Erreur lors du traitement" }, { status: 500 });
  }
}

async function processDataDeletion(
  societyId: string,
  email: string,
  gdprRequestId: string,
  markIrreversible: () => void
) {
  const normalizedEmail = email.trim();
  // Recherche insensible à la casse : « Jean.Dupont@x.fr » = « jean.dupont@x.fr ».
  const tenants = await prisma.tenant.findMany({
    where: { societyId, email: { equals: escapeLikeWildcards(normalizedEmail), mode: "insensitive" } },
    select: { id: true, firstName: true, lastName: true, companyName: true },
  });

  for (const tenant of tenants) {
    // Un bail en cours impose de conserver les données (exécution du contrat).
    const activeLeases = await prisma.lease.count({
      where: { tenantId: tenant.id, status: "EN_COURS", deletedAt: null },
    });
    if (activeLeases > 0) {
      const name = [tenant.firstName, tenant.lastName].filter(Boolean).join(" ") || tenant.companyName || "Le locataire";
      throw new ActiveLeaseBlocksDeletionError(name);
    }
  }

  // Première opération irréversible : au-delà, plus de refus possible.
  markIrreversible();
  let filesPending = 0;
  let contactsKept = 0;
  for (const tenant of tenants) {
    const result = await anonymizeTenant(societyId, tenant.id, [normalizedEmail], { gdprRequestId });
    filesPending += result?.filesPending ?? 0;
    contactsKept += result?.contactsKept ?? 0;
  }

  // La personne peut aussi être mandataire ou contact d'un autre locataire.
  await eraseTenantRelatedPerson(societyId, normalizedEmail);
  return { filesPending, contactsKept };
}

async function processOpposition(societyId: string, email: string) {
  // Archiver les locataires qui s'opposent au traitement
  await prisma.tenant.updateMany({
    where: { societyId, email: { equals: escapeLikeWildcards(email.trim()), mode: "insensitive" } },
    data: { isActive: false },
  });
}
