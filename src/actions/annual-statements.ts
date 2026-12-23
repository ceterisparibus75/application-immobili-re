"use server";

import type { ActionResult } from "@/actions/society";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { fiscalYearDateRange } from "@/lib/accounting-dates";
import { collectiveAccountClass, statementAccountClass } from "@/lib/accounting-collective";
import {
  buildOpeningPlan,
  compareOpeningBalances,
  expectedOpeningBalances,
  type OpeningAccountBalance,
  type OpeningDiscrepancy,
} from "@/lib/accounting-opening";

export type AnnualStatementLine = {
  accountId: string;
  code: string;
  label: string;
  /** Montant présenté (net pour l'actif : brut − amortissements et dépréciations). */
  amount: number;
  /** Actif seulement : valeur brute. */
  gross?: number;
  /** Actif seulement : amortissements et dépréciations portés en déduction (comptes 28, 29, 39, 49, 59). */
  depreciation?: number;
  /** Actif seulement : comptes correcteurs déduits sur cette ligne. */
  depreciationAccounts?: string[];
  /** Compte auxiliaire : compte collectif qui lui donne sa classe (ex. 411000). */
  collectiveAccountCode?: string;
};

/** Compte auxiliaire sans compte collectif, ni classe déductible de sa fiche (repli A390). */
export type AnnualStatementUnclassifiedAccount = {
  accountId: string;
  code: string;
  label: string;
  /** Solde signé (débit − crédit). */
  balance: number;
  side: "ACTIF" | "PASSIF";
};

/**
 * Compte correcteur d'actif (amortissement, dépréciation) au solde débiteur :
 * dépréciation négative, net supérieur au brut — anomalie signalée (relecture
 * du 16/12/2026, m3).
 */
export type AnnualStatementAbnormalContraAccount = {
  accountId: string;
  code: string;
  label: string;
  /** Solde débiteur, en valeur positive. */
  debitBalance: number;
};

/**
 * Contrôle de reprise compte par compte (audit A560) : soldes de clôture de
 * l'exercice précédent comparés, au centime, aux lignes du journal
 * d'à-nouveaux (AN) de l'exercice. NON_CONTROLE : pas d'à-nouveaux dans
 * l'exercice ou pas d'exercice précédent.
 */
export type AnnualStatementOpeningCheck = {
  status: "NON_CONTROLE" | "CONFORME" | "ECARTS";
  previousYear: number | null;
  discrepancies: OpeningDiscrepancy[];
};

export type AnnualStatements = {
  fiscalYear: {
    id: string;
    year: number;
    startDate: Date;
    endDate: Date;
  };
  balanceSheet: {
    assets: AnnualStatementLine[];
    liabilities: AnnualStatementLine[];
    totalGrossAssets: number;
    totalDepreciation: number;
    totalAssets: number;
    totalLiabilities: number;
    result: number;
    /** Égalité exacte au centime de l'actif net et du passif (résultat compris). */
    balanced: boolean;
    /** Actif − passif (0 si équilibré). */
    gap: number;
    /** Comptes présentés au bilan selon le sens de leur solde faute de collectif ou de classe connue (A390). */
    unclassified: AnnualStatementUnclassifiedAccount[];
    /** Correcteurs d'actif au solde débiteur (m3). */
    abnormalContraAccounts: AnnualStatementAbnormalContraAccount[];
    /** Reprise des soldes de l'exercice précédent, compte par compte (A560). */
    openingCheck: AnnualStatementOpeningCheck;
  };
  incomeStatement: {
    charges: AnnualStatementLine[];
    products: AnnualStatementLine[];
    totalCharges: number;
    totalProducts: number;
    result: number;
  };
};

// Calculs en centimes entiers (A392, audit du 16/12/2026) : un solde d'un
// centime n'est plus écarté et l'équilibre est contrôlé à l'égalité exacte.
function toCents(value: number | { toString(): string }): number {
  return Math.round(Number(value) * 100);
}

function fromCents(cents: number): number {
  return cents / 100;
}

type CentsLine = {
  accountId: string;
  code: string;
  label: string;
  amount: number;
  gross?: number;
  depreciation?: number;
  depreciationAccounts?: string[];
  collectiveAccountCode?: string;
};

function toLine(line: CentsLine): AnnualStatementLine {
  return {
    accountId: line.accountId,
    code: line.code,
    label: line.label,
    amount: fromCents(line.amount),
    ...(line.gross !== undefined ? { gross: fromCents(line.gross) } : {}),
    ...(line.depreciation !== undefined ? { depreciation: fromCents(line.depreciation) } : {}),
    ...(line.depreciationAccounts?.length ? { depreciationAccounts: line.depreciationAccounts } : {}),
    ...(line.collectiveAccountCode ? { collectiveAccountCode: line.collectiveAccountCode } : {}),
  };
}

/** Classe d'un compte au bilan de gestion : `statementAccountClass` (source unique, `src/lib/accounting-collective.ts`). */
const accountClass = statementAccountClass;

/**
 * Compte correcteur d'actif (PCG : 28 amortissements, 29/39/49/59 dépréciations),
 * présenté en déduction de l'actif brut (A389).
 */
function isContraAsset(code: string, accountType?: string | null): boolean {
  return /^(28|29|39|49|59)/.test(code.trim()) || accountType === "ACTIF_NEGATIF";
}

/** Préfixe du compte d'actif corrigé : 281310 → 2131, 491100 → 411. Null si trop large. */
function correctedPrefix(code: string): string | null {
  const trimmed = code.trim();
  if (!/^\d{3,}$/.test(trimmed)) return null;
  const prefix = (trimmed[0] + trimmed.slice(2)).replace(/0+$/, "");
  return prefix.length >= 2 ? prefix : null;
}

/**
 * Répartit un montant en centimes au prorata de bruts positifs (plus forts
 * restes) : la somme des parts est exactement le montant. Null sans cible.
 */
function splitByGross(amount: number, grossValues: number[]): number[] | null {
  const totalGross = grossValues.reduce((total, value) => total + value, 0);
  if (grossValues.length === 0 || totalGross <= 0) return null;
  const sign = amount < 0 ? -1 : 1;
  const absolute = Math.abs(amount);
  const raw = grossValues.map((value) => (absolute * value) / totalGross);
  const shares = raw.map(Math.floor);
  let remainder = absolute - shares.reduce((total, value) => total + value, 0);
  const order = raw
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (const { index } of order) {
    if (remainder <= 0) break;
    shares[index] += 1;
    remainder -= 1;
  }
  return shares.map((value) => sign * value);
}

type StatementSourceLine = {
  debit: number | { toString(): string };
  credit: number | { toString(): string };
  journalEntry?: { journalType: string } | null;
  account: { id: string; code: string; label: string; type: string; accountType?: string | null; collectiveAccountCode?: string | null };
};

/**
 * Rapprochement compte par compte des à-nouveaux (A560) : solde de clôture N−1
 * de chaque compte de bilan (et résultat sur 120000 / 129000, même règle que
 * la génération, `src/lib/accounting-opening.ts`) = solde des lignes du journal
 * AN de l'exercice. Les comptes sans règle de report sont attendus à leur
 * solde (le bilan les présente) : les omettre, comme les doubler (A562), est
 * un écart. Une seule lecture supplémentaire, seulement s'il y a des AN.
 */
async function checkOpeningBalances(
  societyId: string,
  fiscalYear: { year: number },
  lines: ReadonlyArray<StatementSourceLine>
): Promise<AnnualStatementOpeningCheck> {
  const openingLines = lines.filter((line) => line.journalEntry?.journalType === "AN");
  if (openingLines.length === 0) return { status: "NON_CONTROLE", previousYear: null, discrepancies: [] };
  const previous = await prisma.fiscalYear.findUnique({
    where: { societyId_year: { societyId, year: fiscalYear.year - 1 } },
    select: { year: true, startDate: true, endDate: true },
  });
  if (!previous?.startDate || !previous.endDate) {
    return { status: "NON_CONTROLE", previousYear: null, discrepancies: [] };
  }
  const previousLines: StatementSourceLine[] =
    (await prisma.journalEntryLine.findMany({
      where: { account: { societyId }, journalEntry: { entryDate: fiscalYearDateRange(previous) } },
      select: {
        debit: true,
        credit: true,
        account: {
          select: { id: true, code: true, label: true, type: true, accountType: true, collectiveAccountCode: true },
        },
      },
    })) ?? [];
  const balances = new Map<string, OpeningAccountBalance>();
  for (const line of previousLines) {
    const current = balances.get(line.account.id) ?? {
      accountId: line.account.id,
      code: line.account.code,
      label: line.account.label,
      type: line.account.type,
      accountType: line.account.accountType ?? null,
      collectiveAccountCode: line.account.collectiveAccountCode ?? null,
      balanceCents: 0,
    };
    current.balanceCents += toCents(line.debit) - toCents(line.credit);
    balances.set(line.account.id, current);
  }
  const plan = buildOpeningPlan(balances.values());
  const expected = expectedOpeningBalances({ ...plan, carried: [...plan.carried, ...plan.withoutRule] });
  const actual = new Map<string, { label: string; cents: number }>();
  for (const line of openingLines) {
    const code = line.account.code.trim();
    const current = actual.get(code);
    actual.set(code, {
      label: current?.label ?? line.account.label,
      cents: (current?.cents ?? 0) + toCents(line.debit) - toCents(line.credit),
    });
  }
  const discrepancies = compareOpeningBalances(expected, actual);
  return { status: discrepancies.length > 0 ? "ECARTS" : "CONFORME", previousYear: previous.year, discrepancies };
}

export async function getAnnualStatements(
  societyId: string,
  fiscalYearId: string
): Promise<ActionResult<AnnualStatements>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "read" });

    const fiscalYear = await prisma.fiscalYear.findFirst({
      where: { id: fiscalYearId, societyId },
      select: { id: true, year: true, startDate: true, endDate: true },
    });
    if (!fiscalYear) return { success: false, error: "Exercice introuvable" };

    const lines = await prisma.journalEntryLine.findMany({
      where: {
        account: { societyId },
        journalEntry: {
          // Journée de clôture incluse en entier (A17, audit du 17/12/2026).
          entryDate: fiscalYearDateRange(fiscalYear),
        },
      },
      select: {
        debit: true,
        credit: true,
        journalEntry: { select: { journalType: true } },
        account: {
          select: { id: true, code: true, label: true, type: true, accountType: true, collectiveAccountCode: true },
        },
      },
    });

    const byAccount = new Map<
      string,
      {
        accountId: string;
        code: string;
        label: string;
        type: string;
        accountType: string | null;
        collectiveAccountCode: string | null;
        balance: number;
      }
    >();
    for (const line of lines) {
      const key = line.account.id;
      const current = byAccount.get(key) ?? {
        accountId: line.account.id,
        code: line.account.code,
        label: line.account.label,
        type: line.account.type,
        accountType: line.account.accountType ?? null,
        collectiveAccountCode: line.account.collectiveAccountCode ?? null,
        balance: 0,
      };
      current.balance += toCents(line.debit) - toCents(line.credit);
      byAccount.set(key, current);
    }

    const assets: CentsLine[] = [];
    const liabilities: CentsLine[] = [];
    const charges: CentsLine[] = [];
    const products: CentsLine[] = [];
    const contraAssets: CentsLine[] = [];
    const unclassified: AnnualStatementUnclassifiedAccount[] = [];

    for (const account of [...byAccount.values()].sort((a, b) => a.code.localeCompare(b.code))) {
      // Seul un solde nul est écarté (A392).
      if (account.balance === 0) continue;
      const debitBalance = account.balance;
      const creditBalance = -account.balance;
      const classe = accountClass(account);
      const collectiveCode =
        !/^[1-9]/.test(account.code.trim()) && collectiveAccountClass(account.collectiveAccountCode)
          ? account.collectiveAccountCode!.replace(/\s/g, "")
          : undefined;
      const baseLine = {
        accountId: account.accountId,
        code: account.code,
        label: account.label,
        ...(collectiveCode ? { collectiveAccountCode: collectiveCode } : {}),
      };

      if (classe === "6") {
        charges.push({ ...baseLine, amount: debitBalance });
      } else if (classe === "7") {
        products.push({ ...baseLine, amount: creditBalance });
      } else if (classe !== null && classe !== "BILAN" && ["2", "3", "4", "5"].includes(classe) && isContraAsset(account.code, account.accountType)) {
        // Amortissements et dépréciations : en déduction de l'actif, jamais au
        // passif (A389 : 10 000 € d'amortissements majoraient les deux côtés).
        contraAssets.push({ ...baseLine, amount: creditBalance });
      } else if (classe === "1") {
        if (creditBalance >= 0) liabilities.push({ ...baseLine, amount: creditBalance });
        else assets.push({ ...baseLine, amount: debitBalance });
      } else if (classe === "2" || classe === "3" || classe === "4" || classe === "5" || classe === "BILAN") {
        if (account.accountType === "ACTIF_NEGATIF") contraAssets.push({ ...baseLine, amount: creditBalance });
        else if (debitBalance >= 0) assets.push({ ...baseLine, amount: debitBalance });
        else liabilities.push({ ...baseLine, amount: creditBalance });
      } else {
        // Classe inconnue (compte auxiliaire importé, classes 8, 9) : présenté
        // selon le sens de son solde et signalé, jamais omis (A390).
        const side = debitBalance >= 0 ? "ACTIF" : "PASSIF";
        if (side === "ACTIF") assets.push({ ...baseLine, amount: debitBalance });
        else liabilities.push({ ...baseLine, amount: creditBalance });
        unclassified.push({
          accountId: account.accountId,
          code: account.code,
          label: account.label,
          balance: fromCents(account.balance),
          side,
        });
      }
    }

    // Colonnes brut / amortissements / net de l'actif : chaque correcteur est
    // déduit de l'unique ligne d'actif qu'il corrige (281310 → 2131xx), à défaut
    // présenté sur sa propre ligne (brut 0, net négatif).
    for (const line of assets) {
      line.gross = line.amount;
      line.depreciation = 0;
    }
    const abnormalContraAccounts: AnnualStatementAbnormalContraAccount[] = [];
    for (const contra of contraAssets) {
      if (contra.amount < 0) {
        abnormalContraAccounts.push({
          accountId: contra.accountId,
          code: contra.code,
          label: contra.label,
          debitBalance: fromCents(-contra.amount),
        });
      }
      const prefix = correctedPrefix(contra.code);
      const targets = prefix
        ? assets.filter(
            (line) => !isContraAsset(line.code) && line.code.trim().startsWith(prefix) && (line.gross ?? 0) > 0
          )
        : [];
      const shares = splitByGross(contra.amount, targets.map((line) => line.gross ?? 0));
      if (shares) {
        // Plusieurs sous-comptes (213100, 213110) : répartition au prorata du
        // brut, au centime près, total exact (relecture du 16/12/2026, m1).
        targets.forEach((target, index) => {
          target.depreciation = (target.depreciation ?? 0) + shares[index];
          target.amount = (target.gross ?? 0) - target.depreciation;
          target.depreciationAccounts = [...(target.depreciationAccounts ?? []), contra.code];
        });
      } else {
        assets.push({ ...contra, gross: 0, depreciation: contra.amount, amount: -contra.amount });
      }
    }
    assets.sort((a, b) => a.code.localeCompare(b.code));

    const sum = (items: CentsLine[], pick: (line: CentsLine) => number) =>
      items.reduce((total, line) => total + pick(line), 0);
    const totalCharges = sum(charges, (line) => line.amount);
    const totalProducts = sum(products, (line) => line.amount);
    const result = totalProducts - totalCharges;

    if (result >= 0) {
      liabilities.push({ accountId: "result", code: "120000", label: "Résultat de l'exercice", amount: result });
    } else {
      assets.push({
        accountId: "result",
        code: "129000",
        label: "Résultat de l'exercice",
        amount: -result,
        gross: -result,
        depreciation: 0,
      });
    }

    const openingCheck = await checkOpeningBalances(societyId, fiscalYear, lines);

    const totalGrossAssets = sum(assets, (line) => line.gross ?? line.amount);
    const totalDepreciation = sum(assets, (line) => line.depreciation ?? 0);
    const totalAssets = sum(assets, (line) => line.amount);
    const totalLiabilities = sum(liabilities, (line) => line.amount);

    return {
      success: true,
      data: {
        fiscalYear,
        balanceSheet: {
          assets: assets.map(toLine),
          liabilities: liabilities.map(toLine),
          totalGrossAssets: fromCents(totalGrossAssets),
          totalDepreciation: fromCents(totalDepreciation),
          totalAssets: fromCents(totalAssets),
          totalLiabilities: fromCents(totalLiabilities),
          result: fromCents(result),
          balanced: totalAssets === totalLiabilities,
          gap: fromCents(totalAssets - totalLiabilities),
          unclassified,
          abnormalContraAccounts,
          openingCheck,
        },
        incomeStatement: {
          charges: charges.map(toLine),
          products: products.map(toLine),
          totalCharges: fromCents(totalCharges),
          totalProducts: fromCents(totalProducts),
          result: fromCents(result),
        },
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getAnnualStatements]", error);
    return { success: false, error: "Erreur lors du calcul des états annuels" };
  }
}
