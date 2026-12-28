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
  fireEvent.change(screen.getByLabelText(/Facture/), { target: { value: "" } });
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
  const result = planClaim({ ...sampleClaim, quote: "30.02", invoice, received: "10," + i.toString().padStart(2, "0"), deductible: String(i) });
  expect(result).toMatchObject({ net: (invoice ? 2003 : 3002) - 1000 - i, difference: invoice ? -999 : null });
});

it.each([{quote:"-1"}, {invoice:"0.001"}, {received:"2250.01"}, {quote:"1000000000"},
  {visit:"2027-02-29"}, {review:"2027-01-05"}, {deductible:""}, {reported:""}])("refuse %o", patch => {
  expect(planClaim({ ...sampleClaim, ...patch })).toHaveProperty("error");
});

it("ne déduit aucune responsabilité ni devis si facture nulle", () => {
  expect(planClaim({ ...sampleClaim, scope:"unknown", invoice:"0", received:"0", proofReady:true, reportReady:true }))
    .toMatchObject({ net:0, pending:["zone à qualifier"] });
});
