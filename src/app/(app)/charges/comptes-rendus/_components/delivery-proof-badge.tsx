import { ShieldAlert, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/utils";
import { EMAIL_DELIVERY_PROOF_STATUS_LABELS } from "@/lib/labels/email-delivery-proof-status";
import type { EmailDeliveryProofStatus } from "@/generated/prisma/client";

const FAILED = new Set<string>(["BOUNCED", "COMPLAINED", "FAILED"]);

/**
 * Preuve d'envoi du dernier décompte. Un échec (rejet, plainte, `email.failed`,
 * `email.suppressed` — A229) s'affiche en rouge avec son motif au survol.
 */
export function DeliveryProofBadge({
  sentAt,
  status,
  errorMessage,
}: {
  sentAt: Date;
  status?: EmailDeliveryProofStatus | null;
  errorMessage?: string | null;
}) {
  if (status && FAILED.has(status)) {
    return (
      <Badge
        variant="outline"
        className="gap-1 border-danger-border bg-danger-soft text-danger"
        title={errorMessage ?? undefined}
      >
        <ShieldAlert className="h-3 w-3" />
        Envoi du {formatDate(sentAt)} : {EMAIL_DELIVERY_PROOF_STATUS_LABELS[status]}
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="gap-1 border-success-border bg-success-soft text-success">
      <ShieldCheck className="h-3 w-3" />
      Preuve d'envoi {formatDate(sentAt)}
    </Badge>
  );
}
