import type { EmailDeliveryProofStatus, Prisma } from "@/generated/prisma/client";

const EMAIL_PROOF_STATUSES = new Set<EmailDeliveryProofStatus>([
  "SENDING",
  "SENT",
  "DELIVERED",
  "BOUNCED",
  "COMPLAINED",
  "DELIVERY_DELAYED",
  "FAILED",
]);

/**
 * Statuts d'échec de livraison (A191, 16/12/2026) : comptés par le récapitulatif quotidien et
 * ouverts par son lien (`?status=BOUNCED,FAILED`) — une seule liste pour les deux.
 */
export const DELIVERY_FAILURE_STATUSES = ["BOUNCED", "FAILED"] as const satisfies readonly EmailDeliveryProofStatus[];

const EMAIL_PROOF_ENTITY_TYPES = new Set(["INVOICE", "RECEIPT", "CHARGE_STATEMENT", "LETTER", "REPORT_SCHEDULE", "DATAROOM_REPORT"]);

export type EmailDeliveryProofSearchParams = Record<string, string | string[] | undefined>;

export type NormalizedEmailDeliveryProofFilters = {
  status?: EmailDeliveryProofStatus;
  /** Plusieurs statuts (`?status=BOUNCED,FAILED` ou paramètre répété). */
  statuses?: EmailDeliveryProofStatus[];
  entityType?: string;
  query?: string;
  from?: Date;
  to?: Date;
};

function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function parseDateStart(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function parseDateEnd(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const date = new Date(`${value}T23:59:59.999Z`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function normalizeEmailDeliveryProofFilters(
  params: EmailDeliveryProofSearchParams,
): NormalizedEmailDeliveryProofFilters {
  const rawStatuses = (Array.isArray(params.status) ? params.status : params.status ? [params.status] : [])
    .flatMap((value) => value.split(","))
    .map((value) => value.trim());
  const statuses = [...new Set(rawStatuses)].filter((value): value is EmailDeliveryProofStatus =>
    EMAIL_PROOF_STATUSES.has(value as EmailDeliveryProofStatus),
  );
  const entityType = firstValue(params.type);
  const query = firstValue(params.q)?.trim();

  return {
    ...(statuses.length === 1 ? { status: statuses[0] } : {}),
    ...(statuses.length > 1 ? { statuses } : {}),
    ...(entityType && EMAIL_PROOF_ENTITY_TYPES.has(entityType) ? { entityType } : {}),
    ...(query && query.length >= 3 ? { query } : {}),
    ...(parseDateStart(firstValue(params.from)) ? { from: parseDateStart(firstValue(params.from)) } : {}),
    ...(parseDateEnd(firstValue(params.to)) ? { to: parseDateEnd(firstValue(params.to)) } : {}),
  };
}

export function buildEmailDeliveryProofWhere(
  societyId: string,
  filters: NormalizedEmailDeliveryProofFilters,
): Prisma.EmailDeliveryProofWhereInput {
  return {
    societyId,
    ...(filters.statuses ? { status: { in: filters.statuses } } : filters.status ? { status: filters.status } : {}),
    ...(filters.entityType ? { entityType: filters.entityType } : {}),
    ...(filters.from || filters.to
      ? {
          createdAt: {
            ...(filters.from ? { gte: filters.from } : {}),
            ...(filters.to ? { lte: filters.to } : {}),
          },
        }
      : {}),
    ...(filters.query
      ? {
          OR: [
            { recipientEmail: { contains: filters.query, mode: "insensitive" } },
            { recipientName: { contains: filters.query, mode: "insensitive" } },
            { subject: { contains: filters.query, mode: "insensitive" } },
            { providerMessageId: { contains: filters.query, mode: "insensitive" } },
            { entityId: { contains: filters.query, mode: "insensitive" } },
          ],
        }
      : {}),
  };
}

/** Valeur du paramètre `status` (un ou plusieurs statuts séparés par des virgules). */
export function emailDeliveryProofStatusParam(filters: NormalizedEmailDeliveryProofFilters): string | undefined {
  return filters.statuses ? filters.statuses.join(",") : filters.status;
}
