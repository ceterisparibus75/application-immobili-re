import { render, fireEvent, cleanup } from "@testing-library/react";
import { expect, it, vi, afterEach } from "vitest";
import Facturier from "./page";

const deps = vi.hoisted(() => ({
  access: vi.fn(),
  sales: vi.fn(),
  purchases: vi.fn(),
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-society-id": "pilote" }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw Error("refus");
  },
}));
vi.mock("@/lib/active-society", () => ({
  requirePageSocietyAccess: async () => "pilote",
}));
vi.mock("@/lib/action-society", () => ({
  getOptionalSocietyActionContext: deps.access,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    supplierInvoice: { findMany: deps.purchases },
    invoice: { findMany: deps.sales },
    supplierInboundAttachment: { count: async () => 0 },
  },
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
it("refuse avant toute lecture si l'accès Banque manque", async () => {
  deps.access.mockResolvedValue(null);
  await expect(Facturier()).rejects.toThrow("refus");
  expect(deps.sales).not.toHaveBeenCalled();
  expect(deps.purchases).not.toHaveBeenCalled();
});
it("filtre les deux flux de la société sans exposer l'index administrateur", async () => {
  deps.access.mockResolvedValueOnce({}).mockResolvedValueOnce(null);
  const date = new Date("2027-01-03");
  deps.sales.mockResolvedValue([
    {
      id: "v",
      invoiceNumber: "V-123",
      issueDate: date,
      tenant: { companyName: "Client test" },
      invoiceType: "APPEL_LOYER",
      status: "PAYE",
      totalTTC: 110,
    },
  ]);
  deps.purchases.mockResolvedValue([
    {
      id: "a",
      invoiceNumber: "A-234",
      invoiceDate: date,
      supplierName: "Fournisseur test",
      amountTTC: 49,
      status: "PAID",
      currency: "EUR",
    },
  ]);
  const view = render(await Facturier());
  for (const query of [deps.purchases, deps.sales])
    expect(query.mock.calls[0][0].where.societyId).toBe("pilote");
  expect(view.queryByLabelText("Index local Apple Mail")).toBeNull();
  expect(view.getByText("V-123")).toBeTruthy();
  expect(view.getByText("A-234")).toBeTruthy();
  fireEvent.change(view.getByLabelText("Sens"), { target: { value: "Vente" } });
  expect(view.queryByText("A-234")).toBeNull();
  expect(view.getByText("V-123")).toBeTruthy();
});
