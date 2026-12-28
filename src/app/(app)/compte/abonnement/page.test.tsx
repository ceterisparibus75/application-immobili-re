// @vitest-environment jsdom
/**
 * Écran Compte › Abonnement — audit externe du 15/12/2026 (A304, A305) et modèle
 * « un abonnement par propriétaire » du 16/12/2026. Actions serveur simulées : aucun
 * appel à Stripe.
 */
import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
  getSubscription: vi.fn(),
  changeSubscriptionPlan: vi.fn(),
  previewPlanChange: vi.fn(),
  previewCancellation: vi.fn(),
  syncCheckoutSession: vi.fn(),
  openBillingPortal: vi.fn(),
  cancelCurrentSubscription: vi.fn(),
  forceSyncSubscription: vi.fn(),
}));

vi.mock("@/actions/subscription", () => actions);
const current = vi.hoisted(() => ({ id: "society-1" }));
vi.mock("@/providers/society-provider", () => ({
  useSociety: () => ({ activeSociety: { id: current.id, name: "SCI Essai" } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const confirmMock = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => confirmMock }));

import AbonnementPage from "./page";

const coverage = (overrides: Record<string, unknown> = {}) => ({
  covered: false,
  planName: null,
  isBillingSociety: false,
  billingSocietyName: null,
  quota: 0,
  coveredCount: 0,
  ownedCount: 1,
  ownerHasOtherSubscription: false,
  ...overrides,
});

function subscriptionData(overrides: Record<string, unknown> = {}) {
  return {
    planId: "STARTER",
    status: "TRIALING",
    trialEnd: new Date(Date.now() + 5 * 86400000).toISOString(),
    currentPeriodEnd: null,
    cancelAt: null,
    features: ["Gestion de patrimoine"],
    limits: { maxLots: 20, maxSocieties: 1, maxUsers: 2 },
    hasStripeCustomer: false,
    hasLivePaidSubscription: false,
    ownerCoverage: coverage(),
    usage: { users: 1, lots: 2 },
    isExempt: false,
    isDemo: false,
    ...overrides,
  };
}

const proActive = (extra: Record<string, unknown> = {}) =>
  subscriptionData({
    planId: "PRO",
    status: "ACTIVE",
    trialEnd: null,
    limits: { maxLots: 50, maxSocieties: 3, maxUsers: 5 },
    hasStripeCustomer: true,
    hasLivePaidSubscription: true,
    ownerCoverage: coverage({ covered: true, planName: "Pro", isBillingSociety: true, billingSocietyName: "SCI Essai", quota: 3, coveredCount: 3, ownedCount: 3 }),
    ...extra,
  });

beforeEach(() => {
  current.id = "society-1";
  vi.clearAllMocks();
  confirmMock.mockResolvedValue(true);
  window.history.replaceState(null, "", "/compte/abonnement");
});

describe("formules proposées", () => {
  it("pendant l'essai : « Souscrire au plan Starter » et les formules supérieures", async () => {
    actions.getSubscription.mockResolvedValue({ success: true, data: subscriptionData() });
    render(<AbonnementPage />);
    expect(await screen.findByRole("button", { name: /Souscrire au plan Starter/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: /Souscrire au plan Pro/ })).toBeEnabled();
    expect(screen.getByText(/Vos jours d'essai restants sont conservés/)).toBeInTheDocument();
  });

  it("avec un contrat Pro en cours, Pro n'est pas reproposé", async () => {
    actions.getSubscription.mockResolvedValue({ success: true, data: proActive() });
    render(<AbonnementPage />);
    await screen.findByRole("button", { name: /Passer au plan Enterprise/ });
    expect(screen.queryByRole("button", { name: /plan Pro/ })).toBeNull();
    expect(screen.getByText(/couvre 3 sociétés du propriétaire : 3 couvertes sur 3/)).toBeInTheDocument();
  });

  it("société couverte par l'abonnement d'une autre société du propriétaire : couverture affichée, aucune souscription", async () => {
    actions.getSubscription.mockResolvedValue({
      success: true,
      data: subscriptionData({
        status: "CANCELED",
        trialEnd: null,
        ownerCoverage: coverage({ covered: true, planName: "Pro", billingSocietyName: "SCI Mère", quota: 3, coveredCount: 2, ownedCount: 2 }),
      }),
    });
    render(<AbonnementPage />);
    expect(await screen.findByText(/Couverte par l'abonnement Pro/)).toBeInTheDocument();
    expect(screen.getByText(/SCI Mère/)).toBeInTheDocument();
    expect(screen.queryByText(/Votre abonnement est annulé/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Souscrire/ })).toBeNull();
  });

  it("société hors quota : lecture seule annoncée, aucune souscription d'un second abonnement", async () => {
    actions.getSubscription.mockResolvedValue({
      success: true,
      data: subscriptionData({
        status: "CANCELED",
        trialEnd: null,
        ownerCoverage: coverage({ covered: false, planName: "Starter", billingSocietyName: "SCI Mère", quota: 1, coveredCount: 1, ownedCount: 2, ownerHasOtherSubscription: true }),
      }),
    });
    render(<AbonnementPage />);
    expect(await screen.findByText(/Cette société n'est pas couverte/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Souscrire/ })).toBeNull();
  });
});

describe("rétrogradation : conséquences affichées avant confirmation", () => {
  it("rétrogradation refusée : le message dit quelles sociétés, la confirmation est impossible", async () => {
    actions.getSubscription.mockResolvedValue({ success: true, data: proActive() });
    actions.previewPlanChange.mockResolvedValue({
      success: true,
      data: {
        blocked: true,
        messages: ["La formule Starter couvre 1 société ; votre compte en compte 3. Ne seraient plus couvertes : « SCI B », « SCI C »."],
        readOnlySocieties: ["SCI B", "SCI C"],
        otherReadOnlyCount: 0,
      },
    });
    render(<AbonnementPage />);
    fireEvent.click(await screen.findByRole("button", { name: /Rétrograder vers Starter/ }));
    await waitFor(() => expect(actions.previewPlanChange).toHaveBeenCalledWith("society-1", "STARTER"));
    expect(await screen.findByText(/Ne seraient plus couvertes/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Confirmer la rétrogradation/ })).toBeDisabled();
    expect(actions.changeSubscriptionPlan).not.toHaveBeenCalled();
  });

  it("dans les limites : confirmation possible", async () => {
    actions.getSubscription.mockResolvedValue({ success: true, data: proActive() });
    actions.previewPlanChange.mockResolvedValue({ success: true, data: { blocked: false, messages: [], readOnlySocieties: [], otherReadOnlyCount: 0 } });
    actions.changeSubscriptionPlan.mockResolvedValue({ success: true, data: { updated: true } });
    render(<AbonnementPage />);
    fireEvent.click(await screen.findByRole("button", { name: /Rétrograder vers Starter/ }));
    expect(await screen.findByText(/Toutes vos sociétés restent couvertes/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Confirmer la rétrogradation/ }));
    await waitFor(() => expect(actions.changeSubscriptionPlan).toHaveBeenCalledWith("society-1", "STARTER", "monthly"));
  });
});

describe("résiliation", () => {
  it("les sociétés qui passeront en lecture seule sont listées avant la validation", async () => {
    actions.getSubscription.mockResolvedValue({ success: true, data: proActive() });
    actions.previewCancellation.mockResolvedValue({
      success: true,
      data: { blocked: false, messages: [], readOnlySocieties: ["SCI Essai", "SCI B"], otherReadOnlyCount: 1 },
    });
    confirmMock.mockResolvedValue(false);
    render(<AbonnementPage />);
    fireEvent.click(await screen.findByRole("button", { name: /Annuler l'abonnement/ }));
    await waitFor(() => expect(confirmMock).toHaveBeenCalled());
    render(<>{confirmMock.mock.calls[0][0].description}</>);
    expect(screen.getByText(/« SCI B »/)).toBeInTheDocument();
    expect(screen.getByText(/1 autre société de votre compte dont vous n'êtes pas membre/)).toBeInTheDocument();
    expect(screen.getByText(/lecture seule/)).toBeInTheDocument();
    expect(actions.cancelCurrentSubscription).not.toHaveBeenCalled();
  });
});

describe("divers", () => {
  it("société de démonstration : aucun bouton de souscription", async () => {
    actions.getSubscription.mockResolvedValue({ success: true, data: subscriptionData({ isDemo: true }) });
    render(<AbonnementPage />);
    expect(await screen.findByText(/La société de démonstration ne se souscrit pas/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Souscrire/ })).toBeNull();
  });

  it("retour de Checkout : la session de retour est synchronisée, pas l'ancien abonnement", async () => {
    window.history.replaceState(null, "", "/compte/abonnement?success=true&session_id=cs_test_42");
    actions.syncCheckoutSession.mockResolvedValue({ success: true, data: { status: "ACTIVE", planId: "PRO" } });
    actions.getSubscription.mockResolvedValue({ success: true, data: proActive() });
    render(<AbonnementPage />);
    await waitFor(() => expect(actions.syncCheckoutSession).toHaveBeenCalledWith("society-1", "cs_test_42"));
    expect(actions.forceSyncSubscription).not.toHaveBeenCalled();
  });
});

describe("nouvelle souscription d'une formule trop petite (décision du 16/12/2026)", () => {
  it("avant le paiement, les sociétés qui resteront en lecture seule sont annoncées ; refus = aucun paiement", async () => {
    actions.getSubscription.mockResolvedValue({ success: true, data: subscriptionData({ status: "CANCELED", trialEnd: null }) });
    actions.previewPlanChange.mockResolvedValue({
      success: true,
      data: { blocked: false, messages: [], readOnlySocieties: ["SCI B"], otherReadOnlyCount: 1 },
    });
    confirmMock.mockResolvedValue(false);
    render(<AbonnementPage />);
    fireEvent.click(await screen.findByRole("button", { name: /Souscrire au plan Starter/ }));
    await waitFor(() => expect(confirmMock).toHaveBeenCalled());
    expect(actions.previewPlanChange).toHaveBeenCalledWith("society-1", "STARTER");
    render(<>{confirmMock.mock.calls[0][0].description}</>);
    expect(screen.getByText(/« SCI B »/)).toBeInTheDocument();
    expect(screen.getByText(/1 autre société de votre compte dont vous n'êtes pas membre/)).toBeInTheDocument();
    expect(actions.changeSubscriptionPlan).not.toHaveBeenCalled();
  });

  it("souscription confirmée malgré tout : le paiement s'ouvre (formule trop petite autorisée)", async () => {
    actions.getSubscription.mockResolvedValue({ success: true, data: subscriptionData({ status: "CANCELED", trialEnd: null }) });
    actions.previewPlanChange.mockResolvedValue({ success: true, data: { blocked: false, messages: [], readOnlySocieties: ["SCI B"], otherReadOnlyCount: 0 } });
    actions.changeSubscriptionPlan.mockResolvedValue({ success: false, error: "test" });
    render(<AbonnementPage />);
    fireEvent.change(await screen.findByLabelText(/Profil fiscal du payeur/), {target:{value:"PART_FR"}});
    expect(screen.getByText(/20,62 € TTC/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: /Souscrire au plan Starter/ }));
    await waitFor(() => expect(actions.changeSubscriptionPlan).toHaveBeenCalledWith("society-1", "STARTER", "monthly", {payer:"PART_FR",siret:""}));
  });

  it("toutes les sociétés couvertes : aucune demande de confirmation", async () => {
    actions.getSubscription.mockResolvedValue({ success: true, data: subscriptionData() });
    actions.previewPlanChange.mockResolvedValue({ success: true, data: { blocked: false, messages: [], readOnlySocieties: [], otherReadOnlyCount: 0 } });
    actions.changeSubscriptionPlan.mockResolvedValue({ success: false, error: "test" });
    render(<AbonnementPage />);
    fireEvent.click(await screen.findByRole("button", { name: /Souscrire au plan Pro/ }));
    await waitFor(() => expect(actions.changeSubscriptionPlan).toHaveBeenCalled());
    expect(confirmMock).not.toHaveBeenCalled();
  });
});

it("réinitialise le formulaire fiscal au changement de société uniquement", async () => {
  actions.getSubscription.mockResolvedValue({ success: true, data: subscriptionData({ status: "CANCELED", trialEnd: null }) });
  const view = render(<AbonnementPage />);
  fireEvent.change(await screen.findByLabelText(/Profil fiscal du payeur/), { target: { value: "PRO_FR" } });
  fireEvent.change(screen.getByPlaceholderText("14 chiffres"), { target: { value: "00000000000000" } });
  view.rerender(<AbonnementPage />);
  expect(screen.getByPlaceholderText("14 chiffres")).toHaveValue("00000000000000");
  for (const id of ["society-2", "society-1"]) {
    current.id = id;
    view.rerender(<AbonnementPage />);
    expect(await screen.findByLabelText(/Profil fiscal du payeur/)).toHaveValue("");
    expect(screen.getByPlaceholderText("14 chiffres")).toHaveValue("");
    expect(actions.getSubscription).toHaveBeenLastCalledWith(id);
  }
  expect(actions.changeSubscriptionPlan).not.toHaveBeenCalled();
});

it("ignore un aperçu tardif de la société précédente sans confirmer de changement", async () => {
  let finish!: () => void;
  actions.getSubscription.mockResolvedValue({ success: true, data: proActive() });
  actions.previewPlanChange.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ success: true, data: { blocked: true, messages: ["Ancien aperçu"], readOnlySocieties: [], otherReadOnlyCount: 0 } });
  }));
  const view = render(<AbonnementPage />);
  fireEvent.click(await screen.findByRole("button", { name: /Rétrograder vers Starter/ }));
  expect(await screen.findByRole("dialog")).toBeInTheDocument();
  current.id = "society-2";
  view.rerender(<AbonnementPage />);
  await screen.findByRole("button", { name: /Rétrograder vers Starter/ });
  await act(async () => { finish(); });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByText("Ancien aperçu")).not.toBeInTheDocument();
  expect(actions.changeSubscriptionPlan).not.toHaveBeenCalled();
});
