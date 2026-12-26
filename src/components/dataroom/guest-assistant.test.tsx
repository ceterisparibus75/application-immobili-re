import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { GuestWorkspace } from "./guest-workspace";
import { GuestAssistant } from "./guest-assistant";

const documents = Array.from({ length: 6 }, (_, i) => ({ id: "id" + i, fileName: "Pièce " + i }));
const scope = "f".repeat(64);
const cite = { id: "id5", page: 2, quote: "Extrait vérifié" };
function open() {
  const jump = vi.fn();
  render(
    <GuestAssistant
      url="/workspace"
      headers={{}}
      documents={documents}
      en={false}
      scope={scope}
      jump={jump}
    />,
  );
  fireEvent.click(screen.getByText("Interroger les PDF"));
  return jump;
}
function ask(question: string) {
  fireEvent.change(screen.getByLabelText("Question IA"), { target: { value: question } });
  fireEvent.click(screen.getByText("Analyser"));
}
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("parcourt tous les lots, transmet les meilleurs PDF puis reprend les citations dans une question de suivi", async () => {
  const requests: { kind: string; ids: string[] }[] = [];
  const fetch = vi.fn(async (_url, { body }) => {
    const data = JSON.parse(body);
    requests.push(data);
    if (data.kind === "rank")
      return Response.json({
        hits: data.ids.map((id: string) => ({ id, readable: true, score: Number(id.slice(2)) })),
      });
    return Response.json({
      analysed: data.ids,
      citations: [{ ...cite, answer: "Réponse " + requests.length }],
    });
  });
  vi.stubGlobal("fetch", fetch);
  const jump = open();
  fireEvent.click(screen.getByLabelText(/Rechercher dans tous les PDF/));
  ask("Quels sont les loyers ?");
  await screen.findByText("Réponse 3");
  expect(requests.slice(0, 2).flatMap((r) => r.ids)).toEqual(documents.map((d) => d.id));
  expect(requests[2]).toMatchObject({
    kind: "query",
    ids: ["id5", "id4", "id3", "id2"],
    previous: [],
    scope,
  });
  fireEvent.click(screen.getByText("Pièce 5 · p. 2 · Voir la fiche"));
  expect(jump).toHaveBeenCalledWith("id5");
  ask("Et la révision ?");
  await screen.findByText("Réponse 6");
  expect(requests[5]).toMatchObject({
    kind: "query",
    previous: ["Quels sont les loyers ?"],
    references: [cite],
  });
  expect(JSON.stringify(requests[5])).not.toContain("Réponse 3");
  fireEvent.click(screen.getByText("Effacer la conversation"));
  expect(screen.queryByText("Réponse 6")).toBeNull();
  expect(screen.queryByText("Réponse 3")).toBeNull();
});
it("masque immédiatement les anciens échanges si les droits changent", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ analysed: ["id5"], citations: [{ ...cite, answer: "Ancien constat" }] }),
      )
      .mockResolvedValueOnce(new Response("", { status: 403 })),
  );
  open();
  fireEvent.click(screen.getByLabelText("Pièce 5"));
  ask("Quel est le loyer ?");
  await screen.findByText("Ancien constat");
  ask("Et la révision ?");
  await screen.findByRole("alert");
  expect(screen.queryByText("Ancien constat")).toBeNull();
  expect(screen.queryByLabelText("Question IA")).toBeNull();
});
it("arrête la recherche avant la transmission au fournisseur", async () => {
  let finish!: (r: Response) => void;
  const network = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  vi.stubGlobal("fetch", network);
  open();
  fireEvent.click(screen.getByLabelText(/Rechercher dans tous les PDF/));
  ask("Quelle échéance ?");
  fireEvent.click(await screen.findByText("Arrêter"));
  await act(async () => finish(Response.json({ hits: [] })));
  await waitFor(() => expect(screen.queryByText("Arrêter")).toBeNull());
  expect(network).toHaveBeenCalledOnce();
});

it("retire les réponses et leurs citations à l’expiration même sans nouvelle requête", async () => {
  vi.useFakeTimers();
  const network = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        validForMs: 30000,
        personal: [],
        tracking: false,
        searchable: ["id5"],
        assistantScope: scope,
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ analysed: ["id5"], citations: [{ ...cite, answer: "Information privée" }] }),
    );
  vi.stubGlobal("fetch", network);
  await act(async () => {
    render(<GuestWorkspace token="i-test" headers={{}} documents={documents} en={false} />);
  });
  fireEvent.click(screen.getByText("Interroger les PDF"));
  fireEvent.click(screen.getByLabelText("Pièce 5"));
  await act(async () => {
    ask("Quel loyer ?");
  });
  expect(screen.getByText("Information privée")).toBeTruthy();
  expect(screen.getByText(/Extrait vérifié/)).toBeTruthy();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30000);
  });
  expect(screen.queryByText("Information privée")).toBeNull();
  expect(screen.queryByText(/Extrait vérifié/)).toBeNull();
  expect(screen.getByText(/Session expirée/)).toBeTruthy();
  expect(network).toHaveBeenCalledTimes(2);
});

it("propose l’agent spécialisé sans déclencher d’analyse avant validation et affiche les pages repérées", async () => {
  const fetch = vi.fn(async (_url, { body }) => {
    const req = JSON.parse(body);
    expect(req.specialist).toBe("indexation");
    return Response.json(
      req.kind === "rank"
        ? {
            hits: req.ids.map((id: string) => ({
              id,
              readable: true,
              score: id === "id5" ? 30 : 1,
              markers: id === "id5" ? [{ page: 5, indices: ["IRL"], signals: ["période"] }] : [],
            })),
          }
        : { analysed: ["id5"], citations: [{ ...cite, answer: "Indice de référence des loyers" }] },
    );
  });
  vi.stubGlobal("fetch", fetch);
  open();
  fireEvent.click(screen.getByLabelText("Agent Indexations"));
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Analyser"));
  await screen.findByText("Indice de référence des loyers");
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(screen.getByText(/p. 5 · IRL/)).toBeTruthy();
  fireEvent.click(screen.getByText("Dernière révision"));
  expect(screen.getByDisplayValue(/dernière révision effectivement documentée/)).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByText("Effacer la conversation"));
  expect(screen.queryByText(/p. 5 · IRL/)).toBeNull();
});

it("présélectionne sans IA et analyse seulement les sources confirmées", async () => {
  const calls: { kind: string; ids: string[] }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url, { body }) => {
    const req = JSON.parse(body);
    calls.push(req);
    return Response.json(req.kind === "rank" ? {
      hits: req.ids.map((id: string) => ({ id, readable: id !== "id0", score: Number(id.slice(2)) })),
    } : { analysed: req.ids, citations: [{ ...cite, answer: "Résultat ciblé" }] });
  }));
  open();
  fireEvent.click(screen.getByLabelText(/Rechercher dans tous les PDF/));
  fireEvent.change(screen.getByLabelText("Question IA"), { target: { value: "Quelle échéance ?" } });
  fireEvent.click(screen.getByText("Présélectionner sans IA"));
  await screen.findByText(/Repérage sans IA/);
  expect(calls.map(c => c.kind)).toEqual(["rank", "rank"]);
  expect((screen.getByLabelText(/Pièce 0 · Texte illisible/) as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByLabelText("Pièce 1") as HTMLInputElement).disabled).toBe(true);
  fireEvent.click(screen.getByLabelText("Pièce 2"));
  fireEvent.click(screen.getByLabelText("Pièce 1"));
  fireEvent.click(screen.getByText("Analyser"));
  await screen.findByText("Résultat ciblé");
  expect(calls[2]).toMatchObject({ kind: "query", ids: ["id5","id4","id3","id1"] });
  fireEvent.click(screen.getByText("Effacer la conversation"));
  expect(screen.queryByText(/Repérage sans IA/)).toBeNull();
});

it("ouvre la page citée et la page repérée dans le lecteur protégé sans charger le fichier complet", async () => {
  const pages: number[] = [];
  const network = vi.fn(async (url, { body, headers }) => {
    const req = JSON.parse(body);
    if (req.kind === "load") return Response.json({
      validForMs: 30000, personal: [], tracking: false, searchable: ["id5"], assistantScope: scope,
    });
    if (req.kind === "rank") return Response.json({
      hits: [{ id: "id5", score: 1, readable: true, markers: [{ page: 5, indices: ["ILC"], signals: [] }] }],
    });
    if (req.kind === "query")
      return Response.json({ analysed: ["id5"], citations: [{ ...cite, answer: "Clause du bail" }] });
    expect(url).toBe("/api/dataroom/i-fictif");
    expect(headers["x-viewer-token"]).toBe("test");
    expect(req).toMatchObject({ kind: "page", documentId: "id5" });
    pages.push(req.page);
    return new Response("", { status: req.page === 2 ? 503 : 403 });
  });
  vi.stubGlobal("fetch", network);
  render(<GuestWorkspace token="i-fictif" headers={{ "x-viewer-token": "test" }}
    documents={[{...documents[5],previewEnabled:true}]} en={false} />);
  fireEvent.click(await screen.findByText("Interroger les PDF"));
  fireEvent.click(screen.getByLabelText("Agent Indexations"));
  fireEvent.click(screen.getByText("Analyser"));
  await screen.findByText("Clause du bail");
  expect(pages).toEqual([]);
  fireEvent.click(screen.getByText("Pièce 5 · p. 2 · Lire la page"));
  await screen.findByText(/Page indisponible/);
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByText(/Repères d’indexation par pièce/));
  fireEvent.click(screen.getByText("p. 5 · ILC · Lire la page"));
  await screen.findByText(/Les droits ou les pièces ont changé/);
  expect(screen.queryByText("Clause du bail")).toBeNull();
  expect(screen.queryByLabelText("Question IA")).toBeNull();
  expect(pages).toEqual([2,5]);
  expect(network).toHaveBeenCalledTimes(5);
});
