"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, Send, X } from "lucide-react";
import { approveBudget, rejectBudget, submitBudget } from "@/actions/copropriete";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { useSociety } from "@/providers/society-provider";

/** Assemblée proposée au choix (dates sérialisées par la page serveur). */
export interface BudgetDecisionAssembly {
  id: string;
  title: string;
  /** Date de la séance, ISO. */
  date: string;
  status: string;
}

// Même hiérarchie que les gardes serveur (l'autorisation reste vérifiée par l'action).
const ROLE_RANK: Record<string, number> = {
  SUPER_ADMIN: 50,
  ADMIN_SOCIETE: 40,
  GESTIONNAIRE: 30,
  COMPTABLE: 20,
  LECTURE: 10,
};

function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" });
}

/**
 * Soumission (gestionnaire), approbation et rejet (administrateur) d'un budget
 * de copropriété. Les règles (transitions, assemblée tenue, réapprobation après
 * rejet) sont appliquées par le serveur ; ses messages s'affichent tels quels.
 */
export function BudgetDecisionButtons({
  budgetId,
  year,
  status,
  assemblies,
}: {
  budgetId: string;
  year: number;
  status: string;
  assemblies: BudgetDecisionAssembly[];
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const { activeSociety } = useSociety();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [assemblyId, setAssemblyId] = useState("");

  const rank = ROLE_RANK[activeSociety?.role ?? ""] ?? 0;
  const canSubmit = status === "DRAFT" && rank >= ROLE_RANK.GESTIONNAIRE;
  const isAdmin = rank >= ROLE_RANK.ADMIN_SOCIETE;
  const canApprove = isAdmin && ["DRAFT", "SUBMITTED", "REJECTED"].includes(status);
  const canReject = isAdmin && ["DRAFT", "SUBMITTED"].includes(status);
  if (!activeSociety || (!canSubmit && !canApprove && !canReject)) return null;

  const options = assemblies
    .filter((a) => a.status !== "CANCELLED")
    .map((a) => ({ value: a.id, label: `${a.title} — ${formatDay(a.date)}` }));
  const chosen = assemblies.find((a) => a.id === assemblyId);

  async function run(kind: "SUBMITTED" | "APPROVED" | "REJECTED") {
    if (!activeSociety) return;
    setError("");
    if (kind === "APPROVED" && status === "REJECTED" && !assemblyId) {
      setError("Le budget a été rejeté : choisissez l'assemblée générale, tenue depuis le rejet, qui l'a approuvé.");
      return;
    }
    const by = chosen ? ` par l'assemblée « ${chosen.title} » du ${formatDay(chosen.date)}` : "";
    const ok = await confirm(
      kind === "SUBMITTED"
        ? {
            title: `Soumettre le budget ${year} ?`,
            description: "Le budget sera présenté au vote de l'assemblée générale. Il pourra ensuite être approuvé ou rejeté.",
            confirmLabel: "Soumettre",
          }
        : kind === "APPROVED"
          ? {
              title: `Approuver le budget ${year} ?`,
              description: `L'approbation${by} sera enregistrée dans l'historique des décisions. Un budget approuvé ne peut plus être modifié.`,
              confirmLabel: "Approuver",
            }
          : {
              title: `Rejeter le budget ${year} ?`,
              description: `Le rejet${by} sera enregistré dans l'historique des décisions. Une nouvelle approbation exigera une assemblée tenue après celle-ci.`,
              confirmLabel: "Rejeter",
              destructive: true,
            },
    );
    if (!ok) return;

    startTransition(async () => {
      const id = assemblyId || undefined;
      const result =
        kind === "SUBMITTED"
          ? await submitBudget(activeSociety.id, budgetId)
          : kind === "APPROVED"
            ? await approveBudget(activeSociety.id, budgetId, id)
            : await rejectBudget(activeSociety.id, budgetId, id);
      if (result.success) {
        setAssemblyId("");
        router.refresh();
      } else {
        setError(result.error ?? "La décision n'a pas pu être enregistrée.");
      }
    });
  }

  return (
    <div className="mt-3 border-t pt-3 space-y-2">
      {(canApprove || canReject) && (
        <div className="space-y-1">
          <label htmlFor={`assembly-${budgetId}`} className="text-xs font-medium text-muted-foreground">
            Assemblée générale qui a décidé
          </label>
          <NativeSelect
            id={`assembly-${budgetId}`}
            value={assemblyId}
            onChange={(e) => setAssemblyId(e.target.value)}
            options={[{ value: "", label: "Aucune assemblée choisie" }, ...options]}
            disabled={isPending}
            className="max-w-md"
          />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {canSubmit && (
          <Button size="sm" variant="outline" onClick={() => run("SUBMITTED")} disabled={isPending}>
            {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            Soumettre
          </Button>
        )}
        {canApprove && (
          <Button size="sm" onClick={() => run("APPROVED")} disabled={isPending}>
            {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
            Approuver
          </Button>
        )}
        {canReject && (
          <Button size="sm" variant="destructive" onClick={() => run("REJECTED")} disabled={isPending}>
            {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" />}
            Rejeter
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
