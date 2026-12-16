"use client";

import { useState, useCallback, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { useSociety } from "@/providers/society-provider";
import { Button } from "@/components/ui/button";
import { ProgressSteps } from "@/components/ui/progress-steps";
import { toast } from "sonner";
import {
  Building2,
  Home,
  Users,
  FileText,
  ArrowRight,
  ArrowLeft,
  Sparkles,
  X,
  CheckCircle2,
  Rocket,
} from "lucide-react";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface WizardStep {
  id: string;
  title: string;
  description: string;
  icon: React.ElementType;
  tips: string[];
  href: string;
  /** Libellé du choix « saisie progressive » quand l'étape ouvre le guide. */
  manualStartHint: string;
  /** Emplacement dans le menu (6 rubriques du 14/12/2026), ex. « Patrimoine › Immeubles ». */
  menuPath: string;
}

const WIZARD_STEPS: WizardStep[] = [
  {
    id: "society",
    title: "Créez votre société",
    description:
      "Choisissez votre mode de démarrage : démo réaliste, import d'un bail PDF ou saisie progressive. Chaque patrimoine reste ensuite structuré par société (SCI, SARL, nom propre…).",
    icon: Building2,
    tips: [
      "Utilisez la démo pour comprendre le produit avant de saisir vos vraies données",
      "Importez un bail PDF si vous voulez reprendre rapidement l'existant",
      "Créez d'abord la société si vous préférez une saisie contrôlée",
    ],
    href: "/societes/nouvelle",
    menuPath: "Patrimoine › Sociétés",
    manualStartHint: "Créez la première société puis complétez le socle.",
  },
  {
    id: "building",
    title: "Ajoutez votre premier immeuble",
    description:
      "Un immeuble regroupe vos lots (appartements, bureaux, commerces). Vous pourrez y rattacher des diagnostics, des maintenances et des documents.",
    icon: Home,
    tips: [
      "Indiquez l'adresse complète de l'immeuble",
      "Précisez le nombre d'étages et le type (résidentiel, commercial, mixte)",
      "Ajoutez une photo de façade pour l'identifier facilement",
    ],
    href: "/patrimoine/immeubles/nouveau",
    menuPath: "Patrimoine › Immeubles",
    manualStartHint: "Ajoutez votre premier immeuble puis complétez le socle.",
  },
  {
    id: "lot",
    title: "Créez un lot",
    description:
      "Le lot est l'unité locative : un appartement, un bureau, un parking… Chaque lot a sa surface, son loyer de référence et ses charges.",
    icon: Building2,
    tips: [
      "Donnez un libellé clair (ex : « Apt 3B — T2 — 2e étage »)",
      "Renseignez la surface et le loyer hors charges",
      "Le lot sera disponible pour y créer un bail",
    ],
    href: "/patrimoine",
    menuPath: "Patrimoine › Lots",
    manualStartHint: "Créez votre premier lot puis complétez le socle.",
  },
  {
    id: "tenant",
    title: "Ajoutez un locataire",
    description:
      "Renseignez les coordonnées du locataire : nom, email, téléphone. Vous pourrez ensuite lui associer un bail et lui envoyer ses factures.",
    icon: Users,
    tips: [
      "L'email est utilisé pour les relances et le portail locataire",
      "Ajoutez un garant si nécessaire",
      "Les pièces d'identité peuvent être importées plus tard",
    ],
    href: "/locataires/nouveau",
    menuPath: "Locatif › Locataires",
    manualStartHint: "Ajoutez votre premier locataire puis complétez le socle.",
  },
  {
    id: "lease",
    title: "Configurez le bail",
    description:
      "Le bail associe un locataire à un lot. Il définit les dates, le loyer, les charges et l'indice de révision. C'est lui qui déclenche la facturation automatique.",
    icon: FileText,
    tips: [
      "Sélectionnez le lot et le locataire créés aux étapes précédentes",
      "Indiquez les dates de début et de fin du bail",
      "Choisissez l'indice de révision (IRL, ILC, ILAT…)",
      "La facturation se déclenchera automatiquement",
    ],
    href: "/baux/nouveau/complet",
    menuPath: "Locatif › Baux",
    manualStartHint: "Créez votre premier bail.",
  },
];

/**
 * Étapes affichées : la création de société n'a de sens que si l'utilisateur
 * n'en a encore aucune (le guide ne s'ouvre qu'avec une société active, mais
 * la règle reste explicite ici).
 */
export function getWizardSteps(hasSociety: boolean): WizardStep[] {
  return hasSociety ? WIZARD_STEPS.filter((s) => s.id !== "society") : WIZARD_STEPS;
}

const ONBOARDING_STORAGE_EVENT = "mygestia-onboarding-change";

/** Fermeture définitive du guide (« Passer le guide », croix, dernière étape). */
function dismissedKey(societyId: string) {
  return `onboarding-wizard-seen-${societyId}`;
}
/** Mise en pause pour la session : l'utilisateur est parti faire une étape. */
function pausedKey(societyId: string) {
  return `onboarding-wizard-paused-${societyId}`;
}
/** Étape à laquelle reprendre le guide à la prochaine session. */
function stepKey(societyId: string) {
  return `onboarding-wizard-step-${societyId}`;
}

function subscribeToOnboardingVisibility(onStoreChange: () => void) {
  window.addEventListener("storage", onStoreChange);
  window.addEventListener(ONBOARDING_STORAGE_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(ONBOARDING_STORAGE_EVENT, onStoreChange);
  };
}

function getOnboardingVisibilitySnapshot(activeSocietyId: string | null) {
  if (!activeSocietyId) return false;
  if (localStorage.getItem(dismissedKey(activeSocietyId))) return false;
  return !sessionStorage.getItem(pausedKey(activeSocietyId));
}

function readSavedStep(activeSocietyId: string | null, stepCount: number): number {
  if (typeof window === "undefined" || !activeSocietyId) return 0;
  const saved = Number(localStorage.getItem(stepKey(activeSocietyId)));
  return Number.isInteger(saved) && saved >= 0 && saved < stepCount ? saved : 0;
}

function getServerOnboardingVisibilitySnapshot() {
  return false;
}

function notifyOnboardingVisibilityChange() {
  window.dispatchEvent(new Event(ONBOARDING_STORAGE_EVENT));
}

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

export function OnboardingWizard() {
  const router = useRouter();
  const { activeSociety } = useSociety();
  const activeSocietyId = activeSociety?.id ?? null;
  const steps = getWizardSteps(activeSocietyId !== null);
  const [currentStep, setCurrentStep] = useState(() => readSavedStep(activeSocietyId, steps.length));
  const getVisibilitySnapshot = useCallback(
    () => getOnboardingVisibilitySnapshot(activeSocietyId),
    [activeSocietyId]
  );
  const visible = useSyncExternalStore(
    subscribeToOnboardingVisibility,
    getVisibilitySnapshot,
    getServerOnboardingVisibilitySnapshot
  );

  const dismiss = useCallback(() => {
    if (!activeSocietyId) return;
    localStorage.setItem(dismissedKey(activeSocietyId), "true");
    localStorage.removeItem(stepKey(activeSocietyId));
    notifyOnboardingVisibilityChange();
  }, [activeSocietyId]);

  /**
   * Ouvre la page d'une étape sans fermer le guide pour de bon : il se met en
   * pause pour la session et reprendra à l'étape suivante à la prochaine.
   */
  const goToStep = useCallback((href: string, stepIndex: number) => {
    if (!activeSocietyId) return;
    router.push(href);
    const next = Math.min(stepIndex + 1, steps.length - 1);
    localStorage.setItem(stepKey(activeSocietyId), String(next));
    sessionStorage.setItem(pausedKey(activeSocietyId), "true");
    notifyOnboardingVisibilityChange();
  }, [router, activeSocietyId, steps.length]);

  const [demoLoading, setDemoLoading] = useState(false);
  /**
   * « Explorer une démo » (A264, A265) : la route ouvre la société de
   * démonstration dédiée (créée au besoin) et la sélectionne. La société réelle
   * n'est pas touchée : son guide est seulement mis en pause pour la session.
   * Seuls les statuts « creee » et « existante » valent succès ; toute autre
   * réponse est un échec affiché comme tel.
   */
  const loadDemoData = useCallback(async () => {
    setDemoLoading(true);
    try {
      const res = await fetch("/api/onboarding/demo", { method: "POST" });
      const body = (await res.json().catch(() => null)) as
        | { error?: string; data?: { status?: string; message?: string } }
        | null;
      const status = body?.data?.status;
      if (!res.ok || (status !== "creee" && status !== "existante")) {
        toast.error(body?.error ?? "La démonstration n'a pas pu être ouverte. Réessayez dans un instant.");
        return;
      }
      toast.success(
        body?.data?.message ??
          (status === "creee" ? "Société de démonstration créée." : "Votre société de démonstration est déjà prête.")
      );
      if (activeSocietyId) {
        sessionStorage.setItem(pausedKey(activeSocietyId), "true");
        notifyOnboardingVisibilityChange();
      }
      router.push("/dashboard");
      router.refresh();
    } catch {
      toast.error("La démonstration n'a pas pu être ouverte. Vérifiez votre connexion.");
    } finally {
      setDemoLoading(false);
    }
  }, [activeSocietyId, router]);

  // Pas de guide dans la société de démonstration : elle est déjà remplie.
  if (activeSociety?.isDemo) return null;
  if (!visible) return null;

  const step = steps[currentStep] ?? steps[0];
  const isFirst = currentStep === 0;
  const isLast = currentStep === steps.length - 1;
  const progressLabels = steps.map((s) => ({ label: s.title.split(" ").slice(0, 2).join(" ") }));
  const Icon = step.icon;

  return (
    <>
      {/* Backdrop */}
      <div className="fixed inset-0 z-[70] bg-black/40 backdrop-blur-sm" aria-hidden="true" />

      {/* Wizard modal */}
      <div className="fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto p-3 sm:p-4">
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="onboarding-wizard-title"
          className="w-full max-w-2xl max-h-[calc(100dvh-1.5rem)] overflow-y-auto rounded-xl border border-border/40 bg-card shadow-2xl animate-fade-in-scale sm:rounded-2xl"
        >
          {/* Header */}
          <div className="flex items-center justify-between px-4 pt-4 pb-2 sm:px-6 sm:pt-6">
            <div className="flex items-center gap-2">
              <Rocket className="h-5 w-5 text-primary" />
              <h2 id="onboarding-wizard-title" className="text-lg font-semibold text-foreground">
                Bienvenue sur MyGestia
              </h2>
            </div>
            <Button
              variant="ghost"
              size="icon"
              onClick={dismiss}
              className="h-8 w-8"
              aria-label="Fermer le guide de démarrage"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>

          {/* Progress */}
          <div className="overflow-x-auto px-4 py-3 sm:flex sm:justify-center sm:px-6 sm:py-4">
            <ProgressSteps steps={progressLabels} currentStep={currentStep} className="min-w-max" />
          </div>

          {/* Step content */}
          <div className="px-4 pb-4 animate-slide-up sm:px-6" key={step.id}>
            <div className="flex items-start gap-4">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Icon className="h-6 w-6" />
              </div>
              <div className="flex-1 space-y-2">
                <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Étape {currentStep + 1} sur {steps.length}
                </p>
                <h3 className="text-xl font-semibold text-foreground">{step.title}</h3>
                <p className="text-sm text-muted-foreground leading-relaxed">
                  {step.description}
                </p>
                <p className="text-xs text-muted-foreground">
                  Dans le menu : <strong className="font-medium text-foreground">{step.menuPath}</strong>
                </p>
              </div>
            </div>

            {isFirst && (
              <div className="mt-5 grid gap-3 sm:grid-cols-3">
                <button
                  type="button"
                  onClick={loadDemoData}
                  disabled={demoLoading}
                  className="rounded-xl border border-primary/20 bg-primary/5 p-4 text-left transition-colors hover:border-primary/40 hover:bg-primary/10"
                >
                  <Sparkles className="mb-3 h-5 w-5 text-primary" />
                  <p className="text-sm font-medium text-foreground">Explorer une démo</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Ouvrez une société de démonstration séparée (bail, facture, banque) : la vôtre reste intacte.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => goToStep("/import", currentStep)}
                  className="rounded-xl border border-border/60 bg-background p-4 text-left transition-colors hover:border-primary/40 hover:bg-primary/5"
                >
                  <FileText className="mb-3 h-5 w-5 text-primary" />
                  <p className="text-sm font-medium text-foreground">Importer un bail PDF</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    L'IA prépare immeuble, lot, locataire et bail à vérifier (Documents et réglages › Import données).
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => goToStep(step.href, currentStep)}
                  className="rounded-xl border border-border/60 bg-background p-4 text-left transition-colors hover:border-primary/40 hover:bg-primary/5"
                >
                  <Building2 className="mb-3 h-5 w-5 text-primary" />
                  <p className="text-sm font-medium text-foreground">Saisir progressivement</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {step.manualStartHint}
                  </p>
                </button>
              </div>
            )}

            {/* Tips */}
            <div className="mt-5 space-y-2 rounded-xl bg-muted/40 p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground/70">
                Conseils
              </p>
              {step.tips.map((tip, i) => (
                <div key={i} className="flex items-start gap-2">
                  <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0 text-primary/60" />
                  <span className="text-sm text-muted-foreground">{tip}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Footer actions */}
          <div className="flex flex-col gap-3 border-t border-border/30 bg-muted/20 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
            <div className="flex flex-wrap items-center gap-2">
              {isFirst && (
                <Button variant="outline" size="sm" onClick={loadDemoData} disabled={demoLoading} className="gap-1.5 text-xs">
                  <Sparkles className="h-3.5 w-3.5" />
                  Ouvrir la société de démo
                </Button>
              )}
              {isFirst && (
                <Button variant="outline" size="sm" onClick={() => goToStep("/import", currentStep)} className="gap-1.5 text-xs">
                  <FileText className="h-3.5 w-3.5" />
                  Importer un bail PDF
                </Button>
              )}
              {!isFirst && (
                <Button variant="ghost" size="sm" onClick={() => setCurrentStep((s) => s - 1)} className="gap-1">
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Précédent
                </Button>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={dismiss} className="text-xs text-muted-foreground">
                Passer le guide
              </Button>
              {isLast ? (
                <Button
                  size="sm"
                  onClick={() => {
                    router.push(step.href);
                    dismiss();
                  }}
                  className="gap-1.5"
                >
                  Commencer
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              ) : (
                <Button size="sm" onClick={() => setCurrentStep((s) => s + 1)} className="gap-1.5">
                  Suivant
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
