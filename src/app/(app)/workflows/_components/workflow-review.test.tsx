import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { workflowReviewProposal } from "@/lib/workflow-review-proposal";
import { WorkflowReview } from "./workflow-review";

const step = { id: "m", type: "send_email", config: { body: "Contenu fictif privé" } };
const result = { stepId: "m", status: "uncertain", startedAt: "2026-12-27T09:00:00.000Z" };
const journal = { version: 2, context: { societyId: "A" }, plan: [step], results: [result] };
const run = { status: "FAILED", stepResults: journal };

it.each([
  null, [result], { ...journal, version: 1 }, { ...journal, plan: [step, step] },
  { ...journal, results: [result, result] }, { ...journal, results: [{ ...result, startedAt: "2026-02-31T00:00:00.000Z" }] },
  { ...journal, results: [{ ...result, status: "running" }] }, { ...journal, plan: [{ ...step, type: "unknown" }] },
])("s’abstient en cas de preuve incomplète ou ambiguë %#", (stepResults) => {
  expect(workflowReviewProposal("A", { ...run, stepResults })).toBeNull();
});

it("ignore une autre société et les exécutions non terminées", () => {
  expect(workflowReviewProposal("B", run)).toBeNull();
  expect(workflowReviewProposal("A", { ...run, status: "RUNNING" })).toBeNull();
});

it("distingue la preuve d’un appel externe", () => {
  expect(workflowReviewProposal("A", { ...run, stepResults: { ...journal, plan: [{ ...step, type: "webhook" }] } })?.check).toContain("requête");
});

it("simule le choix humain sans transmission et réinitialise la décision si le constat change", () => {
  const request = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Interdit"));
  try {
    const proposal = workflowReviewProposal("A", run)!;
    expect(JSON.stringify(proposal)).not.toContain("privé");
    render(<WorkflowReview proposal={proposal} />);
    fireEvent.click(screen.getByText(/Vérifier sans relancer/));
    expect(screen.getByText(/étape 1 · Courriel · début le 27\/12\/2026 10:00/)).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
    const select = screen.getByRole("combobox");
    fireEvent.change(select, { target: { value: "missing" } });
    expect(screen.getByText(/Garder le dossier/)).toBeVisible();
    fireEvent.click(screen.getByText("Retenir pour examen"));
    expect(screen.getByRole("status")).toHaveTextContent("Rien n’a été enregistré");
    fireEvent.change(select, { target: { value: "confirmed" } });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText(/éviter un doublon/)).toBeVisible();
    fireEvent.change(select, { target: { value: "rejected" } });
    expect(screen.getByText(/examiner le refus/)).toBeVisible();
    fireEvent.click(screen.getByText("Écarter"));
    expect(screen.getByRole("status")).toHaveTextContent("écartée");
    expect(request).not.toHaveBeenCalled();
  } finally { request.mockRestore(); }
});

it("isole deux panneaux, retire les avis périmés et oublie le choix au redémarrage", () => {
  const request = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Interdit"));
  const write = vi.spyOn(Storage.prototype, "setItem");
  try {
    const open = () => {
      const view = render(<WorkflowReview proposal={workflowReviewProposal("A", run)!} />);
      const panel = within(view.container);
      fireEvent.click(panel.getByText(/Vérifier sans relancer/));
      fireEvent.click(panel.getByLabelText(/Essayer sur/));
      return { panel, close: view.unmount };
    };
    const { panel: a, close } = open();
    const { panel: b } = open();
    const ask = () => fireEvent.click(a.getByText(/Le silence prouve/));
    const status = () => a.getByRole("status");
    fireEvent.change(b.getByLabelText(/Société fictive/), { target: { value: "Boréal" } });
    fireEvent.change(b.getByLabelText(/Session fictive/), { target: { value: "Soir" } });
    fireEvent.click(b.getByText(/Puis-je relancer/));
    expect(b.queryByText(/AT-/)).toBeNull();
    for (const [label, value] of [[/Événement/, "AT-3"], [/Session fictive/, "Soir"], [/Version de pièce/, "v3"]] as const) {
      ask();
      expect(status()).toHaveTextContent("ni remise ni échec");
      fireEvent.change(a.getByLabelText(label), { target: { value } });
      expect(status()).toBeEmptyDOMElement();
    }
    ask();
    expect(status()).toHaveTextContent("Version différente");
    fireEvent.change(a.getByLabelText(/Version de pièce/), { target: { value: "v1" } });
    ask();
    fireEvent.click(a.getByLabelText(/Simuler un doublon/));
    expect(status()).toBeEmptyDOMElement();
    ask();
    expect(status()).toHaveTextContent("en double");
    fireEvent.click(a.getByLabelText(/Simuler un doublon/));
    ask();
    fireEvent.change(a.getByLabelText(/Société fictive/), { target: { value: "Boréal" } });
    expect(status()).toBeEmptyDOMElement();
    expect(a.queryByText(/AT-/)).toBeNull();
    expect(b.getByRole("status")).toHaveTextContent("Impossible de recommander");
    ask();
    close();
    expect(open().panel.getByRole("status")).toBeEmptyDOMElement();
    expect(request).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  } finally { request.mockRestore(); write.mockRestore(); }
});
