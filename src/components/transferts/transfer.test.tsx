import { afterEach, describe, it, expect, vi } from "vitest";
import { act, cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { TransferAccess } from "./access";
import { Compose } from "./compose";
import { Transfers } from "./workspace";
import { addresses, selectionIssue } from "./upload";
import { getTransfers, sendTransfer, revokeTransfer, confirmTransferUpload } from "@/actions/transfers";
vi.mock("@/actions/transfers", () => ({
  getTransfers: vi.fn(),
  importCollectedFile: vi.fn(),
  getTransferBrand: vi.fn(),
  confirmTransferUpload: vi.fn(),
  createTransfer: vi.fn(),
  sendTransfer: vi.fn(),
  revokeTransfer: vi.fn(),
  getTransferUpload: vi.fn(),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => async () => true }));
const sources = {
  documents: [{ id: "plan", name: "Plan.pdf", size: 500 }],
  units: [],
  buildings: [],
  invitations: [{ id: "inv", email: "a@example.com" }],
};
const prepare = vi.fn();
const form = { sources, prepare, busy: false, maxDays: 7, maxBytes: 1000, initialIds: ["plan"] };
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
describe("Préparation du transfert", () => {
  it("déduplique les adresses et refuse les formats incohérents, les doublons et les dépassements", () => {
    expect(addresses("A@example.com, a@example.com; b@example.com")).toEqual([
      "a@example.com",
      "b@example.com",
    ]);
    const file = new File(["data"], "plan.pdf", { type: "application/pdf" });
    expect(selectionIssue([], [{ name: "plan.pdf", size: 2_000_000_001 }], 10e9)).toMatch(/2 Go/);
    expect(selectionIssue([file], [], 3)).toMatch(/plafond/);
    expect(selectionIssue([file], sources.documents, 10)).toMatch(/doublon/);
    expect(selectionIssue([new File(["data"], "x.doc", { type: "image/jpeg" })], [], 100)).toMatch(/Format/);
    expect(selectionIssue([file], [], 4)).toBe("");
  });
  it("prépare la sélection GED sans envoi et applique la durée de la formule", () => {
    render(<Compose {...form} />);
    fireEvent.change(screen.getByLabelText("Titre"), { target: { value: "Acte" } });
    fireEvent.change(screen.getByLabelText("Destinataires"), { target: { value: "a@example.com" } });
    fireEvent.click(screen.getByText("Préparer le transfert"));
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({ days: 7, emails: ["a@example.com"], documentIds: ["plan"] }),
      [],
    );
    expect(sendTransfer).not.toHaveBeenCalled();
  });
  it("cumule fichiers locaux et GED", () => {
    render(<Compose {...form} />);
    const file = new File(["a".repeat(501)], "pièce.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("Fichiers à déposer"), { target: { files: [file] } });
    expect(screen.getByRole("alert").textContent).toMatch(/cumulé/);
    expect(screen.getByText("Préparer le transfert")).toBeDisabled();
  });
  it("réserve les pièces aux invitations de la dataroom", () => {
    render(<Compose {...form} room="dr" initialIds={[]} />);
    expect(screen.queryByLabelText("Destinataires")).toBeNull();
    expect(screen.queryByLabelText("Fichiers à déposer")).toBeNull();
    fireEvent.change(screen.getByLabelText("Titre"), { target: { value: "Acte" } });
    fireEvent.click(screen.getByLabelText("Plan.pdf"));
    fireEvent.click(screen.getByLabelText("a@example.com"));
    fireEvent.click(screen.getByText("Préparer le transfert"));
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({
        dataroomId: "dr",
        emails: [],
        documentIds: ["plan"],
        invitationIds: ["inv"],
      }),
      [],
    );
  });
});
const data: Awaited<ReturnType<typeof getTransfers>> = {
  enabled: true,
  maxDays: 7,
  maxBytes: 1000,
  rows: [
    {
      id: "draft",
      collection: false,
      title: "Acte",
      status: "DRAFT",
      expiresAt: new Date("2099-12-01"),
      files: [
        {
          id: "file",
          directory: null,
          imported: false,
          name: "Plan.pdf",
          size: 500,
          status: "PENDING",
          mime: "application/pdf",
          documentId: "plan",
          uploaded: true,
        },
      ],
      recipients: ["r1", "r2"].map((id) => ({
        id,
        email: id + "@example.com",
        sentAt: null,
        revokedAt: null,
        downloads: 0,
        lastDownloadAt: null,
      })),
    },
  ],
};
it("empêche l’envoi avant l’analyse et révoque un seul destinataire", async () => {
  vi.mocked(getTransfers).mockResolvedValue(data);
  render(<Transfers societyId="soc" initial={data} sources={sources} initialIds={[]} />);
  expect(screen.queryByText("Envoyer les liens")).toBeNull();
  fireEvent.click(screen.getAllByText("Révoquer")[1]);
  await waitFor(() => expect(revokeTransfer).toHaveBeenCalledWith("soc", "draft", "r2"));
});
it("diffuse sur confirmation après analyse", async () => {
  const clean = structuredClone(data);
  clean.rows[0].files[0].status = "CLEAN";
  vi.mocked(getTransfers).mockResolvedValue(clean);
  render(<Transfers societyId="soc" initial={clean} sources={sources} initialIds={[]} />);
  fireEvent.click(screen.getByText("Envoyer les liens"));
  await waitFor(() => expect(sendTransfer).toHaveBeenCalledWith("soc", "draft", undefined));
});
it("affiche les fichiers uniquement après le code, efface la session expirée", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(
      Response.json({
        ok: true,
        title: "Projet",
        session: "s",
        files: [{ id: "f", name: "Plan.pdf", size: 100 }],
      }),
    )
    .mockResolvedValueOnce(Response.json({ error: "expirée" }, { status: 401 }));
  vi.stubGlobal("fetch", fetch);
  render(<TransferAccess token="test" />);
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Recevoir un code par e-mail"));
  fireEvent.change(await screen.findByLabelText("Code à 6 chiffres"), { target: { value: "12 34 56" } });
  expect(screen.queryByText("Plan.pdf")).toBeNull();
  fireEvent.click(screen.getByText("Accéder aux fichiers"));
  fireEvent.click(await screen.findByLabelText("Télécharger Plan.pdf"));
  expect((await screen.findByRole("alert")).textContent).toMatch(/expiré/);
  expect(screen.queryByText("Plan.pdf")).toBeNull();
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(init.body))).toEqual([
    { action: "code" },
    { action: "verify", code: "123456" },
    { action: "download", fileId: "f", session: "s" },
  ]);
});
it("confirme un dépôt après une interruption sans réenvoyer le fichier", async () => {
  const pending = structuredClone(data);
  const file = pending.rows[0].files[0];
  file.documentId = null;
  file.uploaded = false;
  const uploaded = structuredClone(pending);
  uploaded.rows[0].files[0].uploaded = true;
  vi.mocked(getTransfers).mockResolvedValue(uploaded);
  render(<Transfers societyId="soc" initial={pending} sources={sources} initialIds={[]} />);
  fireEvent.click(screen.getByText("Vérifier le dépôt"));
  await screen.findByText("Analyse antivirus en attente");
  expect(confirmTransferUpload).toHaveBeenCalledWith("soc", "draft", "file");
  expect(screen.queryByLabelText("Reprendre Plan.pdf")).toBeNull();
  expect(screen.queryByText("Envoyer les liens")).toBeNull();
});
it("permet de relancer uniquement le destinataire manquant", async () => {
  const partial = structuredClone(data);
  partial.rows[0].files[0].status = "CLEAN";
  partial.rows[0].status = "READY";
  partial.rows[0].recipients[0].sentAt = new Date();
  vi.mocked(getTransfers).mockResolvedValue(partial);
  render(<Transfers societyId="soc" initial={partial} sources={sources} initialIds={[]} />);
  fireEvent.click(screen.getByText("Réessayer"));
  await waitFor(() => expect(sendTransfer).toHaveBeenCalledWith("soc", "draft", "r2"));
});
it("déclenche un téléchargement sans référent et ferme le transfert en cas de retrait", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(
      Response.json({
        ok: true,
        title: "Projet",
        session: "s",
        files: [{ id: "f", name: "Plan.pdf", size: 100 }],
      }),
    )
    .mockResolvedValueOnce(Response.json({ ok: true, url: "https://storage.example/plan" }))
    .mockResolvedValueOnce(Response.json({ error: "Accès révoqué" }, { status: 403 }));
  vi.stubGlobal("fetch", fetch);
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  try {
    render(<TransferAccess token="test" />);
    fireEvent.click(screen.getByText("Recevoir un code par e-mail"));
    fireEvent.change(await screen.findByLabelText("Code à 6 chiffres"), { target: { value: "123456" } });
    fireEvent.click(screen.getByText("Accéder aux fichiers"));
    fireEvent.click(await screen.findByLabelText("Télécharger Plan.pdf"));
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect(click.mock.contexts[0]).toMatchObject({
      rel: "noreferrer",
      referrerPolicy: "no-referrer",
      href: "https://storage.example/plan",
    });
    fireEvent.click(screen.getByLabelText("Télécharger Plan.pdf"));
    await screen.findByText("Accès révoqué");
    expect(screen.queryByText("Plan.pdf")).toBeNull();
  } finally {
    click.mockRestore();
  }
});

it("prépare la collecte sans remettre de fichier au déposant", () => {
  render(<Compose {...form} initialIds={[]} />);
  fireEvent.click(screen.getByText("Demander des fichiers"));
  fireEvent.change(screen.getByLabelText("Titre"), { target: { value: "Diagnostics" } });
  fireEvent.change(screen.getByLabelText("Adresse du déposant"), { target: { value: "a@example.com" } });
  expect(screen.queryByLabelText("Fichiers à déposer")).toBeNull();
  fireEvent.click(screen.getByText("Préparer la demande"));
  expect(prepare).toHaveBeenCalledWith(
    expect.objectContaining({ collection: true, emails: ["a@example.com"], documentIds: [], files: [] }),
    [],
  );
});

it("croise titre, courriel, chemin et échéance sans envoyer ni révoquer", () => {
  const snapshot = structuredClone(data);
  const draft = snapshot.rows[0];
  draft.title = "Résidence du Lac";
  draft.expiresAt = new Date(Date.now() + 3600000);
  draft.files[0].directory = "Vérifications";
  draft.files[0].status = "CLEAN";
  snapshot.rows.push({ ...draft, id: "expired", title: "Dossier passé", expiresAt: new Date(0) });
  render(<Transfers societyId="soc" initial={snapshot} sources={null} initialIds={[]} />);
  const filter = screen.getByLabelText("Filtrer les transferts");
  const search = screen.getByLabelText("Rechercher un transfert");
  fireEvent.change(filter, { target: { value: "soon" } });
  for (const value of ["residence", "R2@EXAMPLE", "verifications/plan"]) {
    fireEvent.change(search, { target: { value } });
    expect(screen.getByText("Résidence du Lac")).toBeTruthy();
    expect(screen.queryByText("Dossier passé")).toBeNull();
  }
  fireEvent.change(filter, { target: { value: "collect" } });
  expect(screen.getByText(/Aucun transfert ne correspond/)).toBeTruthy();
  fireEvent.click(screen.getByText("Effacer les filtres"));
  expect(screen.getByText("Dossier passé")).toBeTruthy();
  expect(sendTransfer).not.toHaveBeenCalled();
  expect(revokeTransfer).not.toHaveBeenCalled();
});

it("retire les commandes à échéance même sans analyse en attente", () => {
  vi.useFakeTimers();
  const snapshot = structuredClone(data);
  snapshot.rows[0].expiresAt = new Date(Date.now() + 30000);
  snapshot.rows[0].files[0].status = "CLEAN";
  render(<Transfers societyId="soc" initial={snapshot} sources={null} initialIds={[]} />);
  expect(screen.getByText("Envoyer les liens")).toBeTruthy();
  act(() => vi.advanceTimersByTime(60000));
  expect(screen.queryByText("Envoyer les liens")).toBeNull();
  expect(screen.getByText("Expiré")).toBeTruthy();
});

it("attend avant un renvoi et ferme une session courte à la limite du serveur", async () => {
  vi.useFakeTimers();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(
      Response.json({ ok: true, session: "test", validForMs: 90000, title: "Remise", files: [] }),
    );
  vi.stubGlobal("fetch", fetch);
  render(<TransferAccess token="test" />);
  await act(async () => {
    fireEvent.click(screen.getByText("Recevoir un code par e-mail"));
  });
  expect((screen.getByText(/Renvoyer le code dans/) as HTMLButtonElement).disabled).toBe(true);
  act(() => vi.advanceTimersByTime(30000));
  expect((screen.getByText("Renvoyer le code") as HTMLButtonElement).disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("Code à 6 chiffres"), { target: { value: "123456" } });
  await act(async () => {
    fireEvent.click(screen.getByText("Accéder aux fichiers"));
  });
  act(() => vi.advanceTimersByTime(1));
  expect(screen.getByText(/moins de deux minutes/)).toBeTruthy();
  act(() => vi.advanceTimersByTime(90000));
  expect(screen.queryByText("Remise")).toBeNull();
  expect(screen.getByText(/session a expiré/)).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("libère l’interface après 30 secondes sans répéter la demande de code", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(
    (_url, init) =>
      new Promise((_resolve, reject) =>
        init.signal.addEventListener("abort", () => reject(new Error("timeout"))),
      ),
  );
  vi.stubGlobal("fetch", fetch);
  render(<TransferAccess token="test" />);
  fireEvent.click(screen.getByText("Recevoir un code par e-mail"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30001);
  });
  expect(screen.getByText(/Délai dépassé/)).toBeTruthy();
  expect(screen.getByText("Recevoir un code par e-mail")).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([401, 403])("ferme la collecte si l’accès change pendant un dépôt (%i)", async (status) => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(
      Response.json({ ok: true, session: "test", title: "Collecte temporaire", files: [], collection: true }),
    )
    .mockResolvedValueOnce(Response.json({ error: "Indisponible" }, { status }));
  vi.stubGlobal("fetch", fetch);
  render(<TransferAccess token="test" />);
  fireEvent.click(screen.getByText("Recevoir un code par e-mail"));
  fireEvent.change(await screen.findByLabelText("Code à 6 chiffres"), { target: { value: "123456" } });
  fireEvent.click(screen.getByText("Accéder aux fichiers"));
  fireEvent.change(await screen.findByLabelText("Sélectionner mes fichiers"), {
    target: { files: [new File(["x"], "Plan.pdf", { type: "application/pdf" })] },
  });
  fireEvent.click(screen.getByText("Déposer les fichiers"));
  await screen.findByText(status === 401 ? /session a expiré/ : /collecte n’est plus disponible/);
  expect(screen.queryByText("Collecte temporaire")).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(3);
});

it.each([401, 403])("ferme la sauvegarde par dossier quand le lien renvoie %s", async (status) => {
  const root = { getDirectoryHandle: async (): Promise<unknown> => root };
  vi.stubGlobal("showDirectoryPicker", async () => root);
  const network = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(
      Response.json({
        ok: true,
        session: "test",
        title: "Projet",
        files: [{ id: "1", directory: "Maison", name: "Plan.pdf", size: 3 }],
      }),
    )
    .mockResolvedValueOnce(new Response("", { status }));
  vi.stubGlobal("fetch", network);
  render(<TransferAccess token="test" />);
  fireEvent.click(screen.getByText("Recevoir un code par e-mail"));
  fireEvent.change(await screen.findByLabelText("Code à 6 chiffres"), { target: { value: "123456" } });
  fireEvent.click(screen.getByText("Accéder aux fichiers"));
  fireEvent.click(await screen.findByText("Enregistrer avec les dossiers"));
  expect((await screen.findByRole("alert")).textContent).toMatch(/expiré|plus disponible/);
  expect(screen.queryByText("Maison/Plan.pdf")).toBeNull();
  expect(screen.queryByText("Reprendre l’enregistrement")).toBeNull();
  expect(network).toHaveBeenCalledTimes(3);
});

it("sélectionne uniquement les pièces saines importables et respecte le classement choisi", async () => {
  const { importCollectedFile } = await import("@/actions/transfers");
  const input = structuredClone(data);
  const row = input.rows[0];
  row.collection = true;
  row.recipients = row.recipients.slice(0, 1);
  row.recipients[0].sentAt = new Date();
  const base = { ...row.files[0], status: "CLEAN", documentId: null };
  row.files = [
    base,
    { ...base, id: "f2", name: "Bail.pdf" },
    { ...base, id: "f3", status: "REJECTED" },
    { ...base, id: "f4", size: 60e6 },
    { ...base, id: "f5", imported: true },
  ];
  vi.mocked(getTransfers).mockResolvedValue(input);
  render(<Transfers societyId="soc" initial={input} sources={sources} initialIds={[]} />);
  fireEvent.click(screen.getByText("Tout sélectionner pour la GED (2)"));
  fireEvent.change(screen.getAllByLabelText("Classement proposé")[0], { target: { value: "facture" } });
  fireEvent.click(screen.getByText("Importer la sélection (2)"));
  await waitFor(() => expect(importCollectedFile).toHaveBeenCalledTimes(2));
  expect(importCollectedFile).toHaveBeenNthCalledWith(1, "soc", "draft", "file", "facture");
  expect(importCollectedFile).toHaveBeenNthCalledWith(2, "soc", "draft", "f2", "bail");
});

it("prévisualise la marque et prépare la liste de pièces sans envoyer", async () => {
  const { getTransferBrand } = await import("@/actions/transfers");
  vi.mocked(getTransferBrand).mockResolvedValue({ name: "Cabinet fictif", logo: null });
  render(<Compose {...form} societyId="soc" initialIds={[]} />);
  fireEvent.click(screen.getByText("Demander des fichiers"));
  fireEvent.click(screen.getByText("Plans des lots"));
  expect((screen.getByLabelText("Message facultatif") as HTMLTextAreaElement).value).toContain(
    "• Plans des lots",
  );
  fireEvent.click(screen.getByText("Personnaliser la page après vérification"));
  fireEvent.click(screen.getByText("Actualiser l’aperçu de la société"));
  await screen.findByText("Cabinet fictif");
  expect(getTransferBrand).toHaveBeenCalledWith("soc", false);
  expect(prepare).not.toHaveBeenCalled();
});

function interrupted() {
  const d = structuredClone(data);
  const a = { ...d.rows[0].files[0], documentId: null, uploaded: false, directory: "Acte/A", size: 4 };
  d.rows[0].files = [a, { ...a, id: "b", directory: "Acte/B" }, { ...a, id: "c", uploaded: true }];
  return d;
}

function source(path: string) {
  const f = new File(["data"], "Plan.pdf", { type: "application/pdf" });
  Object.defineProperty(f, "webkitRelativePath", { value: path + "/Plan.pdf" });
  return f;
}

it("rapproche le chemin complet après rechargement et ignore les dépôts confirmés ailleurs", async () => {
  const { getTransferUpload } = await import("@/actions/transfers");
  const d = interrupted();
  const fresh = structuredClone(d);
  fresh.rows[0].files[0].uploaded = true;
  vi.mocked(getTransfers).mockResolvedValue(fresh);
  vi.mocked(getTransferUpload).mockRejectedValueOnce(Error("interruption"));
  render(<Transfers societyId="soc" initial={d} sources={sources} initialIds={[]} />);
  fireEvent.change(screen.getByLabelText("Reprendre un dossier"), {
    target: { files: [source("Acte/A"), source("Autre/B"), source("Acte/B")] },
  });
  await screen.findByText("Reprendre le dépôt");
  expect(getTransferUpload).toHaveBeenCalledExactlyOnceWith("soc", "draft", "b");
  expect(screen.getByText("1 fichier(s) en attente")).toBeTruthy();
  expect(sendTransfer).not.toHaveBeenCalled();
});

it("n’autorise aucune reprise ambiguë ni de dossier trop volumineux", async () => {
  const { getTransferUpload } = await import("@/actions/transfers");
  const d = interrupted();
  d.rows[0].files[1].size = 5;
  render(<Transfers societyId="soc" initial={d} sources={sources} initialIds={[]} />);
  const field = screen.getByLabelText("Reprendre un dossier");
  fireEvent.change(field, { target: { files: [source("Acte/A"), source("Acte/A"), source("Acte/B")] } });
  expect(screen.getByRole("alert")).toHaveTextContent(/Aucune correspondance/);
  fireEvent.change(field, { target: { files: Array(51).fill(source("Acte/B")) } });
  expect(screen.getByRole("alert")).toHaveTextContent(/50 fichiers/);
  expect(getTransferUpload).not.toHaveBeenCalled();
});

it("vérifie plusieurs confirmations malgré un dépôt incomplet, sans réenvoyer", async () => {
  const { getTransferUpload } = await import("@/actions/transfers");
  const d = interrupted();
  const fresh = structuredClone(d);
  fresh.rows[0].files[1].uploaded = true;
  vi.mocked(getTransfers).mockResolvedValue(fresh);
  vi.mocked(confirmTransferUpload).mockRejectedValueOnce(Error("absent")).mockResolvedValueOnce(undefined);
  render(<Transfers societyId="soc" initial={d} sources={sources} initialIds={[]} />);
  fireEvent.change(screen.getByLabelText("Filtrer les transferts"), { target: { value: "resume" } });
  fireEvent.click(screen.getByText("Vérifier les dépôts sans renvoi (2)"));
  await screen.findByText("1 / 2 dépôt(s) confirmé(s) sans renvoi.");
  expect(confirmTransferUpload).toHaveBeenCalledTimes(2);
  expect(confirmTransferUpload).toHaveBeenNthCalledWith(2, "soc", "draft", "b");
  expect(getTransferUpload).not.toHaveBeenCalled();
  expect(sendTransfer).not.toHaveBeenCalled();
});

it.each(["retrouvé", "manquant", "révoqué"])("rapproche l’import GED après perte de réponse · %s", async (state) => {
  const { importCollectedFile } = await import("@/actions/transfers");
  const d = interrupted();
  const row = d.rows[0];
  row.collection = true;
  row.recipients = row.recipients.slice(0, 1);
  row.recipients[0].sentAt = new Date();
  row.files = row.files.slice(0, 2).map((f) => ({ ...f, uploaded: true, status: "CLEAN" }));
  const fresh = structuredClone(d);
  fresh.rows[0].files[0].imported = state !== "manquant";
  if (state === "révoqué") fresh.rows[0].recipients[0].revokedAt = new Date();
  vi.mocked(getTransfers).mockResolvedValue(fresh);
  vi.mocked(importCollectedFile).mockRejectedValueOnce(Error("réponse perdue"));
  render(<Transfers societyId="soc" initial={d} sources={sources} initialIds={[]} />);
  fireEvent.click(screen.getByText("Tout sélectionner pour la GED (2)"));
  fireEvent.click(screen.getByText("Importer la sélection (2)"));
  if (state === "retrouvé") {
    await screen.findByText(/1 retrouvée\(s\) après actualisation/);
    expect(importCollectedFile).toHaveBeenCalledTimes(2);
    expect(importCollectedFile).toHaveBeenNthCalledWith(2, "soc", "draft", "b", "plan");
  } else {
    await screen.findByText(/Arrêt sur Acte/);
    expect(importCollectedFile).toHaveBeenCalledTimes(1);
  }
  expect(importCollectedFile).toHaveBeenNthCalledWith(1, "soc", "draft", "file", "plan");
});
