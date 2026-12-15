"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Building2,
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  FileCode2,
  Loader2,
  MoreHorizontal,
  ReceiptText,
  RefreshCw,
  Send,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { deleteDraftInvoice, duplicateInvoiceAsDraft, refreshDraftInvoice } from "@/actions/invoice";
import { submitInvoice } from "@/actions/einvoicing";
import { createInvoicePaymentLink } from "@/actions/tenant-payment";
import { LinkBuildingButton } from "./link-building-button";

interface Building {
  id: string;
  name: string;
  addressLine1: string;
  postalCode: string;
  city: string;
}

/**
 * Menu « Plus » de la fiche facture : actions secondaires.
 *
 * Chaque action n'apparaît que si sa condition (calculée par la page serveur)
 * est remplie : le menu reprend exactement les conditions des anciens boutons.
 * Le menu Radix est accessible au clavier (Entrée/Espace pour ouvrir, flèches,
 * Échap) et utilisable au doigt sur mobile. Les dialogues (rattachement,
 * suppression) sont rendus hors du menu pour survivre à sa fermeture.
 */
export interface InvoiceMoreActionsProps {
  invoiceId: string;
  societyId: string;
  /** Téléchargement Factur-X (facture finalisée). */
  showFacturX: boolean;
  /** Transmission à la plateforme agréée (facturation électronique configurée + facture finalisée). */
  einvoice: null | {
    alreadySubmitted: boolean;
    flowId: string | null;
    missingSiret: boolean;
    missingEmail: boolean;
  };
  /** Rattachement à un immeuble (facture hors bail). */
  linkBuilding: null | { buildings: Building[]; currentBuildingId: string | null };
  /** Lien de paiement Stripe (société connectée, facture émise non payée, hors avoir). */
  paymentLink: null | { initialUrl: string | null };
  showDuplicate: boolean;
  showCreditNote: boolean;
  showRefreshDraft: boolean;
  showDeleteDraft: boolean;
}

export function hasMoreInvoiceActions(p: Omit<InvoiceMoreActionsProps, "invoiceId" | "societyId">): boolean {
  return (
    p.showFacturX ||
    p.einvoice !== null ||
    p.linkBuilding !== null ||
    p.paymentLink !== null ||
    p.showDuplicate ||
    p.showCreditNote ||
    p.showRefreshDraft ||
    p.showDeleteDraft
  );
}

type EinvoiceState = "idle" | "success" | "error";

export function InvoiceMoreActionsMenu(props: InvoiceMoreActionsProps) {
  const { invoiceId, societyId, einvoice, linkBuilding, paymentLink } = props;
  const router = useRouter();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [paymentUrl, setPaymentUrl] = useState<string | null>(paymentLink?.initialUrl ?? null);
  const [einvoiceState, setEinvoiceState] = useState<EinvoiceState>(
    einvoice?.alreadySubmitted ? "success" : "idle",
  );
  const [flowId, setFlowId] = useState<string | null>(einvoice?.flowId ?? null);

  if (!hasMoreInvoiceActions(props)) return null;

  async function run(key: string, fn: () => Promise<void>) {
    if (busy) return;
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Erreur inattendue");
    } finally {
      setBusy(null);
    }
  }

  const handleDuplicate = () =>
    run("duplicate", async () => {
      const result = await duplicateInvoiceAsDraft(societyId, invoiceId);
      if (result.success && result.data) {
        toast.success("Brouillon créé — vous pouvez le modifier avant validation");
        router.push(`/facturation/${result.data.id}`);
      } else {
        toast.error(result.error ?? "Erreur lors de la duplication");
      }
    });

  const handleRefresh = () =>
    run("refresh", async () => {
      const result = await refreshDraftInvoice(societyId, invoiceId);
      if (result.success) {
        toast.success("Brouillon actualisé avec les paramètres du bail");
        router.refresh();
      } else {
        toast.error(result.error ?? "Erreur lors de l'actualisation");
      }
    });

  const handleDelete = async () => {
    const ok = await confirm({
      title: "Supprimer ce brouillon ?",
      description:
        "Cette action est irréversible. Le brouillon sera définitivement supprimé et ne pourra pas être récupéré.",
      confirmLabel: "Supprimer définitivement",
      destructive: true,
    });
    if (!ok) return;
    await run("delete", async () => {
      const result = await deleteDraftInvoice(societyId, invoiceId);
      if (result.success) {
        toast.success("Brouillon supprimé");
        router.push("/facturation");
      } else {
        toast.error(result.error ?? "Erreur lors de la suppression");
      }
    });
  };

  const handlePaymentLink = () =>
    run("payment", async () => {
      const res = await createInvoicePaymentLink(societyId, invoiceId);
      if (res.success && res.data?.url) {
        setPaymentUrl(res.data.url);
        toast.success("Lien de paiement généré");
      } else {
        toast.error(res.error ?? "Erreur");
      }
    });

  const handleCopyPaymentLink = async () => {
    if (!paymentUrl) return;
    try {
      await navigator.clipboard.writeText(paymentUrl);
      toast.success("Lien de paiement copié");
    } catch {
      toast.error("Impossible de copier");
    }
  };

  const handleSubmitEInvoice = () =>
    run("einvoice", async () => {
      const result = await submitInvoice(societyId, invoiceId);
      if (result.success && result.data) {
        setEinvoiceState("success");
        setFlowId(result.data.flowId);
        toast.success("Facture transmise à la plateforme agréée", {
          description: `ID de flux : ${result.data.flowId}`,
        });
      } else {
        setEinvoiceState("error");
        toast.error("Échec de transmission à la plateforme agréée", {
          description: result.error ?? "Erreur inconnue",
        });
      }
    });

  const einvoiceWarning =
    einvoice && (einvoice.missingSiret || einvoice.missingEmail)
      ? `${[einvoice.missingSiret && "SIRET", einvoice.missingEmail && "email"].filter(Boolean).join(" et ")} manquant${
          einvoice.missingSiret && einvoice.missingEmail ? "s" : ""
        } dans les paramètres société`
      : null;

  const hasDocumentGroup = props.showFacturX || einvoice !== null;
  const hasManageGroup =
    linkBuilding !== null || paymentLink !== null || props.showDuplicate || props.showCreditNote || props.showRefreshDraft;

  return (
    <>
      {/* modal={false} : évite que le verrou de pointeur du menu reste posé
          sur la page quand un dialogue (rattachement, suppression) s'ouvre. */}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" aria-label="Plus d'actions sur la facture" disabled={busy !== null}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <MoreHorizontal className="h-4 w-4" />}
            Plus
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72 max-w-[calc(100vw-2rem)]">
          {hasDocumentGroup && <DropdownMenuLabel>Documents</DropdownMenuLabel>}
          {props.showFacturX && (
            <DropdownMenuItem asChild>
              <a
                href={`/api/invoices/${invoiceId}/facturx`}
                download
                title="Télécharger au format Factur-X (PDF/A-3b + XML CII, conforme facturation électronique B2B)"
              >
                <FileCode2 />
                Télécharger en Factur-X
              </a>
            </DropdownMenuItem>
          )}
          {einvoice && einvoiceState === "success" && (
            <DropdownMenuItem disabled title={flowId ? `ID de flux : ${flowId}` : undefined}>
              <CheckCircle2 className="text-green-600" />
              Transmise à la plateforme agréée
            </DropdownMenuItem>
          )}
          {einvoice && einvoiceState !== "success" && (
            <DropdownMenuItem onSelect={handleSubmitEInvoice}>
              <Send />
              <span className="flex flex-col">
                <span>{einvoiceState === "error" ? "Réessayer la transmission" : "Transmettre à la plateforme agréée"}</span>
                {einvoiceWarning && <span className="text-xs text-amber-700 dark:text-amber-300">{einvoiceWarning}</span>}
              </span>
            </DropdownMenuItem>
          )}

          {hasDocumentGroup && hasManageGroup && <DropdownMenuSeparator />}

          {props.showRefreshDraft && (
            <DropdownMenuItem onSelect={handleRefresh}>
              <RefreshCw />
              Actualiser depuis le bail
            </DropdownMenuItem>
          )}
          {linkBuilding && (
            <DropdownMenuItem onSelect={() => setLinkOpen(true)}>
              <Building2 />
              {linkBuilding.currentBuildingId ? "Changer l'immeuble" : "Rattacher à un immeuble"}
            </DropdownMenuItem>
          )}
          {paymentLink && !paymentUrl && (
            <DropdownMenuItem onSelect={handlePaymentLink}>
              <CreditCard />
              Générer un lien de paiement
            </DropdownMenuItem>
          )}
          {paymentLink && paymentUrl && (
            <>
              <DropdownMenuItem asChild>
                <a href={paymentUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink />
                  Ouvrir le lien de paiement
                </a>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={handleCopyPaymentLink}>
                <Copy />
                Copier le lien de paiement
              </DropdownMenuItem>
            </>
          )}
          {props.showDuplicate && (
            <DropdownMenuItem onSelect={handleDuplicate} title="Créer un brouillon identique à cette facture">
              <Copy />
              Dupliquer en brouillon
            </DropdownMenuItem>
          )}
          {props.showCreditNote && (
            <DropdownMenuItem asChild>
              <Link href={`/facturation/${invoiceId}/avoir`}>
                <ReceiptText />
                Émettre un avoir
              </Link>
            </DropdownMenuItem>
          )}

          {props.showDeleteDraft && (
            <>
              {(hasDocumentGroup || hasManageGroup) && <DropdownMenuSeparator />}
              <DropdownMenuItem onSelect={handleDelete} className="text-destructive focus:text-destructive">
                <Trash2 />
                Supprimer le brouillon
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {linkBuilding && (
        <LinkBuildingButton
          invoiceId={invoiceId}
          societyId={societyId}
          buildings={linkBuilding.buildings}
          currentBuildingId={linkBuilding.currentBuildingId}
          open={linkOpen}
          onOpenChange={setLinkOpen}
          hideTrigger
        />
      )}
    </>
  );
}
