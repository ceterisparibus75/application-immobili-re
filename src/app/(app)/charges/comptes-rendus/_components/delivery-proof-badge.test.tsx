// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DeliveryProofBadge } from "./delivery-proof-badge";

describe("DeliveryProofBadge", () => {
  it("affiche la date de preuve d'envoi du décompte", () => {
    render(<DeliveryProofBadge sentAt={new Date("2026-05-03T12:00:00.000Z")} />);

    expect(screen.getByText("Preuve d'envoi 03/05/2026")).toBeInTheDocument();
  });
});

describe("DeliveryProofBadge — échec signalé par Resend (A229)", () => {
  it("affiche l'échec et son motif au lieu d'une preuve d'envoi", () => {
    render(
      <DeliveryProofBadge
        sentAt={new Date("2026-05-03T12:00:00.000Z")}
        status="FAILED"
        errorMessage="Adresse sur la liste de suppression de Resend : courriel non envoyé"
      />,
    );

    const badge = screen.getByText("Envoi du 03/05/2026 : Échec");
    expect(badge).toHaveAttribute("title", "Adresse sur la liste de suppression de Resend : courriel non envoyé");
  });
});
