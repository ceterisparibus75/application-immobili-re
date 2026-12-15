/**
 * Équilibre des groupes de lettrage — calculs purs, en centimes entiers
 * (audit Codex du 15/12/2026, A137 et contrôle de clôture).
 *
 * Aucune tolérance : un écart d'un centime est un écart. Les montants sont
 * stockés en Float ; chaque ligne est convertie en centimes AVANT la somme,
 * jamais la somme arrondie après coup.
 *
 * Module sans contrôle d'accès (jamais « use server »).
 */

export function toCents(value: number): number {
  return Math.round(value * 100);
}

export function centsToEuros(cents: number): number {
  return cents / 100;
}

/** Débit - crédit du groupe, en centimes (> 0 : excédent de débit). */
export function letteringImbalanceCents(lines: Array<{ debit: number; credit: number }>): number {
  let debit = 0;
  let credit = 0;
  for (const line of lines) {
    debit += toCents(line.debit);
    credit += toCents(line.credit);
  }
  return debit - credit;
}

/**
 * Référence normalisée de l'écriture d'écart d'un lettrage : c'est le lien
 * explicite entre le groupe (code) et son OD de régularisation (A135).
 */
export function letteringAdjustmentReference(code: string): string {
  return `lettering-imbalance:${code}`;
}

/** Référence de la contre-passation d'une écriture d'écart validée. */
export function letteringAdjustmentReversalReference(code: string): string {
  return `lettering-imbalance-reversal:${code}`;
}

export type UnbalancedLetteringGroup = {
  accountId: string;
  accountCode: string | null;
  letteringCode: string;
  lineCount: number;
  totalDebitCents: number;
  totalCreditCents: number;
  /** Débit - crédit, en centimes. */
  gapCents: number;
};

/**
 * Regroupe les lignes lettrées par compte ET par code et renvoie les groupes
 * dont la somme des débits diffère de la somme des crédits (au centime près).
 */
export function findUnbalancedLetteringGroups(
  lines: Array<{
    accountId: string;
    accountCode?: string | null;
    letteringCode: string | null;
    lettrage: string | null;
    debit: number;
    credit: number;
  }>
): UnbalancedLetteringGroup[] {
  const groups = new Map<string, UnbalancedLetteringGroup>();
  for (const line of lines) {
    const code = line.letteringCode ?? line.lettrage;
    if (!code) continue;
    const key = `${line.accountId}\u0000${code}`;
    const group = groups.get(key) ?? {
      accountId: line.accountId,
      accountCode: line.accountCode ?? null,
      letteringCode: code,
      lineCount: 0,
      totalDebitCents: 0,
      totalCreditCents: 0,
      gapCents: 0,
    };
    group.lineCount += 1;
    group.totalDebitCents += toCents(line.debit);
    group.totalCreditCents += toCents(line.credit);
    group.gapCents = group.totalDebitCents - group.totalCreditCents;
    groups.set(key, group);
  }
  return [...groups.values()]
    .filter((group) => group.gapCents !== 0)
    .sort(
      (a, b) =>
        (a.accountCode ?? "").localeCompare(b.accountCode ?? "") ||
        a.letteringCode.localeCompare(b.letteringCode)
    );
}

/** Message d'erreur commun : une ligne lettrée ne se modifie ni ne se supprime. */
export function letteredLinesMessage(codes: string[]): string {
  const unique = [...new Set(codes)].sort();
  if (unique.length === 1) {
    return `Une ligne de cette écriture est lettrée : délettrez d'abord le groupe ${unique[0]}.`;
  }
  return `Des lignes de cette écriture sont lettrées : délettrez d'abord les groupes ${unique.join(", ")}.`;
}
