"use client";

import { useState, useCallback, useSyncExternalStore, useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSociety } from "@/providers/society-provider";
import { Button } from "@/components/ui/button";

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
  id: "society" | "building" | "lot" | "tenant" | "lease";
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
    manualStartHint: "Commencez par un immeuble, puis ajoutez ses lots et ses locataires.",
  },
  {
    id: "lot",
    title: "Créez un lot",
    description:
      "Consultez les lots existants. Pour ajouter un lot, ouvrez son immeuble dans Patrimoine › Immeubles.",
    icon: Building2,
    tips: [
      "Donnez un libellé clair (ex : « Apt 3B — T2 — 2e étage »)",
      "Renseignez la surface et le loyer hors charges",
      "Le lot sera disponible pour y créer un bail",
    ],
    href: "/patrimoine/lots",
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
      "Le bail associe un locataire à un lot. Il définit les dates, le loyer, les charges et l'indice de révision. Vérifiez les paramètres de facturation avant de poursuivre.",
    icon: FileText,
    tips: [
      "Sélectionnez le lot et le locataire créés aux étapes précédentes",
      "Indiquez les dates de début et de fin du bail",
      "Choisissez l'indice de révision (IRL, ILC, ILAT…)",
      "Contrôlez les échéances et le mode de facturation retenu",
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
  try {
    if (localStorage.getItem(dismissedKey(activeSocietyId))) return false;
  } catch { /* La pause de cet onglet peut rester disponible. */ }
  try {
    return !sessionStorage.getItem(pausedKey(activeSocietyId));
  } catch {
    return true;
  }
}

// null : aucun repère valide. -1 : stockage inaccessible.
function bookmark(id: string, count: number): number | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(stepKey(id));
    return raw !== null && /^(0|[1-9]\d*)$/.test(raw) && Number(raw) < count ? Number(raw) : null;
  } catch { return -1; }
}

function readSavedStep(activeSocietyId: string | null, stepCount: number): number {
  return activeSocietyId ? Math.max(0, bookmark(activeSocietyId, stepCount) ?? 0) : 0;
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

const openGuideEvent = "mygestia:open-onboarding-guide";
type GuideRequest = {
  societyId: string;
  index: number;
  opener: HTMLButtonElement;
  completed: number;
  total: number;
};

export function GuideLauncher({ societyId, completed, total, needsLease }: {
  societyId: string; completed: number; total: number; needsLease: boolean;
}) {
  const { activeSociety } = useSociety();
  const steps = getWizardSteps(true);
  const saved = useSyncExternalStore(subscribeToOnboardingVisibility,
    () => readSavedStep(societyId, steps.length), () => 0);
  if (!activeSociety || activeSociety.id !== societyId || activeSociety.isDemo) return null;
  const launch = (index: number, label: string) => (
    <Button type="button" variant="outline" aria-haspopup="dialog"
      className="min-h-11 h-auto max-w-full whitespace-normal"
      onClick={event => {
        const detail = { societyId, index, opener: event.currentTarget, completed, total };
        window.dispatchEvent(new CustomEvent<GuideRequest>(openGuideEvent, { detail }));
      }}>{label}</Button>
  );
  return (
    <div role="group" aria-label="Guide de démarrage" className="flex flex-wrap gap-2">
      {launch(saved, saved ? "Reprendre le guide · " + steps[saved].menuPath.split(" › ")[1] : "Ouvrir le guide")}
      {saved > 0 && launch(0, "Relire depuis le début")}
      {needsLease && steps[saved].id !== "lease" && launch(steps.findIndex(step => step.id === "lease"), "Comprendre le bail")}
    </div>
  );
}

const referenceTopics = {
  building: { aliases: "bâtiment résidence copropriété", title: "Immeubles", href: "/patrimoine/immeubles" },
  lot: { aliases: "appartement studio logement parking", title: "Lots", href: "/patrimoine/lots" },
  tenant: { aliases: "occupant caution courriel", title: "Locataires", href: "/locataires" },
  lease: { aliases: "contrat location indexation", title: "Baux", href: "/baux" },
};

function searchable(text: string) {
  return text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim();
}

const topics = getWizardSteps(true).map(step => {
  if (step.id === "society") throw new Error("Rubrique hors parcours");
  const topic = referenceTopics[step.id];
  return { ...step, ...topic, text: searchable([topic.aliases, topic.title, step.title, step.menuPath, step.description, ...step.tips].join(" ")) };
});

export function GuideReference({ societyId, sender, duringSetup = false }: {
  societyId: string; sender?: { done: boolean; href: string }; duringSetup?: boolean;
}) {
  const { activeSociety } = useSociety();
  if (activeSociety?.id !== societyId || activeSociety.isDemo) return null;
  return <ReferencePanel key={societyId} societyId={societyId} sender={sender} duringSetup={duringSetup} />;
}

function ReferencePanel({ societyId, sender, duringSetup }: {
  societyId: string; sender?: { done: boolean; href: string }; duringSetup?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const summary = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const result = useRef<HTMLHeadingElement>(null);
  const saved = useSyncExternalStore(subscribeToOnboardingVisibility,
    () => readSavedStep(societyId, topics.length), () => 0);
  const [scope, setScope] = useState("");
  const [pins, setPins] = useState<string[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const words = searchable(query).split(" ").filter(Boolean);
  const found = topics.filter(topic => words.every(word => topic.text.includes(word)));
  const matches = found.filter(topic => scope === "pins" ? pins.includes(topic.id) : topic.menuPath.startsWith(scope));
  const current = matches.find(topic => topic.id === selected);
  const index = matches.findIndex(topic => topic.id === selected);
  const control = "min-h-11 h-auto max-w-full whitespace-normal";
  const show = (id: string) => {
    setSelected(id);
    setRecent(previous => [id, ...previous.filter(item => item !== id)].slice(0, 3));
    requestAnimationFrame(() => result.current?.focus());
  };
  const clear = () => {
    setQuery("");
    setSelected(null);
    search.current?.focus();
  };
  return (
    <details className="min-w-0 rounded-lg border bg-card px-4 text-sm">
      <summary ref={summary} className="cursor-pointer py-3 font-medium">
        {duringSetup ? "Consulter l’aide pendant la configuration" : "Prise en main terminée · Consulter l’aide"}
      </summary>
      <div className="space-y-3 pb-4">
        <p>{duringSetup ? "Consultez les fiches sans quitter vos étapes en cours." :
          "Les étapes obligatoires sont terminées. Vous pouvez relire le guide sans modifier votre progression."}</p>
        <label className="block">Filtrer les fiches
          <select className="mt-1 block min-h-11 w-full rounded-md border bg-background p-2 text-base"
            value={scope} onChange={event => { setScope(event.target.value); setSelected(null); }}>
            <option value="">Tous les menus</option>
            <option>Patrimoine</option>
            <option>Locatif</option>
            <option value="pins">Mes favoris ({pins.length})</option>
          </select>
        </label>
        <label className="block">Rechercher dans le guide
          <input ref={search} type="search" autoComplete="off" maxLength={100}
            className="mt-1 block min-h-11 w-full rounded-md border bg-background p-2 text-base"
            placeholder="Ex. surface, garant, révision" value={query}
            onChange={event => { setQuery(event.target.value); setSelected(null); }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter" && matches.length) { event.preventDefault(); show(matches[0].id); }
              if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); clear(); }
            }} />
        </label>
        <p role="status">{matches.length ? matches.length + (matches.length === 1 ? " rubrique" : " rubriques") :
          "Aucun résultat. Essayez un autre mot ou effacez la recherche."}</p>
        {!matches.length && scope && found.length > 0 && (
          <Button type="button" className={control} variant="outline"
            onClick={() => { setScope(""); setSelected(null); }}>Voir les résultats hors filtre ({found.length})</Button>
        )}
        {!found.length && <div className="flex flex-wrap gap-2">
          {["surface", "garant", "révision"].map(word => (
            <Button key={word} type="button" className={control} variant="outline"
              onClick={() => { setScope(""); setQuery(word); setSelected(null); }}>Essayer « {word} »</Button>
          ))}
        </div>}
        {query && <Button className={control} variant="outline" type="button" onClick={clear}>Effacer la recherche</Button>}
        {!query && !scope && saved > 0 && <Button className={control} type="button" variant="outline"
          onClick={() => show(topics[saved].id)}>Relire mon repère · {topics[saved].title}</Button>}
        <div className="flex flex-wrap gap-2" role="group" aria-label="Résultats du guide"
          onKeyDown={event => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            const items = Array.from(event.currentTarget.querySelectorAll("button"));
            const position = items.indexOf(event.target as HTMLButtonElement);
            const target = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
              event.key === "ArrowLeft" ? position - 1 : event.key === "ArrowRight" ? position + 1 : -1;
            if (items[target]) { event.preventDefault(); items[target].focus(); }
          }}>
          {matches.map(topic => <Button key={topic.id} className={control} type="button"
            variant={topic.id === selected ? "default" : "outline"} aria-pressed={topic.id === selected}
            onClick={() => show(topic.id)}>{topic.title}</Button>)}
        </div>
        {current && (
          <section aria-label="Fiche du guide" className="space-y-3 rounded-md bg-muted/40 p-3">
            <h3 ref={result} tabIndex={-1} className="font-semibold">{current.menuPath} · {index + 1}/{matches.length}</h3>
            <Button type="button" className={control} variant="outline" aria-pressed={pins.includes(current.id)}
              onClick={() => {
                if (pins.includes(current.id)) {
                  setPins(pins.filter(id => id !== current.id));
                  if (scope === "pins") { setSelected(null); search.current?.focus(); }
                } else setPins([...pins, current.id]);
              }}>{pins.includes(current.id) ? "Retirer des favoris" : "Ajouter aux favoris"}</Button>
            <p>{current.description}</p>
            <ul className="list-disc space-y-1 pl-4">{current.tips.map(tip => <li key={tip}>{words.some(word => searchable(tip).includes(word)) ?
              <mark className="bg-warning-soft text-warning">{tip}</mark> : tip}</li>)}</ul>
            <Link prefetch={false} href={current.href} className="block min-h-11 py-3 underline">
              Voir les {current.title.toLowerCase()}
            </Link>
            {matches.length > 1 && <div className="flex flex-wrap gap-2">
              <Button className={control} type="button" variant="outline" disabled={index === 0}
                onClick={() => show(matches[index - 1].id)}>Fiche précédente</Button>
              <Button className={control} type="button" variant="outline" disabled={index === matches.length - 1}
                onClick={() => show(matches[index + 1].id)}>Fiche suivante</Button>
            </div>}
            <Button className={control} type="button" variant="ghost"
              onClick={() => { setSelected(null); search.current?.focus(); }}>Retour aux résultats</Button>
          </section>
        )}
        {recent.length > 0 && <details>
          <summary className="cursor-pointer py-3">Dernières fiches ({recent.length})</summary>
          <div className="flex flex-wrap gap-2">
            {recent.map(id => <Button key={id} type="button" className={control} variant="outline"
              onClick={() => { setScope(""); setQuery(""); show(id); }}>Revoir · {topics.find(topic => topic.id === id)?.title}</Button>)}
            <Button type="button" className={control} variant="ghost" onClick={() => setRecent([])}>Effacer les fiches récentes</Button>
          </div>
        </details>}
        <p className="text-xs text-muted-foreground">Favoris et fiches récentes conservés dans ce volet jusqu’à sa fermeture explicite ou au départ de la page.</p>
        {sender && <p>Adresse expéditrice · {sender.done ? "Vérifiée" : "Facultative, à configurer si besoin"}.{" "}
          <Link prefetch={false} href={sender.href} className="underline">Voir les réglages de facturation</Link>
        </p>}
        <Button type="button" variant="outline" className={control} onClick={() => {
          setQuery(""); setSelected(null); setScope(""); setRecent([]); setPins([]);
          const panel = summary.current?.closest("details");
          if (panel) panel.open = false;
          summary.current?.focus();
        }}>Fermer et effacer la recherche</Button>
      </div>
    </details>
  );
}

export function OnboardingWizard() {
  const { activeSociety } = useSociety();
  if (!activeSociety?.id || activeSociety.isDemo) return null;
  return <SocietyWizard key={activeSociety.id} activeSocietyId={activeSociety.id} />;
}

function focusStep(node: HTMLHeadingElement | null) {
  node?.focus();
}

function SocietyWizard({ activeSocietyId }: { activeSocietyId: string }) {
  const router = useRouter();
  const steps = getWizardSteps(true);
  const [hidden, setHidden] = useState(false);
  const [request, setRequest] = useState<GuideRequest | null>(null);
  const [demoLoading, setDemoLoading] = useState(false);
  const [demoNotice, setDemoNotice] = useState("");
  const [currentStep, setCurrentStep] = useState(() => readSavedStep(activeSocietyId, steps.length));
  const saved = useSyncExternalStore(subscribeToOnboardingVisibility,
    () => bookmark(activeSocietyId, steps.length), () => null);
  const [baseline, setBaseline] = useState(() => bookmark(activeSocietyId, steps.length));
  const [saveError, setSaveError] = useState(false);
  const changedElsewhere = saved !== -1 && saved !== baseline;
  const getVisibilitySnapshot = useCallback(
    () => getOnboardingVisibilitySnapshot(activeSocietyId),
    [activeSocietyId]
  );
  const visible = useSyncExternalStore(
    subscribeToOnboardingVisibility,
    getVisibilitySnapshot,
    getServerOnboardingVisibilitySnapshot
  );

  const shown = !!request || (visible && !hidden);
  useEffect(() => {
    if (shown) return;
    function open(event: Event) {
      const detail = (event as CustomEvent<GuideRequest>).detail;
      if (detail?.societyId !== activeSocietyId || !Number.isInteger(detail.index) ||
          detail.index < 0 || detail.index >= steps.length) return;
      setDemoNotice("");
      setBaseline(bookmark(activeSocietyId, steps.length));
      setSaveError(false);
      setCurrentStep(detail.index);
      setRequest(detail);
    }
    window.addEventListener(openGuideEvent, open);
    return () => window.removeEventListener(openGuideEvent, open);
  }, [activeSocietyId, shown, steps.length]);

  const closeGuide = useCallback(() => {
    setHidden(true);
    setRequest(null);
    if (request) {
      const { opener } = request;
      queueMicrotask(() => {
        if (opener.isConnected) opener.focus();
        else document.querySelector<HTMLButtonElement>('[aria-label="Guide de démarrage"] button')?.focus();
      });
    }
  }, [request]);

  const writeBookmark = useCallback((index: number | null, expected: number | null) => {
    const actual = bookmark(activeSocietyId, steps.length);
    if (actual === -1) return "blocked";
    if (actual !== expected) return "changed";
    try {
      if (index === null) localStorage.removeItem(stepKey(activeSocietyId));
      else localStorage.setItem(stepKey(activeSocietyId), String(index));
      return "ok";
    } catch { return "blocked"; }
  }, [activeSocietyId, steps.length]);

  function mark(index: number | null) {
    const result = writeBookmark(index, saved);
    if (result === "ok") setBaseline(index);
    setSaveError(result === "blocked");
    notifyOnboardingVisibilityChange();
  }

  const dismiss = useCallback(() => {
    closeGuide();
    try {
      localStorage.setItem(dismissedKey(activeSocietyId), "true");
      if (writeBookmark(null, baseline) === "blocked") toast.error("Le repère n’a pas pu être effacé.");
    } catch {
      toast.error("Fermeture non mémorisée par le navigateur.");
    }
    notifyOnboardingVisibilityChange();
  }, [activeSocietyId, baseline, closeGuide, writeBookmark]);

  const pause = useCallback((resumeAt?: number) => {
    closeGuide();
    let paused = true;
    try {
      sessionStorage.setItem(pausedKey(activeSocietyId), "true");
    } catch { paused = false; }
    const result = resumeAt === undefined ? "ok" : writeBookmark(resumeAt, baseline);
    if (result === "blocked") toast.error("Le navigateur ne permet pas de mémoriser la reprise.");
    else if (result === "changed") toast.error("Le repère modifié dans un autre onglet a été conservé.");
    if (!paused && result !== "blocked") toast.error("Pause non mémorisée. Le guide peut se rouvrir dans cet onglet.");
    notifyOnboardingVisibilityChange();
  }, [activeSocietyId, baseline, closeGuide, writeBookmark]);

  function goToStep(href: string, stepIndex: number) {
    pause(Math.min(stepIndex + 1, steps.length - 1));
    router.push(href);
  }

  /**
   * « Explorer une démo » (A264, A265) : la route ouvre la société de
   * démonstration dédiée (créée au besoin) et la sélectionne. La société réelle
   * n'est pas touchée : son guide est seulement mis en pause pour la session.
   * Seuls les statuts « creee » et « existante » valent succès ; toute autre
   * réponse est un échec affiché comme tel.
   */
  const pendingDemo = useRef<AbortController | null>(null);
  const [checkSession, setCheckSession] = useState(false);
  const [slow, setSlow] = useState(false);
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => () => pendingDemo.current?.abort(), []);
  useEffect(() => {
    if (shown && (demoLoading || demoNotice)) notice.current?.focus();
  }, [demoLoading, demoNotice, shown]);

  async function loadDemoData() {
    if (pendingDemo.current || checkSession) return;
    if (!navigator.onLine) {
      setDemoNotice("Hors connexion. Aucune demande envoyée. Une fois en ligne, choisissez à nouveau la démo.");
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    pendingDemo.current = controller;
    setDemoNotice("");
    setSlow(false);
    setDemoLoading(true);
    function uncertain() {
      setCheckSession(true);
      const message = "Ouverture non confirmée. La société active a pu changer. Une fois en ligne, actualisez la page pour la vérifier.";
      setDemoNotice(message);
      toast.error(message);
    }
    const delayed = window.setTimeout(() => setSlow(true), 5000);
    const deadline = window.setTimeout(() => {
      controller.abort();
      pendingDemo.current = null;
      setDemoLoading(false);
      uncertain();
    }, 20000);
    function clearTimers() {
      window.clearTimeout(delayed);
      window.clearTimeout(deadline);
    }
    signal.addEventListener("abort", clearTimers, { once: true });
    try {
      const res = await fetch("/api/onboarding/demo", { method: "POST", signal });
      if (signal.aborted) return;
      if (!res.ok && [400, 401, 403, 429].includes(res.status)) {
        const message = res.status === 401 ? "Session expirée. Actualisez la page pour vous reconnecter."
          : res.status === 403 ? "Votre profil ne permet pas d’ouvrir cette démo."
          : res.status === 429 ? "Trop de demandes. Patientez avant de réessayer."
          : "Demande refusée. Vérifiez la société sélectionnée avant de réessayer.";
        setCheckSession(res.status === 401);
        setDemoNotice(message);
        toast.error(message);
        return;
      }
      const body = await res.json();
      if (signal.aborted) return;
      const data = body?.data;
      if (!res.ok || !["creee", "existante"].includes(data?.status) ||
          typeof data.societyId !== "string" || !data.societyId.trim() || data.societyId === activeSocietyId) {
        uncertain();
        return;
      }
      toast.success(data.status === "creee" ? "Société de démonstration créée" : "Votre société de démonstration est déjà prête.");
      pause();
      router.push("/dashboard");
      router.refresh();
    } catch {
      if (!signal.aborted) uncertain();
    } finally {
      clearTimers();
      if (pendingDemo.current === controller) {
        pendingDemo.current = null;
        setDemoLoading(false);
      }
    }
  }

  if (!shown) return null;

  const step = steps[currentStep] ?? steps[0];
  const isFirst = currentStep === 0;
  const isLast = currentStep === steps.length - 1;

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
          onKeyDown={event => {
            if (event.key === "Tab") {
              const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled");
              const first = buttons[0];
              const last = buttons[buttons.length - 1];
              if (!first || event.target === notice.current || (event.shiftKey ? event.target === first : event.target === last)) {
                event.preventDefault();
                (event.shiftKey ? last : first)?.focus();
              }
            }
            if (event.key === "Escape" && !demoLoading && !checkSession && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.stopPropagation();
              pause(currentStep);
            }
          }}
          aria-labelledby="onboarding-wizard-title"
          className="w-full max-w-2xl max-h-[calc(100dvh-1.5rem)] overflow-y-auto rounded-xl border border-border/40 bg-card shadow-2xl animate-fade-in-scale sm:rounded-2xl"
        >
          {(demoLoading || (demoNotice && isFirst)) && (
            <div ref={notice} tabIndex={-1} className="m-4 rounded-lg bg-muted p-4 text-sm">
              {demoLoading ? <p role="status">{slow ? "La préparation continue. Aucune nouvelle demande ne sera envoyée." : "Ouverture de la démo en cours…"}</p>
                : <p role="alert">{demoNotice}</p>}
              {checkSession && <Button type="button" className="mt-3 min-h-11" onClick={() => window.location.reload()}>
                Actualiser la page
              </Button>}
            </div>
          )}
          <fieldset disabled={demoLoading || checkSession} aria-busy={demoLoading} className="min-w-0">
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

          {request && (
            <p className="px-4 text-sm sm:px-6">
              Tableau de bord · {request.completed}/{request.total} étapes obligatoires. Lire le guide ne modifie pas ce résultat.
            </p>
          )}
          <nav aria-label="Parcours de saisie" onKeyDown={event => {
            if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
            const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
            const index = buttons.indexOf(event.target as HTMLButtonElement);
            if (index < 0) return;
            const targets: Record<string, number> = {
              Home: 0, End: buttons.length - 1,
              ArrowLeft: Math.max(0, index - 1), ArrowRight: Math.min(buttons.length - 1, index + 1),
            };
            if (!Object.hasOwn(targets, event.key)) return;
            event.preventDefault();
            buttons[targets[event.key]].focus();
          }} className="grid grid-cols-2 gap-2 px-4 py-3 sm:grid-cols-4">
            {steps.map((item, index) => (
              <Button key={item.id} type="button" className="min-h-11 px-1 text-xs"
                variant={index === currentStep ? "default" : "outline"}
                aria-current={index === currentStep ? "step" : undefined}
                onClick={() => setCurrentStep(index)}>
                {item.menuPath.split(" › ")[1]}
              </Button>
            ))}
          </nav>

          <div className="space-y-2 px-4 pb-3 text-sm sm:px-6">
            <div aria-live="polite">
              {saved === -1 ? <p>Stockage inaccessible. La lecture reste possible sans repère.</p> :
                <p>{saved === null ? "Aucun repère sur ce navigateur." :
                  `Repère de lecture · ${saved + 1}/${steps.length} · ${steps[saved].menuPath}`}</p>}
              {changedElsewhere && <p>Repère modifié ailleurs. Une pause conservera cette modification.</p>}
              {saveError && <p role="alert">Impossible de modifier le repère. La lecture peut continuer.</p>}
            </div>
            {saved !== -1 && <div className="flex flex-wrap gap-2">
              <Button type="button" className="min-h-11 h-auto max-w-full whitespace-normal" variant="outline"
                disabled={saved === currentStep && !changedElsewhere}
                onClick={() => mark(currentStep)}>
                {changedElsewhere ? "Remplacer par cette étape" : "Mémoriser cette étape"}
              </Button>
              {saved !== null && saved !== currentStep && <Button type="button" variant="outline"
                className="min-h-11 h-auto max-w-full whitespace-normal" onClick={() => {
                  setCurrentStep(saved);
                  setBaseline(saved);
                  setSaveError(false);
                }}>Rejoindre le repère</Button>}
            </div>}
          </div>
          {/* Step content */}
          <div className="px-4 pb-4 animate-slide-up sm:px-6" key={step.id}>
            <div className="flex items-start gap-4">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Icon className="h-6 w-6" />
              </div>
              <div className="min-w-0 flex-1 space-y-2">
                <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Étape {currentStep + 1} sur {steps.length}
                </p>
                <h3 tabIndex={-1} ref={focusStep} aria-live="polite" className="text-xl font-semibold text-foreground">
                  {isFirst ? "Comment souhaitez-vous démarrer ?" : step.title}
                </h3>
                <p className="text-sm text-muted-foreground leading-relaxed">
                  {isFirst ? "Explorez une société de démonstration, importez un bail ou saisissez vos données. Les étapes du guide indiquent votre position, sans valider de création." : step.description}
                </p>
                <p className="text-xs text-muted-foreground">
                  {isFirst ? "Saisie progressive · " : "Dans le menu · "} <strong className="font-medium text-foreground">{step.menuPath}</strong>
                </p>
              </div>
            </div>

            {isFirst && (
              <div className="mt-5 grid gap-3 sm:grid-cols-3">
                <button
                  type="button"
                  aria-label="Explorer une démo · Ouvrir la société de démo"
                  onClick={loadDemoData}
                  disabled={demoLoading}
                  className="rounded-xl border border-primary/20 bg-primary/5 p-4 text-left transition-colors hover:border-primary/40 hover:bg-primary/10"
                >
                  <Sparkles className="mb-3 h-5 w-5 text-primary" />
                  <p className="text-sm font-medium text-foreground">{demoLoading ? "Ouverture en cours…" : "Explorer une démo"}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Ouvrez une société de démonstration séparée (bail, facture, banque) : la vôtre reste intacte.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => { pause(currentStep); router.push("/baux/import"); }}
                  className="rounded-xl border border-border/60 bg-background p-4 text-left transition-colors hover:border-primary/40 hover:bg-primary/5"
                >
                  <FileText className="mb-3 h-5 w-5 text-primary" />
                  <p className="text-sm font-medium text-foreground">Importer un bail PDF</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Vérifiez les données extraites avant de confirmer dans Locatif › Import bail PDF.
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

            {!isFirst && !isLast && (
              <Button type="button" className="mt-4 min-h-11 w-full" onClick={() => goToStep(step.href, currentStep)}>
                {step.id === "lot" ? "Consulter les lots" : "Ouvrir la fiche locataire"}
              </Button>
            )}
            {isFirst && (
              <Button type="button" variant="outline" className="mt-3 min-h-11 w-full"
                onClick={() => goToStep("/baux/nouveau/complet", steps.length - 1)}>
                Créer un bail complet
              </Button>
            )}
            {/* Tips */}
            <div className="mt-5 space-y-2 rounded-xl bg-muted/40 p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground/70">
                {isFirst ? "Pour la saisie d’un immeuble" : "Conseils"}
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
              <Button type="button" variant="outline" className="min-h-11" disabled={demoLoading}
                onClick={() => pause(currentStep)}>Reprendre plus tard</Button>
              {!isFirst && (
                <Button variant="ghost" size="sm" onClick={() => setCurrentStep((s) => s - 1)} className="gap-1">
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Précédent
                </Button>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              {!request && saved !== null && saved !== -1 && saved !== currentStep && (
                <Button type="button" variant="outline" className="min-h-11 h-auto whitespace-normal"
                  onClick={() => pause()}>Quitter en gardant le repère</Button>
              )}
              {request && <Button type="button" variant="outline" className="min-h-11 h-auto whitespace-normal"
                onClick={closeGuide}>Retour sans changer le repère</Button>}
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
                  Ouvrir le bail complet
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
          </fieldset>
        </div>
      </div>
    </>
  );
}
