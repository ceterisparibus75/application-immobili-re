/**
 * Détection automatique d'anomalies sur un compte comptable.
 *
 * Exposé via l'action server `getAccountAnomalies` (voir
 * `src/actions/account-review.ts`), mais le détecteur lui-même est écrit ici
 * — hors d'un fichier `"use server"` — pour pouvoir rester synchrone là où
 * c'est utile et être testable unitairement.
 *
 * Les cinq checks implémentés ciblent les erreurs usuelles vues en révision
 * de comptes :
 *   - UNLETTERED_LINES : lignes mouvementées non lettrées sur un compte de
 *     tiers (classe 4).
 *   - BALANCE_MISMATCH : écriture de l'exercice touchant le compte dont les
 *     débits et les crédits diffèrent au centime (règle unique
 *     `checkEntryIntegrity`). Le solde d'un compte n'est jamais une anomalie
 *     en soi : une OD 512000 / 101000 de 1 000 € laisse deux soldes opposés
 *     sur une écriture équilibrée (A581, audit du 17/12/2026 — avant, chaque
 *     compte de bilan non soldé levait une alerte critique).
 *   - NEGATIVE_AMOUNTS : au moins une ligne avec débit ou crédit négatif —
 *     interdit, on utilise une contrepartie et un montant positif.
 *   - DUPLICATE_PIECES : même numéro de pièce porté par plusieurs écritures
 *     touchant le compte dans l'exercice.
 *   - WRONG_SENS : compte dont `sensNormal` est défini mais dont le solde net
 *     va dans l'autre sens — avertissement, légitime en cours d'exercice.
 */

import { prisma } from "@/lib/prisma";
import { fiscalYearDateRange, formatAccountingDate } from "@/lib/accounting-dates";
import { checkEntryIntegrity } from "@/lib/entry-integrity";

export type AccountAnomalyType =
  | "UNLETTERED_LINES"
  | "BALANCE_MISMATCH"
  | "NEGATIVE_AMOUNTS"
  | "DUPLICATE_PIECES"
  | "WRONG_SENS";

export type AccountAnomalySeverity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";

export type AccountAnomaly = {
  type: AccountAnomalyType;
  severity: AccountAnomalySeverity;
  message: string;
  fix?: string;
};

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Détection pour un compte précis. Toutes les requêtes sont lancées en
 * parallèle. Le volume max par compte reste faible (balance, counts, group
 * by piece scoppés à l'exercice) — on vise < 500 ms même sur un compte très
 * mouvementé.
 */
export async function detectAccountAnomalies(
  societyId: string,
  accountId: string,
  fiscalYearId: string
): Promise<AccountAnomaly[]> {
  const [account, fiscalYear] = await Promise.all([
    prisma.accountingAccount.findFirst({
      where: { id: accountId, societyId },
      select: { id: true, code: true, label: true, sensNormal: true },
    }),
    prisma.fiscalYear.findFirst({
      where: { id: fiscalYearId, societyId },
      select: { id: true, startDate: true, endDate: true },
    }),
  ]);

  if (!account || !fiscalYear) return [];

  // Journée de clôture incluse en entier (A17, audit du 17/12/2026).
  const dateFilter = fiscalYearDateRange(fiscalYear);
  const isClass4 = account.code.startsWith("4");

  const [aggregates, unletteredCount, negativeCount, accountEntriesResult] =
    await Promise.all([
      prisma.journalEntryLine.aggregate({
        where: {
          accountId: account.id,
          journalEntry: { societyId, entryDate: dateFilter },
        },
        _sum: { debit: true, credit: true },
      }),
      // UNLETTERED_LINES : scopé à la classe 4 — inutile de requêter pour
      // les autres classes, elles ne se lettrent pas.
      isClass4
        ? prisma.journalEntryLine.count({
            where: {
              accountId: account.id,
              letteringCode: null,
              lettrage: null,
              journalEntry: { societyId, entryDate: dateFilter },
              OR: [{ debit: { gt: 0 } }, { credit: { gt: 0 } }],
            },
          })
        : Promise.resolve(0),
      prisma.journalEntryLine.count({
        where: {
          accountId: account.id,
          journalEntry: { societyId, entryDate: dateFilter },
          OR: [{ debit: { lt: 0 } }, { credit: { lt: 0 } }],
        },
      }),
      // DUPLICATE_PIECES et BALANCE_MISMATCH : écritures de l'exercice
      // touchant le compte, avec toutes leurs lignes (montants seulement),
      // regroupées en JS.
      prisma.journalEntry.findMany({
        where: {
          societyId,
          entryDate: dateFilter,
          lines: { some: { accountId: account.id } },
        },
        select: { id: true, piece: true, entryDate: true, lines: { select: { debit: true, credit: true } } },
        orderBy: [{ entryDate: "asc" }, { id: "asc" }],
      }),
    ]);

  const anomalies: AccountAnomaly[] = [];
  const accountEntries = accountEntriesResult ?? [];
  const totalDebit = roundCents(aggregates._sum.debit ?? 0);
  const totalCredit = roundCents(aggregates._sum.credit ?? 0);
  const balance = roundCents(totalDebit - totalCredit);

  if (unletteredCount > 0) {
    anomalies.push({
      type: "UNLETTERED_LINES",
      severity: "HIGH",
      message: `${unletteredCount} ligne${unletteredCount > 1 ? "s" : ""} non lettrée${unletteredCount > 1 ? "s" : ""} sur ce compte de tiers.`,
      fix: "Rapprocher les factures et les règlements via le module de lettrage.",
    });
  }

  // BALANCE_MISMATCH : équilibre contrôlé écriture par écriture (A581).
  const unbalanced = accountEntries
    .map((entry) => ({ entry, report: checkEntryIntegrity(entry.lines ?? []) }))
    .filter(({ entry, report }) => (entry.lines?.length ?? 0) > 0 && report.debitCents !== report.creditCents);
  if (unbalanced.length > 0) {
    const preview = unbalanced.slice(0, 5).map(({ entry, report }) => {
      const gap = ((report.debitCents - report.creditCents) / 100).toFixed(2);
      return `${entry.piece ?? "sans pièce"} du ${formatAccountingDate(entry.entryDate)} (écart ${gap} €)`;
    });
    const more = unbalanced.length > preview.length ? `, +${unbalanced.length - preview.length} autre(s)` : "";
    anomalies.push({
      type: "BALANCE_MISMATCH",
      severity: "CRITICAL",
      message: `${unbalanced.length} écriture${unbalanced.length > 1 ? "s" : ""} déséquilibrée${unbalanced.length > 1 ? "s" : ""} (débits ≠ crédits) touche${unbalanced.length > 1 ? "nt" : ""} ce compte : ${preview.join(", ")}${more}.`,
      fix: "Corriger l'écriture : ajouter la contrepartie manquante ou rectifier le montant.",
    });
  }

  if (negativeCount > 0) {
    anomalies.push({
      type: "NEGATIVE_AMOUNTS",
      severity: "HIGH",
      message: `${negativeCount} ligne${negativeCount > 1 ? "s" : ""} avec un montant négatif. Les débits et crédits doivent être positifs ; une contrepartie doit être utilisée.`,
      fix: "Corriger la saisie : poser la ligne dans l'autre colonne au lieu d'un montant négatif.",
    });
  }

  // DUPLICATE_PIECES : regroupement JS, remonte au plus 5 pièces dans le
  // message pour rester lisible.
  if (accountEntries.length > 0) {
    const counts = new Map<string, number>();
    for (const entry of accountEntries) {
      if (!entry.piece) continue;
      counts.set(entry.piece, (counts.get(entry.piece) ?? 0) + 1);
    }
    const duplicates = [...counts.entries()].filter(([, count]) => count > 1);
    if (duplicates.length > 0) {
      const previewPieces = duplicates
        .slice(0, 5)
        .map(([piece, count]) => `${piece} (×${count})`);
      const more = duplicates.length > previewPieces.length
        ? `, +${duplicates.length - previewPieces.length} autre${
            duplicates.length - previewPieces.length > 1 ? "s" : ""
          }`
        : "";
      anomalies.push({
        type: "DUPLICATE_PIECES",
        severity: "MEDIUM",
        message: `${duplicates.length} numéro${duplicates.length > 1 ? "s" : ""} de pièce en doublon : ${previewPieces.join(", ")}${more}.`,
        fix: "Vérifier qu'il ne s'agit pas de la même facture saisie plusieurs fois.",
      });
    }
  }

  // WRONG_SENS : seulement si sensNormal est défini et que le solde est
  // significatif. On émet un simple warning (MEDIUM) car un solde inversé
  // est fréquent en cours d'exercice (ex: trop-perçu, acompte).
  if (account.sensNormal && Math.abs(balance) > 0.01) {
    const wrongSens =
      (account.sensNormal === "DEBIT" && balance < 0) ||
      (account.sensNormal === "CREDIT" && balance > 0);
    if (wrongSens) {
      const expected = account.sensNormal === "DEBIT" ? "débiteur" : "créditeur";
      const actual = balance >= 0 ? "débiteur" : "créditeur";
      anomalies.push({
        type: "WRONG_SENS",
        severity: "MEDIUM",
        message: `Compte normalement ${expected} avec un solde ${actual} de ${Math.abs(balance).toFixed(2)} €. Peut être normal en cours d'exercice, à justifier en clôture.`,
        fix: "Documenter la cause (acompte, trop-perçu, note de crédit en attente) ou corriger.",
      });
    }
  }

  return anomalies;
}
