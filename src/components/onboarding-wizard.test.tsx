// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getWizardSteps, OnboardingWizard } from "./onboarding-wizard";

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
      vi.fn().mockResolvedValue({ ok: false, json: async () => ({ error: "Accès refusé" }) })
    );
    render(<OnboardingWizard />);

    fireEvent.click(screen.getByRole("button", { name: /Ouvrir la société de démo/ }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Accès refusé"));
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
