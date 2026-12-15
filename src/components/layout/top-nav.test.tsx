// @vitest-environment jsdom
import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { TopNav } from "./top-nav";

let currentPath = "/banque/factures-fournisseurs";

vi.mock("next/navigation", () => ({
  usePathname: () => currentPath,
}));

vi.mock("./proprietaire-switcher", () => ({
  ProprietaireSwitcher: () => <button type="button">Propriétaire actif</button>,
}));

vi.mock("./society-switcher", () => ({
  SocietySwitcher: () => <button type="button">Société active</button>,
}));

describe("TopNav", () => {
  it("affiche le Tableau de bord et les 5 rubriques déroulantes", () => {
    render(<TopNav />);

    const nav = screen.getByRole("navigation", { name: "Navigation principale" });
    expect(nav).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Tableau de bord" })).toHaveAttribute("href", "/dashboard");
    for (const title of ["Patrimoine", "Locatif", "Finances", "Comptabilité et rapports", "Documents et réglages"]) {
      expect(screen.getByRole("button", { name: title })).toHaveAttribute("aria-expanded", "false");
    }
  });

  it("signale la rubrique de la page courante", () => {
    currentPath = "/banque/factures-fournisseurs";
    render(<TopNav />);

    expect(screen.getByRole("button", { name: "Finances" })).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("button", { name: "Locatif" })).not.toHaveAttribute("aria-current");
  });

  it("marque le Tableau de bord comme page courante", () => {
    currentPath = "/dashboard";
    render(<TopNav />);

    expect(screen.getByRole("link", { name: "Tableau de bord" })).toHaveAttribute("aria-current", "page");
  });
});
