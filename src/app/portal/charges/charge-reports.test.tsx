import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { ChargeReports } from "./charge-reports";
import { cents, defaults, priorReport, readLines, selectReports, summary, type Report } from "./report-view";

const r: Report = { year: 2026, group: 1, start: "2026-01-01", end: "2026-12-31", building: "Érables",
  lot: "A", company: "Atlas", notice: "Notice", charges: 12345, provisions: 10000, balance: 2345,
  lines: [{ name: "Chauffage", method: "Surface", rate: 0, share: 4500 }, { name: "Eau", method: "Compteur", rate: null, share: 7845 }] };
const earlier = { ...r, year: 2024, start: "2024-01-01", end: "2024-12-31", balance: -100, charges: 9900, lines: null };
const other = { ...r, group: 2, balance: 0, charges: 10000, lines: [] };
const rows = [earlier, other, r];
const match = (fields: Partial<typeof defaults>) => selectReports(rows, { ...defaults, ...fields });
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
function open() {
  render(<ChargeReports reports={rows} />);
  fireEvent.click(screen.getByText("Filtres et tri"));
}

it("cherche des mots croisés sans accents", () => expect(match({query:"ATLAS eau erables"})).toEqual([r]));
it("distingue deux baux pour le même lot", () => expect(match({group:"2"})).toEqual([other]));
it("croise clé et exercice", () => expect(match({method:"Surface",year:"2024"})).toEqual([]));
it.each([["1",r],["-1",earlier],["0",other]] as const)("filtre le sens %s", (sign,row) => expect(match({sign})).toEqual([row]));
it("trie sans modifier la source", () => {
  expect(match({order:"asc"})[0]).toBe(earlier);
  expect(match({})[0]).toBe(r);
  expect(rows[0]).toBe(earlier);
});
it("n’impute aucun avoir sur les compléments", () => expect(summary(rows)).toEqual({charges:32245,provisions:30000,positive:2345,credits:100}));
it("additionne les centimes sans résidu", () => expect(cents(0.1+0.2)+cents(-0.3)).toBe(0));
it("ignore les autres baux", () => expect(priorReport(rows,other)).toBeUndefined());
it("écarte les périodes qui se chevauchent", () => expect(priorReport([{...earlier,end:r.start}],r)).toBeUndefined());
it("n’invente pas de taux ni de clé", () => expect(readLines({categories:[{categoryName:"Eau",tenantShare:1,allocationMethod:"constructor"}]},{}))
  .toEqual([{name:"Eau",method:"Clé non renseignée",rate:null,share:100}]));
it("évite un faux détail partiel", () => expect(readLines({categories:[{categoryName:"Eau",tenantShare:1},null]},{})).toBeNull());
it("réinitialise et replace le focus après un résultat vide", () => {
  open(); change("Exercice","2024"); change("Bail","2");
  expect(screen.getByRole("status")).toHaveTextContent("Aucun décompte");
  expect(screen.queryByText(/Totaux des/)).toBeNull();
  fireEvent.click(screen.getByText("Réinitialiser"));
  expect(screen.getByRole("searchbox")).toHaveFocus();
  expect(screen.getAllByRole("article")).toHaveLength(3);
});
it("Échap efface uniquement le texte", () => {
  open(); change("Exercice","2024"); change("Rechercher un décompte","zzz");
  fireEvent.keyDown(screen.getByRole("searchbox"),{key:"Escape"});
  expect(screen.getAllByRole("article")).toHaveLength(1);
});
it("affiche les écarts et avertit des durées et années différentes", () => {
  open(); change("Exercice","2026");
  fireEvent.click(screen.getByText(/Comparer avec/));
  expect(screen.getByText(/non consécutifs/)).toBeVisible();
  expect(screen.getByText(/Durées différentes/)).toBeVisible();
  expect(screen.getAllByText(/Écart de \+24,45/)).toHaveLength(2);
});
it("conserve le total du décompte quand la recherche vise un poste", () => {
  open(); change("Rechercher un décompte","Chauffage");
  expect(screen.getByText("Parts locatives").parentElement).toHaveTextContent("123,45");
  expect(screen.getByText(/Surface · 0 %/)).toBeVisible();
  expect(screen.getByText(/Taux non renseigné/)).toBeVisible();
});
it("trie les postes et restitue leur ordre", () => {
  open(); fireEvent.click(screen.getByText("Parts décroissantes"));
  expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Eau");
  fireEvent.click(screen.getByText("Ordre du décompte"));
  expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Chauffage");
});
it("signale un solde non expliqué sans le modifier", () => {
  render(<ChargeReports reports={[{...r,balance:10}]} />);
  expect(screen.getByText(/Demandez une vérification/)).toBeVisible();
  expect(screen.getByText(/\+0,10/)).toBeVisible();
});
it("ne présente pas zéro comme un complément", () => {
  render(<ChargeReports reports={[other]} />);
  expect(screen.getByRole("article")).toHaveTextContent("Solde nul");
  expect(screen.getByRole("article")).not.toHaveTextContent("+0,00");
  expect(screen.getByText(/Détail par poste indisponible/)).toBeVisible();
});

it("indique les filtres actifs et le tri dans le panneau replié", () => {
  open(); change("Exercice","2026"); change("Solde","1"); change("Ordre","asc");
  const header = screen.getByText(/2 filtres actifs · Anciens en premier/);
  fireEvent.click(header);
  expect(header).toBeVisible();
  expect(header.parentElement).not.toHaveAttribute("open");
});
