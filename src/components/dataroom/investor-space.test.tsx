import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { InvestorSpace, PrivateSimulation } from "./investor-space";

const at = "2026-01-02T00:00:00Z";
const summary = {
  at,
  from: at,
  buildings: [
    {
      name: "Actif",
      city: "Lyon",
      area: 12,
      lots: 1,
      occupied: 1,
      rent: 50,
      ownerCosts: 10,
      completedWorks: 0,
      futureWorks: 0,
      activeLeases: 1,
      expiring: 0,
      diagnostics: 1,
      expired: 0,
    },
  ],
  collected: 0,
  invoiced: 0,
  expiry: [],
  debt: null,
};

afterEach(() => vi.unstubAllGlobals());
it("les hypothèses et le résultat restent dans le navigateur", () => {
  const network = vi.fn();
  vi.stubGlobal("fetch", network);
  render(<PrivateSimulation summary={summary} />);
  fireEvent.change(screen.getByLabelText(/Prix d’acquisition/), { target: { value: "20000" } });
  fireEvent.change(screen.getByLabelText(/Apport/), { target: { value: "10000" } });
  expect(screen.getByText("TRI sur apport")).toBeTruthy();
  expect(network).not.toHaveBeenCalled();
});
it("n’interroge jamais l’espace investisseur sur un lien général", () => {
  const network = vi.fn();
  vi.stubGlobal("fetch", network);
  render(<InvestorSpace token="general" headers={{}} />);
  expect(network).not.toHaveBeenCalled();
});
it("distingue la consultation et le dépôt, envoyé avec les contrôles d’accès de la dataroom", async () => {
  const network = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          summary,
          revision: 7,
          history: [],
          deadline: "2099-01-01T10:00:00Z",
          offerType: "ACQUISITION",
        }),
      ),
  );
  vi.stubGlobal("fetch", network);
  render(<InvestorSpace token="i-invite" headers={{ "x-viewer-token": "verified" }} />);
  fireEvent.click(await screen.findByText(/Transmettre une offre indicative/));
  const input = await screen.findByLabelText(/Prix proposé/);
  fireEvent.change(input, { target: { value: "600000" } });
  const consent = screen.getByRole("checkbox", { hidden: true });
  fireEvent.click(consent);
  fireEvent.click(screen.getByText("Envoyer ma proposition"));
  expect(await screen.findByText(/Proposition enregistrée/)).toBeTruthy();
  expect(network).toHaveBeenLastCalledWith(
    "/api/dataroom/i-invite/invest",
    expect.objectContaining({
      method: "POST",
      headers: expect.objectContaining({ "x-viewer-token": "verified" }),
      body: expect.stringContaining('"amount":600000'),
    }),
  );
});
