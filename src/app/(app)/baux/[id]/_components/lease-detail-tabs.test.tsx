import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { leaseFileReference } from "@/lib/lease-file-reference";
import { LeaseDetailTabs } from "./lease-detail-tabs";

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
});

it.each([null, "documents/s/ancien.pdf"])("synchronise Voir et la signature après dépôt (ancien %s)", async old => {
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

  // La première actualisation arrive alors que le remplacement suivant est encore en cours.
  const secondPath = "documents/s/leases/b/second.pdf";
  const second = leaseFileReference("lease", "b", "s", secondPath);
  let confirm!: (response: Response) => void;
  request.mockResolvedValueOnce(Response.json({ storagePath: secondPath, tusUrl: "local", tusToken: "test" }))
    .mockResolvedValueOnce(new Response())
    .mockImplementationOnce(() => new Promise<Response>(resolve => { confirm = resolve; }));
  upload();
  await waitFor(() => expect(request).toHaveBeenCalledTimes(7));
  rerender(<LeaseDetailTabs {...props} documents={{ ...props.documents, leaseFileUrl: href }} />);
  await act(async () => { confirm(Response.json({ document: { id: "doc2" }, leaseFileUrl: second })); });
  expect(screen.getByRole("link", { name: "Voir" })).toHaveAttribute("href", second);
  expect(screen.getByRole("status")).toHaveTextContent(second);
  expect(refresh).toHaveBeenCalledTimes(2);
});
