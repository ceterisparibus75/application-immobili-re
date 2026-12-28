"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  AlertTriangle,
  Ellipsis,
  Landmark,
  Receipt,
  FileWarning,
  Shield,
  Mail,
  MailWarning,
  Calendar,
  Check,
  FileText,
  MessageSquare,
  RotateCcw,
  TrendingUp,
  UserPlus,
  UserSearch,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { assignWorkItem, setWorkItemState } from "@/actions/work-items";
import type { WorkItemType, WorkItemUrgency } from "@/lib/work-queue";

export interface WorkItemRowData {
  itemKey: string;
  type: WorkItemType;
  typeLabel: string;
  title: string;
  subtitle: string;
  href: string;
  urgency: WorkItemUrgency;
  dueLabel: string | null;
  dueTone: "danger" | "warning" | "neutral";
  amountLabel: string | null;
  personalStatus: "DONE" | "IGNORED" | null;
  personalReason: string | null;
  assignmentId: string | null;
  assignedToName: string | null;
  assignedToMe: boolean;
}

const ACTION_LABEL: Record<WorkItemType, string> = {
  invoice_overdue: "Relancer ou encaisser",
  invoice_draft: "Vérifier et valider",
  invoice_send: "Préparer l’envoi",
  invoice_delivery: "Vérifier et renvoyer",
  bank_reconcile: "Rapprocher",
  charge_review: "Contrôler le décompte",
  gdpr_request: "Traiter la demande",
  import_property: "Reprendre l’import",
  import_contact: "Reprendre l’import",
  import_tenant: "Reprendre l’import",
  import_journal: "Reprendre l’import",
  rent_revision: "Examiner la révision",
  lease_expiring: "Gérer le bail",
  diagnostic_expiring: "Ajouter le diagnostic",
  ticket_open: "Répondre au ticket",
  candidate_active: "Examiner la candidature",
};

const TYPE_ICONS: Record<WorkItemType, React.ElementType> = {
  invoice_overdue: AlertTriangle,
  invoice_draft: FileText,
  invoice_send: Mail,
  invoice_delivery: MailWarning,
  bank_reconcile: Landmark,
  charge_review: Receipt,
  gdpr_request: Shield,
  import_property: FileWarning,
  import_contact: FileWarning,
  import_tenant: FileWarning,
  import_journal: FileWarning,
  rent_revision: TrendingUp,
  lease_expiring: Calendar,
  diagnostic_expiring: FileText,
  ticket_open: MessageSquare,
  candidate_active: UserSearch,
};

const URGENCY_ICON_STYLE: Record<WorkItemUrgency, string> = {
  urgent: "bg-danger-soft text-danger",
  action: "bg-warning-soft text-warning",
  info: "bg-info-soft text-info",
};

const DUE_TONE_STYLE = {
  danger: "bg-danger-soft text-danger",
  warning: "bg-warning-soft text-warning",
  neutral: "bg-muted text-muted-foreground",
} as const;

export function WorkItemRow({
  societyId,
  item,
  canAct,
  actionHref,
  actionLabel,
  members,
}: {
  societyId: string;
  item: WorkItemRowData;
  canAct: boolean;
  actionHref?: string;
  actionLabel?: string;
  members: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [ignoreOpen, setIgnoreOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [assignOpen, setAssignOpen] = useState(false);
  const [assigneeId, setAssigneeId] = useState<string>("");

  const Icon = TYPE_ICONS[item.type];

  function run(action: () => Promise<{ success: boolean; error?: string }>) {
    setError(null);
    startTransition(async () => {
      const result = await action().catch(() => ({
        success: false,
        error: "Réponse indisponible. Rechargez la page pour vérifier le résultat.",
      }));
      if (!result.success) {
        setError(result.error ?? "Erreur inattendue");
        return;
      }
      setMore(false);
      setIgnoreOpen(false);
      setAssignOpen(false);
      setReason("");
      setAssigneeId("");
      window.dispatchEvent(new Event("work-queue:changed"));
      router.refresh();
    });
  }

  return (
    <div data-queue-editing={ignoreOpen || assignOpen || pending || undefined} className="rounded-lg px-2 py-2.5 hover:bg-accent/30 transition-colors">
      <div className="flex flex-wrap items-center gap-3">
        <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${URGENCY_ICON_STYLE[item.urgency]}`}>
          <Icon className="h-3.5 w-3.5" />
        </div>

        <div className="min-w-0 flex-1 basis-44">
          <Link href={item.href} className="font-medium text-sm truncate block hover:underline">
            {item.title}
          </Link>
          <p className="text-xs text-muted-foreground break-words">{item.subtitle}</p>
          {item.personalStatus === "IGNORED" && item.personalReason && (
            <p className="text-xs text-muted-foreground italic break-words">
              Motif : {item.personalReason}
            </p>
          )}
        </div>

        <div className="flex max-w-full items-center gap-1.5 flex-wrap sm:ml-auto sm:justify-end">
          <span className="inline-flex text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
            {item.typeLabel}
          </span>
          {item.dueLabel && (
            <span className={`inline-flex text-xs font-semibold px-2 py-0.5 rounded-full ${DUE_TONE_STYLE[item.dueTone]}`}>
              {item.dueLabel}
            </span>
          )}
          {item.amountLabel && (
            <span className="inline-flex text-xs font-semibold px-2 py-0.5 rounded-full bg-danger-soft text-danger">
              {item.amountLabel}
            </span>
          )}
          {item.assignedToName && (
            <span className="inline-flex text-xs px-2 py-0.5 rounded-full bg-info-soft text-info">
              {item.assignedToMe ? "Assigné à moi" : `Assigné à ${item.assignedToName}`}
            </span>
          )}
          {item.personalStatus === "DONE" && (
            <span className="inline-flex text-xs px-2 py-0.5 rounded-full bg-success-soft text-success">
              Traité
            </span>
          )}
          {item.personalStatus === "IGNORED" && (
            <span className="inline-flex text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
              Ignoré
            </span>
          )}
        </div>
      </div>

      {(canAct || actionHref) && (
        <div className="flex items-center gap-2 mt-2 sm:pl-10 flex-wrap">
          {item.personalStatus ? (
            <Button variant="ghost" size="sm" className="h-8 text-xs" disabled={pending}
              onClick={() => run(() => setWorkItemState(societyId, { itemKey: item.itemKey, action: "reopen" }))}>
              <RotateCcw className="size-3" /> Rouvrir
            </Button>
          ) : (
            <>
              {actionHref && <Button asChild size="sm" className="h-8 text-xs">
                <Link replace scroll={false} prefetch={false} href={actionHref}>
                  {actionLabel ?? ACTION_LABEL[item.type]}
                </Link>
              </Button>}
              {canAct && <>
                <Button variant="outline" size="sm" className="h-8 text-xs" disabled={pending}
                  aria-expanded={assignOpen} onClick={() => { setAssignOpen(!assignOpen); setMore(false); setIgnoreOpen(false); }}>
                  <UserPlus className="size-3.5" /> {item.assignedToName ? "Réassigner" : "Assigner"}
                </Button>
                <Button variant="ghost" size="sm" className="h-8 w-8 text-muted-foreground" disabled={pending}
                  aria-label="Autres options de suivi" aria-expanded={more}
                  onClick={() => { setMore(!more); setAssignOpen(false); setIgnoreOpen(false); }}>
                  <Ellipsis className="size-4" />
                </Button>
              </>}
            </>
          )}
        </div>
      )}
      {canAct && more && !item.personalStatus && <div className="mt-2 flex flex-wrap gap-2 sm:pl-10">
        <Button variant="ghost" size="sm" disabled={pending}
          onClick={() => run(() => setWorkItemState(societyId, { itemKey: item.itemKey, action: "done" }))}>
          <Check className="size-3" /> Déjà traité
        </Button>
        <Button variant="ghost" size="sm" disabled={pending} onClick={() => setIgnoreOpen(!ignoreOpen)}>
          <X className="size-3" /> Ignorer
        </Button>
        {item.assignedToName && <Button variant="ghost" size="sm" disabled={pending}
          onClick={() => run(() => assignWorkItem(societyId, { itemKey: item.itemKey, expectedAssignmentId: item.assignmentId, assigneeId: null }))}>
          Retirer l’assignation
        </Button>}
      </div>}

      {canAct && !item.personalStatus && ignoreOpen && (
        <div className="mt-2 pl-10 flex items-center gap-2 flex-wrap">
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            aria-label="Motif pour ignorer la tâche"
            placeholder="Motif (requis)"
            maxLength={500}
            className="h-8 max-w-full w-64 rounded-md border border-border bg-background px-2 text-sm"
          />
          <Button
            variant="outline"
            size="sm"
            className="h-8 text-xs"
            disabled={pending || !reason.trim()}
            onClick={() =>
              run(() =>
                setWorkItemState(societyId, {
                  itemKey: item.itemKey,
                  action: "ignore",
                  reason: reason.trim(),
                }),
              )
            }
          >
            Confirmer
          </Button>
          <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => setIgnoreOpen(false)}>
            Annuler
          </Button>
        </div>
      )}

      {canAct && !item.personalStatus && assignOpen && (
        <div className="mt-2 pl-10 flex items-center gap-2 flex-wrap">
          <select
            aria-label="Responsable de la tâche"
            value={assigneeId}
            onChange={(e) => setAssigneeId(e.target.value)}
            className="h-8 max-w-full rounded-md border border-border bg-background px-2 text-sm"
          >
            <option value="">{members.length ? "Choisir un membre…" : "Aucun membre habilité"}</option>
            {members.map((member) => (
              <option key={member.id} value={member.id}>
                {member.name}
              </option>
            ))}
          </select>
          <Button
            variant="outline"
            size="sm"
            className="h-8 text-xs"
            disabled={pending || !members.some(member => member.id === assigneeId)}
            onClick={() =>
              run(() => assignWorkItem(societyId, { itemKey: item.itemKey, expectedAssignmentId: item.assignmentId, assigneeId }))
            }
          >
            Confirmer
          </Button>
          <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => setAssignOpen(false)}>
            Annuler
          </Button>
        </div>
      )}

      {error && <p role="alert" className="mt-1 pl-10 text-xs text-danger">{error}</p>}
    </div>
  );
}
