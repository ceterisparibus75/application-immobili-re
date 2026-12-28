// Décision du 16/12/2026 : case « Bailleur personne physique ou assimilé » affichée
// dès la création de la société, pré-cochée selon la forme juridique.
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/app/(app)/societes/nouvelle/create-and-open", () => ({ createAndOpenSociety: vi.fn() }));
vi.mock("@/actions/personal-society", () => ({ createPersonalSociety: vi.fn() }));

import NouvelleSocietePage from "@/app/(app)/societes/nouvelle/page";

// La case (Radix) mesure sa taille : ResizeObserver absent de jsdom.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

describe("création de société — bailleur personne physique ou assimilé", () => {
  it("case affichée, cochée pour une entreprise individuelle, décochée pour une SCI, modifiable", () => {
    render(<NouvelleSocietePage />);
    const box = screen.getByRole("checkbox", { name: /Bailleur personne physique ou assimilé/ });
    expect(box.getAttribute("data-state")).toBe("unchecked");
    const legalForm = document.getElementById("legalForm") as HTMLSelectElement;
    fireEvent.change(legalForm, { target: { value: "EI" } });
    expect(box.getAttribute("data-state")).toBe("checked");
    fireEvent.change(legalForm, { target: { value: "SCI" } });
    expect(box.getAttribute("data-state")).toBe("unchecked");
    fireEvent.click(box);
    expect(box.getAttribute("data-state")).toBe("checked");
  });
});
