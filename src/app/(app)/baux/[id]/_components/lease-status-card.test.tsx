// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  updateLease: vi.fn(),
  transferLeaseTenant: vi.fn(),
  refresh: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }));
vi.mock("@/actions/lease", () => ({
  updateLease: mocks.updateLease,
  transferLeaseTenant: mocks.transferLeaseTenant,
}));
vi.mock("sonner", () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess } }));

import { LeaseStatusCard } from "./lease-status-card";

function renderCard() {
  return render(
    <LeaseStatusCard
      leaseId="lease-1"
      societyId="soc-1"
      currentStatus="EN_COURS"
      tenants={[]}
      tenantHistories={[]}
      legalEvents={[]}
      legalEventsCount={0}
      inspections={[]}
      inspectionsCount={0}
    />,
  );
}

async function clickResilier() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /Autres actions/ }));
  await user.click(await screen.findByRole("menuitem", { name: /Résilier le bail/ }));
}

describe("LeaseStatusCard — Résilier le bail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.location.hash = "";
    document.getElementById("sortie-du-locataire")?.remove();
  });

  it("ouvre la sortie du locataire au lieu de changer le statut", async () => {
    const exitCard = document.createElement("div");
    exitCard.id = "sortie-du-locataire";
    document.body.appendChild(exitCard);
    renderCard();

    await clickResilier();

    expect(window.location.hash).toBe("#resilier");
    expect(mocks.updateLease).not.toHaveBeenCalled();
  });

  it("signale l'absence du bloc de sortie sans jamais résilier par changement de statut", async () => {
    renderCard();

    await clickResilier();

    expect(mocks.toastError).toHaveBeenCalledWith(expect.stringContaining("Sortie du locataire"));
    expect(window.location.hash).toBe("");
    expect(mocks.updateLease).not.toHaveBeenCalled();
  });
});
