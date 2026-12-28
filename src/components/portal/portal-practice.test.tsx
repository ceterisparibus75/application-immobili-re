import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { PortalPractice } from "./portal-practice";

it.each(["Atlas", "Delta"].flatMap(company => ["Camille", "Sacha"].map(profile => ({ company, profile }))))(
  "isole les trois exercices pour $company et $profile", ({ company, profile }) => {
    const { container } = render(<PortalPractice />);
    const choose = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    const click = (text: string) => fireEvent.click(screen.getByText(text));
    click("Essayer le portail locataire fictif");
    choose("Société fictive", company);
    choose("Profil fictif", profile);
    const ref = company + (profile === "Camille" ? "-L1" : "-L2");
    click("Consulter un justificatif");
    expect(screen.getByText("Quittance fictive Q-" + ref)).toBeVisible();
    const insurance = "Préparer une attestation d’assurance";
    click(insurance);
    expect(screen.getByText("Vérifier la pièce")).toBeDisabled();
    choose("Attestation fictive", "2027");
    click(insurance);
    click("Suivre un ticket");
    expect(screen.getByText(/Ticket fictif/)).toHaveTextContent("T-" + ref);
    expect(screen.getByText(/En cours/)).toBeVisible();
    click(insurance);
    click("Vérifier la pièce");
    click("Retour à la saisie");
    expect(screen.getByLabelText("Attestation fictive")).toHaveValue("2027");
    click("Vérifier la pièce");
    expect(screen.getAllByText(/Brouillon/)).toHaveLength(1);
    choose("Profil fictif", profile === "Camille" ? "Sacha" : "Camille");
    expect(container).not.toHaveTextContent(ref);
    expect(screen.getByLabelText("Attestation fictive")).toHaveValue("");
    choose("Profil fictif", profile);
    click(insurance);
    choose("Attestation fictive", "2026");
    click("Vérifier la pièce");
    choose("Société fictive", company === "Atlas" ? "Delta" : "Atlas");
    expect(container).not.toHaveTextContent(ref);
    choose("Société fictive", company);
    expect(screen.queryByText(/Brouillon/)).toBeNull();
    expect(screen.getByLabelText("Attestation fictive")).toHaveValue("");
    expect(container.querySelector("input,form,a")).toBeNull();
  }
);

it("garde un seul brouillon après un double clic et attend un retour explicite", () => {
  render(<PortalPractice />);
  fireEvent.click(screen.getByText("Essayer le portail locataire fictif"));
  fireEvent.click(screen.getByText("Préparer une attestation d’assurance"));
  const piece = screen.getByLabelText("Attestation fictive");
  fireEvent.change(piece, { target: { value: "2027" } });
  const verify = screen.getByRole("button", { name: "Vérifier la pièce" });
  fireEvent.click(verify, { detail: 1 });
  fireEvent.click(verify, { detail: 2 });
  expect(screen.getAllByText(/Brouillon A-Atlas-L1/)).toHaveLength(1);
  expect(piece).toBeDisabled();
  expect(verify).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Retour à la saisie" }));
  expect(screen.queryByText(/Brouillon/)).toBeNull();
  expect(piece).toBeEnabled();
  expect(piece).toHaveValue("2027");
  expect(verify).toBeEnabled();
});
