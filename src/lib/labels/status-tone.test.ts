// @vitest-environment node
import { describe, expect, it } from "vitest";
import { INVOICE_STATUS_LABELS, INVOICE_STATUS_TONES, INVOICE_STATUS_VARIANTS } from "./invoice-status";
import { LEASE_STATUS_LABELS, LEASE_STATUS_TONES, LEASE_STATUS_VARIANTS } from "./lease-status";
import { STATEMENT_STATUS_LABELS, STATEMENT_STATUS_TONES } from "./statement-status";
import { STATUS_TONE_BADGE_CLASSES, STATUS_TONES } from "./status-tone";

describe("tons sémantiques des statuts", () => {
  it.each([
    ["factures", INVOICE_STATUS_LABELS, INVOICE_STATUS_TONES],
    ["baux", LEASE_STATUS_LABELS, LEASE_STATUS_TONES],
    ["relevés de gestion", STATEMENT_STATUS_LABELS, STATEMENT_STATUS_TONES],
  ] as const)("%s : chaque statut a un libellé et un ton connu", (_nom, labels, tones) => {
    expect(Object.keys(tones).sort()).toEqual(Object.keys(labels).sort());
    for (const ton of Object.values(tones)) expect(STATUS_TONES).toContain(ton);
  });

  it("un même sens = une même couleur : payé en succès, retard et litige en danger, partiel en attention", () => {
    expect(INVOICE_STATUS_TONES.PAYE).toBe("success");
    expect(STATEMENT_STATUS_TONES.PAYE).toBe("success");
    expect(INVOICE_STATUS_TONES.EN_RETARD).toBe("danger");
    expect(INVOICE_STATUS_TONES.LITIGIEUX).toBe("danger");
    expect(STATEMENT_STATUS_TONES.LITIGE).toBe("danger");
    expect(INVOICE_STATUS_TONES.PARTIELLEMENT_PAYE).toBe("warning");
    expect(STATEMENT_STATUS_TONES.PARTIELLEMENT_PAYE).toBe("warning");
    expect(LEASE_STATUS_TONES.CONTENTIEUX).toBe("danger");
  });

  it("les variantes de Badge historiques suivent les tons", () => {
    expect(INVOICE_STATUS_VARIANTS).toBe(INVOICE_STATUS_TONES);
    expect(LEASE_STATUS_VARIANTS).toBe(LEASE_STATUS_TONES);
  });

  it("chaque ton a ses classes de badge en jetons (aucune couleur brute)", () => {
    for (const ton of STATUS_TONES) expect(STATUS_TONE_BADGE_CLASSES[ton]).toBe(`bg-${ton}-soft text-${ton}`);
  });
});
