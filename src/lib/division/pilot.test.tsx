import { build, initial, type SavedVersion } from "./draft";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DivisionDemo, DivisionPilot } from "@/app/(app)/patrimoine/immeubles/[id]/_components/division-pilot";

afterEach(cleanup);

it("simule le report des loyers et restitue le scénario initial après réunion", () => {
  render(<DivisionDemo />);
  expect(screen.getByText(/-84\s500\s€/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Vacance B (mois)"), { target: { value: "0" } });
  expect(screen.getByText(/-57\s000\s€/)).toBeInTheDocument();
  const add = screen.getByRole("button", { name: "Ajouter à l’historique" });
  fireEvent.click(add);
  fireEvent.click(add);
  expect(screen.getByText(/doit suivre/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Réunir les cellules" }));
  fireEvent.change(screen.getByLabelText("Date d’effet"), { target: { value: "2028-01-01" } });
  fireEvent.click(add);
  expect(screen.getByText("Réunion du 01/01/2028")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Division · 01/01/2027"));
  expect(screen.getByText("Division du 01/01/2027")).toBeInTheDocument();
});

it("réinitialise les hypothèses lorsqu’une autre société ouvre la fiche", () => {
  const props = { society: "soc-a", building: "b", today: "2027-02-12", area: 500 };
  const page = render(<DivisionPilot {...props} />);
  fireEvent.click(screen.getByText("Simuler une division"));
  fireEvent.change(screen.getByLabelText("Travaux (€)"), { target: { value: "35000" } });
  expect(screen.getByLabelText("Travaux (€)")).toHaveValue(35000);
  page.rerender(<DivisionPilot {...props} society="soc-b" area={200} />);
  expect(screen.getByLabelText("Travaux (€)")).toHaveValue(0);
  expect(screen.getByLabelText("Surface totale (m²)")).toHaveValue(200);
});

it("ne reprend pas la vacance de B pour le bail unique et refuse une référence vide", () => {
  render(<DivisionDemo />);
  fireEvent.click(screen.getByRole("button", { name: "Un bail multi-lots" }));
  fireEvent.change(screen.getByLabelText("Loyer du bail A + B (€/an)"), { target: { value: "111111" } });
  expect(screen.getByText(/-70\s889\s€/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Référence du bail commun"), { target: { value: "  " } });
  expect(screen.getByRole("button", { name: "Ajouter à l’historique" })).toBeDisabled();
});

const props = { society: "soc-a", building: "atelier", today: "2027-01-01" };
const draft = { ...initial(props, true), equipmentA: "Accès Nord" };
const first: SavedVersion = {
  draft, data: build(props, draft), action: "Division", revision: 1,
  at: "2027-01-02T18:00:00Z", mine: true,
};

it("reprend une version enregistrée au retour sur la fiche et bloque l’écriture en lecture seule", () => {
  render(<DivisionPilot {...props} journal={{ ok: true, entries: [first], writable: false }}
    saveAction={vi.fn()} loadAction={vi.fn()} />);
  fireEvent.click(screen.getByText("Simuler une division"));
  expect(screen.getByLabelText("Travaux (€)")).toHaveValue(80000);
  expect(screen.getByText(/Version 1 · vous/)).toBeInTheDocument();
  expect(screen.queryByText("Enregistrer cette étape")).toBeNull();
  fireEvent.change(screen.getByLabelText("Travaux (€)"), { target: { value: "42000" } });
  fireEvent.click(screen.getByText("Reprendre ces hypothèses"));
  expect(screen.getByLabelText("Travaux (€)")).toHaveValue(80000);
  expect(screen.getByLabelText("Accès, compteur, quai et places A")).toHaveValue("Accès Nord");
});

it("n’envoie qu’une sauvegarde et attend l’accusé de réception", async () => {
  const next = { ...draft, start: "2028-01-01" };
  const second = { ...first, revision: 2, data: build(props, next), draft: next, action: "Avenant" };
  const save = vi.fn().mockResolvedValue({ ok: true, entries: [first, second], writable: true });
  render(<DivisionPilot {...props} journal={{ ok: true, entries: [first], writable: true }}
    saveAction={save} loadAction={vi.fn()} />);
  fireEvent.click(screen.getByText("Simuler une division"));
  fireEvent.change(screen.getByLabelText("Date d’effet"), { target: { value: next.start } });
  const button = screen.getByText("Enregistrer cette étape");
  fireEvent.click(button);
  fireEvent.click(button);
  expect(await screen.findByText("Étape enregistrée dans la fiche.")).toBeInTheDocument();
  expect(save).toHaveBeenCalledExactlyOnceWith("soc-a", "atelier", 1, next);
  expect(screen.getByText(/Version 2 · vous/)).toBeInTheDocument();
});

it("ne confirme rien après interruption et impose une relecture avant de poursuivre", async () => {
  const save = vi.fn().mockRejectedValue(Error());
  const load = vi.fn().mockResolvedValue({ ok: true, entries: [first], writable: true });
  render(<DivisionPilot {...props} journal={{ ok: true, entries: [first], writable: true }}
    saveAction={save} loadAction={load} />);
  fireEvent.click(screen.getByText("Simuler une division"));
  fireEvent.change(screen.getByLabelText("Date d’effet"), { target: { value: "2028-01-01" } });
  const button = screen.getByText("Enregistrer cette étape");
  fireEvent.click(button);
  expect(await screen.findByText(/Résultat inconnu/)).toBeInTheDocument();
  expect(button).toBeDisabled();
  fireEvent.click(screen.getByText("Actualiser l’historique"));
  expect(await screen.findByText(/Historique actualisé/)).toBeInTheDocument();
  expect(button).toBeEnabled();
  expect(save).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledExactlyOnceWith("soc-a", "atelier");
});

it("conserve l’historique de travail de la fiche ordinaire si le pilote est désactivé", () => {
  render(<DivisionPilot society="a" building="b" today="2027-01-01" area={1200} />);
  fireEvent.click(screen.getByText("Simuler une division"));
  for (const [label, value] of [["Maintien (€/m²/an)","85"],["Cellule A (m²)","700"],
    ["Loyer A (€/m²/an)","100"],["Loyer B (€/m²/an)","110"]]) {
    fireEvent.change(screen.getByLabelText(label),{target:{value}});
  }
  fireEvent.click(screen.getByRole("button",{name:"Ajouter à l’historique"}));
  expect(screen.getByText("Division du 01/01/2027")).toBeInTheDocument();
  expect(screen.queryByText("Enregistrer cette étape")).toBeNull();
});
