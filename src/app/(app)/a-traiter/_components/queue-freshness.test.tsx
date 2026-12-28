import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { QueueFreshness } from "./queue-freshness";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

it("relit la liste au retour, préserve la saisie et ne redemande le compteur que sur clic", () => {
  const count = vi.fn();
  const state = vi.spyOn(document, "visibilityState", "get");
  window.addEventListener("work-queue:changed", count);
  const view = render(<QueueFreshness societyId="s" assigned={12} at="10:30:00" />);
  function change(value: DocumentVisibilityState) {
    state.mockReturnValue(value);
    fireEvent(document, new Event("visibilitychange"));
  }
  change("hidden");
  expect(router.refresh).not.toHaveBeenCalled();
  change("visible");
  fireEvent.focus(window);
  expect(router.refresh).toHaveBeenCalledTimes(1);
  view.rerender(<div data-queue-list=""><QueueFreshness societyId="s" assigned={12} at="10:30:00" /><button aria-expanded="true">Assigner</button></div>);
  change("hidden");
  change("visible");
  expect(router.refresh).toHaveBeenCalledTimes(1);
  expect(count).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Actualiser la liste" }));
  expect(count).toHaveBeenCalledTimes(1);
  view.unmount();
  change("visible");
  expect(router.refresh).toHaveBeenCalledTimes(2);
  state.mockRestore();
  window.removeEventListener("work-queue:changed", count);
});
