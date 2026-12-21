import { describe, expect, it } from "vitest";
import { containsBankCoordinates, unsafeInvoiceText } from "./bank-coordinates-detection";
import { updateInvoiceNoteSchema, updateDraftInvoiceSchema } from "@/validations/invoice";

describe("Textes de facturation", () => {
  it.each(["DE89 3704 0044 0532 0130 00", "BIC : TESTFRPP", "Démonstration — TESTFRPPXXX", "testfrppxxx",
    "FR00 0000 0000 0000 0000 0000 000", "DE89-3704-0044-0532-0130-00"])("refuse des coordonnées %s", value => {
    expect(containsBankCoordinates(value)).toBe(true);
    expect(unsafeInvoiceText({ lines: [{ label: value }] })).toBe(true);
    expect(updateInvoiceNoteSchema.safeParse({ invoiceId: "caaaaaaaaaaaaaaaaaaaaaaaa", note: value }).success).toBe(false);
    expect(updateDraftInvoiceSchema.safeParse({ issueDate: "2026-01-01", dueDate: "2026-01-02", lines: [{ label: value, unitPrice: 1 }] }).success).toBe(false);
  });
  it.each(["SCI Démo Patrimoine - 1 rue de la Démonstration, 75001 Paris", "De\u0301monstration", "Facture 2026-0001", "Provision charges", "Loyer du mois de décembre", "Paiement avant le 5", "PAIEMENT PAR VIREMENT", "LOGEMENT", "VIREMENT", "LOGEMENT OCCUPÉ", "Régularisation des charges"])("accepte %s", text => {
    expect(containsBankCoordinates(text)).toBe(false);
  });
});
