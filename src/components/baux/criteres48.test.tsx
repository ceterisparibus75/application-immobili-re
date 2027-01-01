// @vitest-environment jsdom
import { render, fireEvent, screen, cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SourceReview } from "./review-entry";
import { PeriodShares } from "./evidence";
import { RememberList, LeaseReturn } from "./list-return";
import { ExportBaux } from "@/components/exports/export-baux";
const fx = vi.hoisted(() => ({ load: vi.fn(), push: vi.fn(), society: "s" }));
vi.mock("@/actions/lease", () => ({ exportLeaseList: fx.load }));
vi.mock("@/actions/lease-neighbors", () => ({ neighborLeases: vi.fn() }));
vi.mock("@/providers/society-provider", () => ({ useSociety: () => ({ activeSociety: { id: fx.society } }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: fx.push }) }));
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});
import { Neighbors } from "./review-entry";
import { neighborLeases } from "@/actions/lease-neighbors";
const change = (e: HTMLElement, value: string) => fireEvent.change(e, { target: { value } });

it("06 annonce la taille et la dernière tranche avant export", () => {
    render(<ExportBaux societyId="s" current={{}} total={5001}/>);
    expect(document.body.textContent).toContain("5001 baux · tranche CSV");
    expect(screen.getAllByRole("option").map(e => e.textContent)).toEqual(["1 à 5000", "5001 à 5001"]);
    expect(fx.load).not.toHaveBeenCalled();
});

it("07 divergence de loyer et contrôle humain réinitialisé", () => {
    const v = { startDate: "2026-01-01", durationMonths: "12", baseRentHT: "900", paymentFrequency: "MENSUEL", depositAmount: "900", indexType: "IRL" };
    render(<SourceReview initial={v} current={{ ...v, baseRentHT: "950" }} file={new File(["%PDF-"], "f.pdf")}/>);
    const check = () => screen.getAllByLabelText(/Vérifié pour cette saisie/)[2] as HTMLInputElement;
    change(screen.getAllByLabelText(/Valeur lue/)[2], "900");
    expect(screen.getByText(/Divergence avec la pièce/)).toBeTruthy();
    expect(check().checked).toBe(false);
    fireEvent.click(check());
    expect(check().checked).toBe(true);
    change(screen.getAllByLabelText("Page")[2], "4");
    expect(check().checked).toBe(false);
});

it("08 chevauchement sur le second lot sans fusion", async () => {
    vi.mocked(neighborLeases).mockResolvedValue([{ id: "ancien", leaseNumber: "BA-101", startDate: "2024-01-01", status: "EN_COURS" }] as never);
    render(<Neighbors societyId="s" lots={["L1", "P2"]} date="2026-01-01" months="12"/>);
    fireEvent.click(screen.getByText(/Vérifier les autres baux/));
    await screen.findByText(/Aucune fusion automatique/);
    expect(neighborLeases).toHaveBeenCalledWith({ societyId: "s", lots: ["L1", "P2"], date: "2026-01-01", months: 12 });
    expect(screen.getByText(/BA-101/).getAttribute("href")).toBe("/baux/ancien");
});

it("24 900 euros sans cumul et centimes explicités", () => {
    render(<PeriodShares lots={90000} total={90000}/>);
    const inputs = screen.getAllByLabelText(/Titulaire et période/);
    change(inputs[0], "P1");
    change(inputs[1], "P2");
    change(screen.getByLabelText(/P1 %/), "60");
    change(screen.getByLabelText(/P2 %/), "40");
    const t = document.body.textContent!;
    for (const x of ["sans cumul", "900,00", "540,00", "360,00", "plus forts restes"])
        expect(t).toContain(x);
    expect(t).not.toMatch(/1\s?800,00/);
});

it("29 filtre métier, tri, page et société au retour", () => {
    sessionStorage.clear();
    fx.society = "s";
    const query = "page=2&tri=mensuel&statut=EN_COURS&immeuble=atlas";
    const view = render(<><RememberList societyId="s" query={query}/><LeaseReturn societyId="s"/></>);
    fireEvent.click(screen.getByLabelText("Retour aux baux"));
    expect(fx.push).toHaveBeenCalledWith("/baux?" + query);
    fx.society = "autre";
    view.rerender(<LeaseReturn societyId="s"/>);
    expect(sessionStorage.getItem("baux:retour")).toBeNull();
});
