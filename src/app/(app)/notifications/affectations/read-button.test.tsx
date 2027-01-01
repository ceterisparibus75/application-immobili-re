import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ReadButton } from "./read-button";

const mocks = vi.hoisted(() => ({ change: vi.fn(), bell: vi.fn(), page: vi.fn() }));
vi.mock("@/providers/notifications-provider", () => ({ useNotifications: () => ({ refresh: mocks.bell }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.page }) }));
vi.mock("@/actions/assignment-history", () => ({ changeAssignmentRead: mocks.change }));

it("synchronise cloche et historique, signale les réponses périmées et interruptions", async () => {
  mocks.change.mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("hors ligne"));
  const view = render(<ReadButton id="avis" societyId="soc" read={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Marquer lu" }));
  await waitFor(() => expect(mocks.page).toHaveBeenCalledTimes(1));
  expect(mocks.change).toHaveBeenCalledWith("soc", "avis", true);
  expect(mocks.bell).toHaveBeenCalledTimes(1);
  view.rerender(<ReadButton id="avis" societyId="soc" read />);
  fireEvent.click(screen.getByRole("button", { name: "Marquer non lu" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Actualisez");
  expect(mocks.change).toHaveBeenLastCalledWith("soc", "avis", false);
  expect(mocks.bell).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button"));
  await waitFor(() => expect(mocks.change).toHaveBeenCalledTimes(3));
  expect(screen.getByRole("alert")).toBeTruthy();
});
