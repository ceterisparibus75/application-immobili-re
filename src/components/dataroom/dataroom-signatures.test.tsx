import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { DataroomSignatures } from "./dataroom-signatures";
const desk = vi.hoisted(() => vi.fn());
vi.mock("@/actions/dataroom-signatures", () => ({ signatureDesk: desk }));
const result = {
  allowed: false,
  version: "1",
  templates: [],
  more: true,
  proofs: [
    {
      id: "a",
      title: "Accord témoin",
      signer: "Témoin",
      email: "test@example.invalid",
      status: "COMPLETED",
      integrityValid: false,
      integrityCheckedAt: "2026-03-01T00:00:00Z",
      createdAt: "2026-03-01T00:00:00Z",
    },
  ],
};
it("réinitialise la pagination, signale les anomalies et efface les preuves après une perte de droits", async () => {
  desk.mockResolvedValue(result);
  render(<DataroomSignatures societyId="soc" dataroomId="room" />);
  await screen.findByText(/Anomalie d’intégrité\. Ne diffusez/);
  fireEvent.click(screen.getByText("Suivant"));
  await screen.findByText(/Page 2 ·/);
  expect(desk).toHaveBeenLastCalledWith("soc", "room", false, 20, { mode: "any", query: "" });
  fireEvent.change(screen.getByLabelText("Recherche dans les preuves"), { target: { value: "  témoin " } });
  fireEvent.change(screen.getByLabelText("État des enveloppes"), { target: { value: "failed" } });
  await screen.findByText(/Page 1 · Anomalie/);
  expect(desk).toHaveBeenLastCalledWith("soc", "room", false, 0, { mode: "failed", query: "témoin" });
  desk.mockRejectedValueOnce(Error("offline"));
  fireEvent.click(screen.getByText("Actualiser"));
  await waitFor(() => expect(screen.queryByText(/Accord témoin/)).toBeNull());
  expect(screen.getByRole("alert")).toBeTruthy();
});
