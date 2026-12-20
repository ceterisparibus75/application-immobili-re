"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Loader2, Sparkles } from "lucide-react";
import { useSociety } from "@/providers/society-provider";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { getSocietyAiSetting, setSocietyAiEnabled } from "@/actions/society-ai";

/**
 * Interrupteur « Intelligence artificielle » de la société active (décision du
 * 20/12/2026) : désactivé, aucune donnée de la société ne part vers un fournisseur
 * d'IA, lecture automatique des documents comprise.
 */
export function AiSettingsCard() {
  const { activeSociety } = useSociety();
  const societyId = activeSociety?.id ?? null;
  const confirm = useConfirm();
  const [state, setState] = useState<{ enabled: boolean; canEdit: boolean } | null>(null);
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    // Changement de société : le réglage de la précédente ne reste jamais affiché.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState(null);
    if (!societyId) return;
    let cancelled = false;
    void getSocietyAiSetting(societyId).then((res) => {
      if (!cancelled && res.success && res.data) setState(res.data);
    });
    return () => {
      cancelled = true;
    };
  }, [societyId]);

  if (!societyId || !state) return null;

  async function handleToggle(next: boolean) {
    if (!societyId) return;
    if (!next) {
      const ok = await confirm({
        title: "Désactiver l'intelligence artificielle ?",
        description:
          "Plus aucune donnée de la société ne sera envoyée à un fournisseur d'IA : les documents déposés ne seront plus lus automatiquement, et l'assistant, les imports par IA, la prédiction des impayés et l'évaluation seront indisponibles.",
        confirmLabel: "Désactiver",
      });
      if (!ok) return;
    }
    startTransition(async () => {
      const res = await setSocietyAiEnabled(societyId, next);
      if (res.success) {
        setState((s) => (s ? { ...s, enabled: next } : s));
        toast.success(next ? "Intelligence artificielle activée" : "Intelligence artificielle désactivée");
      } else {
        toast.error(res.error ?? "Erreur");
      }
    });
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-highlight-soft">
              <Sparkles className="h-4 w-4 text-highlight" />
            </div>
            <div>
              <CardTitle>Intelligence artificielle</CardTitle>
              <CardDescription className="mt-1">
                Lecture automatique des documents déposés, assistant, imports et analyses par IA pour la société
                « {activeSociety?.name} ». Les données concernées sont envoyées à Anthropic (et à OpenAI pour
                l&apos;évaluation, s&apos;il est activé).
              </CardDescription>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0 pt-1">
            {isPending && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
            <Switch
              id="ai-enabled-toggle"
              checked={state.enabled}
              onCheckedChange={(v) => void handleToggle(v)}
              disabled={isPending || !state.canEdit}
              aria-label="Activer l'intelligence artificielle pour la société"
            />
          </div>
        </div>
      </CardHeader>
      <CardContent className="pt-0">
        <p className="text-xs text-muted-foreground">
          {state.enabled
            ? "Activée."
            : "Désactivée : aucune donnée de la société n'est envoyée à un fournisseur d'IA."}
          {!state.canEdit && " Seul un administrateur de la société peut modifier ce réglage."}
        </p>
      </CardContent>
    </Card>
  );
}
