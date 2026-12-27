// @vitest-environment jsdom
import {
  fireEvent,
  render,
  screen,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { vi, it, afterEach, expect, beforeEach } from "vitest";
import { PostalButton } from "./postal";
const api = vi.hoisted(() => ({
  postalEnabled: vi.fn(),
  postalOrder: vi.fn(),
}));
vi.mock("@/actions/postal", () => api);
vi.mock("@/providers/society-provider", () => ({
  useSociety: () => ({ activeSociety: { id: "s" } }),
}));
beforeEach(() => {
  vi.resetAllMocks();
  api.postalEnabled.mockResolvedValue(true);
  api.postalOrder.mockResolvedValue({
    preview: {
      environment: "test",
      pages: 2,
      quotedCents: 977,
      token: "fixture",
      addresses: {
        from: { name: "Bailleur fictif" },
        to: { name: "Locataire fictif" },
      },
    },
  });
});
afterEach(cleanup);
async function open(registered = false) {
  render(
    <PostalButton
      societyId="s"
      source={{
        templateId: registered ? "avis_travaux" : "courrier_libre",
        tenantId: "t",
        values: {},
      }}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: registered ? "Envoyer en LRAR" : "Envoi postal",
    }),
  );
  const quote = screen.getByRole("button", { name: "Voir le pli et le tarif" });
  await waitFor(() => expect(quote).toBeEnabled());
  return quote;
}
it("le changement d’affranchissement annule le devis et sa confirmation", async () => {
  const quote = await open();
  const mode = screen.getByRole("combobox");
  expect(mode).toHaveValue("ECOPLI");
  fireEvent.change(mode, { target: { value: "LRAR" } });
  fireEvent.click(quote);
  const pay = await screen.findByRole("button", {
    name: "Continuer vers Stripe",
  });
  expect(screen.getByText(/9,77 € HT/)).toBeInTheDocument();
  expect(screen.getByText(/aucun envoi réel/)).toBeInTheDocument();
  expect(pay).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox"));
  expect(pay).toBeEnabled();
  fireEvent.change(mode, { target: { value: "ECOPLI" } });
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(api.postalOrder).toHaveBeenCalledTimes(1);
});
it("l’avis de travaux verrouille la LRAR et transmet l’annexe et le devis confirmé", async () => {
  const quote = await open(true);
  const mode = screen.getByRole("combobox");
  expect(mode).toBeDisabled();
  expect(mode).toHaveValue("LRAR");
  const file = new File(["annexe"], "annexe.pdf", { type: "application/pdf" });
  fireEvent.change(screen.getByLabelText(/Annexes réunies/), {
    target: { files: [file] },
  });
  fireEvent.click(quote);
  fireEvent.click(await screen.findByRole("checkbox"));
  api.postalOrder.mockResolvedValueOnce({ error: "Tarif modifié" });
  fireEvent.click(
    screen.getByRole("button", { name: "Continuer vers Stripe" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("Tarif modifié");
  expect(api.postalOrder).toHaveBeenLastCalledWith(
    "s",
    expect.objectContaining({ mode: "LRAR" }),
    file,
    "fixture",
  );
  expect(screen.queryByRole("checkbox")).toBeNull();
});
it("aucun paiement possible si le service est suspendu", async () => {
  api.postalEnabled.mockResolvedValue(false);
  render(<PostalButton societyId="s" source={{ revisionId: "r" }} />);
  fireEvent.click(screen.getByRole("button", { name: "Envoyer en LRAR" }));
  expect(await screen.findByText(/attente d’activation/)).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Voir le pli et le tarif" }),
  ).toBeDisabled();
  expect(api.postalOrder).not.toHaveBeenCalled();
});
it("exige un profil en recette et annule le devis si le payeur change", async () => {
  api.postalEnabled.mockResolvedValue("manual");
  render(
    <PostalButton
      societyId="s"
      source={{ templateId: "courrier_libre", tenantId: "t", values: {} }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Envoi postal" }));
  const payer = await screen.findByLabelText(/Profil fiscal du payeur/);
  const quote = screen.getByRole("button", { name: "Voir le pli et le tarif" });
  expect(quote).toBeDisabled();
  fireEvent.change(payer, { target: { value: "PART_RE" } });
  fireEvent.click(quote);
  fireEvent.click(await screen.findByRole("checkbox"));
  fireEvent.change(payer, { target: { value: "PRO_FR" } });
  expect(screen.queryByRole("checkbox")).toBeNull();
});
