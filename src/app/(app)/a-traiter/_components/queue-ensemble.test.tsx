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

import { QueueRefresh } from "./queue-refresh";

it.each([12, 13])("diffère une unique actualisation pendant la saisie pour %i tâches", async assigned => {
  vi.useFakeTimers();
  const api = vi.fn().mockResolvedValueOnce(Response.json({ societyId: "s", assigned: 12, count: 100 }));
  vi.stubGlobal("fetch", api);
  const view = render(<div data-queue-list="">
    <WorkQueueBadge />
    <QueueFreshness societyId="s" assigned={12} at="10:00:00" />
    <QueueRefresh societyId="s" version="avant" assigned={12} panel={false} />
    <textarea data-queue-editing="" defaultValue="Vérifier la référence" />
  </div>);
  const draft = view.getByRole("textbox");
  for (const societyId of ["autre", "s"]) {
    api.mockResolvedValueOnce(Response.json({ societyId, assigned }, { headers: { "X-Assignment-Version": "apres" } }));
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect((view.container.querySelector("[role=status]") as HTMLElement).hidden).toBe(societyId !== "s");
    expect(router.refresh).not.toHaveBeenCalled();
    expect(draft).toHaveValue("Vérifier la référence");
  }
  await act(async () => { draft.removeAttribute("data-queue-editing"); });
  expect(router.refresh).toHaveBeenCalledTimes(1);
  expect(api).toHaveBeenCalledTimes(3);
});
