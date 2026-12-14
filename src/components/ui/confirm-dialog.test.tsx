// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmDialogProvider, useConfirm } from "./confirm-dialog";

function DeleteThing({ onResult }: { onResult: (ok: boolean) => void }) {
  const confirm = useConfirm();
  return (
    <button
      type="button"
      onClick={async () => onResult(await confirm({ title: "Supprimer ce contact ?", confirmLabel: "Supprimer", destructive: true }))}
    >
      Lancer
    </button>
  );
}

describe("useConfirm", () => {
  it("affiche la boîte de l'application et renvoie vrai à la validation", async () => {
    const onResult = vi.fn();
    render(
      <ConfirmDialogProvider>
        <DeleteThing onResult={onResult} />
      </ConfirmDialogProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: "Lancer" }));
    expect(await screen.findByRole("alertdialog", { name: "Supprimer ce contact ?" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Supprimer" }));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(true));
  });

  it("renvoie faux à l'annulation", async () => {
    const onResult = vi.fn();
    render(
      <ConfirmDialogProvider>
        <DeleteThing onResult={onResult} />
      </ConfirmDialogProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: "Lancer" }));
    fireEvent.click(await screen.findByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(false));
  });

  it("retombe sur window.confirm hors fournisseur", async () => {
    const onResult = vi.fn();
    const spy = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<DeleteThing onResult={onResult} />);
    fireEvent.click(screen.getByRole("button", { name: "Lancer" }));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(false));
    expect(spy).toHaveBeenCalledWith("Supprimer ce contact ?");
    spy.mockRestore();
  });
});
