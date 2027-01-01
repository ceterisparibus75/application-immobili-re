import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CommercialReview } from "./commercial-review";
vi.mock("@/actions/split-trial", () => ({ splitTrial: vi.fn(), inspectSplit: vi.fn() }));
afterEach(cleanup);
const contract = { indexType: null, baseIndexQuarter: null, rentFreeMonths: null, revisionFrequency: 12 };
const fill = (name: RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
import { inspectSplit, splitTrial } from "@/actions/split-trial";
const file = { clause: "C", effective: "2025-01-01", amendment: "A", amended: "2026-01-01", expense: "D", incurred: "2026-02-01", proof: "P", first: "A", second: "B", weight: "60" };
const values = { total: "850", share: "100", vacant: "0", excluded: "0", disputed: "0", provisions: "" as const };
const versions = [2, 1].map(revision => ({ revision, file: { ...file, proofVersion: String(revision).repeat(64), clauseVersion: "a".repeat(64) }, values: { ...values, total: revision === 1 ? "900" : "850" }, recorded: "2026-03-01T10:00:00Z" }));
async function start() {
    vi.mocked(inspectSplit).mockClear();
    vi.mocked(splitTrial).mockClear();
    vi.mocked(inspectSplit).mockResolvedValueOnce({ versions, matches: [], limited: true, next: undefined });
    render(<CommercialReview contract={contract} trial={{ societyId: "s", leaseId: "l" }}/>);
    fill(/Type de dépense/, "shared");
    fill(/Référence de la dépense/, "D");
    fireEvent.click(screen.getByText("Comparer et consulter les versions"));
    await screen.findByText(/Version 2 · courante/);
}

it("21 deuxième tranche à 200, périmètre et progression sans écriture", async () => {
    await start();
    vi.mocked(inspectSplit).mockResolvedValueOnce({ versions, matches: [{ expense: "p201", revision: 1, total: "850", date: file.incurred, same: ["justificatif"], different: ["référence"] }], limited: false, next: undefined });
    fireEvent.click(screen.getByText("Comparer les références suivantes"));
    await screen.findByText(/p201/);
    expect(screen.getByText(/Tranche 2/)).toBeTruthy();
    expect(vi.mocked(inspectSplit).mock.calls[1][0]).toMatchObject({ societyId: "s", leaseId: "l", expense: "D" });
    expect(vi.mocked(inspectSplit).mock.calls[1][3]).toBe(200);
    expect(splitTrial).not.toHaveBeenCalled();
});

it("22 présente les deux empreintes et le besoin de réexaminer la version", async () => {
    await start();
    for (const n of ["1", "2", "a"])
        expect(document.body.textContent).toContain(n.repeat(64));
    expect(screen.getByText(/Pièce ou clause modifiée/)).toBeTruthy();
});

it("23 passage de 900 à 850, variation nette et postes", async () => {
    await start();
    expect(screen.getByText(/Variation ventilée.*-50,00/)).toBeTruthy();
    expect(screen.getByText(/Modification · A · -30/)).toBeTruthy();
    expect(screen.getByText(/Modification · B · -20/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/1\s?750,00/);
    expect(splitTrial).not.toHaveBeenCalled();
});
