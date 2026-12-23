import { neutralizeCsvFormula } from "@/lib/export-csv";
import { NextRequest, NextResponse } from "next/server";
import { createAuditLog } from "@/lib/audit";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { prisma } from "@/lib/prisma";
import {
  buildEmailDeliveryProofWhere,
  normalizeEmailDeliveryProofFilters,
  type EmailDeliveryProofSearchParams,
} from "@/lib/email-delivery-proof-filters";

function escapeCsv(value: string | number | null | undefined): string {
  const stringValue = value == null ? "" : neutralizeCsvFormula(String(value));
  if (stringValue.includes("\r") || stringValue.includes(",") || stringValue.includes('"') || stringValue.includes("\n")) {
    return `"${stringValue.replace(/"/g, '""')}"`;
  }
  return stringValue;
}

function formatDate(value: Date | null | undefined): string {
  return value ? value.toISOString() : "";
}

function searchParamsToRecord(searchParams: URLSearchParams): EmailDeliveryProofSearchParams {
  return {
    status: searchParams.getAll("status").length > 0 ? searchParams.getAll("status") : undefined,
    type: searchParams.get("type") ?? undefined,
    q: searchParams.get("q") ?? undefined,
    from: searchParams.get("from") ?? undefined,
    to: searchParams.get("to") ?? undefined,
  };
}

/**
 * Export CSV de toutes les preuves de la période (A231, audit du 16/12/2026) :
 * lecture par lots de `EXPORT_BATCH_SIZE` (curseur sur l'identifiant, ordre
 * stable date décroissante puis identifiant) et réponse en flux, pour ne pas
 * dépasser la taille maximale d'une réponse. Plafond de sécurité
 * `EXPORT_MAX_ROWS` : au-delà, la route répond 413 avec un message qui demande
 * de réduire la période — jamais de fichier tronqué en silence.
 */
const EXPORT_BATCH_SIZE = 1000;
const EXPORT_MAX_ROWS = 100_000;
export const maxDuration = 300;

const PROOF_EXPORT_SELECT = {
  id: true,
  createdAt: true,
  status: true,
  entityType: true,
  entityId: true,
  recipientEmail: true,
  recipientName: true,
  subject: true,
  provider: true,
  providerMessageId: true,
  sentAt: true,
  deliveredAt: true,
  bouncedAt: true,
  complainedAt: true,
  deliveryDelayedAt: true,
  htmlSha256: true,
  attachmentSha256: true,
  attachmentStoragePath: true,
  _count: { select: { events: true } },
} as const;

const HEADER = [
  "ID",
  "Créé le",
  "Statut",
  "Type",
  "Destinataire email",
  "Destinataire nom",
  "Objet",
  "Entité ID",
  "Provider",
  "Message ID",
  "Envoyé le",
  "Livré le",
  "Rejeté le",
  "Plainte le",
  "Retard le",
  "Hash HTML",
  "Hash pièce jointe",
  "Chemin archive",
  "Événements",
];

export async function GET(request: NextRequest) {
  try {
    const routeContext = await requireActiveSocietyRouteContext({ access: { module: "relances", permission: "read" }, minRole: "GESTIONNAIRE" });
    if (routeContext instanceof NextResponse) return routeContext;

    const filters = normalizeEmailDeliveryProofFilters(searchParamsToRecord(request.nextUrl.searchParams));
    const where = buildEmailDeliveryProofWhere(routeContext.societyId, filters);

    const total = await prisma.emailDeliveryProof.count({ where });
    if (total > EXPORT_MAX_ROWS) {
      const formatted = new Intl.NumberFormat("fr-FR").format(total).replace(/\u202f|\u00a0/g, " ");
      const max = new Intl.NumberFormat("fr-FR").format(EXPORT_MAX_ROWS).replace(/\u202f|\u00a0/g, " ");
      return NextResponse.json(
        {
          error: {
            code: "EXPORT_TOO_LARGE",
            message: `L'export compterait ${formatted} preuves d'envoi, au-delà du maximum de ${max} lignes par fichier. Réduisez la période ou ajoutez un filtre, puis relancez l'export : aucun fichier partiel n'a été produit.`,
          },
        },
        { status: 413 },
      );
    }

    await createAuditLog({
      societyId: routeContext.societyId,
      userId: routeContext.userId,
      action: "EXPORT",
      entity: "EmailDeliveryProof",
      entityId: routeContext.societyId,
      details: { format: "csv", count: total, filters },
    });

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode(`\uFEFF${HEADER.map(escapeCsv).join(",")}`));
        let cursor: string | null = null;
        let written = 0;
        try {
          while (written < EXPORT_MAX_ROWS) {
            const batch: Awaited<ReturnType<typeof readBatch>> = await readBatch(where, cursor);
            if (batch.length === 0) break;
            const lines = batch.map((proof) =>
              [
                proof.id,
                formatDate(proof.createdAt),
                proof.status,
                proof.entityType,
                proof.recipientEmail,
                proof.recipientName,
                proof.subject,
                proof.entityId,
                proof.provider,
                proof.providerMessageId,
                formatDate(proof.sentAt),
                formatDate(proof.deliveredAt),
                formatDate(proof.bouncedAt),
                formatDate(proof.complainedAt),
                formatDate(proof.deliveryDelayedAt),
                proof.htmlSha256,
                proof.attachmentSha256,
                proof.attachmentStoragePath,
                proof._count.events,
              ]
                .map(escapeCsv)
                .join(","),
            );
            controller.enqueue(encoder.encode(`\n${lines.join("\n")}`));
            written += batch.length;
            if (batch.length < EXPORT_BATCH_SIZE) break;
            cursor = batch[batch.length - 1].id;
          }
          controller.enqueue(encoder.encode("\n"));
        } catch (error) {
          console.error("[email-delivery-proofs-export] flux interrompu", error);
          // L'en-tête HTTP est parti : la dernière ligne le dit clairement.
          controller.enqueue(
            encoder.encode(`\n${escapeCsv(`EXPORT INTERROMPU après ${written} lignes sur ${total} : relancez l'export.`)}\n`),
          );
        }
        controller.close();
      },
    });

    const filename = `preuves-envoi-email-${new Date().toISOString().slice(0, 10)}.csv`;
    return new NextResponse(stream, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "X-Export-Total": String(total),
      },
    });
  } catch (error) {
    console.error("[email-delivery-proofs-export]", error);
    return NextResponse.json(
      { error: { code: "EXPORT_ERROR", message: "Erreur lors de l'export des preuves d'envoi" } },
      { status: 500 },
    );
  }
}

function readBatch(where: ReturnType<typeof buildEmailDeliveryProofWhere>, cursor: string | null) {
  return prisma.emailDeliveryProof.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: EXPORT_BATCH_SIZE,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    select: PROOF_EXPORT_SELECT,
  });
}
