"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { GuideLauncher, GuideReference } from "@/components/onboarding-wizard";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  CheckCircle2,
  Circle,
  ArrowRight,
  Sparkles,
  X,
} from "lucide-react";
import type { OnboardingProgress, OnboardingStep } from "@/actions/onboarding";

interface Props {
  progress: OnboardingProgress;
  societyId: string;
}

const changeEvent = "mygestia:checklist-change";

function subscribeStorage(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(changeEvent, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(changeEvent, onChange);
  };
}

function readDismissed(key: string, pending: string) {
  try {
    return window.localStorage.getItem(key) === pending ? "hidden" : "visible";
  } catch {
    return "visible";
  }
}

export function DashboardOnboarding({ progress, societyId }: Props) {
  if (!progress.allRequiredDone) return <OnboardingChecklist progress={progress} societyId={societyId} />;
  const sender = progress.steps.find(step => step.key === "sender_email" && step.optional);
  return <GuideReference key={societyId} societyId={societyId} sender={sender} />;
}

export function OnboardingChecklist({ progress, societyId }: Props) {
  if (progress.allRequiredDone) return null;
  const required = progress.steps.filter(step => !step.optional);
  const remaining = required.filter(step => !step.done);
  if (!remaining.length) return null;
  // Le nombre peut rester identique alors que les tâches à effectuer changent.
  const pending = remaining.map(step => step.key).sort().join(",");
  return <Checklist key={societyId + ":" + pending} progress={progress} societyId={societyId}
    pending={pending} required={required} remaining={remaining} />;
}

function Checklist({ progress, societyId, pending, required, remaining }: Props & {
  pending: string; required: OnboardingStep[]; remaining: OnboardingStep[];
}) {
  const key = "mygestia:onboarding:required:v2:" + societyId;
  const stored = useSyncExternalStore(
    subscribeStorage,
    () => readDismissed(key, pending),
    () => "ssr"
  );
  const [fallback, setFallback] = useState<boolean | null>(null);
  const [onlyRemaining, setOnlyRemaining] = useState(false);
  const optional = progress.steps.filter(step => step.optional);
  const next = remaining[0];

  function setHidden(hidden: boolean) {
    try {
      if (hidden) window.localStorage.setItem(key, pending);
      else window.localStorage.removeItem(key);
      setFallback(null);
      window.dispatchEvent(new Event(changeEvent));
    } catch {
      setFallback(hidden);
    }
  }

  if (stored === "ssr") return null;
  if (fallback ?? (stored === "hidden")) {
    return (
      <Button variant="outline" type="button" className="h-auto min-h-11 max-w-full whitespace-normal"
        onClick={() => setHidden(false)}>Revoir la prise en main · {progress.percent} %</Button>
    );
  }
  return (
    <Card className="min-w-0 rounded-xl border-0 shadow-brand">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2 text-base font-semibold">
              <Sparkles aria-hidden="true" className="h-4 w-4 shrink-0" />Prise en main
            </CardTitle>
            <p role="status" className="mt-1 text-sm">
              Étapes obligatoires · {progress.completed}/{progress.total} · {progress.percent} %
            </p>
          </div>
          <Button type="button" aria-label="Réduire la prise en main" variant="ghost" size="icon"
            onClick={() => setHidden(true)} className="h-11 w-11 shrink-0">
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div role="progressbar" aria-label="Progression des étapes obligatoires" aria-valuenow={progress.percent}
          aria-valuemin={0} aria-valuemax={100} aria-valuetext={progress.completed + " sur " + progress.total}
          className="mt-3 h-2 w-full overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-[var(--color-brand-blue)]" style={{ width: progress.percent + "%" }} />
        </div>
        <Link href={next.href} className="mt-2 block min-h-11 break-words py-2 text-sm font-medium underline">
          {remaining.length === 1 ? "Dernière étape" : "Prochaine étape"} · {next.title}
        </Link>
        <GuideLauncher societyId={societyId} completed={progress.completed} total={progress.total}
          needsLease={remaining.some(step => step.key === "first_lease")} />
      </CardHeader>
      <CardContent className="pt-0">
        <ProgressExplainer
          progress={progress} remaining={remaining} />
        {progress.completed > 0 && (
          <Button type="button" aria-pressed={onlyRemaining} variant="outline"
            className="h-auto min-h-11 max-w-full whitespace-normal" onClick={() => setOnlyRemaining(!onlyRemaining)}>
            {onlyRemaining ? "Voir toutes les étapes" : "Voir seulement les étapes restantes"} ({onlyRemaining ? required.length : remaining.length})
          </Button>
        )}
        <ul aria-label="Étapes obligatoires" className="divide-y">
          {(onlyRemaining ? remaining : required).map(step => <OnboardingRow key={step.key} step={step} />)}
        </ul>
        {optional.length > 0 && (
          <details className="mt-3 border-t">
            <summary className="cursor-pointer py-3 text-sm font-medium">
              Facultatif · {optional.filter(step => step.done).length}/{optional.length}
            </summary>
            <p className="text-sm text-muted-foreground">Ces réglages ne changent pas votre progression.</p>
            <ul aria-label="Réglages facultatifs">
              {optional.map(step => <OnboardingRow key={step.key} step={step} />)}
            </ul>
          </details>
        )}
        <GuideReference societyId={societyId} duringSetup />
      </CardContent>
    </Card>
  );
}

function OnboardingRow({ step }: { step: OnboardingStep }) {
  return (
    <li className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-3 min-w-0">
        {step.done ? (
          <CheckCircle2 className="h-5 w-5 shrink-0 text-success mt-0.5" />
        ) : (
          <Circle className="h-5 w-5 shrink-0 text-muted-foreground/40 mt-0.5" />
        )}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className={`text-sm font-medium ${step.done ? "text-muted-foreground line-through" : "text-foreground"}`}>
              <span className="sr-only">{step.done ? "Terminée · " : "À faire · "}</span>{step.title}
            </p>
            {step.optional && (
              <Badge variant="outline" className="text-xs">
                Optionnel
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">{step.description}</p>
        </div>
      </div>
      {!step.done && (
        <Button variant="outline" size="sm" className="h-auto min-h-11 max-w-full whitespace-normal gap-1.5 text-xs" asChild>
          <Link href={step.href} className="shrink-0">
            {step.ctaLabel}
            <ArrowRight className="h-3 w-3" />
          </Link>
        </Button>
      )}
    </li>
  );
}

const criteria: Record<OnboardingStep["key"], { label: string; rule: string; advice: string }> = {
  society_profile: {
    label: "Profil société",
    rule: "Le SIRET et l’adresse de contact doivent tous deux être renseignés.",
    advice: "Vérifiez les deux champs sur la fiche de la société active. Une valeur composée d’espaces est ignorée.",
  },
  first_lease: {
    label: "Bail en cours",
    rule: "Un bail en cours et non supprimé suffit. Un brouillon ou un bail terminé ne compte pas.",
    advice: "Vérifiez le statut du bail existant avant de créer une autre fiche.",
  },
  bank_account: {
    label: "Compte actif",
    rule: "Un compte actif, même saisi manuellement, suffit. Un compte archivé est exclu.",
    advice: "La connexion bancaire sert à synchroniser les opérations. Elle est indépendante de cette étape.",
  },
  first_invoice_sent: {
    label: "Facture envoyée",
    rule: "Une facture avec une date d’envoi est nécessaire. Les avoirs et les quittances sont exclus.",
    advice: "Vérifiez l’historique avant tout nouvel envoi. Un PDF généré seul ne valide pas cette étape.",
  },
  sender_email: {
    label: "Adresse expéditrice",
    rule: "Le réglage est terminé lorsque l’adresse expéditrice est vérifiée.",
    advice: "Cette adresse est distincte de l’adresse de contact du profil. Sa vérification est facultative.",
  },
};

function ProgressExplainer({ progress, remaining }: { progress: OnboardingProgress; remaining: OnboardingStep[] }) {
  const [key, setKey] = useState(remaining[0].key);
  const [simulated, setSimulated] = useState<OnboardingStep["key"][]>([]);
  const [goal, setGoal] = useState(progress.total);
  const [reference, setReference] = useState<typeof simulated | null>(null);
  const [removed, setRemoved] = useState<typeof simulated>([]);
  const summary = useRef<HTMLElement>(null);
  const step = progress.steps.find(item => item.key === key) ?? remaining[0];
  const info = criteria[step.key];
  const outstanding = remaining.filter(item => !simulated.includes(item.key));
  const count = progress.completed + simulated.length;
  const projected = count === progress.total ? 100 : Math.min(99, Math.round(100 * count / progress.total));
  const needed = Math.max(0, goal - count);
  const proposed = outstanding.slice(0, needed);
  const added = simulated.filter(id => !reference?.includes(id));
  const omitted = reference?.filter(id => !simulated.includes(id)) ?? [];
  const labels = (keys: typeof simulated) => keys.map(id => criteria[id].label).join(", ");
  function replaceChoice(choice: typeof simulated) {
    setRemoved([]);
    setSimulated(choice);
  }
  const control = "min-h-11 h-auto max-w-full whitespace-normal text-sm";
  return (
    <details className="mb-3 min-w-0 rounded-lg border px-3 text-sm">
      <summary ref={summary} className="cursor-pointer py-3 font-medium">Comprendre ma progression</summary>
      <div className="space-y-3 pb-3">
        <p>Chaque étape obligatoire compte une fois. Le tableau de bord vérifie les données de la société active.</p>
        <label className="block">Étape à examiner
          <select className="mt-1 block min-h-11 w-full rounded-md border bg-background p-2 text-base"
            value={step.key} onChange={event => {
              const selected = progress.steps.find(item => item.key === event.target.value);
              if (selected) setKey(selected.key);
            }}>
            {progress.steps.map(item => <option key={item.key} value={item.key}>{criteria[item.key].label}</option>)}
          </select>
        </label>
        <div aria-live="polite" className="space-y-2">
          <p className="font-medium">{step.done ? "Étape validée" : "Étape non validée"} · {step.optional ? "Hors calcul" : "Obligatoire"}</p>
          <p>{info.rule}</p>
          <p>{step.key === "society_profile" && !step.done ? step.description : info.advice}</p>
        </div>
        <fieldset className="min-w-0 rounded-md bg-muted/40 p-3">
          <legend className="font-medium">Simuler les prochaines étapes</legend>
          <p>Aucune donnée ne sera modifiée. Aucun message ne sera envoyé.</p>
          {remaining.map(item => (
            <label key={item.key} className="flex min-h-11 cursor-pointer items-center gap-2">
              <input type="checkbox" className="size-5 shrink-0" checked={simulated.includes(item.key)}
                onChange={event => {
                  const checked = event.target.checked;
                  setRemoved([]);
                  setSimulated(previous => checked ? [...previous, item.key] : previous.filter(id => id !== item.key));
                }} />
              {criteria[item.key].label}
            </label>
          ))}
          <div aria-live="polite" aria-atomic="true" className="space-y-1">
            <p>Actuellement · {progress.percent} %</p>
            <p className="font-semibold">Projection · {count}/{progress.total} · {projected} %</p>
            <p>{outstanding.length ? "Ensuite · " + criteria[outstanding[0].key].label :
              "Objectif atteint dans la simulation uniquement."}</p>
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            {outstanding.length > 0 && <Button type="button" className={control} variant="outline"
              onClick={() => setKey(outstanding[0].key)}>Examiner la suite</Button>}
            <Button type="button" className={control} variant="outline" disabled={!simulated.length}
              onClick={() => {
                setRemoved([...removed, simulated[simulated.length - 1]]);
                setSimulated(simulated.slice(0, -1));
              }}>Annuler le dernier ajout</Button>
            <Button type="button" className={control} variant="outline" disabled={!removed.length}
              onClick={() => {
                setSimulated([...simulated, removed[removed.length - 1]]);
                setRemoved(removed.slice(0, -1));
              }}>Rétablir le dernier ajout</Button>
          </div>
        </fieldset>
        <details className="rounded-md border p-3">
          <summary className="cursor-pointer py-3 font-medium">Comparer deux parcours</summary>
          <div className="space-y-3">
            <p>Choisissez un objectif fictif. Seules les obligations restantes sont proposées.</p>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Objectif de progression">
              {remaining.map((item, index) => {
                const target = progress.completed + index + 1;
                return <Button type="button" key={item.key} variant={target === goal ? "default" : "outline"}
                  className={control} aria-pressed={target === goal} onClick={() => setGoal(target)}>
                  {Math.round(target * 100 / progress.total)} %
                </Button>;
              })}
            </div>
            <div className="space-y-1" aria-live="polite">
              <p>Gain simulé · {projected - progress.percent} points de pourcentage</p>
              <p>{needed ? `Pour atteindre la cible · ${needed} ${needed === 1 ? "étape" : "étapes"}` :
                count === goal ? "Cible atteinte dans cet essai." : "Cible dépassée dans cet essai."}</p>
              {needed > 0 && <p>Suggestion dans l’ordre du tableau · {labels(proposed.map(item => item.key))}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" className={control} variant="outline" disabled={!needed}
                onClick={() => replaceChoice([...simulated, ...proposed.map(item => item.key)])}>
                Compléter jusqu’à la cible
              </Button>
              <Button type="button" className={control} variant="outline" disabled={!simulated.length}
                onClick={() => replaceChoice([])}>Décocher toutes les hypothèses</Button>
              <Button type="button" className={control} variant="outline" disabled={!simulated.length}
                onClick={() => setReference(simulated)}>{reference ? "Remplacer le parcours témoin" : "Garder ce parcours en mémoire"}</Button>
            </div>
            {reference && <>
              <div aria-live="polite" className="space-y-1 rounded-md bg-muted p-3">
                <p>Parcours témoin · {progress.completed + reference.length}/{progress.total} · {labels(reference)}</p>
                {!added.length && !omitted.length ? <p>Mêmes hypothèses.</p> : <>
                  {added.length === omitted.length && <p>Même progression avec des étapes différentes.</p>}
                  {added.length > 0 && <p>En plus · {labels(added)}</p>}
                  {omitted.length > 0 && <p>En moins · {labels(omitted)}</p>}
                </>}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" className={control}
                  onClick={() => replaceChoice(reference)}>Reprendre le parcours témoin</Button>
                <Button type="button" variant="outline" className={control}
                  onClick={() => setReference(null)}>Effacer le parcours témoin</Button>
              </div>
            </>}
            <p className="text-muted-foreground">Comparaison temporaire dans ce volet. Fermer et effacer la simulation supprime aussi le parcours témoin.</p>
          </div>
        </details>
        <Button type="button" className={control} variant="ghost" onClick={() => {
          setKey(remaining[0].key);
          setGoal(progress.total);
          setReference(null);
          replaceChoice([]);
          const comparison = summary.current?.parentElement?.querySelector("details");
          if (comparison) comparison.open = false;
          const panel = summary.current?.closest("details");
          if (panel) panel.open = false;
          summary.current?.focus();
        }}>Fermer et effacer la simulation</Button>
      </div>
    </details>
  );
}
