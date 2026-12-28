import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkQueueBadge } from "./work-queue-badge";
import { WorkItemRow, type WorkItemRowData } from "@/app/(app)/a-traiter/_components/work-item-row";

vi.mock("@/providers/society-provider", () => ({ useSociety: () => ({ activeSociety: { id: "s" } }) }));
let path = "/banque";
vi.mock("next/navigation", () => ({ usePathname: () => path, useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/actions/work-items", () => ({ setWorkItemState: async () => ({ success: true }) }));

const response = (count: number, societyId = "s") => Response.json({ societyId, count });
afterEach(() => { vi.unstubAllGlobals(); });

it("actualise le badge dès le traitement et ignore une réponse tardive", async () => {
  let finish!: (value: Response) => void;
  const slow = new Promise<Response>(resolve => { finish = resolve; });
  const fetcher = vi.fn().mockResolvedValueOnce(response(2)).mockReturnValueOnce(slow).mockResolvedValueOnce(response(1));
  vi.stubGlobal("fetch", fetcher);
  const item: WorkItemRowData = {
    itemKey: "ticket_open:x", type: "ticket_open", typeLabel: "Ticket", title: "Fuite", subtitle: "Lot 1",
    href: "/tickets/x", urgency: "urgent", dueLabel: null, dueTone: "neutral", amountLabel: null,
    personalStatus: null, personalReason: null, assignmentId: null, assignedToName: null, assignedToMe: false,
  };
  render(<><WorkQueueBadge /><WorkItemRow societyId="s" item={item} canAct members={[]} /></>);
  await screen.findByText("2");
  fireEvent.focus(window);
  fireEvent.click(screen.getByRole("button", { name: "Autres options de suivi" }));
  fireEvent.click(screen.getByRole("button", { name: "Déjà traité" }));
  await screen.findByText("1");
  await act(async () => { finish(response(8)); await slow; });
  expect(screen.getByText("1")).toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("masque le compteur si un autre onglet change de société", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response(3)).mockResolvedValueOnce(response(9, "autre")));
  render(<WorkQueueBadge />);
  await screen.findByText("3");
  fireEvent.focus(window);
  await waitFor(() => expect(screen.queryByText("3")).not.toBeInTheDocument());
  expect(screen.queryByText("9")).not.toBeInTheDocument();
});

it("actualise le compteur au retour depuis un écran métier", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response(3)).mockResolvedValueOnce(response(2)));
  const { rerender } = render(<WorkQueueBadge />);
  await screen.findByText("3");
  path = "/a-traiter";
  rerender(<WorkQueueBadge />);
  await screen.findByText("2");
});

it("communique à la cloche les seules affectations de la société active", async () => {
  const receive = vi.fn();
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json({ societyId: "s", count: 8, assigned: 2 }))
    .mockResolvedValueOnce(Response.json({ societyId: "autre", count: 3, assigned: 3 })));
  render(<WorkQueueBadge onAssignments={receive} />);
  await screen.findByText("8");
  expect(receive).toHaveBeenLastCalledWith({ societyId: "s", assigned: 2 });
  fireEvent.focus(window);
  await waitFor(() => expect(receive).toHaveBeenLastCalledWith(null));
});

it("une veille ne supplante pas un chargement complet et masque un signal indisponible", async () => {
  vi.useFakeTimers();
  try {
    let finish!: (value: Response) => void;
    const receive = vi.fn();
    const fetcher = vi.fn().mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }))
      .mockRejectedValueOnce(new Error("indisponible"));
    vi.stubGlobal("fetch", fetcher);
    render(<WorkQueueBadge onAssignments={receive} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async () => { finish(Response.json({ societyId: "s", assigned: 1, count: 7 })); });
    expect(screen.getByText("7")).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(receive).toHaveBeenLastCalledWith(null);
    expect(screen.getByText("7")).toBeVisible();
  } finally { vi.useRealTimers(); }
});
