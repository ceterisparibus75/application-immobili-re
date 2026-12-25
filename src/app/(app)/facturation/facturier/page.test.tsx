import { it, expect, vi } from "vitest";
import Facturier from "./page";
const db = vi.hoisted(() => ({
  supplierInvoice: { findMany: vi.fn(async () => []) },
  invoice: { findMany: vi.fn(async () => []) },
  supplierInboundAttachment: { count: vi.fn(async () => 0) },
}));
const access = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw Error("refus");
  },
}));
vi.mock("@/lib/active-society", () => ({
  requirePageSocietyAccess: async () => "soc",
}));
vi.mock("@/lib/action-society", () => ({
  getOptionalSocietyActionContext: access,
}));
it("exige le droit banque avant de charger le registre", async () => {
  access.mockResolvedValueOnce(null);
  await expect(Facturier()).rejects.toThrow("refus");
  expect(db.invoice.findMany).not.toHaveBeenCalled();
  expect(db.supplierInvoice.findMany).not.toHaveBeenCalled();
});
it("limite ventes, achats et réception à la société active et exclut les quittances", async () => {
  access.mockResolvedValue({ societyId: "soc" });
  await Facturier();
  expect(db.invoice.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        societyId: "soc",
        invoiceType: { not: "QUITTANCE" },
        tenant: { societyId: "soc" },
      },
    }),
  );
  expect(db.supplierInvoice.findMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: { societyId: "soc" } }),
  );
  expect(db.supplierInboundAttachment.count).toHaveBeenCalledWith({
    where: expect.objectContaining({ societyId: "soc" }),
  });
});
