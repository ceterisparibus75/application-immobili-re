import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { QueueRefresh } from "./queue-refresh";

const router = { refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
beforeEach(() => { router.refresh.mockClear(); });

function receive(assigned: number, societyId = "s", version = "initial") {
  act(() => { window.dispatchEvent(new CustomEvent("work-queue:assignments", {
    detail: { societyId, assigned, version },
  })); });
}

it("ignore les autres sociétés et la liste inchangée", () => {
  render(<QueueRefresh version="initial" societyId="s" assigned={12} panel={false} />);
  receive(13, "autre");
  receive(12);
  expect(router.refresh).not.toHaveBeenCalled();
  receive(13);
  expect(router.refresh).toHaveBeenCalledTimes(1);
});

it("attend la fin de toutes les saisies et regroupe les changements", async () => {
  render(<><QueueRefresh version="initial" societyId="s" assigned={13} panel={false} />
    <input data-queue-editing /><select data-queue-editing /></>);
  receive(12);
  receive(11);
  expect(screen.getByRole("status")).toBeVisible();
  screen.getByRole("textbox").removeAttribute("data-queue-editing");
  await act(async () => {});
  expect(router.refresh).not.toHaveBeenCalled();
  screen.getByRole("combobox").removeAttribute("data-queue-editing");
  await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
});

it("annule une variation disparue et reprend après fermeture du panneau", () => {
  const view = render(<QueueRefresh version="initial" societyId="s" assigned={12} panel />);
  receive(13);
  receive(12);
  expect(screen.queryByRole("status")).toBeNull();
  receive(11);
  expect(router.refresh).not.toHaveBeenCalled();
  view.rerender(<QueueRefresh version="initial" societyId="s" assigned={12} panel={false} />);
  expect(router.refresh).toHaveBeenCalledTimes(1);
});

it("détecte un échange à total constant, même après un signal étranger", () => {
  render(<QueueRefresh version="initial" societyId="s" assigned={12} panel={false} />);
  receive(12, "autre", "nouveau");
  expect(router.refresh).not.toHaveBeenCalled();
  receive(12, "s", "nouveau");
  expect(router.refresh).toHaveBeenCalledTimes(1);
});

it("annule une actualisation différée si la liste initiale est rétablie", () => {
  const view = render(<QueueRefresh version="initial" societyId="s" assigned={12} panel />);
  receive(12, "s", "nouveau");
  expect(screen.getByRole("status")).toBeVisible();
  receive(12);
  view.rerender(<QueueRefresh version="initial" societyId="s" assigned={12} panel={false} />);
  expect(router.refresh).not.toHaveBeenCalled();
});
