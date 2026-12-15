"use client";

import { useState } from "react";
import { StatusBadge } from "@/components/ui/status-badge";
import { SIGNATURE_STATUS_LABELS, SIGNATURE_STATUS_TONES } from "@/lib/labels/signature-status";
import { statusDisplay } from "@/lib/labels/status-tone";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { PenLine, Send, CheckCircle2, XCircle, Clock, Ban } from "lucide-react";
import { SignatureRequestDialog } from "@/components/signature-request-dialog";

type SignatureRequest = {
  id: string;
  status: string;
  signerEmail: string;
  signerName: string;
  documentName: string;
  createdAt: string;
  signedAt?: string | null;
  declinedAt?: string | null;
  voidedAt?: string | null;
};

/** Icône par statut ; libellé et couleur viennent de src/lib/labels/signature-status.ts. */
const STATUS_ICONS: Record<string, React.ElementType> = {
  SENT: Send,
  DELIVERED: Clock,
  COMPLETED: CheckCircle2,
  DECLINED: XCircle,
  VOIDED: Ban,
};

export function LeaseSignaturePanel({
  leaseId,
  leaseFileUrl,
  signatureRequests,
  societyId,
}: {
  leaseId: string;
  leaseFileUrl: string | null;
  signatureRequests: SignatureRequest[];
  societyId: string;
}) {
  const [refreshKey, setRefreshKey] = useState(0);

  const hasActiveSignature = signatureRequests.some(
    (sr) => sr.status === "SENT" || sr.status === "DELIVERED"
  );

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base flex items-center gap-2">
            <PenLine className="h-4 w-4" />
            Signature electronique
          </CardTitle>
          {leaseFileUrl && !hasActiveSignature && (
            <SignatureRequestDialog
              documentUrl={leaseFileUrl}
              documentName="Bail"
              documentType="BAIL"
              documentId={leaseId}
              leaseId={leaseId}
              societyId={societyId}
              onSuccess={() => setRefreshKey((k) => k + 1)}
              trigger={
                <Button size="sm" variant="outline">
                  <Send className="mr-2 h-3 w-3" />
                  Envoyer a signer
                </Button>
              }
            />
          )}
        </div>
      </CardHeader>
      <CardContent key={refreshKey}>
        {signatureRequests.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {leaseFileUrl
              ? "Aucune demande de signature. Uploadez le PDF du bail puis envoyez-le a signer."
              : "Uploadez d'abord le PDF du bail avant envoi pour signature."}
          </p>
        ) : (
          <div className="space-y-3">
            {signatureRequests.map((sr) => {
              const { label, tone } = statusDisplay(SIGNATURE_STATUS_LABELS, SIGNATURE_STATUS_TONES, sr.status);
              const Icon = STATUS_ICONS[sr.status] ?? Send;
              return (
                <div
                  key={sr.id}
                  className="flex items-center justify-between rounded-lg border p-3"
                >
                  <div className="space-y-1">
                    <p className="text-sm font-medium">{sr.signerName}</p>
                    <p className="text-xs text-muted-foreground">{sr.signerEmail}</p>
                    <p className="text-xs text-muted-foreground">
                      {new Date(sr.createdAt).toLocaleDateString("fr-FR")}
                    </p>
                  </div>
                  <StatusBadge tone={tone} className="flex items-center gap-1">
                    <Icon className="h-3 w-3" aria-hidden="true" />
                    {label}
                  </StatusBadge>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
