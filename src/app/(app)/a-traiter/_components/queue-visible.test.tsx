import { act, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkQueueBadge } from "@/components/layout/work-queue-badge";
import { QueueFreshness } from "./queue-freshness";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/a-traiter" }));
vi.mock("@/providers/society-provider", () => ({ useSociety: () => ({ activeSociety: { id: "s" } }) }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  router.refresh.mockClear();
});

function mount() {
  vi.useFakeTimers();
  const api = vi.fn().mockResolvedValueOnce(Response.json({ societyId: "s", assigned: 12, count: 100 }));
  vi.stubGlobal("fetch", api);
  const page = (assigned: number) => <div data-queue-list=""><WorkQueueBadge />
    <QueueFreshness societyId="s" assigned={assigned} at="10:00:00" /></div>;
  const view = render(page(12));
  let calls = 1;
  async function minute(assigned: number, societyId = "s") {
    api.mockResolvedValueOnce(Response.json({ societyId, assigned }));
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(api).toHaveBeenCalledTimes(++calls);
    expect(api.mock.lastCall?.[0]).toBe("/api/work-queue/count?veille=1");
  }
  return { minute, view, update: (assigned: number) => view.rerender(page(assigned)) };
}

it("relit sur écart, sans relancer le compteur ni répéter un même écart", async () => {
  const { minute } = mount();
  await minute(12);
  await minute(13, "autre");
  expect(router.refresh).not.toHaveBeenCalled();
  await minute(13);
  await minute(13);
  expect(router.refresh).toHaveBeenCalledTimes(1);
  await minute(0);
  expect(router.refresh).toHaveBeenCalledTimes(2);
});

it("conserve le motif et attend une veille après fermeture", async () => {
  const { minute, view } = mount();
  const input = document.createElement("input");
  input.value = "À revoir";
  view.container.firstElementChild!.append(input);
  input.focus();
  await minute(13);
  expect(router.refresh).not.toHaveBeenCalled();
  expect(input).toHaveValue("À revoir");
  expect(input).toHaveFocus();
  input.remove();
  await minute(13);
  expect(router.refresh).toHaveBeenCalledTimes(1);
});

it("préserve une décision et un dialogue ouvert", async () => {
  const { minute, view } = mount();
  const select = document.createElement("select");
  view.container.firstElementChild!.append(select);
  await minute(11);
  select.remove();
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  view.container.append(dialog);
  await minute(11);
  expect(router.refresh).not.toHaveBeenCalled();
  dialog.remove();
  await minute(11);
  expect(router.refresh).toHaveBeenCalledTimes(1);
});

it("compare chaque veille au dernier total rendu, y compris au retour à douze", async () => {
  const { minute, update } = mount();
  await minute(13);
  update(13);
  await minute(13);
  expect(router.refresh).toHaveBeenCalledTimes(1);
  await minute(12);
  update(12);
  await minute(12);
  expect(router.refresh).toHaveBeenCalledTimes(2);
});
