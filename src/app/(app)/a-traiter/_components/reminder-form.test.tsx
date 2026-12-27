import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { sendRefacturationReminder } from "@/actions/refacturation-reminder";
import { sendManualReminder } from "@/actions/reminder";
import { setWorkItemState } from "@/actions/work-items";
import { ReminderForm } from "./reminder-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/actions/refacturation-reminder", () => ({ sendRefacturationReminder: vi.fn() }));
vi.mock("@/actions/reminder", () => ({ sendManualReminder: vi.fn() }));
vi.mock("@/actions/work-items", () => ({ setWorkItemState: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
});

function showLeaseReminder() {
  render(<ReminderForm societyId="s" invoiceId="i" cents={12345} email="test@example.org" lastId="last" lastLabel="Rappel amiable envoyé" />);
}

it("attend le choix et la confirmation avant envoi et classe après succès", async () => {
  showLeaseReminder();
  vi.mocked(sendManualReminder).mockResolvedValue({ success: true, data: { reminderId: "r" } });
  vi.mocked(setWorkItemState).mockResolvedValue({ success: true });
  fireEvent.change(screen.getByLabelText("Niveau de relance"), { target: { value: "RELANCE_2" } });
  expect(sendManualReminder).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Envoyer la relance"));
  await waitFor(() => expect(setWorkItemState).toHaveBeenCalledWith("s", { itemKey: "invoice_overdue:i", action: "done" }));
  expect(sendManualReminder).toHaveBeenCalledWith("s", "i", "RELANCE_2", { cents: 12345, email: "test@example.org", lastId: "last" });
  expect(screen.getByText("Envoyer la relance")).toBeDisabled();
});

it("ne classe pas une relance enregistrée mais non envoyée", async () => {
  showLeaseReminder();
  vi.mocked(sendManualReminder).mockResolvedValue({ success: true, error: "Non envoyé" });
  fireEvent.click(screen.getByText("Envoyer la relance"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Non envoyé");
  expect(setWorkItemState).not.toHaveBeenCalled();
});

it("propose uniquement le rappel de facture hors bail et attend une confirmation explicite", async () => {
  vi.mocked(sendRefacturationReminder).mockResolvedValue({ success: true });
  vi.mocked(setWorkItemState).mockResolvedValue({ success: true });
  render(<ReminderForm societyId="s" invoiceId="i" cents={120000} email="client@example.org"
    refacturationTenantId="client" lastId={null} lastLabel={null} />);
  expect(screen.queryByLabelText("Niveau de relance")).toBeNull();
  expect(screen.getByText("client@example.org")).toBeVisible();
  expect(sendRefacturationReminder).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Envoyer le rappel de facture"));
  await waitFor(() => expect(setWorkItemState).toHaveBeenCalledOnce());
  expect(sendManualReminder).not.toHaveBeenCalled();
  expect(sendRefacturationReminder).toHaveBeenCalledWith("s", "i", {
    tenantId: "client", email: "client@example.org", cents: 120000, lastId: null,
  });
});
