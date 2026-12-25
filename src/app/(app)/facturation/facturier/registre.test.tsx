// @vitest-environment jsdom
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { it, expect, afterEach } from "vitest";
import { classer, type Ligne } from "@/lib/facturier";
import { Registre } from "./registre";

const a: Ligne = {
  id: "f",
  sens: "Achat",
  date: "2026-03-26",
  ref: "FC62",
  tiers: "Services",
  source: "E-mail",
  etat: "PENDING_REVIEW",
  montant: 100,
  devise: "EUR",
  type: "Facture",
  pdf: true,
};
const v: Ligne = {
  ...a,
  id: "v",
  sens: "Vente",
  date: "2026-04-02",
  ref: "AV01",
  tiers: "Léa",
  source: "MyGestia",
  etat: "PAYE",
  montant: -1.005,
  type: "Avoir",
};
afterEach(cleanup);
it("ouvre chaque fiche dans son module sans compter les pièces Mail", () => {
  render(<Registre admin={false} lignes={classer([a, v])} societyId="test" />);
  expect(screen.getByText("FC62")).toHaveAttribute(
    "href",
    "/banque/factures-fournisseurs/f",
  );
  expect(screen.getByText("AV01")).toHaveAttribute("href", "/facturation/v");
  expect(screen.getByText("-1,01 EUR")).toBeInTheDocument();
  expect(screen.queryByLabelText("Index local Apple Mail")).toBeNull();
  fireEvent.change(screen.getByLabelText("Sens"), {
    target: { value: "Achat" },
  });
  expect(screen.queryByText("AV01")).toBeNull();
  fireEvent.change(screen.getByLabelText("Mois de la facture"), {
    target: { value: "2026-04" },
  });
  expect(screen.getByText(/Aucune pièce/)).toBeInTheDocument();
  fireEvent.click(screen.getByText("Réinitialiser"));
  expect(screen.getByText("AV01")).toBeInTheDocument();
});
it("revient en première page lors du changement de filtre", () => {
  render(
    <Registre
      admin
      lignes={classer([
        v,
        ...Array.from({ length: 26 }, (_, i) => ({ ...a, id: String(i) })),
      ])}
      societyId="test"
    />,
  );
  fireEvent.click(screen.getByText("Suivant"));
  fireEvent.change(screen.getByLabelText("Tiers ou numéro"), {
    target: { value: "lea" },
  });
  expect(screen.getByText("AV01")).toBeInTheDocument();
  expect(screen.getByLabelText("Index local Apple Mail")).toBeInTheDocument();
});
