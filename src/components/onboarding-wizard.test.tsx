// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DashboardOnboarding } from "@/app/(app)/dashboard/_components/onboarding-checklist";
import { getWizardSteps, GuideLauncher, OnboardingWizard } from "./onboarding-wizard";

const push = vi.fn();
const refresh = vi.fn();
const toastError = vi.fn();
const toastSuccess = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh }),
}));

const activeSociety = vi.hoisted(() => ({ current: { id: "society-1", isDemo: false } }));
vi.mock("@/providers/society-provider", () => ({
  useSociety: () => ({ activeSociety: activeSociety.current }),
}));

vi.mock("sonner", () => ({
  toast: {
    error: (...args: unknown[]) => toastError(...args),
    success: (...args: unknown[]) => toastSuccess(...args),
  },
}));

describe("OnboardingWizard", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    push.mockClear();
    refresh.mockClear();
    toastError.mockClear();
    toastSuccess.mockClear();
    activeSociety.current = { id: "society-1", isDemo: false };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("s'affiche sans écran de bienvenue préalable et saute l'étape société", () => {
    render(<OnboardingWizard />);

    expect(screen.getByRole("dialog", { name: "Bienvenue sur MyGestia" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fermer le guide de démarrage" })).toBeInTheDocument();
    expect(screen.queryByText("Créez votre société")).not.toBeInTheDocument();
    expect(screen.getByText("Étape 1 sur 4")).toBeInTheDocument();
    expect(screen.getByText("Patrimoine › Immeubles")).toBeInTheDocument();
  });

  it("ne propose plus de fausses vidéos", () => {
    render(<OnboardingWizard />);
    expect(screen.queryByText(/en 30 secondes/)).not.toBeInTheDocument();
  });

  it("libère le sélecteur pour cet onglet sans fermer définitivement le guide", () => {
    const { container } = render(<OnboardingWizard />);
    fireEvent.click(screen.getByRole("button", { name: "Reprendre plus tard" }));
    expect(container).toBeEmptyDOMElement();
    expect(sessionStorage.getItem("onboarding-wizard-paused-society-1")).toBe("true");
    expect(localStorage.getItem("onboarding-wizard-seen-society-1")).toBeNull();
    expect(sessionStorage.getItem("onboarding-wizard-paused-society-2")).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });

  it("mémorise la fermeture du guide pour la société active", () => {
    const { container } = render(<OnboardingWizard />);

    fireEvent.click(screen.getByRole("button", { name: "Passer le guide" }));

    expect(localStorage.getItem("onboarding-wizard-seen-society-1")).toBe("true");
    expect(container).toBeEmptyDOMElement();
  });

  it("ouvrir une étape met le guide en pause sans le fermer définitivement", () => {
    const { container } = render(<OnboardingWizard />);

    fireEvent.click(screen.getByRole("button", { name: /Saisir progressivement/ }));

    expect(push).toHaveBeenCalledWith("/patrimoine/immeubles/nouveau");
    expect(container).toBeEmptyDOMElement();
    expect(localStorage.getItem("onboarding-wizard-seen-society-1")).toBeNull();
    expect(localStorage.getItem("onboarding-wizard-step-society-1")).toBe("1");
  });

  it("signale l'échec du chargement de la démo", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: "Accès refusé" }) })
    );
    render(<OnboardingWizard />);

    fireEvent.click(screen.getByRole("button", { name: /Ouvrir la société de démo/ }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Votre profil ne permet pas d’ouvrir cette démo."));
    expect(localStorage.getItem("onboarding-wizard-seen-society-1")).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });
});

describe("OnboardingWizard — société de démonstration (A264, A265)", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    push.mockClear();
    refresh.mockClear();
    toastError.mockClear();
    toastSuccess.mockClear();
    activeSociety.current = { id: "society-1", isDemo: false };
  });
  afterEach(() => vi.unstubAllGlobals());

  it("démo ouverte : message de la route, bascule vers le tableau de bord, guide de la société réelle en pause (pas fermé)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: { status: "creee", societyId: "demo-1", message: "Société de démonstration créée" } }),
      })
    );
    render(<OnboardingWizard />);
    fireEvent.click(screen.getByRole("button", { name: /Explorer une démo/ }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Société de démonstration créée"));
    expect(push).toHaveBeenCalledWith("/dashboard");
    expect(localStorage.getItem("onboarding-wizard-seen-society-1")).toBeNull();
    expect(sessionStorage.getItem("onboarding-wizard-paused-society-1")).toBe("true");
  });

  it("réponse sans statut reconnu : traitée comme un échec, jamais comme un succès", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: { message: "Des données existent déjà" } }) })
    );
    render(<OnboardingWizard />);
    fireEvent.click(screen.getByRole("button", { name: /Explorer une démo/ }));

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("ne s'affiche pas dans la société de démonstration", () => {
    activeSociety.current = { id: "demo-1", isDemo: true };
    const { container } = render(<OnboardingWizard />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("getWizardSteps", () => {
  it("garde l'étape société quand aucune société n'existe", () => {
    expect(getWizardSteps(false).map((s) => s.id)).toContain("society");
  });

  it("dirige l'étape bail vers le parcours complet", () => {
    expect(getWizardSteps(true).find((s) => s.id === "lease")?.href).toBe("/baux/nouveau/complet");
  });

  it("indique l'emplacement de chaque étape dans une des rubriques du menu", async () => {
    const { NAV_RUBRIQUES } = await import("./layout/navigation-config");
    const titles = NAV_RUBRIQUES.map((g) => g.title);
    for (const step of getWizardSteps(false)) {
      const [rubrique, entree] = step.menuPath.split(" › ");
      expect(titles).toContain(rubrique);
      const group = NAV_RUBRIQUES.find((g) => g.title === rubrique);
      expect(group?.items.map((item) => item.name)).toContain(entree);
    }
  });
});

describe("Démarrage par société", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    push.mockClear();
    activeSociety.current = { id: "society-1", isDemo: false };
  });
  afterEach(() => vi.unstubAllGlobals());
  const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

  it("91 présente les choix avant toute saisie et évite les doublons", () => {
    render(<OnboardingWizard />);
    expect(screen.getByText("Comment souhaitez-vous démarrer ?")).toHaveFocus();
    expect(screen.getAllByRole("button", { name: /Explorer une démo/ })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /Importer un bail PDF/ })).toHaveLength(1);
    expect(push).not.toHaveBeenCalled();
  });

  it.each([
    ["Lots", "Consulter les lots", "/patrimoine/lots"],
    ["Locataires", "Ouvrir la fiche locataire", "/locataires/nouveau"],
    ["Baux", "Ouvrir le bail complet", "/baux/nouveau/complet"],
  ])("92–95 ouvre directement %s depuis la navigation", (label, action, href) => {
    render(<OnboardingWizard />);
    click(label);
    expect(screen.getByRole("button", { name: label })).toHaveAttribute("aria-current", "step");
    expect(push).not.toHaveBeenCalled();
    click(action);
    expect(push).toHaveBeenCalledWith(href);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("96 permet le parcours complet depuis l’accueil", () => {
    render(<OnboardingWizard />);
    click("Créer un bail complet");
    expect(push).toHaveBeenCalledWith("/baux/nouveau/complet");
    expect(localStorage.getItem("onboarding-wizard-step-society-1")).toBe("3");
  });

  it("97 rejoint l’entrée PDF du menu sans présumer un immeuble créé", () => {
    render(<OnboardingWizard />);
    click(/Importer un bail PDF/);
    expect(push).toHaveBeenCalledWith("/baux/import");
    expect(localStorage.getItem("onboarding-wizard-step-society-1")).toBe("0");
  });

  it.each(["bouton", "clavier"])("98 reprend le guide après pause par %s", mode => {
    const view = render(<OnboardingWizard />);
    click("Locataires");
    if (mode === "bouton") click("Reprendre plus tard");
    else fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(push).not.toHaveBeenCalled();
    view.unmount();
    sessionStorage.clear();
    render(<OnboardingWizard />);
    expect(screen.getByText("Ajoutez un locataire")).toHaveFocus();
  });

  it("99 recharge la bonne étape pour chaque société", () => {
    localStorage.setItem("onboarding-wizard-step-society-2", "1");
    const view = render(<OnboardingWizard />);
    click("Baux");
    activeSociety.current = { id: "society-2", isDemo: false };
    view.rerender(<OnboardingWizard />);
    expect(screen.getByText("Créez un lot")).toBeVisible();
    expect(screen.queryByText("Configurez le bail")).toBeNull();
  });

  it("100 reste utilisable quand le stockage est refusé", () => {
    const blocked = () => { throw new Error("indisponible"); };
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked });
    vi.stubGlobal("sessionStorage", { getItem: blocked, setItem: blocked });
    render(<OnboardingWizard />);
    click("Lots");
    click("Consulter les lots");
    expect(push).toHaveBeenCalledWith("/patrimoine/lots");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(toastError).toHaveBeenCalledWith("Le navigateur ne permet pas de mémoriser la reprise.");
  });
});

describe("Reprise depuis la carte de prise en main", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    activeSociety.current = { id: "society-1", isDemo: false };
    sessionStorage.setItem("onboarding-wizard-paused-society-1", "true");
  });
  afterEach(() => vi.unstubAllGlobals());
  const button = (name: string | RegExp) => screen.getByRole("button", { name });
  const click = (name: string | RegExp) => fireEvent.click(button(name));
  const card = (needsLease = true) => (
    <>
      <GuideLauncher societyId="society-1" completed={2} total={4} needsLease={needsLease} />
      <OnboardingWizard />
    </>
  );

  it("111 reprend pendant la même session sans navigation", () => {
    render(card());
    click("Ouvrir le guide");
    click("Locataires");
    click("Reprendre plus tard");
    click("Reprendre le guide · Locataires");
    expect(screen.getByText("Ajoutez un locataire")).toHaveFocus();
    expect(push).not.toHaveBeenCalled();
  });

  it("112 permet de consulter à nouveau sans réactiver le lancement automatique", () => {
    sessionStorage.clear();
    localStorage.setItem("onboarding-wizard-seen-society-1", "true");
    const view = render(card());
    click("Ouvrir le guide");
    expect(screen.getByRole("dialog")).toBeVisible();
    click("Retour sans changer le repère");
    view.unmount();
    render(card());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("113 relit depuis le début et garde la position précédente", () => {
    localStorage.setItem("onboarding-wizard-step-society-1", "2");
    render(card());
    click("Relire depuis le début");
    expect(screen.getByText("Étape 1 sur 4")).toBeVisible();
    click("Lots");
    click("Retour sans changer le repère");
    expect(button("Reprendre le guide · Locataires")).toBeVisible();
  });

  it("114 explique le bail sans ouvrir le formulaire et sans doublon à la reprise", () => {
    render(card());
    click("Comprendre le bail");
    expect(screen.getByText("Configurez le bail")).toBeVisible();
    click("Reprendre plus tard");
    expect(button("Reprendre le guide · Baux")).toBeVisible();
    expect(screen.queryByText("Comprendre le bail")).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });

  it("115 distingue progression et lecture, masque le raccourci si bail fait", () => {
    render(card(false));
    expect(screen.queryByText("Comprendre le bail")).toBeNull();
    click("Ouvrir le guide");
    click("Baux");
    expect(screen.getByText(/^Tableau de bord ·/)).toHaveTextContent("2/4 étapes obligatoires");
    expect(screen.getByText("Étape 4 sur 4")).toBeVisible();
  });

  it("116 rend le focus à la carte après Échap", async () => {
    render(card());
    click("Ouvrir le guide");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(button("Ouvrir le guide")).toHaveFocus());
  });

  it("117 boucle au clavier entre les limites de la fenêtre", () => {
    render(card());
    click("Ouvrir le guide");
    const start = button("Fermer le guide de démarrage");
    const end = button("Suivant");
    fireEvent.keyDown(start, { key: "Tab", shiftKey: true });
    expect(end).toHaveFocus();
    fireEvent.keyDown(end, { key: "Tab" });
    expect(start).toHaveFocus();
  });

  it("118 déplace le focus sans changer la lecture avant activation", () => {
    render(card());
    click("Ouvrir le guide");
    fireEvent.keyDown(button("Immeubles"), { key: "End" });
    expect(button("Baux")).toHaveFocus();
    fireEvent.keyDown(button("Baux"), { key: "ArrowLeft" });
    expect(button("Locataires")).toHaveFocus();
    fireEvent.keyDown(button("Locataires"), { key: "Home" });
    expect(button("Immeubles")).toHaveFocus();
    fireEvent.keyDown(button("Immeubles"), { key: "ArrowRight" });
    expect(button("Lots")).toHaveFocus();
    expect(screen.getByText("Étape 1 sur 4")).toBeVisible();
  });

  it.each([true, false])("119 n’ouvre pas un guide pour un contexte différent ou de démo (%s)", demo => {
    activeSociety.current = { id: demo ? "society-1" : "society-2", isDemo: demo };
    sessionStorage.setItem("onboarding-wizard-paused-society-2", "true");
    render(card());
    expect(screen.queryByRole("group", { name: "Guide de démarrage" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("120 ignore une réponse de démonstration tardive après changement de société", async () => {
    let finish!: (value: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    const load = vi.fn().mockReturnValue(pending);
    vi.stubGlobal("fetch", load);
    const view = render(card());
    click("Ouvrir le guide");
    click(/Explorer une démo/);
    expect(button(/Explorer une démo/)).toBeDisabled();
    activeSociety.current = { id: "society-2", isDemo: false };
    view.rerender(card());
    expect(load.mock.calls[0][1].signal.aborted).toBe(true);
    finish(Response.json({ data: { status: "creee" } }));
    await pending;
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(push).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("onboarding-wizard-paused-society-2")).toBeNull();
  });
});

describe("Aide après la prise en main", () => {
  const title = "Prise en main terminée · Consulter l’aide";
  const progress = {
    total: 4, completed: 4, percent: 100, allRequiredDone: true,
    steps: [{ key: "sender_email" as const, optional: true, done: false, href: "/parametres/facturation",
      title: "Expéditeur", description: "", ctaLabel: "Régler" }],
  };
  const page = (id = "Atlas") => <DashboardOnboarding societyId={id} progress={progress} />;
  const click = (name: string) => fireEvent.click(screen.getByText(name));
  const search = (value: string) => fireEvent.change(screen.getByRole("searchbox"), { target: { value } });
  beforeEach(() => {
    localStorage.clear();
    activeSociety.current = { id: "Atlas", isDemo: false };
    push.mockClear();
  });

  it("121 laisse une aide repliée sans réintroduire la carte de progression", () => {
    render(page());
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByLabelText("Rechercher dans le guide")).not.toBeVisible();
    click(title);
    expect(screen.getByRole("searchbox")).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([["Immeubles", "/patrimoine/immeubles"], ["Lots", "/patrimoine/lots"],
    ["Locataires", "/locataires"], ["Baux", "/baux"]])("122–123 détaille %s et renvoie à la liste", (label, href) => {
    render(page()); click(title); click(label);
    expect(screen.getByRole("region")).toBeVisible();
    expect(screen.getByRole("link", { name: "Voir les " + label.toLowerCase() })).toHaveAttribute("href", href);
    expect(screen.queryByText("Créer un bail complet")).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });

  it("124 trouve les mots des conseils sans accents et indépendamment de leur ordre", () => {
    render(page()); click(title); search(" REVISION  indice ");
    expect(screen.getByRole("status")).toHaveTextContent("1 rubrique");
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" });
    expect(screen.getByRole("heading")).toHaveTextContent("Locatif › Baux");
  });

  it("125 signale une recherche vide de résultats et la réinitialise au clavier", () => {
    render(page()); click(title); search("introuvable");
    expect(screen.getByRole("status")).toHaveTextContent("Aucun résultat");
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    expect(screen.getByRole("status")).toHaveTextContent("4 rubriques");
    expect(screen.getByRole("searchbox")).toHaveFocus();
  });

  it("126 parcourt seulement les fiches filtrées et conserve la requête au retour", () => {
    render(page()); click(title); search("loyer"); click("Lots");
    expect(screen.getByText("Fiche précédente")).toBeDisabled();
    click("Fiche suivante");
    expect(screen.getByRole("heading")).toHaveTextContent("Baux · 2/2");
    expect(screen.getByText("Fiche suivante")).toBeDisabled();
    click("Retour aux résultats");
    expect(screen.getByRole("searchbox")).toHaveValue("loyer");
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("127 consulte le repère sans déplacer la reprise", () => {
    localStorage.setItem("onboarding-wizard-step-Atlas", "2");
    render(page()); click(title); click("Relire mon repère · Locataires");
    expect(screen.getByRole("heading")).toHaveTextContent("Locataires");
    click("Fiche suivante");
    expect(localStorage.getItem("onboarding-wizard-step-Atlas")).toBe("2");
  });

  it("128 conserve le lien facultatif et distingue une adresse vérifiée", () => {
    const view = render(page()); click(title);
    expect(screen.getByText(/Facultative/)).toBeVisible();
    view.rerender(<DashboardOnboarding societyId="Atlas" progress={{ ...progress, steps: [{ ...progress.steps[0], done: true }] }} />);
    expect(screen.getByText(/Vérifiée/)).toBeVisible();
    expect(screen.getByRole("link")).toHaveAttribute("href", "/parametres/facturation");
  });

  it("129 conserve la recherche en pause et la supprime sur fermeture explicite", () => {
    render(page()); click(title); search("garant"); click(title); click(title);
    expect(screen.getByRole("searchbox")).toHaveValue("garant");
    click("Fermer et effacer la recherche");
    expect(screen.getByText(title)).toHaveFocus();
    click(title);
    expect(screen.getByRole("searchbox")).toHaveValue("");
  });

  it("130 efface les recherches en changeant de société et exclut la démo", () => {
    const view = render(page()); click(title); search("garant");
    activeSociety.current = { id: "Delta", isDemo: false };
    view.rerender(page());
    expect(screen.queryByText(title)).toBeNull();
    view.rerender(page("Delta")); click(title);
    expect(screen.getByRole("searchbox")).toHaveValue("");
    activeSociety.current = { id: "Delta", isDemo: true };
    view.rerender(page("Delta"));
    expect(screen.queryByText(title)).toBeNull();
  });
});

describe("Aide contextuelle et consultation", () => {
  const title = "Prise en main terminée · Consulter l’aide";
  const progress = { total: 4, completed: 4, percent: 100, allRequiredDone: true, steps: [] };
  const page = (id = "Atlas") => <DashboardOnboarding societyId={id} progress={progress} />;
  const click = (name: string) => fireEvent.click(screen.getByText(name));
  const search = (value: string) => fireEvent.change(screen.getByRole("searchbox"), { target: { value } });
  const filter = (value: string) => fireEvent.change(screen.getByLabelText("Filtrer les fiches"), { target: { value } });
  const open = () => { const view = render(page()); click(title); return view; };
  beforeEach(() => {
    localStorage.clear();
    activeSociety.current = { id: "Atlas", isDemo: false };
    push.mockClear();
  });

  it("141 consulte les fiches pendant la configuration sans changer la progression", () => {
    const step = { key: "first_lease" as const, title: "Premier bail", done: false,
      description: "Bail en cours", ctaLabel: "Assistant", href: "/baux/nouveau/complet" };
    render(<DashboardOnboarding societyId="Atlas" progress={{ total: 4, completed: 3, percent: 75,
      allRequiredDone: false, steps: [step] }} />);
    click("Consulter l’aide pendant la configuration");
    click("Lots");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "75");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });

  it.each([["batiment", "Immeubles"], ["studio", "Lots"], ["occupant", "Locataires"], ["indexation", "Baux"]])(
    "142 retrouve %s par son vocabulaire métier", (query, label) => {
      open(); search(query);
      expect(screen.getByRole("status")).toHaveTextContent("1 rubrique");
      expect(screen.getByRole("button", { name: label })).toBeVisible();
    });

  it("143–144 combine menu et requête et retire seulement le filtre bloquant", () => {
    open(); filter("Patrimoine");
    expect(screen.getByRole("status")).toHaveTextContent("2 rubriques");
    search("garant");
    click("Voir les résultats hors filtre (1)");
    expect(screen.getByRole("searchbox")).toHaveValue("garant");
    expect(screen.getByText("Locataires")).toBeVisible();
  });

  it("145–146 propose une recherche de secours puis souligne le conseil trouvé", () => {
    open(); search("introuvable"); click("Essayer « surface »"); click("Lots");
    expect(screen.getByText(/Renseignez la surface/).tagName).toBe("MARK");
  });

  it("147–148 épingle deux fiches, filtre et retire une fiche sans laisser une sélection cachée", () => {
    open(); click("Lots"); click("Ajouter aux favoris"); click("Baux"); click("Ajouter aux favoris");
    filter("pins");
    expect(screen.getByRole("status")).toHaveTextContent("2 rubriques");
    click("Lots"); click("Retirer des favoris");
    expect(screen.getByRole("searchbox")).toHaveFocus();
    expect(screen.queryByRole("region")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("1 rubrique");
  });

  it("149 conserve les trois dernières fiches distinctes et efface les consultations séparément", () => {
    open();
    for (const name of ["Lots", "Immeubles", "Baux", "Locataires", "Baux"]) click(name);
    click("Ajouter aux favoris"); click("Dernières fiches (3)");
    expect(screen.getAllByText(/^Revoir ·/).map(el => el.textContent)).toEqual(["Revoir · Baux", "Revoir · Locataires", "Revoir · Immeubles"]);
    click("Effacer les fiches récentes");
    expect(screen.queryByText(/^Dernières fiches/)).toBeNull();
    expect(screen.getByText("Retirer des favoris")).toBeVisible();
    expect(localStorage.length).toBe(0);
  });

  it("150 navigue au clavier dans les résultats et oublie les favoris au changement de société", () => {
    const view = open();
    fireEvent.keyDown(screen.getByText("Immeubles"), { key: "End" });
    expect(screen.getByText("Baux")).toHaveFocus();
    fireEvent.keyDown(screen.getByText("Baux"), { key: "ArrowLeft" });
    expect(screen.getByText("Locataires")).toHaveFocus();
    click("Locataires"); click("Ajouter aux favoris");
    activeSociety.current = { id: "Delta", isDemo: false };
    view.rerender(page("Delta")); click(title);
    expect(screen.getByText("Mes favoris (0)")).toBeInTheDocument();
    expect(screen.queryByText(/^Dernières fiches/)).toBeNull();
  });
});

describe("Démonstration et interruptions", () => {
  const request = vi.fn();
  const open = () => fireEvent.click(screen.getByRole("button", { name: /Explorer une démo/ }));
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    request.mockReset();
    activeSociety.current = { id: "society-1", isDemo: false };
    vi.stubGlobal("fetch", request);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("reste hors ligne sans envoi et reprend uniquement sur geste explicite", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    render(<OnboardingWizard />);
    open();
    expect(screen.getByRole("alert")).toHaveTextContent("Aucune demande envoyée");
    online.mockReturnValue(true);
    fireEvent(window, new Event("online"));
    expect(request).not.toHaveBeenCalled();
    request.mockResolvedValue(Response.json({ data: { status: "existante", societyId: "demo" } }));
    open();
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(request).toHaveBeenCalledOnce();
  });

  it.each([[400, "Demande refusée"], [401, "Session expirée"], [403, "Votre profil"], [429, "Patientez"]] as const)(
    "explique le refus %d sans divulguer le détail interne", async (status, reason) => {
      request.mockResolvedValue(Response.json({ error: "interne" }, { status }));
      render(<OnboardingWizard />);
      open();
      expect(await screen.findByRole("alert")).toHaveTextContent(reason);
      expect(screen.queryByText(/interne/)).toBeNull();
      expect(!!screen.queryByText("Actualiser la page")).toBe(status === 401);
      expect(push).not.toHaveBeenCalled();
    });

  it.each([null, "society-1", " "])("exige un identifiant distinct et renseigné (%s)", async societyId => {
    request.mockResolvedValue(Response.json({ data: { status: "creee", societyId } }));
    render(<OnboardingWizard />);
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent("non confirmée");
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("annonce le délai, coupe l’attente et ignore le retour tardif", async () => {
    vi.useFakeTimers();
    let finish!: (value: Response) => void;
    request.mockReturnValue(new Promise<Response>(resolve => { finish = resolve; }));
    render(<OnboardingWizard />);
    open();
    expect(screen.getByText("Ouverture de la démo en cours…").parentElement).toHaveFocus();
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByText(/La préparation continue/)).toBeVisible();
    act(() => vi.advanceTimersByTime(15000));
    expect(request.mock.calls[0][1].signal.aborted).toBe(true);
    const dialog = screen.getByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(screen.getByText("Actualiser la page")).toHaveFocus();
    expect(screen.getByText("Saisir progressivement").closest("button")).toBeDisabled();
    await act(async () => finish(Response.json({ data: { status: "creee", societyId: "demo" } })));
    expect(request).toHaveBeenCalledOnce();
    expect(push).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it.each(["réseau", "corps illisible", "serveur"])("ne rejoue pas le POST après incident %s", async kind => {
    if (kind === "réseau") request.mockRejectedValue(new Error("incident"));
    else request.mockResolvedValue(kind === "serveur" ? Response.json({}, { status: 500 }) : new Response("html"));
    render(<OnboardingWizard />);
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent("société active");
    expect(screen.getByText("Actualiser la page")).toBeEnabled();
    expect(request).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem("onboarding-wizard-paused-society-1")).toBeNull();
  });
});

describe("Repères de lecture entre onglets", () => {
  const marker = "onboarding-wizard-step-society-1";
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const blocked = () => { throw new Error("indisponible"); };
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    activeSociety.current = { id: "society-1", isDemo: false };
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each(["2e0", " 2", "02", "-1", "4", "1.5"])("301 ignore le repère invalide %s", raw => {
    localStorage.setItem(marker, raw);
    render(<OnboardingWizard />);
    expect(screen.getByText(/^Aucun repère sur/)).toBeVisible();
    expect(screen.getByText("Étape 1 sur 4")).toBeVisible();
  });

  it("302–304 distingue le début enregistré, reprend sans navigation et conserve le repère", () => {
    render(<OnboardingWizard />);
    click("Mémoriser cette étape");
    expect(screen.getByText(/^Repère de lecture/)).toHaveTextContent("1/4");
    click("Baux");
    click("Rejoindre le repère");
    expect(screen.getByText("Étape 1 sur 4")).toBeVisible();
    click("Lots");
    click("Quitter en gardant le repère");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(localStorage.getItem(marker)).toBe("0");
    expect(push).not.toHaveBeenCalled();
  });

  it.each(["Reprendre plus tard", "Passer le guide", "Consulter les lots"])("305–306 protège la modification externe pendant %s", action => {
    render(<OnboardingWizard />);
    click("Lots");
    localStorage.setItem(marker, "3");
    fireEvent(window, new StorageEvent("storage", { key: marker, newValue: "3" }));
    expect(screen.getByText(/Repère modifié ailleurs/)).toBeVisible();
    expect(screen.getByText("Étape 2 sur 4")).toBeVisible();
    click(action);
    expect(localStorage.getItem(marker)).toBe("3");
  });

  it("307 accepte le remplacement explicite et détecte aussi un conflit sans événement", () => {
    render(<OnboardingWizard />);
    click("Lots");
    localStorage.setItem(marker, "3");
    click("Mémoriser cette étape");
    expect(localStorage.getItem(marker)).toBe("3");
    click("Remplacer par cette étape");
    expect(localStorage.getItem(marker)).toBe("1");
    expect(screen.queryByText(/Repère modifié ailleurs/)).toBeNull();
  });

  it("308 conserve le repère si la pause de session échoue", () => {
    vi.stubGlobal("sessionStorage", { getItem: blocked, setItem: blocked });
    render(<OnboardingWizard />);
    click("Locataires");
    click("Reprendre plus tard");
    expect(localStorage.getItem(marker)).toBe("2");
    expect(toastError).toHaveBeenCalledWith(expect.stringMatching(/Pause non mémorisée/));
  });

  it("309 respecte la pause si le stockage local est bloqué", () => {
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked });
    const view = render(<OnboardingWizard />);
    expect(screen.getByText(/Stockage inaccessible/)).toBeVisible();
    click("Reprendre plus tard");
    view.unmount();
    render(<OnboardingWizard />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("310 signale un refus d’écriture et permet de poursuivre", () => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: blocked });
    render(<OnboardingWizard />);
    click("Mémoriser cette étape");
    expect(screen.getByRole("alert")).toHaveTextContent("Impossible de modifier");
    click("Suivant");
    expect(screen.getByText("Étape 2 sur 4")).toBeVisible();
  });
});
