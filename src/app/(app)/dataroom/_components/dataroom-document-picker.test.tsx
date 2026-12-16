// @vitest-environment jsdom
// A273 (audit du 16/12/2026) : la GED n'est plus chargée à l'ouverture de la dataroom ;
// le sélecteur cherche les documents, par pages, quand il s'affiche.
import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { searchDocumentsForDataroom } = vi.hoisted(() => ({ searchDocumentsForDataroom: vi.fn() }));
vi.mock("@/actions/dataroom", () => ({ searchDocumentsForDataroom }));

import { DataroomDocumentPicker } from "./dataroom-document-picker";

const docs = (from: number, n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `d${from + i}`, fileName: `Doc ${from + i}.pdf`, category: null }));

describe("DataroomDocumentPicker", () => {
  beforeEach(() => {
    searchDocumentsForDataroom.mockReset();
  });

  it("charge la première page à l'affichage, puis la suivante sur demande", async () => {
    searchDocumentsForDataroom
      .mockResolvedValueOnce({ items: docs(0, 20), hasMore: true, nextCursor: "1767225600000.d19" })
      .mockResolvedValueOnce({ items: docs(20, 3), hasMore: false, nextCursor: null });
    const onSelect = vi.fn();
    render(<DataroomDocumentPicker societyId="s1" dataroomId="dr1" selectedId="" onSelect={onSelect} />);

    expect(await screen.findByText("Doc 0.pdf")).toBeTruthy();
    expect(searchDocumentsForDataroom).toHaveBeenCalledWith("s1", "dr1", { query: "", cursor: null });

    fireEvent.click(screen.getByRole("button", { name: "Afficher plus" }));
    expect(await screen.findByText("Doc 22.pdf")).toBeTruthy();
    expect(searchDocumentsForDataroom).toHaveBeenLastCalledWith("s1", "dr1", { query: "", cursor: "1767225600000.d19" });
    expect(screen.queryByRole("button", { name: "Afficher plus" })).toBeNull();

    fireEvent.click(screen.getByText("Doc 3.pdf"));
    expect(onSelect).toHaveBeenCalledWith("d3");
  });

  it("cherche par nom et ignore une réponse dépassée", async () => {
    vi.useFakeTimers();
    try {
      let resolveFirst: (v: unknown) => void = () => {};
      searchDocumentsForDataroom
        .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }))
        .mockResolvedValueOnce({ items: [{ id: "b", fileName: "Bail.pdf", category: null }], hasMore: false, nextCursor: null });
      render(<DataroomDocumentPicker societyId="s1" dataroomId="dr1" selectedId="" onSelect={vi.fn()} />);
      await act(async () => { vi.advanceTimersByTime(0); });

      fireEvent.change(screen.getByPlaceholderText("Rechercher un document…"), { target: { value: "bail" } });
      await act(async () => { vi.advanceTimersByTime(300); });
      await act(async () => { resolveFirst({ items: docs(0, 2), hasMore: false, nextCursor: null }); });

      vi.useRealTimers();
      await waitFor(() => expect(screen.getByText("Bail.pdf")).toBeTruthy());
      expect(screen.queryByText("Doc 0.pdf")).toBeNull();
      expect(searchDocumentsForDataroom).toHaveBeenLastCalledWith("s1", "dr1", { query: "bail", cursor: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it("revue adverse — « Afficher plus » pendant l'attente de 300 ms : jamais la nouvelle saisie avec l'ancien curseur", async () => {
    vi.useFakeTimers();
    try {
      searchDocumentsForDataroom
        .mockResolvedValueOnce({ items: docs(0, 20), hasMore: true, nextCursor: "c-liste-complete" })
        .mockResolvedValue({ items: [{ id: "b", fileName: "Bail.pdf", category: null }], hasMore: false, nextCursor: null });
      render(<DataroomDocumentPicker societyId="s1" dataroomId="dr1" selectedId="" onSelect={vi.fn()} />);
      await act(async () => { vi.advanceTimersByTime(0); });
      expect(screen.getByText("Doc 0.pdf")).toBeTruthy();

      // Saisie en cours : la recherche ne part qu'après 300 ms.
      fireEvent.change(screen.getByPlaceholderText("Rechercher un document…"), { target: { value: "bail" } });
      const more = screen.queryByRole("button", { name: "Afficher plus" });
      if (more && !(more as HTMLButtonElement).disabled) fireEvent.click(more);
      await act(async () => { vi.advanceTimersByTime(300); });

      for (const call of searchDocumentsForDataroom.mock.calls) {
        const { query, cursor } = call[2] as { query: string; cursor: string | null };
        // Un curseur n'accompagne que la recherche qui l'a produit.
        if (cursor === "c-liste-complete") expect(query).toBe("");
      }
      expect(searchDocumentsForDataroom).toHaveBeenLastCalledWith("s1", "dr1", { query: "bail", cursor: null });
    } finally {
      vi.useRealTimers();
    }
  });
});

