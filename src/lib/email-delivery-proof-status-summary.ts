import type { EmailDeliveryProofStatus } from "@/generated/prisma/client";
import {
  EMAIL_DELIVERY_PROOF_STATUS_LABELS,
  EMAIL_DELIVERY_PROOF_STATUS_TONES,
} from "@/lib/labels/email-delivery-proof-status";
import type { StatusTone } from "@/lib/labels/status-tone";

export type EmailDeliveryProofStatusTone = StatusTone;

export type EmailDeliveryProofStatusSummaryItem = {
  status: EmailDeliveryProofStatus;
  label: string;
  count: number;
  tone: EmailDeliveryProofStatusTone;
};

type EmailDeliveryProofStatusCountRow = {
  status: EmailDeliveryProofStatus;
  _count: { _all: number };
};

/** Ordre d'affichage des compteurs ; libellés et tons : `lib/labels/email-delivery-proof-status.ts`. */
const STATUS_ORDER: EmailDeliveryProofStatus[] = [
  "DELIVERED",
  "SENT",
  "DELIVERY_DELAYED",
  "BOUNCED",
  "COMPLAINED",
  "FAILED",
];

export function buildEmailDeliveryProofStatusSummary(
  rows: EmailDeliveryProofStatusCountRow[],
): EmailDeliveryProofStatusSummaryItem[] {
  const counts = new Map(rows.map((row) => [row.status, row._count._all]));
  return STATUS_ORDER.map((status) => ({
    status,
    label: EMAIL_DELIVERY_PROOF_STATUS_LABELS[status],
    count: counts.get(status) ?? 0,
    tone: EMAIL_DELIVERY_PROOF_STATUS_TONES[status],
  }));
}
