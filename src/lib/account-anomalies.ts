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
 *     débits et les crédits diffèrent au centime (même règle que
 *     `checkEntryIntegrity` : somme des montants arrondis au centime, calculée
 *     en SQL une fois par exercice, `findUnbalancedEntriesByAccount`). Le solde d'un compte n'est jamais une anomalie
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
import { Prisma } from "@/generated/prisma/client";
import { fiscalYearDateRange, formatAccountingDate } from "@/lib/accounting-dates";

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

/** Écriture déséquilibrée (débits ≠ crédits au centime). */
export type UnbalancedEntry = {
  id: string;
  piece: string | null;
  entryDate: Date;
  /** Débits − crédits, en centimes. */
  gapCents: number;
};

/** Écritures déséquilibrées de l'exercice, par compte touché. */
export type UnbalancedEntriesByAccount = Map<string, UnbalancedEntry[]>;

/**
 * Écritures déséquilibrées d'un exercice (relecture R17, point M1), calculées
 * UNE fois en SQL puis réparties par compte touché : avant, chaque compte
 * chargeait toutes les lignes de toutes ses écritures (une écriture
 * d'à-nouveaux de n lignes coûtait n² lignes sur la révision complète).
 * Centimes : chaque montant arrondi au centime puis sommé, comme `toCents`
 * dans `checkEntryIntegrity` — `FLOOR(x * 100 + 0.5)` en double précision
 * reproduit `Math.round(x * 100)` (ni `ROUND(numeric)` ni `ROUND(float8)`,
 * qui arrondissent autrement les demi-centimes). `accountId` : un seul compte.
 */
export async function findUnbalancedEntriesByAccount(
  societyId: string,
  fiscalYear: { startDate: Date; endDate: Date },
  accountId?: string
): Promise<UnbalancedEntriesByAccount> {
  const range = fiscalYearDateRange(fiscalYear);
  const accountFilter = accountId ? Prisma.sql`AND x."accountId" = ${accountId}` : Prisma.empty;
  const rows = (await prisma.$queryRaw<
    Array<{ accountId: string; id: string; piece: string | null; entryDate: Date; gapCents: number }>
  >`
    WITH unbalanced AS (
      SELECT je."id", je."piece", je."entryDate",
        SUM(FLOOR(l."debit" * 100 + 0.5)) - SUM(FLOOR(l."credit" * 100 + 0.5)) AS "gap"
      FROM "JournalEntry" je
      JOIN "JournalEntryLine" l ON l."journalEntryId" = je."id"
      WHERE je."societyId" = ${societyId}
        AND je."entryDate" >= ${range.gte} AND je."entryDate" < ${range.lt}
      GROUP BY je."id"
      HAVING SUM(FLOOR(l."debit" * 100 + 0.5)) <> SUM(FLOOR(l."credit" * 100 + 0.5))
    )
    SELECT DISTINCT x."accountId", u."id", u."piece", u."entryDate", u."gap"::float8 AS "gapCents"
    FROM unbalanced u
    JOIN "JournalEntryLine" x ON x."journalEntryId" = u."id"
    WHERE TRUE ${accountFilter}
    ORDER BY u."entryDate", u."id"`) ?? [];
  const byAccount: UnbalancedEntriesByAccount = new Map();
  for (const row of rows) {
    const list = byAccount.get(row.accountId) ?? [];
    list.push({
      id: row.id,
      piece: row.piece,
      entryDate: new Date(row.entryDate),
      gapCents: Number(row.gapCents),
    });
    byAccount.set(row.accountId, list);
  }
  return byAccount;
}

/**
 * Détection pour un compte précis. Toutes les requêtes sont lancées en
 * parallèle. Le volume max par compte reste faible (balance, counts, group
 * by piece scoppés à l'exercice) — on vise < 500 ms même sur un compte très
 * mouvementé.
 *
 * `unbalancedByAccount` : écritures déséquilibrées de l'exercice déjà
 * calculées (`findUnbalancedEntriesByAccount`) par l'appelant qui révise
 * plusieurs comptes ; à défaut, calculées pour ce seul compte.
 */
export async function detectAccountAnomalies(
  societyId: string,
  accountId: string,
  fiscalYearId: string,
  unbalancedByAccount?: UnbalancedEntriesByAccount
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

  const [aggregates, unletteredCount, negativeCount, pieceEntriesResult, unbalancedForAccount] =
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
      // DUPLICATE_PIECES : on récupère les pièces des écritures touchant le
      // compte, puis on regroupe en JS. Reste rapide (une pièce par écriture,
      // pas par ligne).
      prisma.journalEntry.findMany({
        where: {
          societyId,
          entryDate: dateFilter,
          piece: { not: null },
          lines: { some: { accountId: account.id } },
        },
        select: { piece: true },
      }),
      unbalancedByAccount
        ? Promise.resolve(unbalancedByAccount.get(account.id) ?? [])
        : findUnbalancedEntriesByAccount(societyId, fiscalYear, account.id).then(
            (byAccount) => byAccount.get(account.id) ?? []
          ),
    ]);

  const anomalies: AccountAnomaly[] = [];
  const pieceEntries = pieceEntriesResult ?? [];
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
  const unbalanced = unbalancedForAccount ?? [];
  if (unbalanced.length > 0) {
    const preview = unbalanced.slice(0, 5).map((entry) => {
      const gap = (entry.gapCents / 100).toFixed(2);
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
  if (pieceEntries.length > 0) {
    const counts = new Map<string, number>();
    for (const entry of pieceEntries) {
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
