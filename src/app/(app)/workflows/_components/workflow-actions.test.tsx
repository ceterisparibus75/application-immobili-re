// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { runWorkflow, toast } = vi.hoisted(() => ({
  runWorkflow: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/actions/workflow", () => ({ runWorkflow, toggleWorkflow: vi.fn(), deleteWorkflow: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { WorkflowActions } from "./workflow-actions";

beforeEach(() => vi.clearAllMocks());

describe("WorkflowActions — exécution manuelle (A303)", () => {
  it("A303 — condition non remplie : l'écran annonce « aucune action », pas « Workflow exécuté »", async () => {
    runWorkflow.mockResolvedValue({
      success: true,
      data: { runId: "run-1", actionsPerformed: false, message: "Condition non remplie : aucune action effectuée." },
    });
    render(<WorkflowActions societyId="soc" workflowId="wf" workflowName="Relance" isActive />);
    fireEvent.click(screen.getByRole("button", { name: /Exécuter/ }));
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith("Condition non remplie : aucune action effectuée."));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("A303 — actions effectuées : succès", async () => {
    runWorkflow.mockResolvedValue({ success: true, data: { runId: "run-1", actionsPerformed: true, message: "Workflow exécuté" } });
    render(<WorkflowActions societyId="soc" workflowId="wf" workflowName="Relance" isActive />);
    fireEvent.click(screen.getByRole("button", { name: /Exécuter/ }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Workflow exécuté"));
  });
});

describe("WorkflowActions — exécution en cours ou interrompue (A302)", () => {
  it("A302 — bouton Exécuter désactivé et avertissement affiché", () => {
    render(<WorkflowActions societyId="soc" workflowId="wf" workflowName="Relance" isActive runInProgress />);
    expect(screen.getByRole("button", { name: /Exécuter/ })).toBeDisabled();
    expect(screen.getByText(/reprise automatiquement.*Ne la relancez pas/)).toBeInTheDocument();
  });
});
