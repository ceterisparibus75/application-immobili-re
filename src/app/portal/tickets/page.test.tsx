import Detail from "./[id]/page";
import { StrictMode } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import Page from "./page";

const row = { id: "a1", ticketNumber: "TK-01", subject: "Évier bloqué", category: "PLOMBERIE", priority: "NORMALE", status: "OUVERT", createdAt: "2026-03-01T10:00:00Z", _count: { messages: 1 } };
const second = { ...row, id: "b2", ticketNumber: "TK-02", subject: "Clé", priority: "URGENTE", status: "RESOLU", createdAt: "2025-03-01T10:00:00Z" };
const response = (data: unknown, status = 200) => ({ status, ok: status < 300, json: async () => ({ data }) });
const ok = response([row, second]);
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const dialog = () => within(screen.getByRole("dialog"));
function setup() {
  const request = vi.fn().mockResolvedValue(ok);
  vi.stubGlobal("fetch", request);
  render(<Page />);
  return request;
}
async function compose() {
  const request = setup();
  await screen.findByText(row.subject);
  click("Nouvelle demande");
  change(dialog().getByLabelText(/Sujet/), "  Porte ");
  change(dialog().getByLabelText(/Description/), "  Bloquée  ");
  return request;
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("aboutit au second montage en mode strict", async () => {
  const request = vi.fn().mockResolvedValue(ok);
  vi.stubGlobal("fetch", request);
  render(<StrictMode><Page /></StrictMode>);
  expect(screen.getByRole("status")).toHaveTextContent("Chargement");
  expect(await screen.findByText(row.subject)).toBeVisible();
  expect(request.mock.calls[0][1].signal.aborted).toBe(true);
});
it.each([response(null), response([{}]), response([{ ...row, createdAt: "x" }]), response([], 503)])("refuse la fausse liste vide %#", async res => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(res).mockResolvedValue(response([])));
  render(<Page />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Impossible");
  click("Réessayer");
  expect(await screen.findByText(/Aucune demande/)).toBeVisible();
});
it("décrit la session expirée", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response([], 401)));
  render(<Page />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Session expirée");
});
it("interrompt la lecture et ignore une réponse tardive", async () => {
  vi.useFakeTimers();
  let resolve!: (v: unknown) => void;
  const request = vi.fn().mockReturnValueOnce(new Promise(r => { resolve = r; })).mockResolvedValue(response([]));
  vi.stubGlobal("fetch", request);
  render(<Page />);
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(request.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => { click("Réessayer"); });
  await act(async () => { resolve(ok); });
  expect(screen.getByText(/Aucune demande/)).toBeVisible();
});
it("combine recherche, état, priorité, catégorie et réinitialisation", async () => {
  setup();
  await screen.findByText(row.subject);
  fireEvent.click(screen.getByText("Filtrer et trier"));
  change(screen.getByRole("searchbox"), "01 evier");
  change(screen.getByLabelText(/État/), "active");
  change(screen.getByLabelText(/Catégorie/), "PLOMBERIE");
  expect(screen.getByRole("link")).toHaveAttribute("href", "/portal/tickets/a1");
  change(screen.getByLabelText(/Priorité/), "URGENTE");
  expect(screen.getByRole("status")).toHaveTextContent("Aucun résultat");
  click("Réinitialiser la recherche");
  expect(screen.getByRole("searchbox")).toHaveFocus();
  expect(screen.getAllByRole("link")).toHaveLength(2);
});
it.each([["old", "Clé"], ["urgent", "Clé"], ["recent", row.subject]])("trie %s", async (order, title) => {
  setup();
  await screen.findByText(row.subject);
  fireEvent.click(screen.getByText("Filtrer et trier"));
  change(screen.getByLabelText(/Ordre/), order);
  expect(screen.getAllByRole("link")[0]).toHaveTextContent(title);
});
it("rejette les blancs et guide le focus sans envoyer", async () => {
  const request = await compose();
  for (const label of [/Sujet/, /Description/]) {
    const input = dialog().getByLabelText(label);
    change(input, "   ");
    click("Envoyer");
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute("aria-invalid", "true");
    change(input, "Texte");
  }
  expect(request).toHaveBeenCalledTimes(1);
});
it("conserve le brouillon puis permet son effacement", async () => {
  await compose();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  click("Reprendre le brouillon");
  expect(dialog().getByLabelText(/Sujet/)).toHaveValue("  Porte ");
  expect(dialog().getByLabelText(/Localisation/)).toHaveAttribute("maxlength", "200");
  click("Effacer le brouillon");
  click("Nouvelle demande");
  expect(dialog().getByLabelText(/Sujet/)).toHaveValue("");
});
it.each([401, 400, 500, 201])("conserve le texte en cas de réponse non confirmée %i", async status => {
  const request = await compose();
  request.mockResolvedValueOnce(response(null, status));
  click("Envoyer");
  expect(await screen.findByRole("alert")).toHaveTextContent(status === 401 ? /Session/ : status === 400 ? /Vérifiez les informations/ : /non confirmé/);
  expect(dialog().getByLabelText(/Sujet/)).toHaveValue("  Porte ");
  expect(request.mock.calls.filter(call => call[1].method === "POST")).toHaveLength(1);
});
it("borne le délai d’envoi sans rejouer la demande", async () => {
  const request = await compose();
  vi.useFakeTimers();
  request.mockImplementationOnce((_, options) => new Promise((_, reject) => options.signal.addEventListener("abort", () => reject(new Error()))));
  click("Envoyer");
  await act(() => vi.advanceTimersByTimeAsync(20000));
  expect(screen.getByRole("alert")).toHaveTextContent("non confirmé");
  expect(request.mock.calls.filter(call => call[1].method === "POST")).toHaveLength(1);
});
it("bloque les envois concurrents et distingue accusé et échec de relecture", async () => {
  const request = await compose();
  request.mockResolvedValueOnce(response(row, 201)).mockRejectedValueOnce(new Error());
  const form = dialog().getByLabelText(/Sujet/).closest("form")!;
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(await screen.findByText(/Consulter TK-01/)).toHaveAttribute("href", "/portal/tickets/a1");
  expect(await screen.findByRole("alert")).toHaveTextContent("Impossible");
  expect(request).toHaveBeenCalledTimes(3);
  expect(JSON.parse(request.mock.calls[1][1].body)).toMatchObject({ subject: "Porte", description: "Bloquée", location: null });
});

const route = vi.hoisted(() => ({ id: "a1" }));
vi.mock("next/navigation", () => ({ useParams: () => route }));
const detail = { ...row, messages: [{ id: "m", createdAt: row.createdAt, authorType: "MANAGER", authorName: "Agence", content: "Bonjour" }] };
it.each([401, 404, 503])("conversation en erreur %i et reprise", async status => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response(null, status)).mockResolvedValue(response(detail)));
  render(<Detail />);
  expect(await screen.findByRole("alert")).toHaveTextContent(status === 401 ? /Session/ : status === 404 ? /introuvable/ : /Impossible/);
  click("Réessayer");
  expect(await screen.findByText("Bonjour")).toBeVisible();
});
it("ignore un autre identifiant et isole le brouillon de chaque demande", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(detail)));
  const { rerender } = render(<StrictMode><Detail /></StrictMode>);
  change(await screen.findByLabelText("Votre réponse"), "Premier texte");
  route.id = "b2";
  rerender(<StrictMode><Detail /></StrictMode>);
  expect(await screen.findByRole("alert")).toHaveTextContent("Impossible");
  expect(screen.queryByText("Bonjour")).toBeNull();
  route.id = "a1";
  rerender(<StrictMode><Detail /></StrictMode>);
  expect(await screen.findByLabelText("Votre réponse")).toHaveValue("");
});
it.each([400, 401, 500, 201])("conserve la réponse sans accusé valide %i", async status => {
  const request = vi.fn().mockResolvedValueOnce(response(detail)).mockResolvedValueOnce(response(null, status)).mockResolvedValue(response(detail));
  vi.stubGlobal("fetch", request);
  render(<Detail />);
  change(await screen.findByLabelText("Votre réponse"), "Merci");
  click("Envoyer");
  expect(await screen.findByRole("alert")).toHaveTextContent(status === 400 ? /refusée/ : status === 401 ? /Session/ : /non confirmé/);
  click("Actualiser la conversation");
  expect(await screen.findByLabelText("Votre réponse")).toHaveValue("Merci");
  expect(request.mock.calls.filter(call => call[1].method === "POST")).toHaveLength(1);
});
it("conserve la preuve du message malgré la panne de relecture", async () => {
  const request = vi.fn().mockResolvedValueOnce(response(detail)).mockResolvedValueOnce(response({ id: "m2" }, 201)).mockRejectedValueOnce(new Error());
  vi.stubGlobal("fetch", request);
  render(<Detail />);
  change(await screen.findByLabelText("Votre réponse"), " Merci ");
  click("Envoyer");
  expect(await screen.findByRole("alert")).toHaveTextContent("Impossible");
  expect(screen.getByText("Réponse enregistrée.")).toBeVisible();
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ content: "Merci" });
});
it("la fermeture interdit la réponse et conserve le texte non envoyé", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response(detail)).mockResolvedValue(response({ ...detail, status: "FERME" })));
  render(<Detail />);
  change(await screen.findByLabelText("Votre réponse"), "Merci");
  click("Actualiser la conversation");
  expect(await screen.findByText(/Brouillon non envoyé/)).toHaveTextContent("Merci");
  expect(screen.queryByLabelText("Votre réponse")).toBeNull();
});

it.each(["demande", "réponse"])("réutilise la référence du brouillon uniquement avant modification · %s", async kind => {
  const request = kind === "demande" ? await compose() : vi.fn().mockResolvedValueOnce(response(detail));
  if (kind === "réponse") {
    vi.stubGlobal("fetch", request);
    render(<Detail />);
    change(await screen.findByLabelText("Votre réponse"), "Merci");
  }
  request.mockImplementation(async (_url, options) => options.method === "POST"
    ? response(null, 500) : response(kind === "demande" ? [row] : detail));
  for (let i = 0; i < 3; i++) {
    if (i === 2) change(kind === "demande" ? dialog().getByLabelText(/Sujet/) : screen.getByLabelText("Votre réponse"), "Texte corrigé");
    click("Envoyer");
    expect(await screen.findByRole("alert")).toHaveTextContent("non confirmé");
  }
  const keys = request.mock.calls.filter(call => call[1].method === "POST").map(call => call[1].headers["Idempotency-Key"]);
  expect(keys).toHaveLength(3);
  expect(keys[0]).toHaveLength(36);
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
});
