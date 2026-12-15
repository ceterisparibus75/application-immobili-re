// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmDialogProvider, typedConfirmationMatches, useConfirm } from "./confirm-dialog";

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

  it("saisie exigée : bouton désactivé tant que le nom ne correspond pas, puis validation", async () => {
    const onResult = vi.fn();
    function DeleteAccount() {
      const confirm = useConfirm();
      return (
        <button
          type="button"
          onClick={async () =>
            onResult(
              await confirm({
                title: "Supprimer définitivement le compte « Compte courant » ?",
                confirmLabel: "Supprimer définitivement",
                destructive: true,
                requireText: "Compte courant",
                requireTextLabel: "Retapez le nom du compte",
              })
            )
          }
        >
          Supprimer
        </button>
      );
    }
    render(
      <ConfirmDialogProvider>
        <DeleteAccount />
      </ConfirmDialogProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: "Supprimer" }));
    const champ = await screen.findByLabelText("Retapez le nom du compte");
    const valider = screen.getByRole("button", { name: "Supprimer définitivement" });
    expect(valider).toBeDisabled();
    await waitFor(() => expect(champ).toHaveFocus());

    fireEvent.change(champ, { target: { value: "Compte" } });
    expect(valider).toBeDisabled();
    // Entrée avec une saisie incomplète : rien ne se passe.
    fireEvent.submit(champ.closest("form")!);
    expect(onResult).not.toHaveBeenCalled();

    fireEvent.change(champ, { target: { value: "Compte courant" } });
    expect(valider).toBeEnabled();
    fireEvent.click(valider);
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(true));
  });

  it("saisie exigée : Entrée valide quand le nom correspond, la saisie repart vide à la demande suivante", async () => {
    const results: boolean[] = [];
    function DeleteAccount() {
      const confirm = useConfirm();
      return (
        <button
          type="button"
          onClick={async () => results.push(await confirm({ title: "Supprimer ?", requireText: "Livret A" }))}
        >
          Supprimer
        </button>
      );
    }
    render(
      <ConfirmDialogProvider>
        <DeleteAccount />
      </ConfirmDialogProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: "Supprimer" }));
    const champ = await screen.findByLabelText("Pour confirmer, tapez « Livret A »");
    fireEvent.change(champ, { target: { value: " Livret A " } });
    fireEvent.submit(champ.closest("form")!);
    await waitFor(() => expect(results).toEqual([true]));

    fireEvent.click(screen.getByRole("button", { name: "Supprimer" }));
    const champ2 = await screen.findByLabelText("Pour confirmer, tapez « Livret A »");
    expect(champ2).toHaveValue("");
    expect(screen.getByRole("button", { name: "Confirmer" })).toBeDisabled();
  });
});

describe("typedConfirmationMatches", () => {
  it("compare à l'identique, espaces de début et de fin ignorés, casse respectée", () => {
    expect(typedConfirmationMatches("Livret A", "Livret A")).toBe(true);
    expect(typedConfirmationMatches("  Livret A ", "Livret A")).toBe(true);
    expect(typedConfirmationMatches("livret a", "Livret A")).toBe(false);
    expect(typedConfirmationMatches("", "Livret A")).toBe(false);
  });
});
