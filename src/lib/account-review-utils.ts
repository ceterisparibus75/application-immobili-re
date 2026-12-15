// Logique pure du tableau de révision des comptes (partagée par l'action serveur et la page).

export type AccountReviewStatus = "TODO" | "IN_PROGRESS" | "JUSTIFIED" | "REVIEWED" | "ISSUE";

export type AccountReviewCycle =
  | "Trésorerie"
  | "Tiers"
  | "TVA"
  | "Immobilisations"
  | "Produits"
  | "Charges"
  | "Autres";

/**
 * État d'une révision validée (A161) : `CURRENT` = mouvements identiques à ceux validés,
 * `MOVEMENTS_CHANGED` = mouvements modifiés depuis la validation, `NO_FINGERPRINT` = validation
 * antérieure au contrôle (à revalider). `null` pour un compte non validé.
 */
export type AccountReviewFreshness = "CURRENT" | "MOVEMENTS_CHANGED" | "NO_FINGERPRINT";

export type AccountReviewRow = {
  accountId: string;
  code: string;
  label: string;
  classe: string;
  cycle: AccountReviewCycle;
  totalDebit: number;
  totalCredit: number;
  balance: number;
  lineCount: number;
  /** Condensé des mouvements affichés : renvoyé à la validation pour refuser un compte modifié entre-temps. */
  movementsHash: string;
  status: AccountReviewStatus;
  note: string | null;
  reviewedAt: Date | null;
  reviewedById: string | null;
  freshness: AccountReviewFreshness | null;
};

/** Champs d'une révision renvoyés après un enregistrement (A164). */
export type AccountReviewUpdate = Pick<
  AccountReviewRow,
  "accountId" | "status" | "note" | "reviewedAt" | "reviewedById" | "freshness"
>;

export type AccountReviewStats = {
  total: number;
  todo: number;
  inProgress: number;
  justified: number;
  /** Comptes validés dont les mouvements n'ont pas changé depuis. */
  reviewed: number;
  /** Comptes validés à revoir : mouvements modifiés depuis la validation ou validation sans empreinte. */
  toRevisit: number;
  issue: number;
  completionRate: number;
};

export type AccountReviewBoard = {
  fiscalYearId: string;
  fiscalYearClosed: boolean;
  rows: AccountReviewRow[];
  stats: AccountReviewStats;
  cycleStats: Array<{ cycle: AccountReviewCycle } & AccountReviewStats>;
  cycleChecklist: Array<{
    cycle: AccountReviewCycle;
    status: AccountReviewStatus;
    items: string[];
  }>;
};

export function getAccountReviewCycle(code: string): AccountReviewCycle {
  if (code.startsWith("512") || code.startsWith("53")) return "Trésorerie";
  if (code.startsWith("445")) return "TVA";
  if (code.startsWith("4")) return "Tiers";
  if (code.startsWith("2")) return "Immobilisations";
  if (code.startsWith("7")) return "Produits";
  if (code.startsWith("6")) return "Charges";
  return "Autres";
}

/** Une révision ne compte comme faite que si elle est validée ET que ses mouvements n'ont pas changé. */
export function isReviewCurrent(row: Pick<AccountReviewRow, "status" | "freshness">): boolean {
  return row.status === "REVIEWED" && row.freshness === "CURRENT";
}

export function isReviewToRevisit(row: Pick<AccountReviewRow, "status" | "freshness">): boolean {
  return row.status === "REVIEWED" && row.freshness !== "CURRENT";
}

export function buildAccountReviewStats(rows: AccountReviewRow[]): AccountReviewStats {
  const total = rows.length;
  const reviewed = rows.filter(isReviewCurrent).length;
  return {
    total,
    todo: rows.filter((row) => row.status === "TODO").length,
    inProgress: rows.filter((row) => row.status === "IN_PROGRESS").length,
    justified: rows.filter((row) => row.status === "JUSTIFIED").length,
    reviewed,
    toRevisit: rows.filter(isReviewToRevisit).length,
    issue: rows.filter((row) => row.status === "ISSUE").length,
    completionRate: total > 0 ? Math.round((reviewed / total) * 100) : 0,
  };
}

const CYCLE_ORDER: AccountReviewCycle[] = ["Trésorerie", "Tiers", "TVA", "Immobilisations", "Produits", "Charges", "Autres"];

const CYCLE_CHECKLIST_ITEMS: Record<AccountReviewCycle, string[]> = {
  Trésorerie: ["Rapprochements bancaires contrôlés", "Soldes banque et caisse justifiés"],
  Tiers: ["Comptes tiers lettrés ou justifiés", "Balances âgées et points ouverts revus"],
  TVA: ["TVA collectée et déductible cadrée", "Déclarations TVA rapprochées de la comptabilité"],
  Immobilisations: ["Acquisitions et cessions justifiées", "Amortissements et valeur nette contrôlés"],
  Produits: ["Loyers, refacturations et avoirs cadrés", "Factures et quittances rapprochées"],
  Charges: ["Charges récupérables et non récupérables contrôlées", "Justificatifs fournisseurs liés aux écritures"],
  Autres: ["Comptes résiduels analysés et justifiés"],
};

/** Statut retenu pour la synthèse : une validation à revoir compte « en cours ». */
function effectiveStatus(row: AccountReviewRow): AccountReviewStatus {
  return isReviewToRevisit(row) ? "IN_PROGRESS" : row.status;
}

function getCycleStatus(rows: AccountReviewRow[]): AccountReviewStatus {
  const statuses = rows.map(effectiveStatus);
  if (statuses.some((status) => status === "ISSUE")) return "ISSUE";
  if (statuses.length > 0 && statuses.every((status) => status === "REVIEWED")) return "REVIEWED";
  if (statuses.length > 0 && statuses.every((status) => status === "JUSTIFIED" || status === "REVIEWED")) return "JUSTIFIED";
  if (statuses.some((status) => status === "IN_PROGRESS" || status === "JUSTIFIED" || status === "REVIEWED")) return "IN_PROGRESS";
  return "TODO";
}

/** Recalcule statistiques, cycles et checklist à partir des lignes. */
export function buildAccountReviewBoard(
  fiscalYearId: string,
  fiscalYearClosed: boolean,
  rows: AccountReviewRow[],
): AccountReviewBoard {
  const cycleStats = CYCLE_ORDER
    .map((cycle) => ({ cycle, ...buildAccountReviewStats(rows.filter((row) => row.cycle === cycle)) }))
    .filter((row) => row.total > 0);
  const cycles = [...new Set(rows.map((row) => row.cycle))];
  const cycleChecklist = cycles.map((cycle) => ({
    cycle,
    status: getCycleStatus(rows.filter((row) => row.cycle === cycle)),
    items: CYCLE_CHECKLIST_ITEMS[cycle],
  }));
  return {
    fiscalYearId,
    fiscalYearClosed,
    rows,
    stats: buildAccountReviewStats(rows),
    cycleStats,
    cycleChecklist,
  };
}

/**
 * Applique un enregistrement à la seule ligne concernée et recalcule les synthèses (A164) :
 * les autres lignes restent identiques (même objet).
 */
export function applyAccountReviewUpdate(
  board: AccountReviewBoard,
  update: AccountReviewUpdate,
): AccountReviewBoard {
  const rows = board.rows.map((row) => (row.accountId === update.accountId ? { ...row, ...update } : row));
  return buildAccountReviewBoard(board.fiscalYearId, board.fiscalYearClosed, rows);
}

/**
 * Notes saisies après un enregistrement (A164) : seule la note du compte enregistré prend la
 * valeur retenue par le serveur ; les observations en cours des autres comptes sont conservées.
 */
export function mergeSavedNote(
  notes: Record<string, string>,
  update: Pick<AccountReviewUpdate, "accountId" | "note">,
): Record<string, string> {
  return { ...notes, [update.accountId]: update.note ?? "" };
}

export function filterAccountReviewRows(
  rows: AccountReviewRow[],
  showEmptyAccounts: boolean,
  cycle?: string
): AccountReviewRow[] {
  const cycleRows = cycle && cycle !== "all"
    ? rows.filter((row) => row.cycle === cycle)
    : rows;

  if (showEmptyAccounts) return cycleRows;

  return cycleRows.filter((row) =>
    Math.abs(row.totalDebit) > 0.01 || Math.abs(row.totalCredit) > 0.01
  );
}
