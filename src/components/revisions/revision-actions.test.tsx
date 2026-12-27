// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/actions/rent-revision", () => ({
  fileRevisionLetter: vi.fn(),
  markRevisionNotified: vi.fn(),
  previewRevisionDatedDemand: vi.fn(),
  recalculateRevision: vi.fn(),
  rejectRevision: vi.fn(),
  renounceRevision: vi.fn(),
  resumeRevisionNotificationRecord: vi.fn(),
  sendRevisionNotification: vi.fn(),
  validateRevision: vi.fn(),
  validateAndNotifyRevision: vi.fn(),
}));
vi.mock("@/actions/revision-invoice-impact", () => ({ getRevisionInvoiceImpact: vi.fn(), recalculateDraftsForRevision: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

import { RevisionActions, type RevisionActionTarget } from "./revision-actions";

const revision: RevisionActionTarget = {
  id: "rev-1",
  status: "VALIDEE",
  isStale: false,
  notifiedAt: "2027-01-05T00:00:00.000Z",
  notificationFileUrl: "leases/soc-1/revisions/2027/courrier.pdf",
  letterToFile: true,
  regime: "REVISION_TRIENNALE",
};

describe("« Classer le courrier » selon le droit de modification", () => {
  it("bail résilié (actions de décision fermées) : bouton présent pour un utilisateur qui peut modifier", () => {
    render(<RevisionActions societyId="soc-1" revision={revision} canEdit={false} canWrite />);
    expect(screen.getByRole("button", { name: /Classer le courrier/ })).toBeTruthy();
    expect(screen.getByText(/Utilisez « Classer le courrier »/)).toBeTruthy();
  });

  it("lecture seule : alerte visible, bouton et invitation absents, même sur un bail en cours", () => {
    render(<RevisionActions societyId="soc-1" revision={revision} canEdit canWrite={false} />);
    expect(screen.getByText(/Courrier à classer dans les documents/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Classer le courrier/ })).toBeNull();
    expect(screen.queryByText(/Utilisez « Classer le courrier »/)).toBeNull();
  });
});

it("demande confirmation pour une proposition et masque le bouton pour une révision validée", () => {
  const pending = { ...revision, status: "PROPOSEE" as const, notifiedAt: null, letterToFile: false, notificationFileUrl: null }
  const view = render(<RevisionActions societyId="soc-1" revision={pending} canEdit canWrite />)
  fireEvent.click(screen.getByRole("button", { name: "Valider et notifier" }))
  expect(screen.getByRole("button", { name: "Confirmer la validation et l’envoi" })).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Annuler" }))
  view.rerender(<RevisionActions societyId="soc-1" revision={revision} canEdit canWrite />)
  expect(screen.queryByRole("button", { name: "Valider et notifier" })).toBeNull()
})

it("À traiter permet de relire puis annuler la validation sans envoi", async () => {
  const actions = await import("@/actions/rent-revision");
  render(<RevisionActions societyId="soc-1" confirmValidation canEdit canWrite
    revision={{ ...revision, status: "PROPOSEE", notifiedAt: null, effectiveDate: "2027-01-19", letterToFile: false }} />);
  fireEvent.click(screen.getByRole("button", { name: "Valider" }));
  expect(screen.getByRole("button", { name: "Confirmer la validation" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
  expect(actions.validateRevision).not.toHaveBeenCalled();
  expect(actions.sendRevisionNotification).not.toHaveBeenCalled();
  expect(actions.validateAndNotifyRevision).not.toHaveBeenCalled();
});
