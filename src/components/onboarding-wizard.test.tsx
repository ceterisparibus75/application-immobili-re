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

vi.mock("@/providers/society-provider", () => ({
  useSociety: () => ({ activeSociety: { id: "society-1" } }),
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

    fireEvent.click(screen.getByRole("button", { name: /Charger les données démo/ }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Accès refusé"));
    expect(localStorage.getItem("onboarding-wizard-seen-society-1")).toBeNull();
    expect(push).not.toHaveBeenCalled();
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
