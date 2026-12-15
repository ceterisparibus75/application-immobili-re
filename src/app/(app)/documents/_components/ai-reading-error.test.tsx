// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { relaunchDocumentAiReading } = vi.hoisted(() => ({ relaunchDocumentAiReading: vi.fn() }));
vi.mock("@/actions/document", () => ({ relaunchDocumentAiReading }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { AiReadingError } from "./ai-reading-error";

describe("état « erreur » de la lecture IA", () => {
  beforeEach(() => vi.clearAllMocks());

  it("affiche le libellé d'abandon après 3 essais", () => {
    render(<AiReadingError societyId="soc-1" documentId="doc-1" retryCount={3} onSuccess={vi.fn()} />);
    expect(
      screen.getByText("Lecture impossible après 3 essais — relancez après avoir vérifié le fichier")
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Relancer la lecture" })).toBeTruthy();
  });

  it("relance la lecture et transmet le résultat", async () => {
    relaunchDocumentAiReading.mockResolvedValue({ success: true, data: { summary: "Bail", tags: ["bail"] } });
    const onSuccess = vi.fn();
    const onSettled = vi.fn();
    render(<AiReadingError societyId="soc-1" documentId="doc-1" retryCount={1} onSuccess={onSuccess} onSettled={onSettled} />);
    fireEvent.click(screen.getByRole("button", { name: "Relancer la lecture" }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith({ summary: "Bail", tags: ["bail"] }));
    expect(relaunchDocumentAiReading).toHaveBeenCalledWith("soc-1", "doc-1");
    expect(onSettled).toHaveBeenCalled();
  });

  it("affiche le message d'un nouvel échec", async () => {
    relaunchDocumentAiReading.mockResolvedValue({ success: false, error: "La lecture a encore échoué." });
    render(<AiReadingError societyId="soc-1" documentId="doc-1" retryCount={3} onSuccess={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Relancer la lecture" }));
    expect((await screen.findByRole("alert")).textContent).toBe("La lecture a encore échoué.");
  });
});
