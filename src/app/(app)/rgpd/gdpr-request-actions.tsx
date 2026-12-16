"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/**
 * Boutons « Approuver » et « Refuser » d'une demande RGPD en attente (A256,
 * 17/12/2026). Appellent `POST /api/rgpd/requests/<id>/process` (ADMIN_SOCIETE,
 * la page ne les affiche qu'à ce rôle). Approuver demande une confirmation
 * (effacement : action irréversible) ; Refuser exige un motif. Le résultat est
 * affiché sous les boutons et la liste est rechargée.
 *
 * `canRefuse={false}` (contre-audit A253) : traitement déjà commencé (demande
 * interrompue ou prise en charge périmée) — seul « Reprendre le traitement »
 * est proposé ; la route refuse de toute façon le refus.
 *
 * `canCloseManually` (revue adverse du 16/12/2026, demandes interrompues
 * seulement) : bouton « Clôturer manuellement », motif obligatoire, envoyé en
 * `{ action: "close", reason }` — issue d'une reprise impossible (locataire de
 * même adresse au bail en cours).
 */

const APPROVE_DESCRIPTIONS: Record<string, string> = {
  deletion:
    "Les données personnelles du locataire seront anonymisées et ses documents non comptables supprimés. Les factures, quittances et baux sont conservés (obligations comptables). Cette action est irréversible.",
  access: "Les données de la personne seront rassemblées ; vous pourrez ensuite les exporter pour les lui transmettre.",
  portability: "Les données de la personne seront rassemblées ; vous pourrez ensuite les exporter pour les lui transmettre.",
  opposition: "Les fiches locataire de cette adresse seront archivées (désactivées).",
  rectification: "La rectification se fait à la main dans la fiche du locataire : approuvez une fois les corrections faites.",
};

type ProcessResponse = { message?: string; error?: string; code?: string };

export function GdprRequestActions({
  requestId,
  requestType,
  requesterName,
  canRefuse = true,
  canCloseManually = false,
}: {
  requestId: string;
  requestType: string;
  requesterName: string;
  canRefuse?: boolean;
  canCloseManually?: boolean;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [refuseOpen, setRefuseOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [closeOpen, setCloseOpen] = useState(false);
  const [closeReason, setCloseReason] = useState("");

  async function post(payload: Record<string, unknown>): Promise<{ ok: boolean; status: number; data: ProcessResponse }> {
    const response = await fetch(`/api/rgpd/requests/${requestId}/process`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = (await response.json().catch(() => ({}))) as ProcessResponse;
    return { ok: response.ok, status: response.status, data };
  }

  function done(result: { ok: boolean; data: ProcessResponse }) {
    if (result.ok) {
      setFeedback({ tone: "success", text: result.data.message ?? "Demande traitée" });
      router.refresh();
    } else {
      setFeedback({ tone: "error", text: result.data.error ?? "Erreur lors du traitement" });
      if (result.data.error?.includes("déjà été prise en charge") || result.data.error?.includes("ne peut plus être refusée")) router.refresh();
    }
  }

  async function approve() {
    const ok = await confirm(
      canRefuse
        ? {
            title: requestType === "deletion" ? `Effacer les données de ${requesterName} ?` : `Approuver la demande de ${requesterName} ?`,
            description: APPROVE_DESCRIPTIONS[requestType],
            confirmLabel: requestType === "deletion" ? "Effacer les données" : "Approuver",
            destructive: requestType === "deletion",
          }
        : {
            title: `Reprendre le traitement de la demande de ${requesterName} ?`,
            description:
              "Le traitement a commencé puis s'est interrompu : des données ont peut-être déjà été modifiées. La demande ne peut plus être refusée ; la reprise termine le traitement.",
            confirmLabel: "Reprendre le traitement",
            destructive: requestType === "deletion",
          }
    );
    if (!ok) return;
    setBusy(true);
    setFeedback(null);
    try {
      let result = await post({ action: "approve" });
      if (result.status === 409 && result.data.code === "EXPORT_EMPTY") {
        const confirmEmpty = await confirm({
          title: "Aucune donnée trouvée",
          description: result.data.error,
          confirmLabel: "Clôturer quand même",
        });
        if (!confirmEmpty) {
          setFeedback({ tone: "error", text: "Demande laissée en attente : aucune donnée trouvée pour cette adresse." });
          return;
        }
        result = await post({ action: "approve", confirmEmpty: true });
      }
      done(result);
    } catch {
      setFeedback({ tone: "error", text: "Erreur réseau : la demande n'a pas été traitée." });
    } finally {
      setBusy(false);
    }
  }

  async function refuse() {
    if (!reason.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await post({ action: "refuse", reason: reason.trim() });
      if (result.ok) {
        setRefuseOpen(false);
        setReason("");
      }
      done(result);
    } catch {
      setFeedback({ tone: "error", text: "Erreur réseau : le refus n'a pas été enregistré." });
    } finally {
      setBusy(false);
    }
  }

  async function closeManually() {
    if (!closeReason.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await post({ action: "close", reason: closeReason.trim() });
      if (result.ok) {
        setCloseOpen(false);
        setCloseReason("");
      }
      done(result);
    } catch {
      setFeedback({ tone: "error", text: "Erreur réseau : la clôture n'a pas été enregistrée." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        <Button size="sm" onClick={approve} disabled={busy}>
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
          {canRefuse ? "Approuver" : "Reprendre le traitement"}
        </Button>
        {canRefuse ? (
          <Button size="sm" variant="outline" onClick={() => setRefuseOpen(true)} disabled={busy}>
            <X className="h-3 w-3" />
            Refuser
          </Button>
        ) : null}
        {canCloseManually ? (
          <Button size="sm" variant="outline" onClick={() => setCloseOpen(true)} disabled={busy}>
            <X className="h-3 w-3" />
            Clôturer manuellement
          </Button>
        ) : null}
      </div>
      {feedback ? (
        <p
          role={feedback.tone === "error" ? "alert" : "status"}
          className={`max-w-sm text-right text-xs ${feedback.tone === "error" ? "text-destructive" : "text-muted-foreground"}`}
        >
          {feedback.text}
        </p>
      ) : null}

      <Dialog open={refuseOpen} onOpenChange={(open) => !busy && setRefuseOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Refuser la demande de {requesterName}</DialogTitle>
            <DialogDescription>
              Le motif est enregistré avec la demande ; il doit être communiqué à la personne, avec la possibilité de saisir la CNIL.
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              void refuse();
            }}
          >
            <Label htmlFor={`refus-${requestId}`}>Motif du refus</Label>
            <Textarea
              id={`refus-${requestId}`}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={2000}
              rows={4}
              placeholder="Exemple : identité du demandeur non vérifiée"
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRefuseOpen(false)} disabled={busy}>
                Annuler
              </Button>
              <Button type="submit" variant="destructive" disabled={busy || !reason.trim()}>
                {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                Refuser la demande
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={closeOpen} onOpenChange={(open) => !busy && setCloseOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Clôturer manuellement la demande de {requesterName}</DialogTitle>
            <DialogDescription>
              À utiliser quand la reprise ne peut pas aboutir, par exemple parce qu&apos;un locataire enregistré avec la même adresse a un bail en cours et que ses données doivent être conservées. Les données déjà effacées le restent ; rien d&apos;autre n&apos;est effacé. Le motif est enregistré, daté, avec la demande et dans le journal d&apos;audit.
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              void closeManually();
            }}
          >
            <Label htmlFor={`cloture-${requestId}`}>Motif de la clôture</Label>
            <Textarea
              id={`cloture-${requestId}`}
              value={closeReason}
              onChange={(e) => setCloseReason(e.target.value)}
              maxLength={2000}
              rows={4}
              placeholder="Exemple : Bob Martin, même adresse, bail en cours — données conservées pendant l'exécution du bail"
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCloseOpen(false)} disabled={busy}>
                Annuler
              </Button>
              <Button type="submit" disabled={busy || !closeReason.trim()}>
                {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                Clôturer la demande
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
