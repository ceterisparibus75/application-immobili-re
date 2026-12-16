import { describe, expect, it } from "vitest";
import {
  checkLedgerBalanceGaps,
  detectOpeningBalanceCents,
  findLedgerDuplicates,
  ledgerFingerprintPayload,
  parseLedgerDate,
  parseLedgerRows,
  previousIsoDay,
} from "./tenant-ledger-import";
import { buildStatementMovements, summarizeStatement } from "./tenant-statement-movements";

const net = (rows: Array<Record<string, unknown>>) => {
  const { lines, errors } = parseLedgerRows(rows);
  return { total: lines.reduce((s, l) => s + l.netCents, 0) / 100, lines, errors };
};

describe("A202 — montants négatifs (formulaire d'import)", () => {
  it("débit de −100 € puis débit de 100 € : 0 € (l'ancien formulaire donnait +200 €)", () => {
    const { total, lines, errors } = net([
      { Date: "01/01/2026", Libellé: "Contre-passation", Débit: "-100", Crédit: "" },
      { Date: "02/01/2026", Libellé: "Loyer", Débit: "100", Crédit: "" },
    ]);
    expect(errors).toEqual([]);
    expect(total).toBe(0);
    expect(lines[0]).toEqual(expect.objectContaining({ debit: -100, counterEntry: true, ambiguous: false }));
  });

  it("crédit négatif = augmente la dette ; débit ET crédit = ligne ambiguë signalée", () => {
    const { lines } = net([
      { Date: "01/01/2026", Libellé: "Annulation paiement", Débit: "", Crédit: "-50" },
      { Date: "02/01/2026", Libellé: "Ligne double", Débit: "100", Crédit: "40" },
    ]);
    expect(lines[0].netCents).toBe(5000);
    expect(lines[1]).toEqual(expect.objectContaining({ netCents: 6000, ambiguous: true }));
  });
});

describe("A203 — montant illisible", () => {
  it("« 1.200,50 » au débit et 200 € au crédit : 1 000,50 € (l'ancien formulaire lisait 0 et gardait −200 €)", () => {
    const { total, errors } = net([
      { Date: "01/01/2026", Libellé: "Loyer", Débit: "1.200,50", Crédit: "" },
      { Date: "02/01/2026", Libellé: "Paiement", Débit: "", Crédit: "200" },
    ]);
    expect(errors).toEqual([]);
    expect(total).toBe(1000.5);
  });

  it("une cellule illisible met la ligne en erreur, affichée", () => {
    const { lines, errors } = net([{ Date: "01/01/2026", Libellé: "Loyer", Débit: "12a", Crédit: "200" }]);
    expect(lines).toEqual([]);
    expect(errors[0].message).toBe("Ligne 2 : débit « 12a » illisible");
  });
});

describe("A204 — date inexistante", () => {
  it("le 31/02/2026 est refusé (il devenait le 03/03/2026)", () => {
    expect(parseLedgerDate("31/02/2026")).toEqual({ status: "invalid" });
    expect(parseLedgerDate("2026-02-31")).toEqual({ status: "invalid" });
    expect(parseLedgerDate("29/02/2025")).toEqual({ status: "invalid" });
    expect(parseLedgerDate("29/02/2024")).toEqual({ status: "ok", value: "2024-02-29" });
    expect(parseLedgerDate("1/3/26")).toEqual({ status: "ok", value: "2026-03-01" });
    expect(parseLedgerDate("March 3 2026")).toEqual({ status: "invalid" });
    const { errors } = net([{ Date: "31/02/2026", Libellé: "Loyer", Débit: "100" }]);
    expect(errors[0].message).toContain("Ligne 2 : date « 31/02/2026 » invalide");
  });
});

describe("A201 — solde d'ouverture et contrôle du solde du fichier", () => {
  it("le fichier commence à 1 000 € : ligne « Solde repris » de 1 000 € et cumul cohérent", () => {
    const lines = [
      { date: "2026-01-01", debit: 500, credit: 0, balanceAfter: 1500 },
      { date: "2026-01-05", debit: 0, credit: 300, balanceAfter: 1200 },
      { date: "2026-01-10", debit: 0, credit: 100, balanceAfter: 1000 }, // le fichier se trompe : 1 100 € calculés
    ];
    const opening = detectOpeningBalanceCents(lines);
    expect(opening).toBe(100000);
    expect(previousIsoDay("2026-01-01")).toBe("2025-12-31");
    expect(checkLedgerBalanceGaps(lines, opening!)).toEqual([
      { line: 3, date: "2026-01-10", fileBalanceCents: 100000, computedBalanceCents: 110000 },
    ]);
  });

  it("le relevé ne remplace plus le cumul par le solde du fichier (1 200 € et non 200 €)", () => {
    const movements = buildStatementMovements(
      [{ id: "i", invoiceNumber: "F1", invoiceType: "APPEL_LOYER", status: "EN_ATTENTE", issueDate: "2026-01-01", dueDate: "2026-01-05", periodStart: null, periodEnd: null, totalTTC: 1000 }],
      [{ id: "a", label: "Reprise", amount: 200, dueDate: "2026-02-01", reference: null, periodLabel: null, periodStart: null, periodEnd: null, notes: null, balanceAfter: 200 }],
      [],
      [],
    );
    expect(summarizeStatement(movements).balance).toBe(1200);
    expect(movements[1]).toEqual(expect.objectContaining({ balance: 1200, fileBalance: 200, balanceGap: 1000 }));
    expect(movements[0].fileBalance).toBeUndefined();
  });
});

describe("A200 — empreinte et doublons", () => {
  it("l'empreinte ignore la casse, les espaces et le format des nombres", () => {
    const a = ledgerFingerprintPayload([{ date: "2026-01-01", label: "Loyer  Janvier", debit: 1000, credit: 0 }]);
    const b = ledgerFingerprintPayload([{ date: "2026-01-01", label: "loyer janvier", debit: 1000.0, credit: 0 }]);
    const c = ledgerFingerprintPayload([{ date: "2026-01-01", label: "loyer janvier", debit: 1000.01, credit: 0 }]);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("même date, même montant au centime, même libellé normalisé : doublon (compte ou fichier)", () => {
    const dups = findLedgerDuplicates(
      [
        { date: "2026-01-01", label: "Loyer janvier", debit: 1000, credit: 0 },
        { date: "2026-01-02", label: "Frais", debit: 10, credit: 0 },
        { date: "2026-01-02", label: "FRAIS", debit: 10, credit: 0 },
        { date: "2026-01-03", label: "Frais", debit: 10.01, credit: 0 },
      ],
      [{ day: "2026-01-01", amountCents: 100000, label: "LOYER JANVIER" }],
    );
    expect(dups.map((d) => [d.line, d.source])).toEqual([[1, "COMPTE"], [3, "FICHIER"]]);
  });
});
