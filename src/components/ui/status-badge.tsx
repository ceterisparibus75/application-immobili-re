import type { InvoiceStatus, LeaseStatus, StatementStatus } from "@/generated/prisma/client";
import { Badge } from "@/components/ui/badge";
import { INVOICE_STATUS_LABELS, INVOICE_STATUS_TONES } from "@/lib/labels/invoice-status";
import { LEASE_STATUS_LABELS, LEASE_STATUS_TONES } from "@/lib/labels/lease-status";
import { STATEMENT_STATUS_LABELS, STATEMENT_STATUS_TONES } from "@/lib/labels/statement-status";
import { CANDIDATE_STATUS_LABELS, CANDIDATE_STATUS_TONES } from "@/lib/labels/candidate-status";
import { DATAROOM_STATUS_LABELS, DATAROOM_STATUS_TONES } from "@/lib/labels/dataroom-status";
import { LOAN_STATUS_LABELS, LOAN_STATUS_TONES } from "@/lib/labels/loan-status";
import { SIGNATURE_STATUS_LABELS, SIGNATURE_STATUS_TONES } from "@/lib/labels/signature-status";
import { statusDisplay, type StatusTone } from "@/lib/labels/status-tone";
import {
  TICKET_PRIORITY_LABELS,
  TICKET_PRIORITY_TONES,
  TICKET_STATUS_LABELS,
  TICKET_STATUS_TONES,
} from "@/lib/labels/ticket-status";

type StatusBadgeProps = {
  tone: StatusTone;
  children: React.ReactNode;
  className?: string;
};

/** Badge de statut coloré par ton sémantique (fond doux + texte du ton, AA en clair et en sombre). */
export function StatusBadge({ tone, children, className }: StatusBadgeProps) {
  return (
    <Badge variant={tone} className={className}>
      {children}
    </Badge>
  );
}

export function LeaseStatusBadge({ status, className }: { status: LeaseStatus; className?: string }) {
  return (
    <StatusBadge tone={LEASE_STATUS_TONES[status]} className={className}>
      {LEASE_STATUS_LABELS[status]}
    </StatusBadge>
  );
}

export function InvoiceStatusBadge({ status, className }: { status: InvoiceStatus; className?: string }) {
  return (
    <StatusBadge tone={INVOICE_STATUS_TONES[status]} className={className}>
      {INVOICE_STATUS_LABELS[status]}
    </StatusBadge>
  );
}

/** Accepte aussi une chaîne (relevés de gestion d'un bail lus via une requête typée en `string`). */
export function StatementStatusBadge({ status, className }: { status: StatementStatus | string; className?: string }) {
  const { label, tone } = statusDisplay(STATEMENT_STATUS_LABELS, STATEMENT_STATUS_TONES, status);
  return (
    <StatusBadge tone={tone} className={className}>
      {label}
    </StatusBadge>
  );
}

/**
 * Badges des tables de statut de module, tolérants aux chaînes (colonne `String` en base ou
 * réponse d'API) : un statut inconnu s'affiche tel quel en ton neutre.
 */
function makeStringStatusBadge<K extends string>(labels: Record<K, string>, tones: Record<K, StatusTone>) {
  return function ModuleStatusBadge({ status, className }: { status: string; className?: string }) {
    const { label, tone } = statusDisplay(labels, tones, status);
    return (
      <StatusBadge tone={tone} className={className}>
        {label}
      </StatusBadge>
    );
  };
}

export const TicketStatusBadge = makeStringStatusBadge(TICKET_STATUS_LABELS, TICKET_STATUS_TONES);
export const TicketPriorityBadge = makeStringStatusBadge(TICKET_PRIORITY_LABELS, TICKET_PRIORITY_TONES);
export const LoanStatusBadge = makeStringStatusBadge(LOAN_STATUS_LABELS, LOAN_STATUS_TONES);
export const DataroomStatusBadge = makeStringStatusBadge(DATAROOM_STATUS_LABELS, DATAROOM_STATUS_TONES);
export const CandidateStatusBadge = makeStringStatusBadge(CANDIDATE_STATUS_LABELS, CANDIDATE_STATUS_TONES);
export const SignatureStatusBadge = makeStringStatusBadge(SIGNATURE_STATUS_LABELS, SIGNATURE_STATUS_TONES);
