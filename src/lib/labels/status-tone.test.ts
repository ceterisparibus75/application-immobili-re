// @vitest-environment node
import { describe, expect, it } from "vitest";
import { INVOICE_STATUS_LABELS, INVOICE_STATUS_TONES, INVOICE_STATUS_VARIANTS } from "./invoice-status";
import { LEASE_STATUS_LABELS, LEASE_STATUS_TONES, LEASE_STATUS_VARIANTS } from "./lease-status";
import { STATEMENT_STATUS_LABELS, STATEMENT_STATUS_TONES } from "./statement-status";
import { CANDIDATE_STATUS_LABELS, CANDIDATE_STATUS_TONES } from "./candidate-status";
import {
  DATAROOM_QUESTION_STATUS_LABELS,
  DATAROOM_QUESTION_STATUS_TONES,
  DATAROOM_STATUS_LABELS,
  DATAROOM_STATUS_TONES,
} from "./dataroom-status";
import { LOAN_STATUS_LABELS, LOAN_STATUS_TONES } from "./loan-status";
import { LOT_STATUS_LABELS, LOT_STATUS_TONES } from "./lot-status";
import { SIGNATURE_STATUS_LABELS, SIGNATURE_STATUS_TONES } from "./signature-status";
import { STATUS_TONE_BADGE_CLASSES, STATUS_TONE_PANEL_CLASSES, STATUS_TONES, statusDisplay } from "./status-tone";
import { TICKET_PRIORITY_LABELS, TICKET_PRIORITY_TONES, TICKET_STATUS_LABELS, TICKET_STATUS_TONES } from "./ticket-status";

describe("tons sémantiques des statuts", () => {
  it.each([
    ["factures", INVOICE_STATUS_LABELS, INVOICE_STATUS_TONES],
    ["baux", LEASE_STATUS_LABELS, LEASE_STATUS_TONES],
    ["relevés de gestion", STATEMENT_STATUS_LABELS, STATEMENT_STATUS_TONES],
    ["signatures électroniques", SIGNATURE_STATUS_LABELS, SIGNATURE_STATUS_TONES],
    ["emprunts", LOAN_STATUS_LABELS, LOAN_STATUS_TONES],
    ["datarooms", DATAROOM_STATUS_LABELS, DATAROOM_STATUS_TONES],
    ["questions de dataroom", DATAROOM_QUESTION_STATUS_LABELS, DATAROOM_QUESTION_STATUS_TONES],
    ["candidatures", CANDIDATE_STATUS_LABELS, CANDIDATE_STATUS_TONES],
    ["tickets", TICKET_STATUS_LABELS, TICKET_STATUS_TONES],
    ["priorités de ticket", TICKET_PRIORITY_LABELS, TICKET_PRIORITY_TONES],
    ["lots", LOT_STATUS_LABELS, LOT_STATUS_TONES],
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
    // Signé / accepté / résolu = vert ; refusé = rouge ; annulé / désisté / fermé = gris ; en cours = bleu.
    expect(SIGNATURE_STATUS_TONES.COMPLETED).toBe("success");
    expect(SIGNATURE_STATUS_TONES.DECLINED).toBe("danger");
    expect(SIGNATURE_STATUS_TONES.VOIDED).toBe("neutral");
    expect(SIGNATURE_STATUS_TONES.SENT).toBe("info");
    expect(CANDIDATE_STATUS_TONES.ACCEPTED).toBe("success");
    expect(CANDIDATE_STATUS_TONES.REJECTED).toBe("danger");
    expect(CANDIDATE_STATUS_TONES.WITHDRAWN).toBe("neutral");
    expect(TICKET_STATUS_TONES.RESOLU).toBe("success");
    expect(TICKET_STATUS_TONES.FERME).toBe("neutral");
    expect(TICKET_STATUS_TONES.EN_COURS).toBe("info");
    expect(LOAN_STATUS_TONES.EN_COURS).toBe("info");
    expect(DATAROOM_STATUS_TONES.BROUILLON).toBe("neutral");
    expect(DATAROOM_QUESTION_STATUS_TONES.OUVERTE).toBe("warning");
  });

  it("un statut lu en chaîne inconnu s'affiche tel quel en ton neutre", () => {
    expect(statusDisplay(TICKET_STATUS_LABELS, TICKET_STATUS_TONES, "RESOLU")).toEqual({ label: "Résolu", tone: "success" });
    expect(statusDisplay(TICKET_STATUS_LABELS, TICKET_STATUS_TONES, "INCONNU")).toEqual({ label: "INCONNU", tone: "neutral" });
    expect(statusDisplay(TICKET_STATUS_LABELS, TICKET_STATUS_TONES, "toString")).toEqual({ label: "toString", tone: "neutral" });
  });

  it("les variantes de Badge historiques suivent les tons", () => {
    expect(INVOICE_STATUS_VARIANTS).toBe(INVOICE_STATUS_TONES);
    expect(LEASE_STATUS_VARIANTS).toBe(LEASE_STATUS_TONES);
  });

  it("chaque ton a ses classes de badge en jetons (aucune couleur brute)", () => {
    for (const ton of STATUS_TONES) expect(STATUS_TONE_BADGE_CLASSES[ton]).toBe(`bg-${ton}-soft text-${ton}`);
    for (const ton of STATUS_TONES) expect(STATUS_TONE_PANEL_CLASSES[ton]).toBe(`bg-${ton}-soft border-${ton}-border`);
  });
});
