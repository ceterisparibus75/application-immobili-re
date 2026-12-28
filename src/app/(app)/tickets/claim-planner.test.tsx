import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { planClaim, sampleClaim } from "./claim-plan";
import TicketsPage from "./page";
import { requirePageSocietyAccess } from "@/lib/active-society";
import { getTickets } from "@/actions/ticket";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/active-society", () => ({ requirePageSocietyAccess: vi.fn(async () => "fiction") }));
vi.mock("@/actions/ticket", () => ({ getTickets: vi.fn(async () => []) }));
vi.mock("next/navigation", () => ({ redirect: () => { throw Error("redirect"); } }));

const bills = (...amounts: string[]) => amounts.map((amount, i) => ({
  reference: "F" + (i + 1), amount, credits: [],
}));

it("refuse la page sans société", async () => {
  vi.mocked(requirePageSocietyAccess).mockRejectedValueOnce(Error("redirect"));
  await expect(TicketsPage()).rejects.toThrow("redirect");
  expect(getTickets).not.toHaveBeenCalled();
});

it("simule depuis Tickets sans ticket ni nouvel appel, puis réinitialise", async () => {
  const view = render(await TicketsPage());
  fireEvent.click(screen.getByText("Simuler un sinistre locataire"));
  expect(screen.getByText(/Reste simulé/)).toHaveTextContent("450,00");
  expect(screen.getByText(/avec le syndic/)).toBeVisible();
  fireEvent.change(screen.getByLabelText(/Zone touchée/), { target: { value: "private" } });
  expect(screen.getByText(/contrats du locataire/)).toBeVisible();
  fireEvent.click(screen.getByLabelText("Constat disponible"));
  fireEvent.click(screen.getByLabelText("Fin des travaux justifiée"));
  expect(screen.getByText(/Clôture à examiner/)).toBeVisible();
  fireEvent.change(screen.getByLabelText(/Facture 1/), { target: { value: "" } });
  expect(screen.getByText(/Reste simulé/)).toHaveTextContent("600,00");
  expect(screen.getByText(/facture à rapprocher/)).toBeVisible();
  fireEvent.change(screen.getByLabelText(/Intervention proposée/), { target: { value: "2027-01-02" } });
  expect(screen.getByRole("alert")).toBeVisible();
  expect(screen.queryByText(/Reste simulé/)).toBeNull();
  fireEvent.click(screen.getByText("Réinitialiser l’exemple"));
  expect(screen.getByText(/Reste simulé/)).toHaveTextContent("450,00");
  expect(getTickets).toHaveBeenCalledTimes(1);
  view.unmount();
});

it.each(Array.from({ length: 20 }, (_, i) => i))("une seule charge, dossier %i", i => {
  const invoice = i % 2 ? "20,03" : "";
  const result = planClaim({ ...sampleClaim, quote: "30.02", bills: bills(invoice), received: "10," + i.toString().padStart(2, "0"), deductible: String(i) });
  expect(result).toMatchObject({ net: (invoice ? 2003 : 3002) - 1000 - i, difference: invoice ? -999 : null });
});

it.each([{quote:"-1"}, {bills:bills("0.001")}, {received:"2250.01"}, {quote:"1000000000"},
  {visit:"2027-02-29"}, {review:"2027-01-05"}, {deductible:""}, {reported:""}])("refuse %o", patch => {
  expect(planClaim({ ...sampleClaim, ...patch })).toHaveProperty("error");
});

it("ne déduit aucune responsabilité ni devis si facture nulle", () => {
  expect(planClaim({ ...sampleClaim, scope:"unknown", bills:bills("0"), received:"0", proofReady:true, reportReady:true }))
    .toMatchObject({ net:0, pending:["zone à qualifier"] });
});

it("écarte le devis annulé, sans inventer un coût nul", () => {
  const cancelled = { ...sampleClaim, cancelled: true, bills: bills() };
  expect(planClaim(cancelled)).toHaveProperty("error", expect.stringContaining("indéterminé"));
  expect(planClaim({ ...cancelled, bills: bills("", "2250") })).toMatchObject({ difference: null, net: 45000 });
});

it("rejoue deux factures et un acompte au centime sans cumuler la promesse", () => {
  const input = Object.freeze({ ...sampleClaim, bills: bills("1000,01", "1249.99"),
    received: "800", promised: "1000" });
  const first = planClaim(input);
  expect(first).toMatchObject({ cost: 225000, difference: -15000, net: 145000, promised: 100000 });
  expect(planClaim(input)).toEqual(first);
  expect(planClaim({ ...input, promised: "0", received: "1800" })).toMatchObject({ net: 45000 });
});

it.each([{ bills: bills("2250", "-3") }, { promised: "1.001" }, { promised: "1", refused: true }])(
  "rejette la saisie incohérente %o", patch => {
    expect(planClaim({ ...sampleClaim, ...patch })).toHaveProperty("error");
  });

it("distingue la promesse, le refus total et le refus après paiement partiel", () => {
  const unpaid = { ...sampleClaim, received: "0" };
  expect(planClaim({ ...unpaid, promised: "1800" })).toMatchObject({ net: 225000 });
  expect(planClaim({ ...unpaid, refused: true })).toMatchObject({ net: 225000 });
  expect(planClaim({ ...sampleClaim, refused: true })).toMatchObject({ net: 45000 });
});

it("explique le montant, signale le report et efface les hypothèses entre sociétés", async () => {
  vi.mocked(requirePageSocietyAccess).mockResolvedValueOnce("fiction-A").mockResolvedValueOnce("fiction-B");
  const view = render(await TicketsPage());
  fireEvent.click(screen.getByText("Simuler un sinistre locataire"));
  const change = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  expect(screen.getByText(/de travaux −/)).toHaveTextContent("2 250,00 € de travaux − 1 800,00 € nets reçus = 450,00 € à charge.");
  change(/Facture 1/, "1000");
  change(/Facture 2/, "1250");
  change(/Indemnité reçue/, "800");
  change(/Solde promis/, "1000");
  expect(screen.getByText(/Factures retenues/)).toHaveTextContent("1 000,00 € + 1 250,00 € = 2 250,00 €");
  fireEvent.click(screen.getByLabelText("Indemnité restante refusée"));
  expect(screen.getByText(/Solde refusé/)).toBeVisible();
  expect(screen.getByText(/Reste simulé/)).toHaveTextContent("1 450,00");
  fireEvent.click(screen.getByLabelText("Fin des travaux justifiée"));
  fireEvent.click(screen.getByLabelText("Intervention reportée"));
  change(/Intervention proposée/, "2027-01-10");
  expect(screen.getByRole("alert")).toBeVisible();
  change(/Contrôle des travaux/, "2027-01-12");
  expect(screen.getByText(/intervention reportée à confirmer/)).toHaveTextContent("preuve de fin de travaux à réunir");
  expect(screen.getByLabelText("Fin des travaux justifiée")).toBeDisabled();
  view.rerender(await TicketsPage());
  fireEvent.click(screen.getByText("Simuler un sinistre locataire"));
  expect(screen.getByLabelText(/Facture 2/)).toHaveValue("");
  expect(screen.getByLabelText("Intervention reportée")).not.toBeChecked();
  expect(screen.getByText(/Reste simulé/)).toHaveTextContent("450,00");
  view.unmount();
});

const revisedClaim = {
  ...sampleClaim, revised: "2700", finish: "2027-01-07",
  bills: [
    { reference: "F1", amount: "1000", credits: [
      { reference: "A1", amount: "100,01" }, { reference: "A2", amount: "49,99" },
    ] },
    ...bills("900", "500").map((bill, i) => ({ ...bill, reference: "F" + (i + 2) })),
  ],
};

it("remplace le devis initial puis la révision, même après avoir intégral", () => {
  expect(planClaim({ ...revisedClaim, bills: [] })).toMatchObject({ cost: 270000, net: 90000 });
  expect(planClaim({ ...revisedClaim, bills: [{ reference: "F", amount: "1",
    credits: [{ reference: "A", amount: "1" }] }], received: "0" })).toMatchObject({ cost: 0, net: 0 });
  expect(planClaim({ ...revisedClaim, cancelled: true })).toMatchObject({ net: 45000, difference: null });
});

it.each([
  ["0", "1800", false, 225000], ["0", "0", true, 225000],
  ["800", "1000", false, 145000], ["800", "0", true, 145000], ["1800", "0", false, 45000],
] as const)("reçus %s, promis %s, refus %s", (received, promised, refused, net) => {
  const input = { ...revisedClaim, received, promised, refused };
  const result = planClaim(input);
  expect(result).toMatchObject({ gross: 240000, credits: 15000, cost: 225000, difference: -45000, net });
  expect(planClaim(input)).toEqual(result);
});

it.each([{ finish: "2027-01-05" }, { finish: "2027-01-09" }, { finish: "2027-02-29" },
  { revised: "-1" }, { received: "2250,01" }])("bloque %o", patch => {
  expect(planClaim({ ...revisedClaim, ...patch })).toHaveProperty("error");
});

it.each([[" f 2 ", "1"], ["a 1", "1"], ["", "1"], ["A3", "850,01"], ["A3", "-1"],
  ["A3", "0.001"]])("refuse l’avoir %s de %s sur F1", (reference, amount) => {
  const [first, ...others] = revisedClaim.bills;
  expect(planClaim({ ...revisedClaim, bills: [
    { ...first, credits: [...first.credits, { reference, amount }] }, ...others,
  ] })).toHaveProperty("error");
});

it("rapproche trois factures et deux avoirs depuis Tickets, puis retire la facture avec ses avoirs", async () => {
  const view = render(await TicketsPage());
  const click = (name: string) => fireEvent.click(screen.getByText(name));
  const change = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  click("Simuler un sinistre locataire");
  change(/Dernier devis/, "2700");
  change(/Fin prévue/, "2027-01-07");
  change(/Facture 1/, "1000");
  change(/Facture 2/, "900");
  click("Ajouter une facture");
  change(/Référence · facture 3/, " f 1 ");
  change(/Facture 3/, "500");
  expect(screen.getByRole("alert")).toHaveTextContent("distincte");
  expect(screen.queryByText(/Reste simulé/)).toBeNull();
  change(/Référence · facture 3/, "F3");
  click("Ajouter un avoir à la facture 1");
  change(/Référence · avoir 1.1/, "A1");
  change(/Avoir 1.1/, "100,01");
  click("Ajouter un avoir à la facture 1");
  change(/Référence · avoir 1.2/, "A2");
  change(/Avoir 1.2/, "49,99");
  expect(screen.getByText(/Factures retenues/)).toHaveTextContent("2 400,00 € − 150,00 € d’avoirs = 2 250,00 € · Écart au devis révisé -450,00 €");
  expect(screen.getByText(/Reste simulé/)).toHaveTextContent("450,00");
  change(/Indemnité reçue/, "0");
  click("Retirer facture 1");
  expect(screen.getByText(/Reste simulé/)).toHaveTextContent("1 400,00");
  expect(screen.queryByLabelText(/Avoir 1.1/)).toBeNull();
  view.unmount();
});
