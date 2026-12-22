// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LeaseExitSummary } from "@/actions/lease-exit";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/actions/lease-exit", () => ({
  addDepositRetention: vi.fn(),
  deleteDepositMovement: vi.fn(),
  previewLeaseExit: vi.fn().mockResolvedValue(null),
  recordDepositRefund: vi.fn(),
  recordLeaseExit: vi.fn(),
  recordLeaseNotice: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { LeaseExitPanel } from "./lease-exit-panel";

function summary(status: string): LeaseExitSummary {
  return {
    leaseId: "lease-1",
    tenantId: "tenant-1",
    leaseType: "HABITATION",
    status,
    exitDate: null,
    scheduledExit: false,
    monthlyRentHT: 800,
    notice: null,
    depositRefundDueDate: null,
    depositOverdue: false,
    latePenalty: { monthsLate: 0, amount: 0 },
    acquiredLatePenalty: 0,
    movements: [],
    draftInvoices: [],
    tenantBalance: 0,
    statement: {
      depositHeld: 800,
      totalRetentions: 0,
      balanceDue: 0,
      net: 800,
      refundsPaid: 0,
      latePenalty: 0,
      remainingToRefund: 800,
      remainingDueByTenant: 0,
    },
  };
}

function renderPanel(status = "EN_COURS") {
  return render(
    <LeaseExitPanel
      societyId="soc-1"
      leaseId="lease-1"
      leaseType="HABITATION"
      isFurnished={null}
      leaseStartDate="2024-01-01T00:00:00.000Z"
      currentTermEnd="2027-01-01T00:00:00.000Z"
      summary={summary(status)}
    />,
  );
}

describe("LeaseExitPanel — ouverture par « Résilier le bail »", () => {
  beforeEach(() => {
    window.location.hash = "";
    Element.prototype.scrollIntoView = vi.fn();
  });

  it("porte l'ancre du bloc et ouvre la sortie effective sur #resilier", async () => {
    const { container } = renderPanel();
    expect(container.querySelector("#sortie-du-locataire")).not.toBeNull();
    expect(screen.queryByText("Sortie effective du locataire")).toBeNull();

    act(() => {
      window.location.hash = "resilier";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });

    await waitFor(() => expect(screen.getByText("Sortie effective du locataire")).toBeInTheDocument());
  });

  it("n'ouvre rien sur un bail déjà résilié", async () => {
    window.location.hash = "resilier";
    renderPanel("RESILIE");
    expect(screen.queryByText("Sortie effective du locataire")).toBeNull();
  });
});

describe("LeaseExitPanel — restitution du dépôt (A281)", { timeout: 20000 }, () => {
  function terminatedSummary(remainingToRefund: number, totalRetentions = 0): LeaseExitSummary {
    const base = summary("RESILIE");
    return {
      ...base,
      exitDate: new Date("2026-11-25T00:00:00.000Z"),
      statement: { ...base.statement, depositHeld: 900, totalRetentions, net: remainingToRefund, remainingToRefund },
    };
  }

  function panel(s: LeaseExitSummary) {
    return (
      <LeaseExitPanel
        societyId="soc-1"
        leaseId="lease-1"
        leaseType="HABITATION"
        isFurnished={null}
        leaseStartDate="2024-01-01T00:00:00.000Z"
        currentTermEnd={null}
        summary={s}
      />
    );
  }

  it("le montant proposé suit le reste à restituer après une retenue de 200 € (900 → 700 €)", () => {
    const { rerender } = render(panel(terminatedSummary(900)));
    expect(screen.getByLabelText("Montant restitué")).toHaveValue("900,00");
    rerender(panel(terminatedSummary(700, 200)));
    expect(screen.getByLabelText("Montant restitué")).toHaveValue("700,00");
  });

  it("dépassement signalé par le serveur : confirmation explicite, puis renvoi avec confirmerDepassement", async () => {
    const { recordDepositRefund } = await import("@/actions/lease-exit");
    const mock = vi.mocked(recordDepositRefund);
    mock.mockReset();
    mock
      .mockResolvedValueOnce({
        success: false,
        error: "dépassement",
        depassementRestitution: { resteARestituer: 700, montant: 900, depassement: 200 },
      })
      .mockResolvedValueOnce({ success: true, data: { id: "mv-1", latePenalty: 0 } });

    render(panel(terminatedSummary(700, 200)));
    fireEvent.change(screen.getByLabelText("Montant restitué"), { target: { value: "900" } });
    fireEvent.click(screen.getByRole("button", { name: "Restituer" }));

    const alert = await screen.findByText(/le locataire deviendrait débiteur/, undefined, { timeout: 10000 });
    expect(alert).toBeInTheDocument();
    expect(mock.mock.calls[0]![1]).toMatchObject({ amount: 900, confirmerDepassement: false });

    // Le panneau peut apparaître pendant que la première transition désactive encore le bouton.
    const confirmRefund = () => screen.getByRole("button", { name: /Confirmer la restitution/ });
    await waitFor(() => expect(confirmRefund()).toBeEnabled(), { timeout: 10000 });
    fireEvent.click(confirmRefund());
    await waitFor(() => expect(mock).toHaveBeenCalledTimes(2), { timeout: 10000 });
    expect(mock.mock.calls[1]![1]).toMatchObject({ amount: 900, confirmerDepassement: true });
  });
});
