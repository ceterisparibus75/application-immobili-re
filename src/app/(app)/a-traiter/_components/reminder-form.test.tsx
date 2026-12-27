import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { sendManualReminder } from "@/actions/reminder";
import { setWorkItemState } from "@/actions/work-items";
import { ReminderForm } from "./reminder-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/actions/reminder", () => ({ sendManualReminder: vi.fn() }));
vi.mock("@/actions/work-items", () => ({ setWorkItemState: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  render(<ReminderForm societyId="s" invoiceId="i" cents={12345} email="test@example.org" lastId="last" lastLabel="Rappel amiable envoyé" />);
});

it("attend le choix et la confirmation avant envoi et classe après succès", async () => {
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
  vi.mocked(sendManualReminder).mockResolvedValue({ success: true, error: "Non envoyé" });
  fireEvent.click(screen.getByText("Envoyer la relance"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Non envoyé");
  expect(setWorkItemState).not.toHaveBeenCalled();
});
