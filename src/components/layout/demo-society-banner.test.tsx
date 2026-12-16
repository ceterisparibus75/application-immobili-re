// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const push = vi.fn();
const refresh = vi.fn();
const confirm = vi.fn();
const activeSociety = vi.hoisted(() => ({ current: { id: "demo-1", isDemo: true } as { id: string; isDemo: boolean } }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => confirm }));
vi.mock("@/providers/society-provider", () => ({ useSociety: () => ({ activeSociety: activeSociety.current }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { DemoSocietyBanner } from "./demo-society-banner";

describe("DemoSocietyBanner (A264)", () => {
  beforeEach(() => {
    push.mockClear();
    refresh.mockClear();
    confirm.mockReset();
    activeSociety.current = { id: "demo-1", isDemo: true };
  });
  afterEach(() => vi.unstubAllGlobals());

  it("n'apparaît pas dans une société réelle", () => {
    activeSociety.current = { id: "soc-1", isDemo: false };
    const { container } = render(<DemoSocietyBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it("annonce la société de démonstration", () => {
    render(<DemoSocietyBanner />);
    expect(screen.getByText("Société de démonstration")).toBeInTheDocument();
  });

  it("suppression refusée à la confirmation : aucun appel", async () => {
    confirm.mockResolvedValue(false);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<DemoSocietyBanner />);
    fireEvent.click(screen.getByRole("button", { name: /Supprimer la démo/ }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("suppression confirmée : DELETE de la démo puis retour sur la société réelle", async () => {
    confirm.mockResolvedValue(true);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: { message: "Supprimée", nextSocietyId: "soc-1" } }),
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<DemoSocietyBanner />);
    fireEvent.click(screen.getByRole("button", { name: /Supprimer la démo/ }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/dashboard"));
    expect(fetchMock).toHaveBeenCalledWith("/api/onboarding/demo?societyId=demo-1", { method: "DELETE" });
  });
});
