import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { WorkItem } from "@/lib/work-queue";
import { WorkExecution } from "./work-execution";

const { revisions } = vi.hoisted(() => ({ revisions: vi.fn() }));
vi.mock("@/actions/rent-revision-list", () => ({ getSocietyRevisions: revisions }));
vi.mock("../../facturation/[id]/_components/payment-form", () => ({ default: () => null }));
vi.mock("./reminder-form", () => ({ ReminderForm: () => null }));
vi.mock("@/components/revisions/revision-card", () => ({
  RevisionCard: ({ revision, confirmValidation }: { revision: { id: string }; confirmValidation: boolean }) =>
    <p>{confirmValidation ? revision.id : "sans confirmation"}</p>,
}));

const open = () => WorkExecution({ societyId: "soc", back: "/a-traiter", canPay: false,
  canRemind: false, canSeeBalance: false, item: {
    entityId: "revision-2", type: "rent_revision", href: "/baux/bail?tab=loyer",
  } as WorkItem });
const proposal = { id: "revision-2", status: "PROPOSEE", lease: { id: "bail", status: "EN_COURS" } };

it("charge uniquement la proposition sélectionnée sur le bail de la tâche", async () => {
  revisions.mockResolvedValueOnce({ success: true, data: [proposal] });
  render(await open());
  expect(revisions).toHaveBeenCalledWith("soc", { leaseId: "bail", ids: ["revision-2"], statuses: ["PROPOSEE"], limit: 1 });
  expect(screen.getByText("revision-2")).toBeInTheDocument();
});

it.each([{ id: "autre" }, { status: "VALIDEE" }, { lease: { id: "bail", status: "RESILIE" } }])(
  "ne propose aucune décision si le dossier a changé %o", async change => {
    revisions.mockResolvedValueOnce({ success: true, data: [{ ...proposal, ...change }] });
    render(await open());
    expect(screen.getByRole("status")).toHaveTextContent("plus en attente");
  },
);
