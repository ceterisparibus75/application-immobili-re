import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DivisionPilot } from "@/app/(app)/patrimoine/immeubles/[id]/_components/division-pilot";
import { build, initial, type SavedVersion } from "./draft";

afterEach(cleanup);
const props = { society: "A", building: "atelier", today: "2027-01-01" };
const draft = initial(props, true);
const first: SavedVersion = { action: "Division", data: build(props, draft), draft,
  revision: 1, mine: true, at: "2027-01-01T10:00:00Z" };
const next = { ...draft, mode: "joined", rateA: "90", works: "10000", start: "2028-01-01" };
const second: SavedVersion = { action: "Réunion", data: build(props, next), draft: next,
  revision: 2, mine: false, at: "2027-01-02T10:00:00Z" };
const journal = { ok: true as const, writable: false, entries: [first, second] };
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const open = () => fireEvent.click(screen.getByText("Simuler une division"));
const caption = "Comparaison des deux dates";
function row(label: string) {
  const table = within(screen.getByRole("table", { name: caption }));
  const tr = table.getByRole("rowheader", { name: label }).closest("tr")!;
  return within(tr).getAllByRole("cell").map(td => td.textContent?.replace(/\s+/g, " "));
}

it("compare depuis la fiche, revient au maintien et ignore les modifications du brouillon", () => {
  render(<DivisionPilot {...props} journal={journal} />);
  open();
  expect(row("Loyer annuel stabilisé HT")).toEqual(["125 000 €", "108 000 €"]);
  expect(row("Maintien annuel sur la surface privative")).toEqual(["102 000 €", "102 000 €"]);
  expect(row("Cellules")).toEqual(["A · 700 m² + B · 500 m²", "A · 1 200 m²"]);
  expect(row("Vacance sur 12 mois")).toEqual(["27 500 €", "0 €"]);
  expect(row("Travaux immédiats")).toEqual(["80 000 €", "10 000 €"]);
  change("Travaux (€)", "0");
  expect(row("Flux net sur 12 mois")).toEqual(["17 500 €", "98 000 €"]);
  change("Comparer depuis le", "2026-12-31");
  change("Situation au", "2027-06-30");
  expect(row("Loyer exigible annualisé à la date")).toEqual(["Inconnu", "70 000 €"]);
  expect(row("Flux net sur 12 mois")).toEqual(["102 000 €", "17 500 €"]);
  change("Comparer depuis le", "2027-06-30");
  expect(screen.getByRole("alert")).toHaveTextContent(/chronologique/);
  expect(screen.queryByText(caption)).toBeNull();
});

it("efface les dates et la comparaison en changeant de société", () => {
  const page = render(<DivisionPilot {...props} journal={journal} />);
  open();
  change("Comparer depuis le", "2026-10-10");
  expect(screen.getByText(caption)).toBeInTheDocument();
  page.rerender(<DivisionPilot {...props} society="B" journal={{ ok: true, writable: false, entries: [] }} />);
  expect(screen.queryByText(caption)).toBeNull();
  expect(screen.queryByLabelText("Comparer depuis le")).toBeNull();
  expect(screen.getByLabelText("Travaux (€)")).toHaveValue(0);
});

it("masque la comparaison dépassée jusqu’à relecture sans rejouer la demande", async () => {
  const save = vi.fn().mockResolvedValue({ ok: false, message: "Historique modifié." });
  const load = vi.fn().mockResolvedValue({ ...journal, writable: true });
  render(<DivisionPilot {...props} journal={{ ok: true, entries: [first], writable: true }}
    loadAction={load} saveAction={save} />);
  open();
  change("Comparer depuis le", "2026-12-31");
  change("Date d’effet", "2029-01-01");
  const button = screen.getByText("Enregistrer cette étape");
  fireEvent.click(button);
  expect(await screen.findByText("Historique modifié.")).toBeInTheDocument();
  expect(screen.queryByText(caption)).toBeNull();
  expect(button).toBeDisabled();
  fireEvent.click(screen.getByText("Actualiser l’historique"));
  expect(await screen.findByText(caption)).toBeInTheDocument();
  expect(row("Situation")).toEqual(["Maintien supposé", "Réunion depuis le 01/01/2028"]);
  expect(save).toHaveBeenCalledExactlyOnceWith("A", "atelier", 1, { ...draft, start: "2029-01-01" });
  expect(load).toHaveBeenCalledOnce();
});

it("restitue les tarifs temporaires et le loyer unique après changement de configuration", () => {
  render(<DivisionPilot {...props} area={1200} />);
  open();
  change("Maintien (€/m²/an)", "85");
  change("Cellule A (m²)", "700");
  change("Loyer A (€/m²/an)", "100");
  change("Loyer B (€/m²/an)", "110");
  const add = screen.getByText("Ajouter à l’historique");
  fireEvent.click(add);
  fireEvent.click(screen.getByText("Un bail multi-lots"));
  change("Date d’effet", "2028-01-01");
  change("Loyer du bail A + B (€/an)", "120000");
  change("Maintien (€/m²/an)", "87");
  fireEvent.click(add);
  expect(row("Tarif de maintien saisi")).toEqual(["85 €/m²/an", "87 €/m²/an"]);
  expect(row("Loyers annuels par bail")).toEqual([
    "Bail A (A) · 100 €/m²/an · 70 000 € / Bail B (B) · 110 €/m²/an · 55 000 €",
    "Bail A (A + B) · loyer unique saisi · 120 000 €",
  ]);
});
