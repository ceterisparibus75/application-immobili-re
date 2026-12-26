import { afterEach, describe, it, expect, vi } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { TransferAccess } from "./access";
import { Compose } from "./compose";
import { Transfers } from "./workspace";
import { addresses, selectionIssue } from "./upload";
import { getTransfers, sendTransfer, revokeTransfer, confirmTransferUpload } from "@/actions/transfers";
vi.mock("@/actions/transfers", () => ({
  getTransfers: vi.fn(),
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
