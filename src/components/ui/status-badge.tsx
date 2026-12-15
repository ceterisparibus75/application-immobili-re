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
  ACCOUNT_REVIEW_STATUS_LABELS,
  ACCOUNT_REVIEW_STATUS_TONES,
  ENTRY_STATUS_LABELS,
  ENTRY_STATUS_TONES,
  FIXED_ASSET_STATUS_LABELS,
  FIXED_ASSET_STATUS_TONES,
} from "@/lib/labels/accounting-status";
import { EINVOICE_PA_STATUS_LABELS, EINVOICE_PA_STATUS_TONES } from "@/lib/labels/einvoice-pa-status";
import {
  EMAIL_DELIVERY_PROOF_STATUS_LABELS,
  EMAIL_DELIVERY_PROOF_STATUS_TONES,
} from "@/lib/labels/email-delivery-proof-status";
import { GDPR_REQUEST_STATUS_LABELS, GDPR_REQUEST_STATUS_TONES } from "@/lib/labels/gdpr-request-status";
import { LEGAL_EVENT_STATUS_LABELS, LEGAL_EVENT_STATUS_TONES } from "@/lib/labels/legal-event-status";
import { PORTAL_PAYMENT_STATUS_LABELS, PORTAL_PAYMENT_STATUS_TONES } from "@/lib/labels/portal-payment-status";
import { CALENDAR_STATUS_LABELS, CALENDAR_STATUS_TONES } from "@/lib/labels/revision-calendar-status";
import { SEASONAL_BOOKING_STATUS_LABELS, SEASONAL_BOOKING_STATUS_TONES } from "@/lib/labels/seasonal-booking-status";
import {
  SENDER_DNS_RECORD_STATUS_LABELS,
  SENDER_DNS_RECORD_STATUS_TONES,
  SENDER_STATUS_LABELS,
  SENDER_STATUS_TONES,
} from "@/lib/labels/sender-domain-status";
import { STRIPE_CONNECT_STATUS_LABELS, STRIPE_CONNECT_STATUS_TONES } from "@/lib/labels/stripe-connect-status";
import { SUBSCRIPTION_STATUS_LABELS, SUBSCRIPTION_STATUS_TONES } from "@/lib/labels/subscription-status";
import {
  SUPPLIER_INVOICE_STATUS_LABELS,
  SUPPLIER_INVOICE_STATUS_TONES,
} from "@/lib/labels/supplier-invoice-status";
import {
  TICKET_PRIORITY_LABELS,
  TICKET_PRIORITY_TONES,
  TICKET_STATUS_LABELS,
  TICKET_STATUS_TONES,
} from "@/lib/labels/ticket-status";
import { VALUATION_STATUS_LABELS, VALUATION_STATUS_TONES } from "@/lib/labels/valuation-status";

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

/** Accepte aussi une chaîne (compte locataire : statut lu via une requête typée en `string`). */
export function InvoiceStatusBadge({ status, className }: { status: InvoiceStatus | string; className?: string }) {
  const { label, tone } = statusDisplay(INVOICE_STATUS_LABELS, INVOICE_STATUS_TONES, status);
  return (
    <StatusBadge tone={tone} className={className}>
      {label}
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
  return function ModuleStatusBadge({
    status,
    className,
    icon,
  }: {
    status: string;
    className?: string;
    /** Icône facultative placée avant le libellé (ex. coche d'un statut vérifié). */
    icon?: React.ReactNode;
  }) {
    const { label, tone } = statusDisplay(labels, tones, status);
    return (
      <StatusBadge tone={tone} className={className}>
        {icon}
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
export const SupplierInvoiceStatusBadge = makeStringStatusBadge(SUPPLIER_INVOICE_STATUS_LABELS, SUPPLIER_INVOICE_STATUS_TONES);
export const EmailDeliveryProofStatusBadge = makeStringStatusBadge(
  EMAIL_DELIVERY_PROOF_STATUS_LABELS,
  EMAIL_DELIVERY_PROOF_STATUS_TONES,
);
export const GdprRequestStatusBadge = makeStringStatusBadge(GDPR_REQUEST_STATUS_LABELS, GDPR_REQUEST_STATUS_TONES);
export const SeasonalBookingStatusBadge = makeStringStatusBadge(SEASONAL_BOOKING_STATUS_LABELS, SEASONAL_BOOKING_STATUS_TONES);
export const SubscriptionStatusBadge = makeStringStatusBadge(SUBSCRIPTION_STATUS_LABELS, SUBSCRIPTION_STATUS_TONES);
export const EntryStatusBadge = makeStringStatusBadge(ENTRY_STATUS_LABELS, ENTRY_STATUS_TONES);
export const AccountReviewStatusBadge = makeStringStatusBadge(ACCOUNT_REVIEW_STATUS_LABELS, ACCOUNT_REVIEW_STATUS_TONES);
export const FixedAssetStatusBadge = makeStringStatusBadge(FIXED_ASSET_STATUS_LABELS, FIXED_ASSET_STATUS_TONES);
export const RevisionCalendarStatusBadge = makeStringStatusBadge(CALENDAR_STATUS_LABELS, CALENDAR_STATUS_TONES);
export const EInvoicePaStatusBadge = makeStringStatusBadge(EINVOICE_PA_STATUS_LABELS, EINVOICE_PA_STATUS_TONES);
/** Appels de loyer et quittances vus par le locataire (portail). */
export const PortalPaymentStatusBadge = makeStringStatusBadge(PORTAL_PAYMENT_STATUS_LABELS, PORTAL_PAYMENT_STATUS_TONES);
/** Avis de valeur d'un immeuble et évaluations de loyer d'un bail. */
export const ValuationStatusBadge = makeStringStatusBadge(VALUATION_STATUS_LABELS, VALUATION_STATUS_TONES);
/** Événements juridiques d'un bail (historique de la fiche bail). */
export const LegalEventStatusBadge = makeStringStatusBadge(LEGAL_EVENT_STATUS_LABELS, LEGAL_EVENT_STATUS_TONES);
/** Domaine d'envoi personnalisé (statut Resend) et enregistrements DNS à poser. */
export const SenderStatusBadge = makeStringStatusBadge(SENDER_STATUS_LABELS, SENDER_STATUS_TONES);
export const SenderDnsRecordStatusBadge = makeStringStatusBadge(SENDER_DNS_RECORD_STATUS_LABELS, SENDER_DNS_RECORD_STATUS_TONES);
/** Paiement en ligne des locataires (Stripe Connect). */
export const StripeConnectStatusBadge = makeStringStatusBadge(STRIPE_CONNECT_STATUS_LABELS, STRIPE_CONNECT_STATUS_TONES);
