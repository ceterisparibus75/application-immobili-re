import { describe, it, expect } from "vitest";
import { INVOICE_STATUS_LABELS, INVOICE_STATUS_VARIANTS } from "./invoice-status";
import { LEASE_STATUS_LABELS, LEASE_STATUS_VARIANTS, BILLING_TERM_LABEL, BILLING_TERM_OPTIONS } from "./lease-status";

describe("libellés de statut", () => {
  it("un seul libellé « Partiellement payée » (plus d'abréviation)", () => {
    expect(INVOICE_STATUS_LABELS.PARTIELLEMENT_PAYE).toBe("Partiellement payée");
    expect(Object.values(INVOICE_STATUS_LABELS).some((l) => l.includes("Part."))).toBe(false);
  });

  it("chaque statut a un libellé et une variante", () => {
    expect(Object.keys(INVOICE_STATUS_VARIANTS).sort()).toEqual(Object.keys(INVOICE_STATUS_LABELS).sort());
    expect(Object.keys(LEASE_STATUS_VARIANTS).sort()).toEqual(Object.keys(LEASE_STATUS_LABELS).sort());
  });

  it("terme de facturation unifié", () => {
    expect(BILLING_TERM_LABEL).toBe("Terme de facturation");
    expect(BILLING_TERM_OPTIONS.map((o) => o.value)).toEqual(["A_ECHOIR", "ECHU"]);
  });
});
