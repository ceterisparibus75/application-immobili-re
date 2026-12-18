/**
 * Relecture R14 (17/12/2026) : le refus d'un plan à chronologie inversée ne
 * s'affiche plus en entier dans le toast (750 caractères) — message court et
 * renvoi vers la fiche, qui porte l'explication.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));
const toastError = vi.fn();
vi.mock("sonner", () => ({ toast: { error: (...args: unknown[]) => toastError(...args), success: vi.fn() } }));
const post = vi.fn();
vi.mock("@/actions/fixed-asset", () => ({ postFixedAssetDepreciation: (...args: unknown[]) => post(...args) }));

import { PostDepreciationButton } from "./post-depreciation-button";
import { SERVICE_START_BEFORE_ACQUISITION_PLAN_MESSAGE } from "@/lib/fixed-assets";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("PostDepreciationButton", () => {
  it("plan à chronologie inversée : toast court avec renvoi vers la fiche", async () => {
    post.mockResolvedValue({ success: false, error: SERVICE_START_BEFORE_ACQUISITION_PLAN_MESSAGE });
    render(React.createElement(PostDepreciationButton, { societyId: "s", fixedAssetId: "a1", fiscalYear: 2026 }));
    fireEvent.click(screen.getByRole("button", { name: /Générer/ }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    const [message, options] = toastError.mock.calls[0] as [string, { action: { label: string; onClick: () => void } }];
    expect(message.length).toBeLessThan(160);
    expect(message).toContain("mise en service antérieure à l'acquisition");
    expect(options.action.label).toBe("Ouvrir la fiche");
    options.action.onClick();
    expect(push).toHaveBeenCalledWith("/comptabilite/immobilisations/a1");
  });

  it("autre refus : message du serveur inchangé", async () => {
    post.mockResolvedValue({ success: false, error: "Aucune dotation à comptabiliser pour cet exercice" });
    render(React.createElement(PostDepreciationButton, { societyId: "s", fixedAssetId: "a1", fiscalYear: 2026 }));
    fireEvent.click(screen.getByRole("button", { name: /Générer/ }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Aucune dotation à comptabiliser pour cet exercice"));
  });
});
