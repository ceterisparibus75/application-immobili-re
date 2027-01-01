import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import Page from "./page";
import { SupplierInvoiceForm } from "./_components/supplier-invoice-form";

const mock = vi.hoisted(() => ({
  society: vi.fn(), invoice: vi.fn(), buildings: vi.fn(), save: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/active-society", () => ({ requirePageSocietyAccess: mock.society }));
vi.mock("@/lib/action-society", () => ({ getOptionalSocietyActionContext: async () => null }));
vi.mock("@/lib/supplier-payment-check", () => ({ paymentRisk: vi.fn() }));
vi.mock("@/lib/supplier-iban-check", () => ({ checkSupplierInvoiceIban: vi.fn() }));
vi.mock("./_components/iban-mismatch-alert", () => ({ IbanMismatchAlert: () => null }));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn() }));
vi.mock("@/actions/supplier-invoice", () => ({
  getSupplierInvoiceById: mock.invoice, updateSupplierInvoiceData: mock.save,
}));
vi.mock("@/lib/prisma", () => {
  const empty = { findMany: async () => [] };
  return { prisma: {
    building: { findMany: mock.buildings }, supplierInvoice: { findFirst: async () => null },
    bankAccount: empty, chargeCategory: empty, tenant: empty, accountingAccount: empty,
  } };
});

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const buildings = [{ id: "M", name: "Maison fictive" }];
function fixture(id: string, buildingId: string | null, revision = 1) {
  return { id, status: "PENDING_REVIEW", buildingId, supplierName: "Exemple " + id,
    createdAt: new Date(0), updatedAt: new Date(revision), amountTTC: 120 };
}
async function page(society: string, id: string, building: string | null, revision = 1) {
  mock.society.mockResolvedValue(society);
  mock.invoice.mockResolvedValue(fixture(id, building, revision));
  mock.buildings.mockResolvedValue(buildings);
  return Page({ params: Promise.resolve({ id }) });
}
const buildingField = () => screen.getByLabelText(/Immeuble/);
const supplier = () => screen.getByLabelText(/Nom du fournisseur/);
const iban = () => screen.getByPlaceholderText(/^FR76/);
const save = () => screen.getByRole("button", { name: /Sauvegarder/ });

it.each([
  ["autre facture", "A", "F2", 1],
  ["autre société, même identifiant et révision", "B", "F1", 1],
  ["nouvelle révision", "A", "F1", 2],
] as const)("page fournisseur — %s", async (_, society, id, revision) => {
  const view = render(await page("A", "F1", "M"));
  expect(buildingField()).toHaveValue("M");
  fireEvent.change(supplier(), { target: { value: "Brouillon" } });
  fireEvent.change(iban(), { target: { value: "FICTIF" } });
  fireEvent.change(screen.getByLabelText(/Mot de passe actuel/), { target: { value: "simulation" } });
  view.rerender(await page(society, id, null, revision));
  expect(mock.invoice).toHaveBeenLastCalledWith(society, id);
  expect(mock.buildings).toHaveBeenLastCalledWith(expect.objectContaining({ where: { societyId: society } }));
  expect(supplier()).toHaveValue("Exemple " + id);
  expect(iban()).toHaveValue("");
  expect(screen.queryByLabelText(/Mot de passe actuel/)).toBeNull();
  expect(buildingField()).toHaveValue("");
  mock.save.mockResolvedValue({ success: true });
  fireEvent.click(save());
  await waitFor(() => expect(mock.save).toHaveBeenCalledWith(society, expect.objectContaining({
    id, buildingId: null, currentPassword: undefined, supplierIban: undefined,
  })));
});

it("ne présente jamais le premier immeuble si la référence enregistrée est absente", async () => {
  render(await page("A", "F", "absent"));
  expect(buildingField()).toHaveValue("");
  expect(save()).toBeDisabled();
  expect(screen.getByRole("button", { name: "Valider" })).toBeDisabled();
  fireEvent.change(buildingField(), { target: { value: "M" } });
  expect(save()).toBeEnabled();
  expect(screen.getByRole("button", { name: "Valider" })).toBeDisabled();
  mock.save.mockResolvedValue({ success: true });
  fireEvent.click(save());
  await waitFor(() => expect(mock.save).toHaveBeenCalledWith("A", expect.objectContaining({ buildingId: "M" })));
});

it("conserve le brouillon pour le même contexte uniquement, y compris sans la page", () => {
  const form = (id: string, societyId: string) => {
    const invoice = {
      ...fixture(id, null), createdAt: new Date(0).toISOString(), hasIban: false,
      reference: null, source: null, senderEmail: null, emailSubject: null, receivedAt: null,
      fileName: null, fileSize: null, supplierSiret: null, supplierAddress: null, supplierBic: null,
      invoiceNumber: null, invoiceDate: null, dueDate: null, amountHT: null, amountVAT: null,
      vatRate: null, currency: null, description: null, periodStart: null, periodEnd: null,
      aiConfidence: null, aiStatus: null, leaseId: null, tenantId: null, categoryId: null,
      accountingAccountId: null, chargeId: null, paymentMethod: null, paymentStatus: null,
      paymentScheduledAt: null, paymentExecutedAt: null, paymentReference: null, bankAccountId: null,
      qontoTransferId: null, rejectedAt: null, rejectionReason: null, validatedAt: null,
    };
    return <SupplierInvoiceForm societyId={societyId} buildings={buildings} categories={[]}
      accountingAccounts={[]} tenants={[]} bankAccounts={[]}
      invoice={invoice} />;
  };
  const view = render(form("F", "A"));
  for (const [id, society, expected] of [["F", "A", "M"], ["G", "A", ""], ["G", "B", ""]]) {
    fireEvent.change(buildingField(), { target: { value: "M" } });
    view.rerender(form(id, society));
    expect(buildingField()).toHaveValue(expected);
  }
});

it("attend le rattachement enregistré avant validation et respecte le verrou financier", async () => {
  const view = render(await page("A", "F", null));
  const validate = () => screen.getByRole("button", { name: "Valider" });
  expect(validate()).toBeDisabled();
  fireEvent.change(buildingField(), { target: { value: "M" } });
  expect(validate()).toBeDisabled();
  view.rerender(await page("A", "F", "M", 2));
  expect(validate()).toBeEnabled();
  mock.invoice.mockResolvedValue({ ...fixture("F", "absent", 3), status: "VALIDATED" });
  view.rerender(await Page({ params: Promise.resolve({ id: "F" }) }));
  expect(buildingField()).toBeDisabled();
  expect(buildingField()).toHaveValue("");
  expect(mock.save).not.toHaveBeenCalled();
});
