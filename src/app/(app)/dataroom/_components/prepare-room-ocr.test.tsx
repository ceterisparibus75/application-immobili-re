import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RoomAssistant } from "./prepare-room";
import { readRoomDocument } from "@/actions/dataroom-preparation";

vi.mock("@/actions/dataroom-preparation", () => ({ readRoomDocument: vi.fn() }));
vi.mock("@/actions/dataroom", () => ({}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

it("garde le refus visible et l’original accessible jusqu’à la reprise manuelle", async () => {
  const refus = "Transcription incomplète. Aucun texte enregistré.";
  vi.mocked(readRoomDocument)
    .mockResolvedValueOnce({ error: refus })
    .mockRejectedValueOnce(new Error("incident fictif"))
    .mockResolvedValueOnce({ answer: "Transcription indexée" });
  render(<RoomAssistant societyId="A" room={{ id: "salle" } as never}
    doc={{ id: "doc", mimeType: "image/png", storagePath: "documents/A/test.png" } as never}
    move={vi.fn()} />);
  const button = screen.getByRole("button", { name: /Indexer le scan/ });
  fireEvent.click(button);
  await screen.findByText(refus);
  expect(screen.getByRole("status")).toHaveTextContent(refus);
  expect(screen.getByRole("link", { name: "Ouvrir la pièce" })).toHaveAttribute("href", "/api/storage/view?path=documents%2FA%2Ftest.png");
  expect(readRoomDocument).toHaveBeenCalledTimes(1);
  fireEvent.click(button);
  await screen.findByText(/Lecture interrompue/);
  fireEvent.click(button);
  await screen.findByText("Transcription indexée");
  expect(screen.queryByText(/interrompue/)).toBeNull();
  expect(readRoomDocument).toHaveBeenLastCalledWith("A", "salle", "doc", "ocr", "");
});
