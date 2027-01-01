import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { personalView } from "@/app/(app)/a-traiter/personal-view";
import { HistoryFilters, historyView } from "@/app/(app)/notifications/affectations/history-view";
import type { WorkItem } from "@/lib/work-queue";

const now = new Date("2026-03-28T23:10:00Z");
it.each([
  ["2026-03-28T22:59Z", "retard"],
  ["2026-03-29T21:59Z", "jour"],
  ["2026-03-29T22:00Z", "semaine"],
  ["2026-04-05T21:59Z", "semaine"],
  ["2026-04-05T22:00Z", "suite"],
  ["", "aucune"],
])("classe %s dans une seule plage calendaire", (date, band) => {
  const item = { dueDate: date ? new Date(date) : null } as WorkItem;
  const bands = ["retard", "jour", "semaine", "suite", "aucune"];
  expect(bands.filter(echeance => personalView({ echeance }, now, {}).matches(item, "locatif"))).toEqual([band]);
});

it("borne les tailles de page et rejette les critères inconnus", () => {
  const view = personalView({ taille: "999", priorite: "constructor", metier: "inconnu" }, now, {});
  expect(view.size).toBe(50);
  expect(view.suffix).toBe("");
  expect(historyView({ taille: "-1", filtre: "toString" }).limit).toBe(25);
  expect(historyView({ taille: "50" }).limit).toBe(50);
});

it("garde la période au changement de filtre et expose la remise à zéro", () => {
  render(<HistoryFilters view={historyView({ filtre: "lus", taille: "10", du: "2026-01-02" })} />);
  expect(screen.getByText("Lus")).toHaveAttribute("aria-current", "page");
  expect(screen.getByText("Avec lien")).toHaveAttribute("href", "/notifications/affectations?du=2026-01-02&taille=10&filtre=liens");
  expect(screen.getByLabelText("Avis par page")).toHaveValue("10");
  expect(screen.getByText("Réinitialiser")).toHaveAttribute("href", "/notifications/affectations");
});

it("explique une plage incohérente", () => {
  render(<HistoryFilters view={historyView({ du: "2026-12-02", au: "2026-11-30" })} />);
  expect(screen.getByRole("alert")).toHaveTextContent("Vérifiez les dates");
});
