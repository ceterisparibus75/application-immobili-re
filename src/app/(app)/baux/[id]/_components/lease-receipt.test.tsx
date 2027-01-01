import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { LeaseReceipt } from "./lease-receipt";

const fx = vi.hoisted(() => ({ access: vi.fn(), receipt: vi.fn(), proof: vi.fn() }));
vi.mock("@/lib/action-society", () => ({ getOptionalSocietyActionContext: fx.access }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  invoice: { findFirst: fx.receipt }, emailDeliveryProof: { findMany: fx.proof },
} }));
const scope = { societyId: "A", leaseId: "bail", tenantId: "t2" };
const props = { ...scope, term: { regime: "ECHU" as const, shortLabel: "Échu" } };
const date = new Date("2026-03-01T10:00:00Z");
const receipt = { id: "q2", invoiceNumber: "Q2", issueDate: date, fileUrl: "q2.pdf", sentAt: date };
const proof = { recipientEmail:"a@example.invalid", status: "DELIVERED", deliveredAt: date, attachmentStoragePath: "q2.pdf" };
beforeEach(() => {
  vi.resetAllMocks();
  fx.access.mockResolvedValue({});
  fx.receipt.mockResolvedValue(receipt);
  fx.proof.mockResolvedValue([proof]);
});
afterEach(cleanup);

it("sépare terme dépassé, production et livraison technique du même PDF", async () => {
  render(await LeaseReceipt(props));
  expect(screen.getByText(/Bail échu/)).toBeTruthy();
  expect(screen.getByText(/Quittance produite/)).toBeTruthy();
  expect(screen.getByText(/confirmée le 01\/03\/2026.*inconnue/)).toBeTruthy();
  expect(screen.getByRole("link").getAttribute("href")).toBe("/facturation/q2");
  expect(fx.receipt.mock.calls[0][0].where).toEqual({ ...scope, invoiceType: "QUITTANCE", status: { notIn: ["BROUILLON", "ANNULEE"] } });
  expect(fx.proof.mock.calls[0][0].where).toEqual({ ...scope, invoiceId: "q2", entityId: "q2", entityType: "Invoice" });
});
it.each(["SENDING", "SENT", "BOUNCED", "FAILED", "COMPLAINED", "DELIVERY_DELAYED"])("ne confirme pas la remise pour %s", async status => {
  fx.proof.mockResolvedValue([{ ...proof, status }]);
  render(await LeaseReceipt(props));
  expect(screen.getByText(/Remise du PDF non confirmée/)).toBeTruthy();
});
it.each([{ attachmentStoragePath: "autre" }, { deliveredAt: null }, { bouncedAt: date }, { complainedAt: date }])(
  "réserve la preuve incohérente %j", async patch => {
    fx.proof.mockResolvedValue([{ ...proof, ...patch }]);
    render(await LeaseReceipt(props));
    expect(screen.getByText(/Remise du PDF non confirmée/)).toBeTruthy();
  });
it("distingue un numéro sans archive et un envoi sans preuve sur un bail reconduit", async () => {
  fx.receipt.mockResolvedValue({ ...receipt, fileUrl: null });
  fx.proof.mockResolvedValue([]);
  render(await LeaseReceipt({ ...scope, term: { regime: "RECONDUCTION", shortLabel: "Reconduit tacitement" } }));
  expect(screen.getByText(/Production du PDF à vérifier/)).toBeTruthy();
  expect(screen.getByText(/Envoi enregistré sans preuve/)).toBeTruthy();
  expect(screen.getByText(/Reconduit tacitement/)).toBeTruthy();
});
it("une archive seule ne vaut pas remise", async () => {
  fx.receipt.mockResolvedValue({ ...receipt, sentAt: null });
  fx.proof.mockResolvedValue([]);
  render(await LeaseReceipt(props));
  expect(screen.getByText(/Aucune preuve de courriel/)).toBeTruthy();
});
it("recontrôle la facturation après changement de société", async () => {
  await LeaseReceipt(props);
  fx.access.mockResolvedValue(null);
  expect(await LeaseReceipt({ ...props, societyId: "B" })).toBeNull();
  expect(fx.access).toHaveBeenLastCalledWith("B", { module: "facturation", permission: "read" });
  expect(fx.receipt).toHaveBeenCalledTimes(1);
});
it("ne reprend pas la preuve du titulaire précédent", async () => {
  fx.receipt.mockResolvedValue(null);
  render(await LeaseReceipt(props));
  expect(screen.getByText(/Aucune quittance/)).toBeTruthy();
  expect(fx.proof).not.toHaveBeenCalled();
});
it("une panne ne vaut pas absence de quittance", async () => {
  fx.proof.mockRejectedValue(Error());
  render(await LeaseReceipt(props));
  expect(screen.getByText(/indisponible/)).toBeTruthy();
});
it("une seule remise pour deux cotitulaires, sans confondre les versions", async ()=>{
  fx.receipt.mockResolvedValue({...receipt,tenant:{societyId:"A",email:"a@example.invalid",
    secondaryContacts:[{role:"Co-titulaire",email:"b@example.invalid"},{role:"gérant",email:"c@example.invalid"}]}});
  fx.proof.mockResolvedValue([proof,{...proof,recipientEmail:"A@example.invalid",status:"FAILED"}]);
  render(await LeaseReceipt(props));
  expect(screen.getAllByText(/Remise technique/)).toHaveLength(1);
  expect(screen.getByText(/b@example.invalid.*non confirmée/)).toBeTruthy();
  expect(screen.queryByText(/c@example.invalid/)).toBeNull();
});
