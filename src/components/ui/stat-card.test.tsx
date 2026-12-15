import { render, screen } from "@testing-library/react";
import { Users } from "lucide-react";
import { describe, expect, it } from "vitest";
import { StatCard } from "./stat-card";

describe("StatCard", () => {
  it("affiche l'intitulé, la valeur et la précision", () => {
    render(<StatCard label="Factures en retard" value={3} detail="1 200 € restant dû" icon={Users} tone="danger" />);
    expect(screen.getByText("Factures en retard")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(screen.getByText("1 200 € restant dû")).toBeInTheDocument();
  });

  it("colore la valeur par le ton sémantique demandé", () => {
    render(<StatCard label="Capital restant dû" value="10 000 €" valueTone="danger" />);
    expect(screen.getByText("10 000 €")).toHaveClass("text-danger");
  });

  it("devient un lien quand href est fourni", () => {
    render(<StatCard label="Baux" value={12} href="/baux" />);
    expect(screen.getByRole("link")).toHaveAttribute("href", "/baux");
  });
});
