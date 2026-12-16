import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs";

function Example() {
  return (
    <Tabs defaultValue="baux">
      <TabsList aria-label="Catégories">
        <TabsTrigger value="baux">Baux</TabsTrigger>
        <TabsTrigger value="documents">Documents</TabsTrigger>
        <TabsTrigger value="factures">Factures</TabsTrigger>
      </TabsList>
      <TabsContent value="baux">Contenu baux</TabsContent>
      <TabsContent value="documents">Contenu documents</TabsContent>
      <TabsContent value="factures">Contenu factures</TabsContent>
    </Tabs>
  );
}

describe("Tabs — rôles ARIA et clavier (18/12/2026)", () => {
  it("tablist / tab / tabpanel reliés, aria-selected et un seul onglet tabulable", () => {
    render(<Example />);
    expect(screen.getByRole("tablist", { name: "Catégories" })).toBeInTheDocument();
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(3);
    const [baux, documents] = tabs as [HTMLElement, HTMLElement, HTMLElement];
    expect(baux).toHaveAttribute("aria-selected", "true");
    expect(baux).toHaveAttribute("tabindex", "0");
    expect(baux).toHaveAttribute("data-state", "active");
    expect(documents).toHaveAttribute("aria-selected", "false");
    expect(documents).toHaveAttribute("tabindex", "-1");
    expect(documents).toHaveAttribute("data-state", "inactive");

    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveTextContent("Contenu baux");
    expect(baux.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.getAttribute("aria-labelledby")).toBe(baux.id);
    expect(screen.getByRole("tabpanel", { name: "Baux" })).toBe(panel);
  });

  it("flèches, Origine et Fin déplacent le focus et activent l'onglet (avec bouclage)", async () => {
    const user = userEvent.setup();
    render(<Example />);
    const [baux, documents, factures] = screen.getAllByRole("tab") as [HTMLElement, HTMLElement, HTMLElement];

    await user.click(baux);
    await user.keyboard("{ArrowRight}");
    expect(documents).toHaveFocus();
    expect(documents).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Contenu documents");

    await user.keyboard("{End}");
    expect(factures).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(baux).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(factures).toHaveFocus();
    await user.keyboard("{Home}");
    expect(baux).toHaveFocus();
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Contenu baux");
  });
});
