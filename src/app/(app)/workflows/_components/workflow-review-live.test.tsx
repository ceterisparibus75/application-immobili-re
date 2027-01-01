import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkflowReview } from "./workflow-review";

const proposal = { channel:"Courriel",position:1,started:"27/12/2026 10:00",check:"Vérifiez le reçu." };
const answer = { ...proposal, society:"Atlas",source:"Journal v2",version:"Pièce non établie",
  answer:"Résultat incertain",missing:"Accusé absent",checkedAt:"2026-12-27T09:00:00.000Z" };
afterEach(()=>{cleanup();vi.useRealTimers()});
function open(inspectAction=vi.fn()) {
  render(<WorkflowReview proposal={proposal} inspectAction={inspectAction}/>);
  fireEvent.click(screen.getByText(/Vérifier sans relancer/));
}
it("relit à chaque question, efface en cas de refus et d’erreur",async()=>{
  const read=vi.fn().mockResolvedValueOnce(answer).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("privé"));
  open(read);
  fireEvent.click(screen.getByText(/Que faut-il/));
  expect(await screen.findByText(/Atlas/)).toBeVisible();
  fireEvent.click(screen.getByText(/Le silence/));
  expect(await screen.findByText(/suspendue/)).toBeVisible();
  expect(screen.queryByText(/Atlas/)).toBeNull();
  fireEvent.click(screen.getByText(/Puis-je/));
  expect(await screen.findByText(/indisponible/)).toBeVisible();
  expect(read.mock.calls).toEqual([["review"],["silence"],["retry"]]);
  expect(screen.queryByText(/privé/)).toBeNull();
});
it("ignore une réponse arrivée après changement d’onglet et sépare l’exercice",async()=>{
  let resolve!: (value:typeof answer)=>void;
  const read=vi.fn(()=>new Promise<typeof answer>(done=>{resolve=done}));
  open(read);
  fireEvent.click(screen.getByText(/Que faut-il/));
  fireEvent(document,new Event("visibilitychange"));
  await act(async()=>resolve(answer));
  expect(screen.queryByText(/Atlas/)).toBeNull();
  fireEvent.click(screen.getByLabelText(/Essayer/));
  fireEvent.click(screen.getByText(/Puis-je/));
  expect(read).toHaveBeenCalledTimes(1);
});
it("efface la réponse au bout d’une minute",async()=>{
  vi.useFakeTimers();
  open(vi.fn().mockResolvedValue(answer));
  await act(async()=>{fireEvent.click(screen.getByText(/Que faut-il/))});
  expect(screen.getByText(/Atlas/)).toBeVisible();
  act(()=>vi.advanceTimersByTime(60000));
  expect(screen.queryByText(/Atlas/)).toBeNull();
  expect(screen.getByText(/expirée/)).toBeVisible();
});

it("retire le constat humain si la société change dans un autre onglet",async()=>{
  vi.useFakeTimers();
  open(vi.fn().mockResolvedValue(answer));
  await act(async()=>{fireEvent.click(screen.getByText(/Que faut-il/))});
  fireEvent.change(screen.getByRole("combobox"),{target:{value:"confirmed"}});
  expect(screen.getByText(/Conservez le justificatif/)).toBeVisible();
  try {
    document.cookie="active-society-id=B;path=/";
    act(()=>vi.advanceTimersByTime(1100));
    expect(screen.queryByText(/Atlas/)).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText(/Société modifiée/)).toBeVisible();
  } finally {document.cookie="active-society-id=;path=/;max-age=0"}
});

async function review(read = vi.fn().mockResolvedValue(answer)) {
  open(read);
  await act(async () => { fireEvent.click(screen.getByText(/Que faut-il/)); });
  fireEvent.click(screen.getByText(/Comparer le justificatif/));
}

it("sélectionne la question et relit le journal en effaçant le constat", async () => {
  const read = vi.fn().mockResolvedValueOnce(answer).mockResolvedValueOnce(null);
  await review(read);
  expect(screen.getByText(/Que faut-il/)).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText(/Le silence/)).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByText(/Lecture du/).querySelector("time")).toHaveAttribute("datetime", answer.checkedAt);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "missing" } });
  fireEvent.click(screen.getByText("Relire le journal"));
  expect(await screen.findByText(/suspendue/)).toBeVisible();
  expect(read.mock.calls).toEqual([["review"], ["review"]]);
  expect(screen.queryByText(/Gardez ce dossier/)).toBeNull();
});

it("ignore une réponse annulée même si une autre lecture a abouti entre-temps", async () => {
  let finish!: (value: typeof answer) => void;
  const read = vi.fn().mockReturnValueOnce(new Promise<typeof answer>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ ...answer, society: "Boréal" });
  open(read);
  fireEvent.click(screen.getByText(/Que faut-il/));
  fireEvent.click(screen.getByText("Arrêter l’attente"));
  expect(screen.getByText(/réponse sera ignorée/)).toBeVisible();
  fireEvent.click(screen.getByText(/Puis-je/));
  expect(await screen.findByText(/Boréal/)).toBeVisible();
  await act(async () => finish(answer));
  expect(screen.queryByText(/Atlas/)).toBeNull();
  expect(screen.getByText(/Boréal/)).toBeVisible();
});

it("borne l’attente à quinze secondes, sans tentative automatique", async () => {
  vi.useFakeTimers();
  const read = vi.fn(() => new Promise(() => {}));
  open(read);
  fireEvent.click(screen.getByText(/Que faut-il/));
  act(() => vi.advanceTimersByTime(14000));
  expect(screen.getByRole("timer")).toHaveTextContent("1 s");
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText(/expirée/)).toBeVisible();
  expect(read).toHaveBeenCalledTimes(1);
});

it("conserve l’expiration malgré la saisie et ne réannonce pas chaque seconde", async () => {
  vi.useFakeTimers();
  await review();
  act(() => vi.advanceTimersByTime(59000));
  fireEvent.click(screen.getAllByText("Diffère")[0]);
  expect(screen.getByRole("timer")).toHaveAttribute("aria-live", "off");
  expect(screen.getByRole("timer")).toHaveTextContent("1 s");
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("timer")).toBeNull();
});

it.each(["clic", "clavier"])("efface la réponse et les repères par %s", async mode => {
  await review();
  fireEvent.click(screen.getAllByText("Manque")[0]);
  const clear = screen.getByText("Effacer la lecture");
  if (mode === "clic") fireEvent.click(clear);
  else fireEvent.keyDown(clear, { key: "Escape" });
  expect(screen.getByText("Lecture effacée.")).toBeVisible();
  expect(screen.queryByText(/Atlas/)).toBeNull();
  expect(screen.queryByText(/Éléments manquants/)).toBeNull();
});

it("adapte le contrôle à un appel externe sans déduire une remise", async () => {
  await review(vi.fn().mockResolvedValue({ ...answer, channel: "Appel externe" }));
  expect(screen.getByText("Service destinataire")).toBeVisible();
  expect(screen.queryByText("Destinataire du courriel")).toBeNull();
  for (const button of screen.getAllByText("Concorde")) fireEvent.click(button);
  expect(screen.getByText(/4\/4/)).toBeVisible();
  expect(screen.getByText(/Vérifiez le résultat explicite/)).toBeVisible();
  expect(screen.getByRole("combobox")).toHaveValue("");
});

it("distingue pièce manquante et contradiction et retire un constat devenu incohérent", async () => {
  const read = vi.fn().mockResolvedValue(answer);
  await review(read);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "confirmed" } });
  fireEvent.click(screen.getAllByText("Manque")[0]);
  fireEvent.click(screen.getAllByText("Diffère")[1]);
  expect(screen.getByRole("alert")).toHaveTextContent("Référence du message");
  expect(screen.getByText(/Éléments manquants/)).toHaveTextContent("Destinataire du courriel");
  expect(screen.getByText(/Prochain point/)).toHaveTextContent("Heure de remise");
  expect(screen.getByRole("combobox")).toHaveValue("");
  expect(screen.getByText("Refus explicite documenté")).toBeDisabled();
  expect(screen.getByText("Opération confirmée par un justificatif")).toBeDisabled();
  fireEvent.click(screen.getByText("Réinitialiser mes vérifications"));
  expect(screen.getByText(/0\/4/)).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText(/Atlas/)).toBeVisible();
  expect(read).toHaveBeenCalledTimes(1);
});

it("refuse de relire si le cookie a changé avant le prochain contrôle", async () => {
  const read = vi.fn().mockResolvedValue(answer);
  await review(read);
  try {
    document.cookie = "active-society-id=B;path=/";
    fireEvent.click(screen.getByText("Relire le journal"));
    expect(screen.getByText(/Société modifiée/)).toBeVisible();
    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Atlas/)).toBeNull();
  } finally { document.cookie = "active-society-id=;path=/;max-age=0"; }
});
