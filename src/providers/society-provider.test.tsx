// @vitest-environment jsdom
import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, it, expect, beforeEach } from "vitest";
import { SocietyProvider, useSociety } from "./society-provider";

function society(id: string, name: string) {
  return { id, name, legalForm: "SCI", siret: null, city: "Paris", isActive: true, logoUrl: null, role: "ADMIN_SOCIETE" };
}

function ActiveName() {
  const { activeSociety } = useSociety();
  return <p data-testid="active">{activeSociety?.name ?? "aucune"}</p>;
}

function clearCookie() {
  document.cookie = "active-society-id=; path=/; max-age=0";
}

describe("SocietyProvider — société active (audit A266)", () => {
  beforeEach(() => clearCookie());

  it("prend la société du cookie au premier affichage", () => {
    document.cookie = "active-society-id=b; path=/";
    render(
      <SocietyProvider initialSocieties={[society("a", "SCI A"), society("b", "SCI B")]}>
        <ActiveName />
      </SocietyProvider>
    );
    expect(screen.getByTestId("active")).toHaveTextContent("SCI B");
  });

  it("suit le cookie quand la liste des sociétés change (société créée puis rafraîchissement)", () => {
    document.cookie = "active-society-id=a; path=/";
    const { rerender } = render(
      <SocietyProvider initialSocieties={[society("a", "SCI A")]}>
        <ActiveName />
      </SocietyProvider>
    );
    expect(screen.getByTestId("active")).toHaveTextContent("SCI A");

    // L'action de création pose le cookie de la nouvelle société, puis la mise
    // en page est rafraîchie avec la nouvelle liste.
    document.cookie = "active-society-id=c; path=/";
    rerender(
      <SocietyProvider initialSocieties={[society("a", "SCI A"), society("c", "SCI C")]}>
        <ActiveName />
      </SocietyProvider>
    );
    expect(screen.getByTestId("active")).toHaveTextContent("SCI C");
  });
});
