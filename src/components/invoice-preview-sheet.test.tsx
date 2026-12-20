import { render, screen, cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { InvoicePreview } from "@/actions/invoice";
import { InvoicePreviewSheet } from "./invoice-preview-sheet";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("retire le PDF précédent au changement de société puis à la fermeture", async () => {
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ token: "test" }))
    .mockResolvedValueOnce(new Response("", { headers: { "content-type": "application/pdf" } }))
    .mockImplementation(() => new Promise(() => {}));
  vi.stubGlobal("fetch", request);
  const preview = { societyId: "a", pdfData: {} } as InvoicePreview;
  const panel = (id: string, open = true) => (
    <InvoicePreviewSheet open={open} onOpenChange={vi.fn()} preview={{ ...preview, societyId: id }} />
  );
  const view = render(panel("a"));
  expect(await screen.findByText(/Ouvrir dans un nouvel onglet/)).toBeTruthy();
  view.rerender(panel("b"));
  expect(document.querySelector("object")).toBeNull();
  view.rerender(panel("b", false));
  view.rerender(panel("a"));
  expect(document.querySelector("object")).toBeNull();
});
