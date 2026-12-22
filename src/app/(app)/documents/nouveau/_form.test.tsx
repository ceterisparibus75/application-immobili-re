import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { UploadDocumentForm } from "./_form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
afterEach(() => vi.unstubAllGlobals());

it("ne repropose pas un document dont la confirmation s’est perdue", async () => {
  const request = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ storagePath: "test" }) })
    .mockResolvedValueOnce({ ok: true })
    .mockRejectedValueOnce(Error("offline"));
  vi.stubGlobal("fetch", request);
  render(<UploadDocumentForm societyId="soc" buildings={[]} lots={[]} tenants={[]} leases={[]} />);
  fireEvent.drop(screen.getByText(/Déposez ici/), { dataTransfer: {
    files: [new File(["a"], "test.pdf", { type: "application/pdf" })], items: [],
  } });
  await screen.findByText("test.pdf");
  fireEvent.change(screen.getByLabelText(/Catégorie/), { target: { value: "autre" } });
  fireEvent.click(screen.getByText("Enregistrer le document"));
  expect(await screen.findByText(/Enregistrement incertain/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Enregistrer le document" })).toBeDisabled();
});
