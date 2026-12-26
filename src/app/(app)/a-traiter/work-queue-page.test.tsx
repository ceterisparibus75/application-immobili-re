import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { fetchWorkItems, type WorkItem } from "@/lib/work-queue";
import WorkQueuePage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/active-society", () => ({ requirePageSocietyAccess: async () => "s" }));
vi.mock("@/lib/auth-session", () => ({ getFullSession: async () => ({ user: { id: "u" } }) }));
vi.mock("@/lib/permissions", () => ({
  getEffectivePermissions: async () => ({ permissions: { patrimoine: ["read"] } }),
}));
vi.mock("@/actions/work-items", () => ({}));
vi.mock("@/lib/work-queue", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/work-queue")>(),
  fetchWorkItems: vi.fn(),
}));

function task(i: number): WorkItem {
  return {
    itemKey: `ticket_open:${i}`, type: "ticket_open", title: `Ticket ${i}`, subtitle: "Lot 1",
    href: `/tickets/${i}`, dueDate: null, urgency: "action", amountCents: null, sourceModule: "patrimoine",
    entityId: String(i), personalStatus: i > 50 ? "DONE" : null, personalReason: null, assignedTo: null,
  };
}

beforeEach(() => {
  prismaMock.userSociety.findMany.mockResolvedValue([]);
  prismaMock.society.findUnique.mockResolvedValue(null);
  vi.mocked(fetchWorkItems).mockResolvedValue(Array.from({ length: 53 }, (_, i) => task(i)));
});

it("borne une page périmée après traitement et laisse accessible la dernière tâche en lecture seule", async () => {
  render(await WorkQueuePage({ searchParams: Promise.resolve({ page: "900" }) }));
  expect(screen.getByText("51 tâches ouvertes dans cette société")).toBeInTheDocument();
  expect(screen.getByText("Ticket 50")).toHaveAttribute("href", "/tickets/50");
  expect(screen.queryByText("Ticket 51")).not.toBeInTheDocument();
  expect(screen.getByText("Page 2 sur 2")).toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(screen.getByText(/Voir mes traités/)).toHaveAttribute("href", "/a-traiter?inclus=traites&page=2#traites");
});

it("enchaîne la fin des tâches ouvertes et les traités sans répéter la page précédente", async () => {
  render(await WorkQueuePage({ searchParams: Promise.resolve({ page: "2", inclus: "traites" }) }));
  expect(screen.queryByText("Ticket 49")).not.toBeInTheDocument();
  for (const i of [50, 51, 52]) expect(screen.getByText(`Ticket ${i}`)).toBeInTheDocument();
  expect(screen.getByText("Précédente")).toHaveAttribute("href", "/a-traiter?page=1&inclus=traites");
});

it("filtre la facturation avant pagination sans modifier le total global", async () => {
  const invoices = Array.from({ length: 52 }, (_, i): WorkItem => ({
    ...task(i), type: i === 0 ? "invoice_overdue" : "invoice_send",
    itemKey: `invoice_send:f${i}`, title: `Facture ${i}`, href: `/facturation/f${i}`,
  }));
  vi.mocked(fetchWorkItems).mockResolvedValue([task(9), ...invoices]);
  render(await WorkQueuePage({ searchParams: Promise.resolve({ volet: "facturation", page: "2" }) }));
  expect(screen.getByText("52 tâches ouvertes dans cette société")).toBeInTheDocument();
  expect(screen.getByText("Facturation (51)")).toHaveAttribute("aria-current", "page");
  expect(screen.getByText("Facture 50")).toHaveAttribute("href", "/facturation/f50");
  expect(screen.getByText("Précédente")).toHaveAttribute("href", "/a-traiter?page=1&volet=facturation");
  expect(screen.getByText(/Voir mes traités/)).toHaveAttribute("href", "/a-traiter?inclus=traites&page=2&volet=facturation#traites");
});
