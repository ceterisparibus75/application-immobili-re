// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RevisionInvoiceImpact, RevisionInvoiceImpactItem } from "@/actions/revision-invoice-impact";

const actions = vi.hoisted(() => ({
  getRevisionInvoiceImpact: vi.fn(),
  recalculateDraftsForRevision: vi.fn(),
}));
vi.mock("@/actions/revision-invoice-impact", () => actions);
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) =>
    React.createElement("a", { href, className }, children),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

import { RevisionInvoiceImpactDialog, changedImpactItems, loadChangedRevisionImpact } from "./revision-invoice-impact-dialog";

function item(overrides: Partial<RevisionInvoiceImpactItem>): RevisionInvoiceImpactItem {
  return {
    invoiceId: "inv",
    invoiceNumber: null,
    status: "BROUILLON",
    category: "RECALCULABLE",
    periodStart: "2027-01-01T00:00:00.000Z",
    periodEnd: "2027-01-31T00:00:00.000Z",
    sentAt: null,
    currentTotalHT: 1000,
    currentTotalTTC: 1200,
    expectedTotalHT: 1030,
    expectedTotalTTC: 1236,
    differenceTTC: 36,
    changed: true,
    ...overrides,
  };
}

const impact: RevisionInvoiceImpact = {
  revisionId: "rev-1",
  leaseId: "lease-1",
  effectiveDate: "2027-01-01T00:00:00.000Z",
  previousRentHT: 1000,
  newRentHT: 1030,
  recalculable: [item({ invoiceId: "d1" }), item({ invoiceId: "d2", changed: false, differenceTTC: 0 })],
  validatedUnsent: [item({ invoiceId: "v1", invoiceNumber: "FAC-1", status: "VALIDEE", category: "VALIDATED_UNSENT" })],
  toRegularize: [
    item({
      invoiceId: "s1",
      invoiceNumber: "FAC-2",
      status: "ENVOYEE",
      category: "TO_REGULARIZE",
      sentAt: "2026-12-20T00:00:00.000Z",
    }),
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("changedImpactItems", () => {
  it("ne garde que les factures dont le montant change", () => {
    const c = changedImpactItems(impact);
    expect(c.recalculable.map((i) => i.invoiceId)).toEqual(["d1"]);
    expect(c.total).toBe(3);
    expect(changedImpactItems(null).total).toBe(0);
  });
});

describe("loadChangedRevisionImpact", () => {
  it("null si aucune facture à reprendre", async () => {
    actions.getRevisionInvoiceImpact.mockResolvedValue({
      success: true,
      data: { ...impact, recalculable: [], validatedUnsent: [], toRegularize: [] },
    });
    expect(await loadChangedRevisionImpact("s", "rev-1")).toBeNull();
  });
});

describe("RevisionInvoiceImpactDialog", () => {
  it("affiche les trois catégories et recalcule les brouillons cochés par défaut", async () => {
    actions.recalculateDraftsForRevision.mockResolvedValue({
      success: true,
      data: { updated: [{ invoiceId: "d1", previousTotalTTC: 1200, totalTTC: 1236 }], skipped: [] },
    });
    actions.getRevisionInvoiceImpact.mockResolvedValue({ success: true, data: { ...impact, recalculable: [] } });
    const onRecalculated = vi.fn();
    render(
      <RevisionInvoiceImpactDialog
        societyId="soc"
        impact={impact}
        open
        onOpenChange={() => undefined}
        onRecalculated={onRecalculated}
      />,
    );
    expect(screen.getByText(/Brouillons à recalculer \(1\)/)).toBeTruthy();
    expect(screen.getByText(/Factures validées non envoyées \(1\)/)).toBeTruthy();
    expect(screen.getByText(/à régulariser manuellement \(1\)/)).toBeTruthy();
    expect(screen.getByText(/Annulez-les par un avoir/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Recalculer les brouillons \(1\)/ }));
    await waitFor(() => expect(actions.recalculateDraftsForRevision).toHaveBeenCalledWith("soc", "rev-1", ["d1"]));
    await waitFor(() => expect(onRecalculated).toHaveBeenCalled());
  });
});
