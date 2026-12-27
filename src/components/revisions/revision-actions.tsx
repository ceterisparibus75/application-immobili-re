"use client";
import { PostalButton } from "@/components/postal";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  FileText,
  Loader2,
  Mail,
  MailCheck,
  Receipt,
  RefreshCw,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  fileRevisionLetter,
  markRevisionNotified,
  previewRevisionDatedDemand,
  recalculateRevision,
  rejectRevision,
  renounceRevision,
  resumeRevisionNotificationRecord,
  sendRevisionNotification,
  validateRevision,
  validateAndNotifyRevision,
} from "@/actions/rent-revision";
import type { AcceptedRevisionSend, DatedDemandPreview } from "@/actions/rent-revision-mutations";
import { getRevisionInvoiceImpact, type RevisionInvoiceImpact } from "@/actions/revision-invoice-impact";
import { formatCurrency, formatDate } from "@/lib/utils";
import { PROOF_TO_VERIFY_MESSAGE } from "@/lib/email-delivery-proof-to-verify";
import { RevisionInvoiceImpactDialog, changedImpactItems } from "./revision-invoice-impact-dialog";

export type RevisionStatusValue = "PROPOSEE" | "VALIDEE" | "REJETEE" | "RENONCEE";

export const REGIME_SHORT_LABELS: Record<string, string> = {
  LOI_1989: "Loi 1989 (habitation)",
  ECHELLE_MOBILE: "Clause d'échelle mobile",
  REVISION_TRIENNALE: "Révision triennale",
  CONTRACTUEL: "Contractuel",
};


/** Fin de la reprise sans doublon d'un envoi incertain, à l'heure de Paris (relecture R17). */
function retryUntilLabel(retryUntil: Date | string | undefined): string {
  if (!retryUntil) return "dans les 23 heures qui suivent cet envoi";
  const at = new Date(retryUntil);
  const time = at.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
  return `jusqu'au ${formatDate(at)} à ${time}`;
}

export function RevisionStatusBadge({ status }: { status: RevisionStatusValue }) {
  switch (status) {
    case "PROPOSEE":
      return (
        <Badge variant="warning" className="text-xs">
          <Clock className="mr-0.5 h-3 w-3" />
          En attente
        </Badge>
      );
    case "VALIDEE":
      return (
        <Badge variant="success" className="text-xs">
          <CheckCircle2 className="mr-0.5 h-3 w-3" />
          Validée
        </Badge>
      );
    case "REJETEE":
      return (
        <Badge variant="outline" className="text-xs">
          <XCircle className="mr-0.5 h-3 w-3" />
          Rejetée
        </Badge>
      );
    case "RENONCEE":
      return (
        <Badge variant="outline" className="text-xs">
          <Ban className="mr-0.5 h-3 w-3" />
          Renoncée
        </Badge>
      );
  }
}

export type RevisionActionTarget = {
  id: string;
  status: RevisionStatusValue;
  /** Loyer du bail modifié depuis la proposition */
  isStale: boolean;
  notifiedAt: Date | string | null;
  notificationFileUrl: string | null;
  /** Envoi accepté non reflété par la révision (calculé côté serveur depuis les preuves d'envoi) */
  notificationRecordPending?: boolean;
  /** Courrier envoyé rattaché mais absent des documents (relecture R19). */
  letterToFile?: boolean;
  /**
   * Validée, effet passé sans demande enregistrée : alerte. Habitation : l'envoi vaut nouvelle
   * demande datée (décision B du 17/12/2026) ; triennale : courriel informatif.
   */
  effectWithoutDemand?: boolean;
  /** Dernier envoi accepté par la messagerie : « Renvoyer » (décision A du 17/12/2026) */
  lastAcceptedSendAt?: Date | string | null;
  /** Envoi à l'issue incertaine (preuve sans confirmation de la messagerie) */
  notificationUncertain?: {
    since: Date | string;
    toVerify: boolean;
    retryUntil?: Date | string;
    retryWindowPassed?: boolean;
  } | null;
  /** Date d'effet (messages de l'alerte) */
  effectiveDate?: Date | string;
  /** Régime effectif du bail */
  regime: string | null;
};

type DialogKind = "validate" | "reject" | "renounce" | "notify" | "both" | "mark" | null;

function todayInputValue(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Actions sur une révision (fiche bail, /baux/revisions) :
 * PROPOSEE → Valider / Recalculer si obsolète / Rejeter (motif obligatoire) /
 * Renoncer (motif obligatoire) ; PROPOSEE et VALIDEE → Notifier (email + courrier PDF),
 * Marquer notifiée (envoi hors appli / LRAR), Courrier PDF ; VALIDEE →
 * Impact facturation. Après une validation, l'impact sur les appels de loyer
 * déjà générés s'ouvre automatiquement s'il y a des factures à reprendre.
 */
export function RevisionActions({
  societyId,
  revision,
  canEdit = true,
  confirmValidation = false,
  canWrite = false,
  size = "sm",
}: {
  societyId: string;
  revision: RevisionActionTarget;
  /** Bail en cours : actions de décision disponibles */
  canEdit?: boolean;
  confirmValidation?: boolean;
  /**
   * Droit de modification de l'utilisateur (GESTIONNAIRE et plus), indépendant de l'état du
   * bail : « Classer le courrier » reste possible sur un bail résilié (relecture R21).
   */
  canWrite?: boolean;
  size?: "sm" | "xs";
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [reason, setReason] = useState("");
  const [notifiedDate, setNotifiedDate] = useState(todayInputValue);
  const [impact, setImpact] = useState<RevisionInvoiceImpact | null>(null);
  const [impactOpen, setImpactOpen] = useState(false);
  const [refreshOnClose, setRefreshOnClose] = useState(false);
  // A538 : courriel parti mais non enregistré sur la révision → reprise sans renvoi.
  const [recordPending, setRecordPending] = useState(false);
  // Identifiants de l'envoi accepté (preuve absente ou non marquée) rendus par l'action d'envoi.
  const [acceptedSend, setAcceptedSend] = useState<AcceptedRevisionSend | null>(null);
  const showResume = recordPending || Boolean(revision.notificationRecordPending);
  // Décision B du 17/12/2026 : calcul de la nouvelle demande datée, montré avant l'envoi.
  const [datedPreview, setDatedPreview] = useState<
    { loading: true } | { loading: false; data?: DatedDemandPreview; error?: string } | null
  >(null);

  const isPending = revision.status === "PROPOSEE";
  const isValidated = revision.status === "VALIDEE";
  const isClosed = !isPending && !isValidated;
  const isTriennial = revision.regime === "REVISION_TRIENNALE";
  const isDatedDemand = Boolean(revision.effectWithoutDemand) && revision.regime === "LOI_1989";
  // Décision A du 17/12/2026 : un envoi déjà accepté n'est renvoyé que par « Renvoyer ».
  // Relecture R15 : un envoi à l'issue incertaine se reprend aussi par « Renvoyer » (même envoi
  // pendant 23 heures, la messagerie écarte le doublon ; nouvel envoi au-delà).
  const uncertainSend = revision.notificationUncertain ?? null;
  const alreadySent = Boolean(revision.notifiedAt || revision.lastAcceptedSendAt || uncertainSend);
  const btn = size === "xs" ? "h-7 text-xs" : "text-xs";

  function openDialog(kind: DialogKind) {
    setReason("");
    setNotifiedDate(todayInputValue());
    setDialog(kind);
    if (kind === "notify" && isDatedDemand) void loadDatedPreview();
  }

  async function loadDatedPreview() {
    setDatedPreview({ loading: true });
    const result = await previewRevisionDatedDemand(societyId, revision.id);
    setDatedPreview(
      result.success && result.data
        ? { loading: false, data: result.data }
        : { loading: false, error: result.error ?? "Calcul de la nouvelle demande impossible" },
    );
  }

  async function showImpact(onlyIfChanged: boolean): Promise<boolean> {
    const result = await getRevisionInvoiceImpact(societyId, revision.id);
    if (!result.success || !result.data) {
      if (!onlyIfChanged) toast.error(result.error ?? "Impact indisponible");
      return false;
    }
    if (onlyIfChanged && changedImpactItems(result.data).total === 0) return false;
    setImpact(result.data);
    setImpactOpen(true);
    return true;
  }

  async function handleValidate() {
    setBusy("validate");
    const result = await validateRevision(societyId, revision.id);
    if (!result.success) {
      setBusy(null);
      toast.error(result.error ?? "Validation impossible");
      return;
    }
    toast.success(
      `Révision validée : loyer mis à jour à compter du ${result.data ? formatDate(result.data.effectiveDate) : "—"}`,
    );
    const opened = await showImpact(true);
    setBusy(null);
    // Le dialogue d'impact doit rester monté : la page est rafraîchie à sa fermeture.
    if (opened) setRefreshOnClose(true);
    else router.refresh();
  }

  function handleImpactOpenChange(open: boolean) {
    setImpactOpen(open);
    if (!open && refreshOnClose) {
      setRefreshOnClose(false);
      router.refresh();
    }
  }

  async function handleRecalculate() {
    setBusy("recalculate");
    const result = await recalculateRevision(societyId, revision.id);
    setBusy(null);
    if (result.success) {
      toast.success(
        result.data?.autoValidated
          ? "Aucune variation avec le loyer actuel : échéance enregistrée comme traitée"
          : "Proposition recalculée sur le loyer actuel",
      );
      router.refresh();
    } else {
      toast.error(result.error ?? "Recalcul impossible");
    }
  }

  async function handleClose(kind: "reject" | "renounce") {
    const motif = reason.trim();
    if (!motif) {
      toast.error(kind === "reject" ? "Le motif du rejet est obligatoire" : "Le motif de la renonciation est obligatoire");
      return;
    }
    setBusy(kind);
    const result =
      kind === "reject"
        ? await rejectRevision(societyId, revision.id, motif)
        : await renounceRevision(societyId, revision.id, motif);
    setBusy(null);
    if (result.success) {
      toast.success(kind === "reject" ? "Révision rejetée : l'échéance est consommée" : "Renonciation enregistrée");
      setDialog(null);
      router.refresh();
    } else {
      toast.error(result.error ?? "Opération impossible");
    }
  }

  async function handleNotify() {
    try {
      await submitNotification();
    } catch {
      setDialog(null);
      toast.error("Résultat incertain. Vérifiez le statut et la preuve d’envoi avant de réessayer.");
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  async function submitNotification() {
    setBusy("notify");
    const combined = dialog === "both" ? await validateAndNotifyRevision(societyId, revision.id) : null;
    if (combined && !combined.validated) {
      setDialog(null);
      toast.error(combined.error ?? "Validation impossible", { duration: 15000 });
      return;
    }
    const result = combined ? combined.notification :
      await sendRevisionNotification(societyId, revision.id, { resend: alreadySent });
    if (result.success) {
      if (result.data?.recordPending || result.data?.warning) {
        // Envoi accepté : on ne propose JAMAIS de renvoyer, seulement de reprendre l'enregistrement.
        if (result.data.recordPending) {
          setRecordPending(true);
          setAcceptedSend(result.data.accepted ?? null);
        }
        toast.warning(result.data.warning ?? "Courriel envoyé : son enregistrement reste à reprendre.", {
          duration: 15_000,
        });
      } else {
        toast.success(
          result.data?.letterStored
            ? "Notification envoyée avec le courrier PDF (déposé dans les documents)"
            : "Notification envoyée avec le courrier PDF",
        );
      }
      setDialog(null);
    } else if (combined) {
      setDialog(null);
      toast.warning("Révision validée. " + (result.error ?? "Notification à vérifier."), { duration: 15000 });
    } else {
      setDialog(null);
      toast.error(result.error ?? "Envoi impossible");
      return;
    }
    if (combined && await showImpact(true)) setRefreshOnClose(true);
    else router.refresh();
  }

  async function handleResumeRecord() {
    setBusy("resume");
    const result = await resumeRevisionNotificationRecord(societyId, revision.id, acceptedSend);
    setBusy(null);
    if (result.success) {
      setRecordPending(false);
      setAcceptedSend(null);
      if (result.data?.warning) toast.warning(result.data.warning, { duration: 15_000 });
      else toast.success(result.data?.updated ? "Envoi enregistré sur la révision" : "L'envoi était déjà enregistré");
      router.refresh();
    } else {
      toast.error(result.error ?? "Reprise impossible");
    }
  }

  async function handleFileLetter() {
    setBusy("file");
    const result = await fileRevisionLetter(societyId, revision.id);
    setBusy(null);
    if (result.success) {
      toast.success(result.data?.warning ?? "Courrier classé dans les documents");
      router.refresh();
    } else {
      toast.error(result.error ?? "Classement impossible");
    }
  }

  async function handleMarkNotified() {
    if (!notifiedDate) {
      toast.error("Indiquez la date de notification");
      return;
    }
    setBusy("mark");
    const [y, m, d] = notifiedDate.split("-").map(Number);
    const result = await markRevisionNotified(societyId, { revisionId: revision.id, notifiedAt: new Date(y, m - 1, d) });
    setBusy(null);
    if (result.success) {
      if (result.data && "warning" in result.data) toast.warning(result.data.warning, { duration: 20_000 });
      else toast.success("Date de notification enregistrée");
      setDialog(null);
      router.refresh();
    } else {
      toast.error(result.error ?? "Enregistrement impossible");
    }
  }

  if (isClosed) return null;

  const spinner = <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />;
  const effectLabel = revision.effectiveDate ? formatDate(revision.effectiveDate) : "—";

  return (
    <>
      {revision.effectWithoutDemand && (
        <p className="mb-2 flex items-start gap-1.5 rounded-md border border-warning-border bg-warning-soft/50 p-2 text-xs text-warning">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {isDatedDemand ? (
            <span>
              Révision appliquée depuis le {effectLabel} sans demande enregistrée au locataire : le loyer révisé n&apos;est
              dû qu&apos;à compter de la demande. Si une demande a été faite hors application (lettre recommandée,
              par exemple), enregistrez sa date avec « Marquer notifiée » : au plus tard le {effectLabel}, la date
              d&apos;effet est conservée ; après, la révision prend effet à la date de cette demande. Sinon,
              « Nouvelle demande » envoie une demande datée du jour : la révision prendra effet à cette date.
            </span>
          ) : (
            <span>
              Révision appliquée depuis le {effectLabel} sans demande enregistrée au locataire : le loyer révisé n&apos;est
              dû qu&apos;à compter de la demande. À régler à la main : si une demande a été faite au plus tard le{" "}
              {effectLabel}, enregistrez-la avec « Marquer notifiée » ; sinon, régularisez la révision et les appels de
              loyer concernés. Un courriel envoyé maintenant reste informatif.
            </span>
          )}
        </p>
      )}
      {revision.letterToFile && (
        <p className="mb-2 flex items-start gap-1.5 rounded-md border border-warning-border bg-warning-soft/50 p-2 text-xs text-warning">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            Courrier à classer dans les documents : le courrier envoyé est rattaché à la révision (lien « Courrier envoyé »)
            mais n&apos;est pas classé dans les documents du bail et du locataire (classement en échec, ou document mis à la
            corbeille).{canWrite ? " Utilisez « Classer le courrier »." : ""}
          </span>
        </p>
      )}
      {revision.notificationUncertain && (
        <p className="mb-2 flex items-start gap-1.5 rounded-md border border-warning-border bg-warning-soft/50 p-2 text-xs text-warning">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            {revision.notificationUncertain.retryWindowPassed
              ? `Envoi du ${formatDate(revision.notificationUncertain.since)} à vérifier : aucune confirmation de la messagerie, le courriel a pu partir ou non. La reprise sans doublon n'est plus possible : « Renvoyer » adresse désormais un NOUVEL envoi, que le locataire recevra en double si le premier est parti. Vérifiez d'abord sa preuve d'envoi ou auprès du locataire.`
              : revision.notificationUncertain.toVerify
                ? `Envoi du ${formatDate(revision.notificationUncertain.since)} à vérifier. ${PROOF_TO_VERIFY_MESSAGE}`
                : `Envoi du ${formatDate(revision.notificationUncertain.since)} en attente de confirmation de la messagerie : le courriel a pu partir. Vérifiez sa preuve d'envoi ; pour l'adresser, utilisez « Renvoyer » : ${retryUntilLabel(revision.notificationUncertain.retryUntil)}, le renvoi reprend le même envoi et la messagerie écarte le doublon si le premier est parti ; la demande reste datée du jour de l'envoi d'origine. Au-delà, « Renvoyer » adressera un nouvel envoi.`}
          </span>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {isPending && canEdit && !revision.isStale && !alreadySent && !showResume && (
          <Button size="sm" className={btn} onClick={() => openDialog("both")} disabled={busy !== null}>
            <Mail className="mr-1 h-3.5 w-3.5" />
            Valider et notifier
          </Button>
        )}
        {isPending && canEdit && !revision.isStale && (
          <Button size="sm" className={btn} onClick={confirmValidation ? () => openDialog("validate") : handleValidate} disabled={busy !== null}>
            {busy === "validate" ? spinner : <CheckCircle2 className="mr-1 h-3.5 w-3.5" />}
            Valider
          </Button>
        )}
        {isPending && canEdit && revision.isStale && (
          <Button size="sm" className={btn} onClick={handleRecalculate} disabled={busy !== null}>
            {busy === "recalculate" ? spinner : <RefreshCw className="mr-1 h-3.5 w-3.5" />}
            Recalculer
          </Button>
        )}
        {isPending && canEdit && (
          <>
            <Button
              variant="outline"
              size="sm"
              className={`${btn} text-destructive`}
              onClick={() => openDialog("reject")}
              disabled={busy !== null}
            >
              <XCircle className="mr-1 h-3.5 w-3.5" />
              Rejeter
            </Button>
            <Button variant="outline" size="sm" className={btn} onClick={() => openDialog("renounce")} disabled={busy !== null}>
              <Ban className="mr-1 h-3.5 w-3.5" />
              Renoncer
            </Button>
          </>
        )}
        {revision.letterToFile && canWrite && (
          <Button variant="outline" size="sm" className={btn} onClick={handleFileLetter} disabled={busy !== null}>
            {busy === "file" ? spinner : <FileText className="mr-1 h-3.5 w-3.5" />}
            Classer le courrier
          </Button>
        )}
        {showResume && (
          <Button variant="outline" size="sm" className={btn} onClick={handleResumeRecord} disabled={busy !== null}>
            {busy === "resume" ? spinner : <RefreshCw className="mr-1 h-3.5 w-3.5" />}
            Reprendre l&apos;enregistrement
          </Button>
        )}
        {!revision.isStale && (
          <Button variant="outline" size="sm" className={btn} onClick={() => openDialog("notify")} disabled={busy !== null}>
            <Mail className="mr-1 h-3.5 w-3.5" />
            {alreadySent ? "Renvoyer" : isDatedDemand ? "Nouvelle demande" : "Notifier"}
          </Button>
        )}
        <Button variant="ghost" size="sm" className={btn} onClick={() => openDialog("mark")} disabled={busy !== null}>
          <MailCheck className="mr-1 h-3.5 w-3.5" />
          Marquer notifiée
        </Button>
        {!revision.isStale && (
          <Button variant="ghost" size="sm" className={btn} asChild>
            <a href={`/api/rent-revisions/${revision.id}/letter`} target="_blank" rel="noopener noreferrer">
              <FileText className="mr-1 h-3.5 w-3.5" />
              {isTriennial && !revision.notifiedAt ? "Courrier d'information" : "Courrier PDF"}
            </a>
          </Button>
        )}
        {!revision.isStale && isTriennial && !revision.notifiedAt && (
          <Button variant="ghost" size="sm" className={btn} asChild>
            <a href={`/api/rent-revisions/${revision.id}/letter?version=demande`} target="_blank" rel="noopener noreferrer">
              <FileText className="mr-1 h-3.5 w-3.5" />
              Demande (LRAR ou acte)
            </a>
          </Button>
        )}
        {canWrite && !revision.isStale && isTriennial && !revision.notifiedAt && (
          <PostalButton societyId={societyId} source={{revisionId:revision.id}} />
        )}
        {revision.notificationFileUrl && (
          <Button variant="ghost" size="sm" className={btn} asChild>
            <a
              href={`/api/storage/view?path=${encodeURIComponent(revision.notificationFileUrl)}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              <FileText className="mr-1 h-3.5 w-3.5" />
              Courrier envoyé
            </a>
          </Button>
        )}
        {isValidated && (
          <Button
            variant="ghost"
            size="sm"
            className={btn}
            onClick={async () => {
              setBusy("impact");
              await showImpact(false);
              setBusy(null);
            }}
            disabled={busy !== null}
          >
            {busy === "impact" ? spinner : <Receipt className="mr-1 h-3.5 w-3.5" />}
            Impact facturation
          </Button>
        )}
      </div>

      <Dialog open={dialog !== null} onOpenChange={(open) => !open && setDialog(null)}>
        <DialogContent className="sm:max-w-md">
          {dialog === "validate" && (
            <>
              <DialogHeader>
                <DialogTitle>Valider sans notifier le locataire ?</DialogTitle>
                <DialogDescription>Cette action valide le loyer proposé pour le {effectLabel}. Aucun courriel ne sera envoyé.</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="outline" onClick={() => setDialog(null)}>Annuler</Button>
                <Button onClick={() => { setDialog(null); void handleValidate(); }}>Confirmer la validation</Button>
              </DialogFooter>
            </>
          )}
          {dialog === "reject" && (
            <>
              <DialogHeader>
                <DialogTitle>Rejeter cette révision</DialogTitle>
                <DialogDescription>
                  Le loyer reste inchangé et l&apos;échéance est considérée comme traitée : elle ne sera pas reproposée.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-2">
                <Label htmlFor={`reject-${revision.id}`}>Motif du rejet *</Label>
                <Textarea
                  id={`reject-${revision.id}`}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Ex. erreur d'indice, geste commercial…"
                  rows={3}
                  maxLength={1000}
                />
              </div>
              <DialogFooter className="gap-2 sm:gap-0">
                <Button variant="outline" onClick={() => setDialog(null)}>Annuler</Button>
                <Button variant="destructive" onClick={() => handleClose("reject")} disabled={busy !== null || !reason.trim()}>
                  {busy === "reject" && spinner}
                  Rejeter
                </Button>
              </DialogFooter>
            </>
          )}
          {dialog === "renounce" && (
            <>
              <DialogHeader>
                <DialogTitle>Renoncer à cette révision</DialogTitle>
                <DialogDescription>
                  Le bailleur renonce à réviser le loyer pour cette échéance (ex. habitation : révision non demandée dans
                  l&apos;année). La renonciation est conservée dans l&apos;historique.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-2">
                <Label htmlFor={`renounce-${revision.id}`}>Motif de la renonciation *</Label>
                <Textarea
                  id={`renounce-${revision.id}`}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Ex. révision non réclamée dans le délai d'un an"
                  rows={3}
                  maxLength={1000}
                />
              </div>
              <DialogFooter className="gap-2 sm:gap-0">
                <Button variant="outline" onClick={() => setDialog(null)}>Annuler</Button>
                <Button onClick={() => handleClose("renounce")} disabled={busy !== null || !reason.trim()}>
                  {busy === "renounce" && spinner}
                  Enregistrer la renonciation
                </Button>
              </DialogFooter>
            </>
          )}
          {(dialog === "notify" || dialog === "both") && (
            <>
              <DialogHeader>
                <DialogTitle>
                  {dialog === "both" ? "Valider et notifier" : alreadySent ? "Renvoyer la notification" : isDatedDemand ? "Nouvelle demande datée" : "Notifier le locataire"}
                </DialogTitle>
                <DialogDescription>
                  {dialog === "both" && <strong>Le loyer sera contrôlé puis validé avant l’envoi. En cas d’échec de la messagerie, la validation restera acquise. </strong>}
                  Un email est envoyé au locataire avec le courrier de révision en PDF, et une preuve d&apos;envoi est
                  conservée. Si la messagerie refuse le courriel, le locataire ne reçoit pas de notification et le message
                  « Courriel refusé par la messagerie » l&apos;indique : vous pouvez renvoyer après correction. Si elle
                  ne répond pas à temps, l&apos;issue est incertaine : vérifiez la preuve d&apos;envoi, puis utilisez
                  « Renvoyer » — dans les 23 heures, le renvoi reprend le même envoi (même contenu) et la messagerie
                  écarte le doublon si le premier est parti ; au-delà, c&apos;est un nouvel envoi.
                  {uncertainSend
                    ? uncertainSend.retryWindowPassed
                      ? ` Envoi incertain du ${formatDate(uncertainSend.since)} : le délai de reprise sans doublon est dépassé, ce renvoi sera un NOUVEL envoi (doublon possible si le premier est parti).`
                      : ` Envoi incertain du ${formatDate(uncertainSend.since)} : il sera repris tel quel ${retryUntilLabel(uncertainSend.retryUntil)}, et la demande restera datée de ce jour-là.`
                    : ""}
                  {revision.notifiedAt
                    ? ` La date de notification initiale (${formatDate(revision.notifiedAt)}) est conservée.`
                    : isPending && revision.regime === "LOI_1989"
                      ? " L'envoi vaut demande : la révision ne pourra pas prendre effet avant cette date."
                      : ""}
                </DialogDescription>
              </DialogHeader>
              {revision.effectWithoutDemand && !isDatedDemand && (
                <p className="rounded-md border border-warning-border bg-warning-soft/50 p-3 text-xs text-warning">
                  Courriel informatif : cette révision a pris effet le {effectLabel} sans demande enregistrée. Ce
                  courriel ne vaudra pas demande : il ne fixe ni date de demande ni preuve de demande. L&apos;écart
                  reste signalé sur la révision et se règle à la main.
                </p>
              )}
              {isDatedDemand && (
                <div className="space-y-2 rounded-md border border-warning-border bg-warning-soft/50 p-3 text-xs text-warning">
                  <p>
                    Nouvelle demande datée : cette révision a pris effet le {effectLabel} sans demande enregistrée. Le
                    courriel vaudra demande de révision, datée du jour de l&apos;envoi, et la révision prendra effet à
                    cette date (art. 17-1, I de la loi du 6 juillet 1989). Les appels de loyer déjà émis depuis le{" "}
                    {effectLabel} et facturés au loyer révisé seront signalés « à régulariser », avec l&apos;écart
                    (facturé moins dû : le loyer révisé n&apos;est dû qu&apos;à compter de la demande), sans correction
                    automatique.
                  </p>
                  {datedPreview?.loading && (
                    <p className="flex items-center gap-1.5">{spinner} Calcul de la nouvelle demande…</p>
                  )}
                  {datedPreview && !datedPreview.loading && datedPreview.error && (
                    <p className="font-medium text-destructive">{datedPreview.error}</p>
                  )}
                  {datedPreview && !datedPreview.loading && datedPreview.data && (
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-foreground">
                      <dt className="text-muted-foreground">Loyer avant révision (HT)</dt>
                      <dd className="text-right">{formatCurrency(datedPreview.data.previousRentHT)}</dd>
                      <dt className="text-muted-foreground">Loyer révisé (HT)</dt>
                      <dd className="text-right font-semibold">{formatCurrency(datedPreview.data.newRentHT)}</dd>
                      <dt className="text-muted-foreground">Date d&apos;effet actuelle</dt>
                      <dd className="text-right">{formatDate(datedPreview.data.previousEffectiveDate)}</dd>
                      <dt className="text-muted-foreground">Nouvelle date d&apos;effet</dt>
                      <dd className="text-right font-semibold">{formatDate(datedPreview.data.effectiveDate)}</dd>
                    </dl>
                  )}
                </div>
              )}
              {isTriennial && (
                <p className="rounded-md border border-warning-border bg-warning-soft/50 p-3 text-xs text-warning">
                  Révision triennale : la demande doit être faite par lettre recommandée avec AR ou par acte de
                  commissaire de justice. L&apos;email est seulement informatif : il ne fixe pas la date de la
                  demande ni la date d&apos;effet. Après l&apos;envoi recommandé ou l&apos;acte, utilisez « Marquer
                  notifiée » avec la date de première présentation.
                </p>
              )}
              <DialogFooter className="gap-2 sm:gap-0">
                <Button variant="outline" onClick={() => setDialog(null)}>Annuler</Button>
                <Button
                  onClick={handleNotify}
                  disabled={busy !== null || (isDatedDemand && !(datedPreview && !datedPreview.loading && datedPreview.data))}
                >
                  {busy === "notify" ? spinner : <Mail className="mr-1 h-4 w-4" />}
                  {dialog === "both" ? "Confirmer la validation et l’envoi" : "Envoyer"}
                </Button>
              </DialogFooter>
            </>
          )}
          {dialog === "mark" && (
            <>
              <DialogHeader>
                <DialogTitle>Marquer comme notifiée</DialogTitle>
                <DialogDescription>
                  Pour un envoi hors application (LRAR, acte de commissaire de justice, remise en main propre). En
                  habitation et en triennale, cette date est la date de la demande : l&apos;effet ne peut pas la précéder.
                  {isValidated && revision.regime === "LOI_1989" && !revision.notifiedAt
                    ? " Habitation : une date postérieure à la date d'effet vaut nouvelle demande datée — la révision prendra effet à cette date, après les mêmes contrôles que l'envoi (délai d'un an, logements F et G, paliers), et les appels déjà émis au loyer révisé seront signalés « à régulariser »."
                    : " Pour une révision déjà validée, une date postérieure à sa date d'effet est refusée : la révision doit d'abord être régularisée."}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-2">
                <Label htmlFor={`notified-${revision.id}`}>Date de notification</Label>
                <Input
                  id={`notified-${revision.id}`}
                  type="date"
                  value={notifiedDate}
                  max={todayInputValue()}
                  onChange={(e) => setNotifiedDate(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Date saisie par vous, non prouvée par l&apos;application : conservez l&apos;avis de réception ou
                  l&apos;acte.
                </p>
              </div>
              <DialogFooter className="gap-2 sm:gap-0">
                <Button variant="outline" onClick={() => setDialog(null)}>Annuler</Button>
                <Button onClick={handleMarkNotified} disabled={busy !== null}>
                  {busy === "mark" && spinner}
                  Enregistrer
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <RevisionInvoiceImpactDialog
        societyId={societyId}
        impact={impact}
        open={impactOpen}
        onOpenChange={handleImpactOpenChange}
        onRecalculated={() => setRefreshOnClose(true)}
      />
    </>
  );
}
