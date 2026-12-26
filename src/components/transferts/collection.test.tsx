import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Collection, collectionPlan } from "./collection";
import { uploadFile } from "./upload";
vi.mock("./upload", async (original) => ({
  ...(await original<typeof import("./upload")>()),
  uploadFile: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.useRealTimers();
});
const file = new File(["test"], "Plan.pdf", { type: "application/pdf" });
const pending = { id: "p", name: "plan.pdf", size: 4, uploaded: false };

it("déduit les places et le volume déjà réservés sans compter deux fois une reprise", () => {
  const full = [
    ...Array.from({ length: 49 }, (_, i) => ({ id: String(i), name: i + ".pdf", size: 1 })),
    pending,
  ];
  expect(collectionPlan(full, [file])).toMatchObject({ issue: "", count: 50, projected: 53 });
  expect(
    collectionPlan(full.slice(0, 49).concat({ id: "a", name: "a.pdf", size: 5 }), [file]).issue,
  ).toContain("50");
  expect(collectionPlan([{ ...pending, name: "autre.pdf", size: 1999999997 }], [file]).issue).toContain(
    "plafond",
  );
  expect(collectionPlan([{ ...pending, size: 5 }], [file]).issue).toContain("origine");
});
it("permet de retirer le doublon sans perdre le reste de la sélection", () => {
  render(<Collection files={[{ ...pending, uploaded: true }]} token="test" session="test" />);
  fireEvent.change(screen.getByLabelText("Sélectionner mes fichiers"), {
    target: { files: [file, new File(["ok"], "Autre.pdf", { type: "application/pdf" })] },
  });
  const button = screen.getByRole("button", { name: "Déposer les fichiers" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Retirer Plan.pdf" }));
  expect(button.disabled).toBe(false);
  expect(screen.getByText(/Après dépôt · 2/)).toBeTruthy();
});

function choose(files: File[], folder = false) {
  fireEvent.change(
    screen.getByLabelText(folder ? "Ajouter un dossier et ses sous-dossiers" : "Sélectionner mes fichiers"),
    { target: { files } },
  );
}
function nested() {
  const item = new File(["abcdef"], "Plan.pdf", { type: "application/pdf" });
  Object.defineProperty(item, "webkitRelativePath", { value: "Vente/Annexes/Plan.pdf" });
  return item;
}
it("cumule une sélection et un dossier, refuse un lot trop grand sans perdre les choix", () => {
  const network = vi.fn();
  vi.stubGlobal("fetch", network);
  render(<Collection token="test" session="s" files={[]} />);
  choose([file]);
  choose([nested()], true);
  expect(screen.getByText(/Après dépôt · 2/)).toBeTruthy();
  choose(Array(49).fill(file), true);
  expect(screen.getByText(/Cet ajout dépasserait 50/)).toBeTruthy();
  expect(screen.getByText(/Après dépôt · 2/)).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Retirer Vente/Annexes/Plan.pdf"));
  expect(screen.getByLabelText("Retirer Plan.pdf")).toBeTruthy();
  fireEvent.click(screen.getByText("Vider la sélection"));
  expect(screen.queryByText(/Après dépôt/)).toBeNull();
  expect(network).not.toHaveBeenCalled();
});
it("transmet le chemin relatif, additionne les octets et conserve les dépôts confirmés après interruption", async () => {
  const network = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ok: true, fileId: "1", grant: {} }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ok: true, fileId: "2", grant: {} }));
  vi.stubGlobal("fetch", network);
  vi.mocked(uploadFile)
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(async (_file, _grant, signal, progress) => {
      progress(2);
      await new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(Error("pause"))));
    });
  render(<Collection token="test" session="s" files={[]} />);
  choose([file]);
  choose([nested()], true);
  fireEvent.click(screen.getByText("Déposer les fichiers"));
  await screen.findByText(/Fichier 2 sur 2/);
  const bar = screen.getByLabelText("Progression du dépôt") as HTMLProgressElement;
  expect([bar.value, bar.max]).toEqual([6, 10]);
  expect(JSON.parse(network.mock.calls[2][1].body).file.directory).toBe("Vente/Annexes");
  fireEvent.click(screen.getByText("Suspendre"));
  await screen.findByText(/Dépôt suspendu/);
  expect(screen.getByLabelText("Retirer Vente/Annexes/Plan.pdf")).toBeTruthy();
  expect(screen.queryByLabelText("Retirer Plan.pdf")).toBeNull();
  expect(network).toHaveBeenCalledTimes(3);
});

it("retire les fichiers bloqués en une fois, sans envoyer ni perdre la reprise", () => {
  const network = vi.fn();
  vi.stubGlobal("fetch", network);
  const old = { id: "1", name: "DPE.pdf", size: 2, uploaded: true };
  render(<Collection files={[pending, old]} token="test" session="s" />);
  const pdf = (name: string) => new File(["ok"], name, { type: "application/pdf" });
  const bank = pdf("Document.pdf");
  Object.defineProperty(bank, "webkitRelativePath", { value: "Vente/Banque/Document.pdf" });
  choose([file, nested(), pdf("dpe.PDF"), bank, new File(["x"], "notes.txt")], true);
  expect(screen.getByText(/Déjà déposé à cet emplacement/)).toBeTruthy();
  expect(screen.getByText(/Document bancaire exclu/)).toBeTruthy();
  expect(screen.getByText(/Format non pris/)).toBeTruthy();
  expect((screen.getByText("Déposer les fichiers") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText("Retirer les fichiers bloqués (3)"));
  expect(screen.getByLabelText("Retirer Plan.pdf")).toBeTruthy();
  expect(screen.getByLabelText("Retirer Vente/Annexes/Plan.pdf")).toBeTruthy();
  expect(screen.getByText(/Après dépôt · 3/)).toBeTruthy();
  expect((screen.getByText("Déposer les fichiers") as HTMLButtonElement).disabled).toBe(false);
  expect(network).not.toHaveBeenCalled();
});

it("laisse le choix entre deux versions du même chemin après retrait des fichiers bloqués", () => {
  render(<Collection files={[]} token="test" session="s" />);
  choose([
    file,
    new File(["version 2"], "plan.PDF", { type: "application/pdf" }),
    new File(["x"], "notes.txt"),
  ]);
  fireEvent.click(screen.getByText("Retirer les fichiers bloqués (1)"));
  expect(screen.getAllByText(/Choisissez la version/)).toHaveLength(2);
  expect((screen.getByText("Déposer les fichiers") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByLabelText("Retirer plan.PDF"));
  expect(screen.getByLabelText("Retirer Plan.pdf")).toBeTruthy();
  expect((screen.getByText("Déposer les fichiers") as HTMLButtonElement).disabled).toBe(false);
});

it("vérifie une confirmation perdue sans renvoyer le fichier et garde la suite du lot", async () => {
  const network = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ok: true, fileId: "1", grant: {} }))
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", network);
  vi.mocked(uploadFile).mockResolvedValueOnce(undefined);
  render(<Collection token="test" session="s" files={[]} />);
  choose([file, nested()]);
  fireEvent.click(screen.getByText("Déposer les fichiers"));
  await screen.findByText(/Confirmation en attente pour Plan.pdf/);
  fireEvent.click(screen.getByText("Vérifier le dépôt"));
  await screen.findByText("Dépôt confirmé.");
  expect(screen.queryByLabelText("Retirer Plan.pdf")).toBeNull();
  expect(screen.getByLabelText("Retirer Vente/Annexes/Plan.pdf")).toBeTruthy();
  expect(network.mock.calls.map(([, options]) => JSON.parse(options.body).action)).toEqual([
    "reserve",
    "confirm",
    "confirm",
  ]);
  expect(uploadFile).toHaveBeenCalledTimes(1);
});

it("libère la sélection après 30 secondes sans réponse à la réservation", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url, { signal }) =>
        new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(Error("timeout")))),
    ),
  );
  render(<Collection token="test" session="s" files={[]} />);
  choose([file]);
  fireEvent.click(screen.getByText("Déposer les fichiers"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30000);
  });
  expect(screen.getByText(/Le serveur ne répond pas/)).toBeTruthy();
  expect(screen.getByLabelText("Retirer Plan.pdf")).toBeTruthy();
  expect((screen.getByText("Déposer les fichiers") as HTMLButtonElement).disabled).toBe(false);
  expect(uploadFile).not.toHaveBeenCalled();
});

it.each([2, 10, 25])("applique le plafond cumulé de %i Go, y compris les réservations", (cap) => {
  const reserved = Array.from({ length: cap }, (_, i) => ({
    id: String(i),
    name: i + ".pdf",
    size: 1e9,
    uploaded: true,
  }));
  expect(collectionPlan(reserved, [file], cap * 1e9).issue).toContain("plafond");
  expect(collectionPlan(reserved.slice(1), [file], cap * 1e9).issue).toBe("");
  render(<Collection token="test" session="s" files={[]} maxBytes={cap * 1e9} />);
  expect(screen.getByText(new RegExp(cap + " Go au total"))).toBeTruthy();
});
