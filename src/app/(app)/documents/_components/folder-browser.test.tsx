import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { buildFolders, FolderBar, FolderTree, ExplorerDrop } from "./folder-browser";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
it("ouvre les branches et remonte au parent", () => {
  const go = vi.fn();
  const tree = buildFolders([["Immeuble", "Baux"], ["Immeuble", "Eau"]]);
  render(<FolderTree node={tree.get("")!} active="" go={go} />);
  fireEvent.click(screen.getByText("Immeuble"));
  fireEvent.click(screen.getByText("Baux"));
  expect(go).toHaveBeenLastCalledWith("/Immeuble/Baux");
  render(<FolderBar node={tree.get("/Immeuble/Baux")!} canBack canForward={false} move={vi.fn()} go={go} />);
  fireEvent.click(screen.getByLabelText("Dossier parent"));
  expect(go).toHaveBeenLastCalledWith("/Immeuble");
  expect(screen.getByLabelText("Suivant")).toBeDisabled();
});
it("protège une saisie en cours", () => {
  render(<ExplorerDrop societyId="a" canLeave={() => false}>Dépôt</ExplorerDrop>);
  fireEvent.drop(screen.getByText("Dépôt"));
  expect(screen.getByRole("status")).toHaveTextContent(/Enregistrez/);
});
