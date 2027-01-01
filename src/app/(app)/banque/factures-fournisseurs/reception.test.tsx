import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import Page from "./page";

const admin = vi.hoisted(() => vi.fn());
const active = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({ headers: () => new Headers() }));
vi.mock("@/lib/active-society", () => ({ requirePageSocietyAccess: active }));
vi.mock("@/lib/action-society", () => ({ getOptionalSocietyActionContext: admin }));
vi.mock("@/actions/supplier-invoice", () => ({ getSupplierPaymentDashboard: () => ({
  totalToPayCount: 0, totalToPayAmount: 0, overdueCount: 0, overdueAmount: 0, dueSoonCount: 0, submittedCount: 0,
}) }));
vi.mock("@/actions/supplier-inbox", () => ({}));
vi.mock("@/lib/supplier-inbound-import", () => ({ INBOUND_MAX_AUTO_ATTEMPTS: 3, INBOUND_PROCESSING_STALE_MS: 600000, INBOUND_RECEIVED_GRACE_MS: 300000, inboundRetryDelayMs: (n:number) => 900000 * 2 ** Math.max(n-1,0) }));
vi.mock("./_components/supplier-invoices-filters", () => ({ SupplierInvoicesFilters: () => null }));
vi.mock("./_components/inbound-retry-button", () => ({ InboundRetryButton: () => null }));
const date = new Date("2026-03-17T12:00:00Z");
beforeEach(() => {
  vi.stubGlobal("React", React);
  admin.mockResolvedValue(null);
  active.mockResolvedValue("A");
  db.supplierInvoice.count.mockResolvedValue(0);
  db.supplierInvoice.findMany.mockResolvedValue([]);
  db.supplierInboundAttachment.findMany.mockResolvedValue([]);
});
afterEach(() => vi.unstubAllGlobals());
async function page(params = {}) {
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(await Page({ searchParams: Promise.resolve(params) }));
  return root;
}
it("deux fiches dont une rejetée, aucune à valider et une pièce distincte en revue", async () => {
  db.supplierInvoice.count.mockResolvedValueOnce(2).mockResolvedValueOnce(2);
  db.supplierInvoice.findMany.mockResolvedValue(["VALIDATED", "REJECTED"].map((status, i) => ({
    id: String(i), createdAt: date, status, supplierName: "Atelier " + i,
  })) as never);
  db.supplierInboundAttachment.findMany.mockResolvedValueOnce([{
    id: "p", fileName: "en-revue.pdf", emailReceivedAt: null, senderReviewRequired: true, status: "RECEIVED",
  }] as never);
  const a = await page();
  expect(a).toHaveTextContent("Factures enregistrées2");
  expect(a).toHaveTextContent("En attente de validation0");
  expect(a).toHaveTextContent("Validation administrateur requise");
  expect(a).toHaveTextContent("Date inconnue");
  expect(a).toHaveTextContent("en-revue.pdf");
  expect(a).not.toHaveTextContent("Importer une fois");
  active.mockResolvedValue("B");
  db.supplierInvoice.findMany.mockResolvedValue([]);
  const b = await page();
  expect(b).not.toHaveTextContent("en-revue.pdf");
  expect(b).toHaveTextContent("aucune pièce en attente");
  expect(db.supplierInboundAttachment.findMany.mock.calls.at(-1)?.[0]?.where).toEqual({
    societyId: "B", status: { in: ["ERROR", "RECEIVED", "PROCESSING"] },
  });
});
it("un filtre bancaire sans résultat ne dit pas que la société est vide", async () => {
  const result = await page({ bankAccountIds: "compte-A" });
  expect(result).toHaveTextContent("Aucune facture ne correspond aux filtres");
  expect(result).not.toHaveTextContent("Aucune facture fournisseur");
});
it("le statut payé sans ordre intégré est lisible", async () => {
  db.supplierInvoice.count.mockResolvedValue(1);
  db.supplierInvoice.findMany.mockResolvedValue([{ id: "1", status: "PAID", createdAt: date }] as never);
  expect(await page()).toHaveTextContent("Réglée");
});
it("une pièce en erreur garde la date du courriel et reste visible malgré le filtre des factures", async () => {
  db.supplierInboundAttachment.findMany.mockResolvedValueOnce([{
    id: "p", fileName: "annexe.pdf", emailReceivedAt: date, createdAt: new Date("2026-03-19T12:00Z"),
    status: "ERROR", attempts: 2, lastError: "Stockage fictif indisponible",
  }] as never);
  const a = await page({ status: "VALIDATED" });
  expect(a).toHaveTextContent("17/03/2026");
  expect(a).not.toHaveTextContent("19/03/2026");
  expect(a).toHaveTextContent("En erreur (2 essais)");
  expect(a).toHaveTextContent("annexe.pdf");
});

it.each([
  [null, "Collecte non configurée"],
  [{ isActive: false }, "Collecte désactivée"],
  [{ isActive: true }, "La remise de chaque courriel reste à vérifier"],
] as const)("état de collecte limité à l’administration %j", async (config, label) => {
  admin.mockResolvedValueOnce({ role: "ADMIN_SOCIETE" });
  db.supplierInboxConfig.findUnique.mockResolvedValueOnce(config as never);
  expect(await page()).toHaveTextContent(label);
  expect(db.supplierInboxConfig.findUnique).toHaveBeenCalledWith({
    where: { societyId: "A" }, select: { trustedSenders: true, isActive: true },
  });
  db.supplierInboxConfig.findUnique.mockClear();
  expect(await page()).not.toHaveTextContent(label);
  expect(db.supplierInboxConfig.findUnique).not.toHaveBeenCalled();
});

it("la suite de réception conserve les filtres sans exposer la pièce sentinelle", async () => {
  db.supplierInboundAttachment.findMany.mockResolvedValueOnce(Array.from({length:51},(_,i)=>({
    id:"P"+i,fileName:"joint-"+i+".pdf",status:"RECEIVED",attempts:0,createdAt:date,senderReviewRequired:false,
  })) as never);
  const a=await page({status:"VALIDATED",inboxPage:"2"});
  expect(a.querySelector("#piece-recue-49")).toHaveTextContent("joint-49.pdf");
  expect(a).not.toHaveTextContent("joint-50.pdf");
  const link=a.querySelector('a[href*="inboxPage=3"]');
  expect(link?.getAttribute("href")).toContain("status=VALIDATED");
  expect(link?.getAttribute("href")).toContain("#pieces-non-importees");
});
