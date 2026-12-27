import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { renewLease } from "@/actions/lease-amendment";
import { LeaseRenewal } from "./lease-renewal";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
vi.mock("@/actions/lease-amendment", () => ({ renewLease: vi.fn() }));

it("n’enregistre que la date confirmée et reste sur place en cas de conflit", async () => {
  vi.mocked(renewLease).mockResolvedValueOnce({ success: false, error: "Bail modifié" })
    .mockResolvedValueOnce({ success: true, data: { id: "lease", amendmentId: "amend" } });
  render(<LeaseRenewal societyId="soc" leaseId="lease" tenantId="tenant" endDate="2027-03-20" back="/a-traiter?volet=locatif" />);
  const enter = (value: string) => fireEvent.change(screen.getByLabelText("Nouvelle date de fin"), { target: { value } });
  enter("2027-03-20");
  expect(screen.getByText("Vérifier le renouvellement")).toBeDisabled();
  enter("2030-03-20");
  fireEvent.click(screen.getByText("Vérifier le renouvellement"));
  fireEvent.click(screen.getByText("Retour"));
  expect(renewLease).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Vérifier le renouvellement"));
  fireEvent.click(screen.getByText("Confirmer le renouvellement"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Bail modifié");
  expect(replace).not.toHaveBeenCalled();
  expect(renewLease).toHaveBeenCalledWith("soc", { leaseId: "lease", newEndDate: "2030-03-20",
    expected: { tenantId: "tenant", endDate: "2027-03-20" } });
  fireEvent.click(screen.getByText("Confirmer le renouvellement"));
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/a-traiter?volet=locatif", { scroll: false }));
});
