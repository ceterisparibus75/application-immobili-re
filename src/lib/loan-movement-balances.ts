/**
 * Soldes successifs d'un compte courant d'associé (A79-A81, audit du 17/12/2026).
 *
 * Le solde d'un compte courant est la somme de ses mouvements : apports et
 * intérêts l'augmentent, retraits le diminuent. Le solde après chaque mouvement
 * (`balanceAfter`) se calcule en rejouant les mouvements dans l'ordre
 * chronologique : date du mouvement, puis date de création, puis identifiant
 * (ordre stable). Un mouvement antidaté décale donc tous les soldes postérieurs.
 *
 * Règle : aucun solde intermédiaire ni le solde final ne peut être négatif.
 */

export type LoanMovementKind = "APPORT" | "RETRAIT" | "INTERETS";

export type MovementForBalance = {
  id: string;
  date: Date;
  createdAt: Date;
  type: LoanMovementKind;
  amount: number;
};

export type ReplayedBalances = {
  /** Mouvements dans l'ordre chronologique, avec leur solde après mouvement. */
  rows: Array<MovementForBalance & { balanceAfter: number }>;
  /** Solde final du compte (0 sans mouvement). */
  finalBalance: number;
  /** Premier solde négatif rencontré (mouvement, date, solde), ou null. */
  firstNegative: { id: string; date: Date; balance: number } | null;
};

const roundCents = (value: number) => Math.round(value * 100) / 100;

export function compareMovements(a: MovementForBalance, b: MovementForBalance): number {
  const byDate = a.date.getTime() - b.date.getTime();
  if (byDate !== 0) return byDate;
  const byCreation = a.createdAt.getTime() - b.createdAt.getTime();
  if (byCreation !== 0) return byCreation;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function movementDelta(type: LoanMovementKind, amount: number): number {
  return type === "RETRAIT" ? -amount : amount;
}

/** Rejoue les mouvements (dans n'importe quel ordre en entrée) et calcule les soldes. */
export function replayMovementBalances(movements: MovementForBalance[]): ReplayedBalances {
  const sorted = [...movements].sort(compareMovements);
  let balance = 0;
  let firstNegative: ReplayedBalances["firstNegative"] = null;
  const rows = sorted.map((m) => {
    balance = roundCents(balance + movementDelta(m.type, m.amount));
    if (balance < 0 && !firstNegative) firstNegative = { id: m.id, date: m.date, balance };
    return { ...m, balanceAfter: balance };
  });
  return { rows, finalBalance: balance, firstNegative };
}

const eur = (value: number) =>
  new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(value);
const day = (date: Date) => date.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" });

/** Message français d'un solde négatif, préfixé selon l'opération refusée. */
export function negativeBalanceMessage(
  prefix: string,
  negative: { date: Date; balance: number },
): string {
  return `${prefix} : le solde du compte courant deviendrait négatif (${eur(negative.balance)} au ${day(negative.date)}).`;
}

/**
 * Premier solde que l'opération rend négatif, ou rend plus négatif qu'avant.
 *
 * Compare les soldes avant et après l'opération, mouvement par mouvement. Pour
 * un mouvement nouveau, la référence est le solde qui le précède. Un compte
 * déjà négatif avant l'opération (données anciennes) n'empêche donc pas un
 * apport qui le rétablit, mais toute baisse sous zéro est refusée.
 */
export function firstWorsenedNegative(
  before: ReplayedBalances,
  after: ReplayedBalances,
): { id: string; date: Date; balance: number } | null {
  const beforeById = new Map(before.rows.map((r) => [r.id, r.balanceAfter]));
  let previous = 0;
  for (const row of after.rows) {
    const reference = beforeById.get(row.id) ?? previous;
    previous = row.balanceAfter;
    if (row.balanceAfter < -0.005 && row.balanceAfter < reference - 0.005) {
      return { id: row.id, date: row.date, balance: row.balanceAfter };
    }
  }
  return null;
}

/** Premier solde que l'opération porte au-delà du plafond (ou plus au-delà qu'avant). */
export function firstWorsenedAboveCap(
  before: ReplayedBalances,
  after: ReplayedBalances,
  cap: number,
): { id: string; date: Date; balance: number } | null {
  const beforeById = new Map(before.rows.map((r) => [r.id, r.balanceAfter]));
  let previous = 0;
  for (const row of after.rows) {
    const reference = beforeById.get(row.id) ?? previous;
    previous = row.balanceAfter;
    if (row.balanceAfter > cap + 0.005 && row.balanceAfter > reference + 0.005) {
      return { id: row.id, date: row.date, balance: row.balanceAfter };
    }
  }
  return null;
}
