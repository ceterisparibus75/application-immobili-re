import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import DocumentsTabs from "@/app/portal/documents/_components/documents-tabs";
import { TimelineSection } from "@/app/portal/dashboard/timeline-section";

const date = "2026-02-05T12:00:00Z";
const old = "2025-01-03T12:00:00Z";
const event = { id: "1", type: "payment", title: "Loyer reçu", description: "Été Nord", date, tone: "success", statusLabel: "Soldé" };
const ok = (data: unknown) => ({ ok: true, json: async () => ({ data }) });
const change = (name: RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const open = () => fireEvent.click(screen.getByText(/Rechercher et filtrer/));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each([null, {}, [null], [{ ...event, type: ["payment"] }], [{ ...event, date: "?" }], [{ ...event, tone: "?" }]])("refuse un format invalide %#", async data => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok(data)));
  render(<TimelineSection />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Impossible");
  expect(screen.queryByText(/Aucun événement/)).toBeNull();
});
it("distingue chargement, erreur réseau, erreur HTTP et réponse vide", async () => {
  const request = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValueOnce({ ok: false }).mockResolvedValue(ok([]));
  vi.stubGlobal("fetch", request);
  render(<TimelineSection />);
  expect(screen.getByRole("status")).toHaveTextContent("Chargement");
  for (let i = 0; i < 2; i++) fireEvent.click(await screen.findByText(/Réessayer/));
  expect(await screen.findByText(/Aucun événement/)).toBeVisible();
  expect(request).toHaveBeenCalledTimes(3);
});
it("ignore le retour tardif après expiration et reprise", async () => {
  vi.useFakeTimers();
  let resolve!: (v: unknown) => void;
  const request = vi.fn().mockReturnValueOnce(new Promise(r => { resolve = r; })).mockResolvedValue(ok([]));
  vi.stubGlobal("fetch", request);
  render(<TimelineSection />);
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(request.mock.calls[0][1].signal.aborted).toBe(true);
  expect(screen.getByRole("alert")).toHaveTextContent(/trop de temps/);
  await act(async () => { fireEvent.click(screen.getByText(/Réessayer/)); });
  await act(async () => { resolve(ok([event])); });
  expect(screen.getByText(/Aucun événement/)).toBeVisible();
});
it("interrompt la requête en quittant la page", () => {
  const request = vi.fn(() => new Promise(() => {}));
  vi.stubGlobal("fetch", request);
  render(<TimelineSection />).unmount();
  expect(request).toHaveBeenCalledWith("/api/portal/timeline", expect.objectContaining({ signal: expect.objectContaining({ aborted: true }) }));
});
it("combine les critères et rétablit ordre et focus", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok([event, { ...event, id: "2", title: "Bail", date: old, type: "lease_start" }])));
  const { container } = render(<TimelineSection />);
  await screen.findByText("Bail");
  open();
  change(/Ordre des dates/, "asc");
  expect(container.querySelector("time")).toHaveAttribute("datetime", old);
  change(/Recherche dans/, "ete RECU");
  expect(screen.queryByText("Bail")).toBeNull();
  change(/Catégorie ou/, "Paiements");
  change(/Mois de/, "2025-01");
  expect(screen.getByRole("status")).toHaveTextContent("Aucun résultat");
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
  expect(screen.getByRole("searchbox")).toHaveValue("");
  fireEvent.click(screen.getByText(/Réinitialiser/));
  expect(screen.getByRole("searchbox")).toHaveFocus();
  expect(container.querySelector("time")).toHaveAttribute("datetime", date);
});

const bill = { id: "1", invoiceNumber: "F-1", invoiceType: "LOYER", typeLabel: "Loyer", status: "EMISE", displayStatus: "EN_RETARD", totalTTC: 120, remainingDue: 120, issueDate: date, dueDate: null, hasFile: true, creditNoteForNumber: null };
const doc = { id: "1", fileName: "fiche.pdf", href: "/fictif", category: "assurance", description: "Entrée", createdAt: date };
const props: React.ComponentProps<typeof DocumentsTabs> = {
  invoices: [bill, { ...bill, id: "2", invoiceNumber: "F-2", displayStatus: "EMISE", remainingDue: 80, hasFile: false, issueDate: old },
    { ...bill, id: "3", invoiceNumber: "AV", invoiceType: "AVOIR", displayStatus: "ANNULEE", status: "ANNULEE", creditNoteForNumber: "F-1", remainingDue: 0, totalTTC: -20 }],
  quittances: [{ ...bill, fileUrl: "/fictif", paidAt: null, totalHT: 100, status: "ANNULEE" }],
  quittanceArchive: { count: 8, years: [2026, 2025] },
  leases: [{ id: "1", lotName: "Loft", societyName: "Société Sud", status: "EN_COURS", startDate: old, leaseFileHref: null, docs: [doc] }],
  standaloneGedDocs: [doc],
};
it("préserve le solde global et rapproche les avoirs", () => {
  render(<DocumentsTabs {...props} initialTab="factures" />);
  open();
  change(/Recherche dans/, "F-1");
  expect(screen.getByText("AV")).toBeVisible();
  expect(screen.getByText(/sur la sélection/)).toHaveTextContent("120");
  change(/Catégorie ou/, "Pièces annulées");
  expect(screen.getByText(/sur la sélection/)).toHaveTextContent("0,00");
  expect(screen.getByTestId("portal-invoices-total-due")).toHaveTextContent("200");
  expect(screen.getByRole("link")).toHaveAttribute("href", "/api/portal/invoices/3/pdf");
});
it("combine reste dû, fichier, année et retard", () => {
  render(<DocumentsTabs {...props} initialTab="factures" />);
  open();
  change(/Catégorie ou/, "À régler");
  expect(screen.getByText("F-2")).toBeVisible();
  fireEvent.click(screen.getByLabelText(/Avec fichier/));
  expect(screen.queryByText("F-2")).toBeNull();
  change(/Catégorie ou/, "Échéances dépassées");
  expect(screen.getByText("F-1")).toBeVisible();
  change(/Année ·/, "2025");
  expect(screen.getByText(/Aucun résultat/)).toBeVisible();
});
it("retrouve le bail par société et pièce", () => {
  render(<DocumentsTabs {...props} />);
  open();
  change(/Recherche dans/, "societe assurance loft");
  change(/Catégorie ou/, "Baux actifs");
  expect(screen.getByText("Loft")).toBeVisible();
});
it("recherche le libellé et la catégorie du dépôt", () => {
  render(<DocumentsTabs {...props} initialTab="documents" />);
  open();
  change(/Recherche dans/, "entree assurance");
  expect(screen.getByRole("link")).toHaveAttribute("href", "/fictif");
});
it("préserve l’archive malgré une sélection vide", () => {
  render(<DocumentsTabs {...props} initialTab="quittances" />);
  open();
  change(/Catégorie ou/, "Quittances annulées");
  expect(screen.getByRole("link", { name: /quittance F-1/ })).toBeVisible();
  change(/Recherche dans/, "absent");
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.getByText(/indépendante/)).toBeVisible();
  change(/Année des quittances à télécharger/, "2025");
  expect(screen.getByRole("button", { name: "Télécharger 2025" })).toBeVisible();
});
