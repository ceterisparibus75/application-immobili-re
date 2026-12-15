import type { InvoiceStatus, LeaseStatus, StatementStatus } from "@/generated/prisma/client";
import { Badge } from "@/components/ui/badge";
import { INVOICE_STATUS_LABELS, INVOICE_STATUS_TONES } from "@/lib/labels/invoice-status";
import { LEASE_STATUS_LABELS, LEASE_STATUS_TONES } from "@/lib/labels/lease-status";
import { STATEMENT_STATUS_LABELS, STATEMENT_STATUS_TONES } from "@/lib/labels/statement-status";
import type { StatusTone } from "@/lib/labels/status-tone";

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

export function StatementStatusBadge({ status, className }: { status: StatementStatus; className?: string }) {
  return (
    <StatusBadge tone={STATEMENT_STATUS_TONES[status]} className={className}>
      {STATEMENT_STATUS_LABELS[status]}
    </StatusBadge>
  );
}
