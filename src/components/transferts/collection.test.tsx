import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Collection, collectionPlan } from "./collection";
afterEach(cleanup);
const file = new File(["test"], "Plan.pdf", { type: "application/pdf" });
const pending = { id: "p", name: "plan.pdf", size: 4, uploaded: false };

it("déduit les places et le volume déjà réservés sans compter deux fois une reprise", () => {
  const full = [
    ...Array.from({ length: 49 }, (_, i) => ({ id: String(i), name: i + ".pdf", size: 1 })),
    pending,
  ];
  expect(collectionPlan(full, [file])).toMatchObject({ issue: "", count: 50, projected: 53 });
  expect(
    collectionPlan(full.slice(0, 49).concat({ id: "a", name: "a.pdf", size: 5 }), [file]).issue,
  ).toContain("50");
  expect(collectionPlan([{ ...pending, name: "autre.pdf", size: 1999999997 }], [file]).issue).toContain(
    "plafond",
  );
  expect(collectionPlan([{ ...pending, size: 5 }], [file]).issue).toContain("origine");
});
it("permet de retirer le doublon sans perdre le reste de la sélection", () => {
  render(<Collection files={[{ ...pending, uploaded: true }]} token="test" session="test" />);
  fireEvent.change(screen.getByLabelText("Sélectionner mes fichiers"), {
    target: { files: [file, new File(["ok"], "Autre.pdf", { type: "application/pdf" })] },
  });
  const button = screen.getByRole("button", { name: "Déposer les fichiers" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Retirer Plan.pdf" }));
  expect(button.disabled).toBe(false);
  expect(screen.getByText(/Après dépôt · 2/)).toBeTruthy();
});
