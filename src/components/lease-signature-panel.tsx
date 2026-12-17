"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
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
import { PenLine, Send, CheckCircle2, XCircle, Clock, Ban, AlertTriangle, Download, Loader2, FileCheck2, RefreshCw } from "lucide-react";
import { SignatureRequestDialog } from "@/components/signature-request-dialog";
import { retrieveSignedDocument, syncSignatureStatus } from "@/actions/signature";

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
  sendError?: string | null;
  /** Une enveloppe DocuSign est rattachée (A557 : « échec » doté d'une enveloppe = envoi incertain). */
  envelopeAttached?: boolean;
  /** Vérification automatique arrêtée après plusieurs lectures en échec (A558). */
  statusCheckAbandoned?: boolean;
  signedDocumentId?: string | null;
  signedDocumentUrl?: string | null;
  signedDocumentError?: string | null;
};

/** Icône par statut ; libellé et couleur viennent de src/lib/labels/signature-status.ts. */
/** Début du motif ENVELOPE_NOT_FOUND_ERROR (src/lib/signature-archive.ts, module serveur). */
const ENVELOPE_NOT_FOUND_PREFIX = "Enveloppe introuvable chez DocuSign";

/** Libellé d'un « échec » auquel une enveloppe est rattachée (A557). */
const UNCERTAIN_SEND_LABEL = "Envoi incertain";

const STATUS_ICONS: Record<string, React.ElementType> = {
  CREATING: Loader2,
  FAILED: AlertTriangle,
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
  canManage = false,
}: {
  leaseId: string;
  leaseFileUrl: string | null;
  signatureRequests: SignatureRequest[];
  societyId: string;
  /** Rôle GESTIONNAIRE ou plus : boutons d'envoi, de vérification et de récupération (mêmes droits que les actions serveur). */
  canManage?: boolean;
}) {
  const [refreshKey, setRefreshKey] = useState(0);
  const router = useRouter();
  const [retrievingId, setRetrievingId] = useState<string | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  /**
   * Demande en cours ou envoi incertain : « échec » auquel une enveloppe est
   * pourtant rattachée (rattachement interrompu, A557) — elle bloque un
   * nouvel envoi et se vérifie comme une demande en cours.
   */
  const isPending = (sr: SignatureRequest) =>
    sr.status === "CREATING" ||
    sr.status === "SENT" ||
    sr.status === "DELIVERED" ||
    (sr.status === "FAILED" && Boolean(sr.envelopeAttached));
  const hasActiveSignature = signatureRequests.some(isPending);

  function handleRetrieve(signatureRequestId: string) {
    setRetrievingId(signatureRequestId);
    startTransition(async () => {
      const result = await retrieveSignedDocument(societyId, signatureRequestId);
      setRetrievingId(null);
      if (!result.success) {
        toast.error(result.error ?? "Récupération impossible");
        return;
      }
      toast.success("Document signé archivé dans les documents du bail");
      router.refresh();
    });
  }

  /**
   * Relit l'état de la demande chez DocuSign (audit A432 / A435) : rattache un
   * envoi dont la réponse s'est perdue, ou constate une signature terminée
   * dont la notification n'est pas arrivée (et archive le PDF signé).
   */
  function handleCheck(signatureRequestId: string, previousStatus: string) {
    setCheckingId(signatureRequestId);
    startTransition(async () => {
      const result = await syncSignatureStatus(societyId, signatureRequestId);
      setCheckingId(null);
      if (!result.success) {
        toast.error(result.error ?? "Vérification impossible");
        return;
      }
      const status = result.data?.status ?? previousStatus;
      if (status === previousStatus) {
        toast.info(
          status === "CREATING"
            ? "Envoi toujours en cours de vérification auprès de DocuSign : réessayez dans quelques minutes."
            : "Aucun changement chez DocuSign."
        );
      } else {
        toast.success(`Statut mis à jour : ${statusDisplay(SIGNATURE_STATUS_LABELS, SIGNATURE_STATUS_TONES, status).label}`);
      }
      router.refresh();
    });
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base flex items-center gap-2">
            <PenLine className="h-4 w-4" />
            Signature électronique
          </CardTitle>
          {canManage && leaseFileUrl && !hasActiveSignature && (
            <SignatureRequestDialog
              documentUrl={leaseFileUrl}
              documentName="Bail"
              documentType="BAIL"
              documentId={leaseId}
              leaseId={leaseId}
              societyId={societyId}
              onSuccess={() => {
                setRefreshKey((k) => k + 1);
                router.refresh();
              }}
              trigger={
                <Button size="sm" variant="outline">
                  <Send className="mr-2 h-3 w-3" />
                  Envoyer à signer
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
              ? "Aucune demande de signature. Déposez le PDF du bail puis envoyez-le à signer."
              : "Déposez d'abord le PDF du bail avant l'envoi pour signature."}
          </p>
        ) : (
          <div className="space-y-3">
            {signatureRequests.map((sr) => {
              // Relecture R13 : un « échec » doté d'une enveloppe est un envoi
              // incertain (en attente de lecture chez DocuSign), jamais un badge
              // « Échec » à côté du message « Envoi incertain ».
              const uncertain = sr.status === "FAILED" && Boolean(sr.envelopeAttached);
              const display = statusDisplay(SIGNATURE_STATUS_LABELS, SIGNATURE_STATUS_TONES, sr.status);
              const label = uncertain ? UNCERTAIN_SEND_LABEL : display.label;
              const tone = uncertain ? "warning" : display.tone;
              const Icon = uncertain ? Clock : (STATUS_ICONS[sr.status] ?? Send);
              return (
                <div key={sr.id} className="space-y-2 rounded-lg border p-3">
                  <div className="flex items-center justify-between">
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
                  {uncertain && (
                    <p className="text-xs text-warning">
                      Envoi incertain : une enveloppe DocuSign est rattachée à cette demande, mais son état n&apos;a pas encore
                      pu être lu chez DocuSign (service indisponible pour le moment). Un nouvel envoi reste bloqué jusqu&apos;à
                      cette lecture, refaite automatiquement chaque jour ou par le bouton ci-dessous pour un gestionnaire ;
                      la demande prendra alors son vrai statut (envoyée, ouverte, signée, refusée ou annulée). Si DocuSign
                      reste injoignable plus de trois jours, les gestionnaires sont prévenus : vérifiez l&apos;enveloppe dans
                      DocuSign ou contactez le support.
                    </p>
                  )}
                  {(sr.status === "SENT" || sr.status === "DELIVERED") && sr.statusCheckAbandoned && (
                    <p className="text-xs text-warning">
                      L&apos;état de cette demande n&apos;a pas pu être lu chez DocuSign après plusieurs essais : la
                      vérification automatique est arrêtée. Utilisez « Vérifier auprès de DocuSign ».
                    </p>
                  )}
                  {sr.status === "FAILED" && !sr.envelopeAttached && sr.sendError && (
                    <p className="text-xs text-danger">
                      {sr.sendError.startsWith(ENVELOPE_NOT_FOUND_PREFIX)
                        ? "L'enveloppe DocuSign de cette demande n'existe pas chez DocuSign : la demande a été débloquée, renvoyez le document à la signature."
                        : "L'envoi à DocuSign a échoué : renvoyez le document à la signature."}
                    </p>
                  )}
                  {sr.status === "CREATING" && sr.sendError && (
                    <p className="text-xs text-warning">
                      La réponse de DocuSign n&apos;a pas été reçue : l&apos;enveloppe a peut-être été créée. Un nouvel envoi
                      reste bloqué tant que la demande n&apos;est pas vérifiée (automatiquement chaque jour, ou par le bouton
                      ci-dessous pour un gestionnaire).
                    </p>
                  )}
                  {canManage && isPending(sr) && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="gap-1.5"
                      disabled={checkingId === sr.id}
                      onClick={() => handleCheck(sr.id, sr.status)}
                    >
                      {checkingId === sr.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <RefreshCw className="h-3 w-3" aria-hidden="true" />
                      )}
                      Vérifier auprès de DocuSign
                    </Button>
                  )}
                  {sr.status === "COMPLETED" && sr.signedDocumentUrl && (
                    <Button asChild size="sm" variant="outline" className="gap-1.5">
                      <a href={sr.signedDocumentUrl} target="_blank" rel="noopener noreferrer">
                        <FileCheck2 className="h-3 w-3" aria-hidden="true" />
                        Voir le document signé
                      </a>
                    </Button>
                  )}
                  {sr.status === "COMPLETED" && !sr.signedDocumentId && (
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground">
                        {sr.signedDocumentError
                          ? "Le document signé n'a pas encore pu être récupéré auprès de DocuSign (nouvel essai automatique chaque jour)."
                          : "Archivage du document signé en cours."}
                      </p>
                      {canManage && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="gap-1.5"
                          disabled={retrievingId === sr.id}
                          onClick={() => handleRetrieve(sr.id)}
                        >
                          {retrievingId === sr.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                          ) : (
                            <Download className="h-3 w-3" aria-hidden="true" />
                          )}
                          Récupérer le document signé
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
