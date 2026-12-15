// @vitest-environment jsdom
import { act, render, screen, waitFor } from "@testing-library/react";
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
