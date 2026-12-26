// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MobileSidebar } from "./mobile-sidebar";
import { NAV_RUBRIQUES } from "./navigation-config";

let currentPath = "/baux";

vi.mock("next/navigation", () => ({
  usePathname: () => currentPath,
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    onClick,
    className,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    onClick?: () => void;
    className?: string;
    "aria-current"?: "page";
  }) => React.createElement("a", { href, onClick, className, "aria-current": rest["aria-current"] }, children),
}));

vi.mock("./proprietaire-switcher", () => ({
  ProprietaireSwitcher: () => <button type="button">Propriétaire actif</button>,
}));

vi.mock("./society-switcher", () => ({
  SocietySwitcher: () => <button type="button">Société active</button>,
}));

const RUBRIQUES_REPLIABLES = NAV_RUBRIQUES.filter((g) => !g.direct);

function rubriqueButton(title: string) {
  return screen.getByRole("button", { name: title });
}

describe("MobileSidebar", () => {
  beforeEach(() => {
    currentPath = "/baux";
  });

  it("ne rend rien quand il est fermé", () => {
    const { container } = render(<MobileSidebar open={false} onClose={vi.fn()} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("rend un dialogue de navigation mobile avec fermeture accessible", () => {
    const onClose = vi.fn();
    render(<MobileSidebar open onClose={onClose} />);

    expect(screen.getByRole("dialog", { name: "Navigation principale" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Navigation mobile" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Fermer le menu" })).toHaveLength(2);

    fireEvent.click(screen.getAllByRole("button", { name: "Fermer le menu" })[0]);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("affiche le Tableau de bord en lien direct et les 5 autres rubriques repliables", () => {
    render(<MobileSidebar open onClose={vi.fn()} />);

    expect(screen.getByRole("link", { name: "Tableau de bord" })).toHaveAttribute("href", "/dashboard");
    for (const group of RUBRIQUES_REPLIABLES) {
      expect(rubriqueButton(group.title)).toHaveAttribute("aria-controls", `menu-rubrique-${group.id}`);
    }
  });

  it("ouvre d'office la rubrique de la page courante et marque la page (aria-current)", () => {
    render(<MobileSidebar open onClose={vi.fn()} />);

    expect(rubriqueButton("Locatif")).toHaveAttribute("aria-expanded", "true");
    expect(rubriqueButton("Finances")).toHaveAttribute("aria-expanded", "false");
    expect(rubriqueButton("Patrimoine")).toHaveAttribute("aria-expanded", "false");

    const baux = screen.getByRole("link", { name: "Baux" });
    expect(baux).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Locataires" })).not.toHaveAttribute("aria-current");
    // Rubrique repliée : ses liens ne sont pas exposés.
    expect(screen.queryByRole("link", { name: "Facturation" })).not.toBeInTheDocument();
  });

  it("ouvre la rubrique d'une sous-page sans entrée dédiée", () => {
    currentPath = "/settings/security";
    render(<MobileSidebar open onClose={vi.fn()} />);

    expect(rubriqueButton("Documents et réglages")).toHaveAttribute("aria-expanded", "true");
  });

  it("replie et déplie une rubrique au clic", () => {
    render(<MobileSidebar open onClose={vi.fn()} />);

    fireEvent.click(rubriqueButton("Locatif"));
    expect(rubriqueButton("Locatif")).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "Baux" })).not.toBeInTheDocument();

    fireEvent.click(rubriqueButton("Finances"));
    expect(rubriqueButton("Finances")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "Facturation" })).toHaveAttribute("href", "/facturation");
  });

  it("masque les signatures en l’absence d’habilitation confirmée", () => {
    currentPath = "/documents";
    render(<MobileSidebar open onClose={vi.fn()} />);
    expect(screen.queryByRole("link", { name: "Signatures" })).not.toBeInTheDocument();
  });

  it("présente toutes les entrées une fois les rubriques ouvertes", () => {
    render(<MobileSidebar open onClose={vi.fn()} navigationFeatures={{
      showThirdPartyManagement: true, showSignatureCenter: true,
    }} />);

    for (const group of RUBRIQUES_REPLIABLES) {
      const button = rubriqueButton(group.title);
      if (button.getAttribute("aria-expanded") !== "true") fireEvent.click(button);
      const panel = screen.getByRole("group", { name: group.title });
      const hrefs = within(panel).getAllByRole("link").map((link) => link.getAttribute("href"));
      expect(hrefs).toEqual(group.items.map((item) => item.href));
    }
  });

  it("ferme le tiroir après clic sur un lien", () => {
    const onClose = vi.fn();
    render(<MobileSidebar open onClose={onClose} />);

    fireEvent.click(screen.getByRole("link", { name: "Locataires" }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("masque le lien décompte de gestion tiers quand la fonctionnalité est inactive", () => {
    render(
      <MobileSidebar
        open
        onClose={vi.fn()}
        navigationFeatures={{ showThirdPartyManagement: false }}
      />,
    );
    fireEvent.click(rubriqueButton("Comptabilité et rapports"));

    expect(screen.getByRole("link", { name: "Rapports" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Décompte de gestion tiers" })).not.toBeInTheDocument();
  });

  it("affiche le lien décompte de gestion tiers quand un bail est sous gestion tiers", () => {
    render(<MobileSidebar open onClose={vi.fn()} navigationFeatures={{ showThirdPartyManagement: true }} />);
    fireEvent.click(rubriqueButton("Comptabilité et rapports"));

    expect(screen.getByRole("link", { name: "Décompte de gestion tiers" })).toHaveAttribute("href", "/releves-gestion");
  });
});
