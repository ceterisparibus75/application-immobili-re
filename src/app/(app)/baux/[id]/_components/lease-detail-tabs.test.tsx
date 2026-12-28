import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { leaseFileReference } from "@/lib/lease-file-reference";
import { LeaseDetailTabs } from "./lease-detail-tabs";

const readPdf = vi.hoisted(() => vi.fn());
vi.mock("@/actions/lease-queries", () => ({ getCurrentLeasePdf: readPdf }));
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/actions/signature", () => ({}));
vi.mock("@/components/signature-request-dialog", () => ({
  SignatureRequestDialog: ({ documentUrl }: { documentUrl: string }) => <output>{documentUrl}</output>,
}));
vi.mock("./charge-provisions", () => ({ ChargeProvisions: () => null }));
vi.mock("./lease-indexation-panel", () => ({ LeaseIndexationPanel: () => null }));
vi.mock("./rent-revisions", () => ({ RentRevisions: () => null }));
vi.mock("./rent-steps", () => ({ RentSteps: () => null }));
vi.mock("./lease-amendments", () => ({ LeaseAmendments: () => null }));
vi.mock("./lease-status-card", () => ({ LeaseStatusCard: () => null }));
vi.mock("./lease-lot-management", () => ({ LeaseLotManagement: () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  refresh.mockClear();
  readPdf.mockReset();
});

it.each([
  { old: null, firstRefresh: "pendant" },
  { old: "documents/s/ancien.pdf", firstRefresh: "pendant" },
  { old: "documents/s/ancien.pdf", firstRefresh: "après" },
])("synchronise Voir et la signature, première actualisation $firstRefresh le second dépôt (ancien $old)", async ({ old, firstRefresh }) => {
  const path = "documents/s/leases/b/nouveau.pdf";
  const href = leaseFileReference("lease", "b", "s", path);
  const props = {
    leaseId: "b", societyId: "s", initialTab: "documents", canManageSignatures: true,
    contrat: { baseRentHT: 1, currentRentHT: 1, depositAmount: 0 }, loyer: {}, vie: {},
    documents: { leaseFileUrl: old && leaseFileReference("lease", "b", "s", old), signatureRequests: [], leaseDocuments: [] },
  } as unknown as ComponentProps<typeof LeaseDetailTabs>;
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ storagePath: path, tusUrl: "local", tusToken: "test" }))
    .mockResolvedValueOnce(new Response())
    .mockResolvedValueOnce(Response.json({ document: { id: "doc" }, leaseFileUrl: href }));
  vi.stubGlobal("fetch", request);
  const { container, rerender } = render(<LeaseDetailTabs {...props} />);
  const upload = () => fireEvent.change(container.querySelector('input[type="file"]')!, {
    target: { files: [new File(["pdf"], "bail.pdf", { type: "application/pdf" })] },
  });
  upload();
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("link", { name: "Voir" })).toHaveAttribute("href", href);
  expect(screen.getByRole("status")).toHaveTextContent(href);
  request.mockResolvedValueOnce(Response.json({ error: "Échec de préparation" }, { status: 503 }));
  upload();
  expect(await screen.findByText(/Échec de préparation/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Voir" })).toHaveAttribute("href", href);
  expect(screen.getByRole("status")).toHaveTextContent(href);
  expect(refresh).toHaveBeenCalledTimes(1);

  // Retarder la première actualisation jusque pendant ou après le second enregistrement.
  const secondPath = "documents/s/leases/b/second.pdf";
  const second = leaseFileReference("lease", "b", "s", secondPath);
  let confirm!: (response: Response) => void;
  request.mockResolvedValueOnce(Response.json({ storagePath: secondPath, tusUrl: "local", tusToken: "test" }))
    .mockResolvedValueOnce(new Response())
    .mockImplementationOnce(() => new Promise<Response>(resolve => { confirm = resolve; }));
  upload();
  await waitFor(() => expect(request).toHaveBeenCalledTimes(7));
  if (firstRefresh === "pendant") {
    rerender(<LeaseDetailTabs {...props} documents={{ ...props.documents, leaseFileUrl: href }} />);
  }
  await act(async () => { confirm(Response.json({ document: { id: "doc2" }, leaseFileUrl: second })); });
  expect(screen.getByRole("link", { name: "Voir" })).toHaveAttribute("href", second);
  expect(screen.getByRole("status")).toHaveTextContent(second);
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(readPdf).not.toHaveBeenCalled();

  const paint = (file: string | null) =>
    rerender(<LeaseDetailTabs {...props} documents={{ ...props.documents, leaseFileUrl: file }} />);
  const expectPdf = (file: string) => {
    expect(screen.getByRole("link", { name: "Voir" })).toHaveAttribute("href", file);
    expect(screen.getByRole("status")).toHaveTextContent(file);
  };

  // Le serveur a déjà confirmé B, puis une réponse obsolète annonce A.
  if (firstRefresh === "pendant") paint(second);
  let resolve!: (value: string) => void;
  readPdf.mockImplementationOnce(() => new Promise<string>(done => { resolve = done; }));
  paint(href);
  expectPdf(second);
  expect(readPdf).toHaveBeenCalledWith("s", "b");
  await act(async () => { resolve(second); });
  expectPdf(second);

  // Une panne ne doit pas faire revenir l'ancien PDF.
  readPdf.mockRejectedValueOnce(new Error("réseau"));
  paint(null);
  expect(await screen.findByRole("alert")).toBeVisible();
  expectPdf(second);

  // Un vrai changement externe est adopté après relecture.
  const external = leaseFileReference("lease", "b", "s", "documents/s/externe.pdf");
  readPdf.mockResolvedValueOnce(external);
  paint(external);
  await waitFor(() => expectPdf(external));
  expect(screen.queryByRole("alert")).toBeNull();

  // Une lecture en retard ne peut pas écraser le dépôt suivant.
  readPdf.mockImplementationOnce(() => new Promise<string>(done => { resolve = done; }));
  paint(href);
  request.mockResolvedValueOnce(Response.json({ storagePath: path, tusUrl: "local", tusToken: "test" }))
    .mockResolvedValueOnce(new Response())
    .mockResolvedValueOnce(Response.json({ document: { id: "doc3" }, leaseFileUrl: second }));
  upload();
  await waitFor(() => expectPdf(second));
  await act(async () => { resolve(external); });
  expectPdf(second);
  rerender(<LeaseDetailTabs {...props} leaseId="autre" documents={{ ...props.documents, leaseFileUrl: null }} />);
  expect(screen.queryByRole("link", { name: "Voir" })).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
});

it("simule dans Loyer uniquement sur 3/6/9 et remet à zéro entre sociétés", () => {
  const props = {
    leaseId: "b", societyId: "s", initialTab: "loyer",
    contrat: { baseRentHT: 1, currentRentHT: 1, depositAmount: 0, commercial369: true, rentFreeMonths: 2, indexType: "ILC", baseIndexQuarter: "T2", revisionFrequency: 12 },
    loyer: {}, vie: {}, documents: { signatureRequests: [], leaseDocuments: [] },
  } as unknown as ComponentProps<typeof LeaseDetailTabs>;
  const { rerender } = render(<LeaseDetailTabs {...props} />);
  fireEvent.click(screen.getByText("Simuler une régularisation commerciale"));
  const change = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  change(/Dépense du local/, "1200");
  change(/Frais exclus/, "100");
  change(/Vacance/, "200");
  change(/Part prévue/, "80");
  change(/Provisions de la période/, "600");
  expect(screen.getByText(/Vérifiez la clause/)).toBeVisible();
  change(/Version du bail/, "v1 art.3 F1 T1");
  change(/Répartition après/, "confirmed");
  expect(screen.getByText(/Complément estimé · 120,00/)).toBeVisible();
  change(/Répartition après/, "owner");
  expect(screen.getByLabelText(/Part prévue/)).toBeDisabled();
  expect(screen.getByLabelText(/Part prévue/)).toHaveValue("0");
  expect(screen.getByText(/Excédent de provisions · 600,00/)).toBeVisible();
  change(/Répartition après/, "confirmed");
  expect(screen.getByLabelText(/Part prévue/)).toHaveValue("80");
  change(/Montant contesté/, "1");
  expect(screen.getByText(/solde suspendu/)).toBeVisible();
  rerender(<LeaseDetailTabs {...props} societyId="s2" />);
  expect(screen.getByLabelText(/Dépense du local/)).toHaveValue("");
  rerender(<LeaseDetailTabs {...props} contrat={{ ...props.contrat, commercial369: false }} />);
  expect(screen.queryByText("Simuler une régularisation commerciale")).toBeNull();
});
