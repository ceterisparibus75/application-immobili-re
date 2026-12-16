import { AlertTriangle, CheckCircle2, Clock3, Download, MailCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/utils";
import {
  EMAIL_DELIVERY_PROOF_STATUS_LABELS,
  EMAIL_DELIVERY_PROOF_STATUS_TONES,
} from "@/lib/labels/email-delivery-proof-status";
import { statusDisplay } from "@/lib/labels/status-tone";

export type EmailDeliveryProofListItem = {
  id: string;
  createdAt: Date;
  status: string;
  recipientEmail: string;
  subject: string;
  providerMessageId: string | null;
  deliveredAt: Date | null;
  bouncedAt: Date | null;
  complainedAt: Date | null;
  deliveryDelayedAt: Date | null;
  htmlSha256: string | null;
  attachmentSha256: string | null;
  eventsCount: number;
};

const STATUS_ICONS: Record<string, typeof Clock3> = {
  SENDING: Clock3,
  SENT: Clock3,
  DELIVERED: CheckCircle2,
  BOUNCED: AlertTriangle,
  COMPLAINED: AlertTriangle,
  DELIVERY_DELAYED: Clock3,
  FAILED: AlertTriangle,
};

function shortHash(hash: string | null): string {
  return hash ? `${hash.slice(0, 10)}…` : "non disponible";
}

function statusDate(proof: EmailDeliveryProofListItem): Date | null {
  return proof.deliveredAt ?? proof.bouncedAt ?? proof.complainedAt ?? proof.deliveryDelayedAt;
}

export function EmailDeliveryProofsCard({ proofs }: { proofs: EmailDeliveryProofListItem[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <MailCheck className="h-4 w-4" />
          Preuves d&apos;envoi
        </CardTitle>
      </CardHeader>
      <CardContent>
        {proofs.length === 0 ? (
          <p className="text-sm text-muted-foreground">Aucun envoi historisé pour cette facture.</p>
        ) : (
          <div className="space-y-3">
            {proofs.map((proof) => {
              const meta = statusDisplay(EMAIL_DELIVERY_PROOF_STATUS_LABELS, EMAIL_DELIVERY_PROOF_STATUS_TONES, proof.status);
              const Icon = STATUS_ICONS[proof.status] ?? Clock3;
              const eventDate = statusDate(proof);

              return (
                <div key={proof.id} className="rounded-lg border p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={meta.tone}>
                          <Icon className="mr-1 h-3 w-3" />
                          {meta.label}
                        </Badge>
                        <span className="text-xs text-muted-foreground">
                          Envoyé le {formatDateTime(proof.createdAt)}
                        </span>
                      </div>
                      <p className="truncate text-sm font-medium">{proof.subject}</p>
                      <p className="text-xs text-muted-foreground">{proof.recipientEmail}</p>
                      <div className="grid gap-1 pt-1 text-xs text-muted-foreground sm:grid-cols-2">
                        <span>Message : {proof.providerMessageId ?? "non communiqué"}</span>
                        <span>Événements : {proof.eventsCount}</span>
                        <span>HTML : {shortHash(proof.htmlSha256)}</span>
                        <span>PDF : {shortHash(proof.attachmentSha256)}</span>
                        {eventDate && <span className="sm:col-span-2">Dernier statut : {formatDateTime(eventDate)}</span>}
                      </div>
                    </div>
                    <Button variant="outline" size="sm" asChild>
                      <a href={`/api/email-delivery-proofs/${proof.id}/pdf`} target="_blank" rel="noreferrer">
                        <Download className="h-4 w-4" />
                        Attestation PDF
                      </a>
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
