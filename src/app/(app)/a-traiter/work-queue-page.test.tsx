import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { fetchWorkItems, type WorkItem } from "@/lib/work-queue";
import WorkQueuePage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/active-society", () => ({ requirePageSocietyAccess: async () => "s" }));
vi.mock("@/lib/auth-session", () => ({ getFullSession: async () => ({ user: { id: "u" } }) }));
let editable = false;
vi.mock("@/lib/permissions", () => ({
  hasMinRole: () => true,
  getEffectivePermissions: async () => editable
    ? { role: "ADMIN_SOCIETE", permissions: { patrimoine: ["read", "write"], banque: ["read", "write"], relances: ["read", "write"], facturation: ["read", "write"] } }
    : { permissions: { patrimoine: ["read"] } },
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
  editable = false;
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

it("propose l’action et l’assignation au premier niveau, en conservant le volet", async () => {
  editable = true;
  vi.mocked(fetchWorkItems).mockResolvedValue([
    { ...task(1), type: "invoice_overdue", sourceModule: "relances", itemKey: "invoice_overdue:inv", href: "/facturation/inv" },
    { ...task(2), type: "bank_reconcile", sourceModule: "banque", itemKey: "bank_reconcile:tx" },
  ]);
  render(await WorkQueuePage({ searchParams: Promise.resolve({ volet: "facturation" }) }));
  expect(screen.getByText("Relancer ou encaisser")).toHaveAttribute("href", "/a-traiter?page=1&volet=facturation&action=invoice_overdue%3Ainv");
  expect(screen.getByRole("button", { name: "Assigner" })).toBeVisible();
  expect(screen.queryByText("Ignorer")).not.toBeInTheDocument();
  expect(screen.queryByText("Rapprocher")).not.toBeInTheDocument();
});

it("n’ouvre pas un dossier absent ou sans droit d’action via le paramètre action", async () => {
  vi.mocked(fetchWorkItems).mockResolvedValue([task(1)]);
  render(await WorkQueuePage({ searchParams: Promise.resolve({ action: "ticket_open:1" }) }));
  expect(screen.getByRole("dialog")).toHaveTextContent("ne figure plus");
  expect(screen.queryByText("Répondre au ticket")).not.toBeInTheDocument();
});

it("propose l’actualisation de la liste personnelle horodatée", async () => {
  render(await WorkQueuePage({ searchParams: Promise.resolve({ volet: "assignees" }) }));
  expect(screen.getByText(/Liste à .*Paris/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Actualiser la liste" })).toBeVisible();
});

const mine = (n: number): WorkItem => ({
  ...task(n), assignedTo: { id: "my-" + n, name: "Moi", userId: "u" },
});

it("croise domaine, échéance et priorité avant pagination sans modifier les compteurs", async () => {
  vi.mocked(fetchWorkItems).mockResolvedValue([
    ...Array.from({ length: 11 }, (_, n) => mine(n)),
    { ...mine(11), type: "invoice_send" }, { ...mine(12), urgency: "urgent" },
    { ...mine(13), dueDate: new Date() }, task(14),
  ]);
  const params = { volet: "assignees", priorite: "action", metier: "locatif", echeance: "aucune", taille: "10", page: "2" };
  render(await WorkQueuePage({ searchParams: Promise.resolve(params) }));
  expect(screen.getByText("Mes tâches assignées (14)")).toBeVisible();
  expect(screen.getByText("15 tâches ouvertes dans cette société")).toBeVisible();
  expect(screen.getByText(/11 sur 14/)).toBeVisible();
  expect(screen.getByText("Ticket 10")).toBeVisible();
  expect(screen.queryByText("Ticket 11")).toBeNull();
  expect(screen.getByText("Précédente")).toHaveAttribute("href",
    "/a-traiter?page=1&volet=assignees&priorite=action&metier=locatif&echeance=aucune&taille=10");
  expect(screen.getByText("Réinitialiser la vue")).toHaveAttribute("href", "/a-traiter?volet=assignees");
  expect(document.querySelector("[data-queue-list] :is(input, select, textarea)")).toBeNull();
});

it("distingue une sélection vide d’une file vide", async () => {
  vi.mocked(fetchWorkItems).mockResolvedValue([mine(0)]);
  render(await WorkQueuePage({ searchParams: Promise.resolve({ volet: "assignees", priorite: "urgent" }) }));
  expect(screen.getByText("Aucune tâche ouverte avec ces filtres")).toBeVisible();
  expect(screen.getByText(/0 sur 1/)).toBeVisible();
});

it("ignore les filtres personnels hors du volet personnel", async () => {
  render(await WorkQueuePage({ searchParams: Promise.resolve({ priorite: "urgent", taille: "10" }) }));
  expect(screen.getByText("Page 1 sur 2")).toBeVisible();
  expect(screen.queryByText(/Filtrer mes tâches/)).toBeNull();
});
