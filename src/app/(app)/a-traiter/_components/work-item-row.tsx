"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  AlertTriangle,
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
  members,
}: {
  societyId: string;
  item: WorkItemRowData;
  canAct: boolean;
  members: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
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
      setIgnoreOpen(false);
      setAssignOpen(false);
      setReason("");
      setAssigneeId("");
      window.dispatchEvent(new Event("work-queue:changed"));
      router.refresh();
    });
  }

  return (
    <div className="rounded-lg px-2 py-2.5 hover:bg-accent/30 transition-colors">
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

      {canAct && (
        <div className="flex items-center gap-2 mt-2 pl-10 flex-wrap">
          {item.personalStatus ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-xs"
              disabled={pending}
              onClick={() => run(() => setWorkItemState(societyId, { itemKey: item.itemKey, action: "reopen" }))}
            >
              <RotateCcw className="h-3 w-3 mr-1" />
              Rouvrir
            </Button>
          ) : (
            <>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 text-xs"
                disabled={pending}
                onClick={() => run(() => setWorkItemState(societyId, { itemKey: item.itemKey, action: "done" }))}
              >
                <Check className="h-3 w-3 mr-1" />
                Traité
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 text-xs"
                disabled={pending}
                onClick={() => setIgnoreOpen((v) => !v)}
              >
                <X className="h-3 w-3 mr-1" />
                Ignorer
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 text-xs"
                disabled={pending}
                onClick={() => setAssignOpen((v) => !v)}
              >
                <UserPlus className="h-3 w-3 mr-1" />
                Assigner
              </Button>
              {item.assignedToName && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs"
                  disabled={pending}
                  onClick={() => run(() => assignWorkItem(societyId, { itemKey: item.itemKey, expectedAssignmentId: item.assignmentId, assigneeId: null }))}
                >
                  Retirer l&apos;assignation
                </Button>
              )}
            </>
          )}
        </div>
      )}

      {canAct && ignoreOpen && (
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

      {canAct && assignOpen && (
        <div className="mt-2 pl-10 flex items-center gap-2 flex-wrap">
          <select
            aria-label="Responsable de la tâche"
            value={assigneeId}
            onChange={(e) => setAssigneeId(e.target.value)}
            className="h-8 max-w-full rounded-md border border-border bg-background px-2 text-sm"
          >
            <option value="">Choisir un membre…</option>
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
            disabled={pending || !assigneeId}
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
