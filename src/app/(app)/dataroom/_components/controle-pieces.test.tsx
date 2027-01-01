import { webcrypto } from "node:crypto";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DataroomList } from "./dataroom-list";

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn() }));
vi.mock("@/actions/dataroom", () => ({}));
afterEach(() => vi.unstubAllGlobals());

function ouvrir() {
  const vue = render(<DataroomList societyId="test-1" datarooms={[]} />);
  const titre = screen.getByText(/Contrôler les pièces/);
  fireEvent.click(titre);
  const panneau = within(titre.closest("details")!);
  const verifier = () => fireEvent.click(panneau.getByText("Vérifier la reprise"));
  return { vue, panneau, verifier };
}

it("rejoue le contrôle et efface les résultats aux changements de scénario et de société", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const { vue, panneau, verifier } = ouvrir();
  verifier();
  await panneau.findByText(/Preuve prête/);
  expect(panneau.getAllByText("Disponible et conforme")).toHaveLength(2);
  verifier();
  await panneau.findByText(/Preuve prête/);
  fireEvent.change(panneau.getByLabelText(/Société fictive/), { target: { value: "B" } });
  expect(panneau.queryByText(/A-original/)).toBeNull();
  verifier();
  await panneau.findByText(/Original · B-original/);
  fireEvent.change(panneau.getByLabelText(/Scénario/), { target: { value: "societe" } });
  expect(panneau.queryByText(/Preuve prête/)).toBeNull();
  verifier();
  await panneau.findByText("Hors société");
  expect(panneau.getByText(/Partage refusé/)).toBeTruthy();
  expect(panneau.queryByRole("link")).toBeNull();
  expect(panneau.getAllByRole("button")).toHaveLength(1);
  vue.rerender(<DataroomList societyId="test-2" datarooms={[]} />);
  expect(screen.queryByText(/B-original/)).toBeNull();
  expect(screen.getByText(/En attente de contrôle/)).toBeTruthy();
});

it("reste fermé quand le calcul est indisponible", async () => {
  vi.stubGlobal("crypto", {});
  const { panneau, verifier } = ouvrir();
  verifier();
  await panneau.findByText(/Partage refusé/);
  expect(panneau.getAllByText(/Calcul de l’empreinte indisponible/)).toHaveLength(2);
});

it("distingue preuve périmée, gel ciblé et examen humain dans la liste", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const { panneau, verifier } = ouvrir();
  async function choisir(value: string) {
    fireEvent.change(panneau.getByLabelText(/Scénario/), { target: { value } });
    verifier();
    await panneau.findByText(/Conservation et revue/);
  }
  await choisir("preuveExpiree");
  expect(panneau.getByText("Preuve périmée")).toBeTruthy();
  expect(panneau.getAllByText("Disponible et conforme")).toHaveLength(2);
  await choisir("preuveAncienne");
  expect(panneau.getByText("Preuve d’une autre version")).toBeTruthy();
  await choisir("classement");
  expect(panneau.getByText("Classement à corriger")).toBeTruthy();
  await choisir("recours");
  expect(panneau.getByText(/F22 · Gel ciblé/)).toBeTruthy();
  expect(panneau.getByText(/F23 · Calendrier ordinaire/)).toBeTruthy();
  expect(panneau.getByText(/Clôture à reporter/)).toBeTruthy();
  await choisir("incomplet");
  expect(panneau.getByText(/Solde à rapprocher.*Responsable à désigner.*Restitution à vérifier/)).toBeTruthy();
  await choisir("levee");
  expect(panneau.getByText(/À soumettre au représentant/)).toBeTruthy();
  expect(panneau.getByText(/Partage fermé/)).toBeTruthy();
  expect(panneau.getAllByRole("button")).toHaveLength(1);
});
