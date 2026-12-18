// Types + helpers partagés — pas de "use server" (importé par les modules accounting-*).

import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { isZeroAmount, linesBalanceInCents, toCents } from "@/lib/money-cents";
import { fiscalYearDateRange, formatAccountingDate } from "@/lib/accounting-dates";
import { formatCurrency } from "@/lib/utils";
import { findNonCompliantEntries } from "@/lib/entry-integrity";
import { storedAccountType } from "@/lib/accounting-collective";
import {
  buildOpeningPlan,
  isSpecialClassAccount,
  listAccountsWithoutOpeningRule,
  type OpeningAccountBalance,
} from "@/lib/accounting-opening";

import {
  depreciationLinesInFiscalYearWhere,
  isServiceStartBeforeAcquisition,
  SERVICE_START_BEFORE_ACQUISITION_PLAN_PROCEDURE,
} from "@/lib/fixed-assets";
import {
  DEPRECIATION_LINE_TO_POST_WHERE,
  depreciationEntryDiffers,
  FIXED_ASSET_EXITED_STATUSES,
  MIN_POSTABLE_DEPRECIATION_AMOUNT,
} from "@/lib/fixed-asset-depreciation";
import type { CloseFinalizationStatus } from "@/lib/fiscal-year-close-finalize";
import {
  findUnbalancedLetteringGroups,
  type UnbalancedLetteringGroup,
} from "@/lib/lettering-balance";
import {
  emptyMovementFingerprint,
  loadAccountMovementFingerprints,
  reviewFreshness,
} from "@/lib/account-review-fingerprint";

// ─── Types ────────────────────────────────────────────────────────────────────

export type FiscalYearRow = {
  id: string;
  year: number;
  startDate: Date;
  endDate: Date;
  isClosed: boolean;
  closedBy: { firstName: string | null; name: string | null } | null;
  closedAt: Date | null;
  /** Exercice clos : état de finalisation (A296) ; null si ouvert ou illisible. */
  closeFinalization?: CloseFinalizationStatus | null;
};

export type AccountRow = {
  id: string;
  code: string;
  label: string;
  type: string;
};

export type FrequentAccountRow = AccountRow & {
  usageCount: number;
  lastUsedAt: Date;
};

export type AccountingDocumentOption = {
  id: string;
  fileName: string;
  category: string | null;
  createdAt: Date;
};

export type BalanceRow = {
  accountId: string;
  code: string;
  label: string;
  classe: string;
  totalDebit: number;
  totalCredit: number;
  soldeDebiteur: number;
  soldeCrediteur: number;
};

export type GrandLivreRow = {
  id: string;
  accountId: string;
  date: Date;
  piece: string | null;
  journalType: string;
  label: string;
  debit: number;
  credit: number;
  solde: number;
  lettrage: string | null;
  status: string;
  accountCode: string;
  accountLabel: string;
};

export type FiscalYearCloseCheck = {
  key:
    | "drafts"
    | "outOfYear"
    | "balance"
    | "entries"
    | "reviews"
    | "lettering"
    | "letteringBalance"
    | "depreciation"
    | "depreciationPosting"
    | "openingRule"
    | "specialAccounts";
  label: string;
  status: "PASS" | "BLOCKING" | "WARNING";
  detail: string;
  /** Liens vers les éléments à traiter (fiches d'immobilisation…). */
  links?: Array<{ href: string; label: string }>;
};

export type FiscalYearCloseChecklist = {
  fiscalYearId: string;
  year: number;
  isClosed: boolean;
  canClose: boolean;
  totalDebit: number;
  totalCredit: number;
  draftCount: number;
  movedAccountCount: number;
  reviewedAccountCount: number;
  /** Comptes validés dont les mouvements ont changé depuis la validation (A161). */
  staleReviewCount: number;
  issueCount: number;
  unletteredTiersCount: number;
  /**
   * Écritures non conformes une à une (A294) : déséquilibrées au centime, sans
   * lignes, montant négatif, ligne débit + crédit ou sans montant. Bloquant :
   * elles bloqueraient l'export FEC de l'exercice clos.
   */
  nonCompliantEntries: NonCompliantEntry[];
  /**
   * Écritures hors exercice (A3) : rattachées à l'exercice mais datées en
   * dehors, ou datées dans l'exercice mais rattachées à un autre. Bloquant.
   */
  outOfYearEntryCount: number;
  /** Groupes de lettrage dont les débits ≠ les crédits (centimes entiers). */
  unbalancedLetteringGroups: UnbalancedLetteringGroup[];
  unpostedDepreciations: number;
  checks: FiscalYearCloseCheck[];
};

export type NonCompliantEntry = {
  entryId: string;
  piece: string | null;
  label: string | null;
  entryDate: Date | null;
  problems: string[];
};

export type OpeningEntryLine = {
  accountId: string;
  debit: number;
  credit: number;
  label: string;
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

export function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

export function validateDebitCreditLines(lines: Array<{ debit: number; credit: number }>): string | null {
  const invalidLine = lines.find((line) => {
    // Centimes entiers, sans tolérance (A106) : une ligne de 0,01 € compte.
    const hasDebit = !isZeroAmount(line.debit);
    const hasCredit = !isZeroAmount(line.credit);
    return hasDebit === hasCredit;
  });
  return invalidLine ? "Chaque ligne doit renseigner un débit ou un crédit, pas les deux" : null;
}

export async function ensureAccountingAccount(
  societyId: string,
  code: string,
  label: string,
  type: string
): Promise<{ id: string }> {
  return prisma.accountingAccount.upsert({
    where: { societyId_code: { societyId, code } },
    update: { isActive: true },
    // Classe = premier chiffre du numéro (décision du 17/12/2026).
    create: { societyId, code, label, type: storedAccountType(code, type).type, isActive: true },
    select: { id: true },
  });
}

export async function resolveJournalEntryDocument(
  societyId: string,
  documentId: string | null | undefined
): Promise<{ document: { id: string; fileName: string } | null; error?: string }> {
  if (!documentId) return { document: null };

  const document = await prisma.document.findFirst({
    where: { id: documentId, societyId, deletedAt: null },
    select: { id: true, fileName: true },
  });
  if (!document) return { document: null, error: "Document introuvable dans la GED" };
  return { document };
}

/**
 * Liste de contrôle de clôture. `db` : client Prisma, ou client de transaction
 * pour la recalculer sous le verrou de l'exercice au moment de clôturer
 * (`closeFiscalYear`) — une révision modifiée entre l'affichage et la clôture
 * est alors vue.
 */
export async function buildFiscalYearCloseChecklist(
  societyId: string,
  fiscalYearId: string,
  db: Prisma.TransactionClient = prisma
): Promise<FiscalYearCloseChecklist | null> {
  const fy = await db.fiscalYear.findFirst({
    where: { id: fiscalYearId, societyId },
    select: { id: true, year: true, isClosed: true, startDate: true, endDate: true },
  });
  if (!fy) return null;

  const drafts = await db.journalEntry.count({
    where: { societyId, fiscalYearId, status: "BROUILLON" },
  }) ?? 0;

  // Écritures hors exercice (A3) : l'ensemble lu par la numérotation et le FEC
  // (`fiscalYearId`) doit coïncider avec les dates de l'exercice.
  const yearRange = fiscalYearDateRange(fy);
  // Requêtes successives : `db` peut être le client d'une transaction
  // interactive (une seule connexion), jamais de Promise.all (relecture R17).
  const datedOutside = await db.journalEntry.count({ where: { societyId, fiscalYearId, NOT: { entryDate: yearRange } } });
  const attachedElsewhere = await db.journalEntry.count({
    where: { societyId, entryDate: yearRange, fiscalYearId: { not: fiscalYearId } },
  });
  const outOfYearEntryCount = (datedOutside ?? 0) + (attachedElsewhere ?? 0);

  const lines = await db.journalEntryLine.findMany({
    where: { journalEntry: { societyId, fiscalYearId } },
    select: { debit: true, credit: true, accountId: true, journalEntryId: true },
  }) ?? [];
  const totalDebit = roundCents(lines.reduce((sum, line) => sum + line.debit, 0));
  const totalCredit = roundCents(lines.reduce((sum, line) => sum + line.credit, 0));
  // Comparaison en centimes entiers, sans tolérance (A106) : 10,00 € au débit
  // et 10,01 € au crédit bloquent la clôture.
  const isBalanced = linesBalanceInCents(lines);

  // Contrôle écriture par écriture (A294) : deux écritures déséquilibrées en
  // sens inverse (100 / 105 et 205 / 200) se compensent dans le total
  // ci-dessus ; chacune bloquerait pourtant le FEC. Même règle que la
  // validation et l'export (entry-integrity, centimes entiers).
  const entriesWithoutLines = (await db.journalEntry.findMany({
    where: { societyId, fiscalYearId, lines: { none: {} } },
    select: { id: true },
  })) ?? [];
  const integrityIssues = findNonCompliantEntries(
    entriesWithoutLines.map((entry) => entry.id),
    lines.filter((line) => typeof line.journalEntryId === "string")
  );
  const shownIssues = integrityIssues.slice(0, NON_COMPLIANT_ENTRIES_SHOWN);
  const issueDetails = shownIssues.length > 0
    ? (await db.journalEntry.findMany({
        where: { societyId, id: { in: shownIssues.map((issue) => issue.entryId) } },
        select: { id: true, piece: true, label: true, entryDate: true },
      })) ?? []
    : [];
  const detailById = new Map(issueDetails.map((entry) => [entry.id, entry]));
  const nonCompliantEntries: NonCompliantEntry[] = integrityIssues.map((issue) => {
    const detail = detailById.get(issue.entryId);
    return {
      entryId: issue.entryId,
      piece: detail?.piece ?? null,
      label: detail?.label ?? null,
      entryDate: detail?.entryDate ?? null,
      problems: issue.problems,
    };
  });

  const accountIds = [...new Set(lines.map((line) => line.accountId))];
  let reviewedCount = 0;
  let staleReviewCount = 0;
  let issueCount = 0;
  if (accountIds.length > 0) {
    // Une révision validée ne compte que si les mouvements du compte sont ceux validés (A161) :
    // empreinte mémorisée à la validation comparée aux mouvements actuels.
    const validatedReviews = await db.accountReview.findMany({
      where: {
        societyId,
        fiscalYearId,
        accountId: { in: accountIds },
        status: "REVIEWED",
      },
      select: { accountId: true, reviewedFingerprint: true },
    }) ?? [];
    const currentFingerprints = await loadAccountMovementFingerprints(
      db,
      societyId,
      fy,
      validatedReviews.map((review) => review.accountId),
    );
    for (const review of validatedReviews) {
      const current = currentFingerprints.get(review.accountId) ?? emptyMovementFingerprint();
      if (reviewFreshness(review.reviewedFingerprint, current) === "CURRENT") reviewedCount += 1;
      else staleReviewCount += 1;
    }
    issueCount = await db.accountReview.count({
      where: {
        societyId,
        fiscalYearId,
        accountId: { in: accountIds },
        status: "ISSUE",
      },
    }) ?? 0;
  }

  const unreviewedCount = Math.max(accountIds.length - reviewedCount, 0);

  // Lettrage des comptes tiers (classe 4) — lignes mouvementées non lettrées
  const unletteredTiersCount = await db.journalEntryLine.count({
    where: {
      account: { societyId, code: { startsWith: "4" } },
      journalEntry: { societyId, fiscalYearId },
      AND: [
        { letteringCode: null },
        { lettrage: null },
      ],
      OR: [
        { debit: { gt: 0 } },
        { credit: { gt: 0 } },
      ],
    },
  }) ?? 0;

  // Équilibre de chaque groupe de lettrage touchant l'exercice (audit Codex du
  // 15/12/2026) : la présence d'un code ne suffit pas, la somme des débits doit
  // égaler celle des crédits, en centimes entiers, par compte et par code. Un
  // groupe peut couvrir plusieurs exercices : toutes ses lignes sont relues.
  const unbalancedLetteringGroups = await findUnbalancedLetteringGroupsForFiscalYear(
    societyId,
    fiscalYearId,
    db
  );

  // Amortissements de l'exercice RÉEL (A365) : dotations dont l'écriture tombe
  // dans l'exercice, c'est-à-dire dont le jour de fin de période y appartient
  // — la règle de la génération (`depreciationEntryDate` puis
  // `fiscalYearCoversDateWhere`). Filtrer le début de période ignorait, pour
  // un exercice du 01/07 au 30/06, la dotation civile qui s'y rattache.
  const depreciationPeriodWhere = depreciationLinesInFiscalYearWhere(fy);
  // Actifs sortis (cédés, mis au rebut, archivés) exclus des deux comptages
  // (relecture A366) : leur génération est refusée, ils bloquaient la clôture
  // sans issue. Ils font l'objet d'un avertissement séparé.
  const activeAssetWhere = { societyId, status: { notIn: [...FIXED_ASSET_EXITED_STATUSES] } };

  // Plans enregistrés avec une mise en service antérieure à l'acquisition
  // (relecture R13 de l'audit A554) : la génération et la sortie sont
  // refusées, leurs dotations « à poster » (et « POSTED » sans écriture)
  // bloquaient la clôture sans issue. Choix prudent : elles sortent des deux
  // comptages et font l'objet d'un avertissement « à régulariser » qui nomme
  // les immobilisations — aucune dotation n'est passée, abandonnée ni modifiée
  // d'office, la régularisation se fait avec l'expert-comptable. Comparaison
  // au jour civil (`isServiceStartBeforeAcquisition`), d'où la lecture des
  // seules immobilisations ayant une dotation à poster dans l'exercice.
  const assetsWithLinesToPost = (await db.fixedAsset.findMany({
    where: {
      ...activeAssetWhere,
      depreciationLines: { some: { ...DEPRECIATION_LINE_TO_POST_WHERE, ...depreciationPeriodWhere } },
    },
    select: { id: true, name: true, acquisitionDate: true, serviceStartDate: true },
    orderBy: { name: "asc" },
  })) ?? [];
  const invertedPlanAssets = assetsWithLinesToPost.filter(
    (asset) => asset.acquisitionDate instanceof Date
      && asset.serviceStartDate instanceof Date
      && isServiceStartBeforeAcquisition(asset)
  );
  const invertedPlanAssetIds = invertedPlanAssets.map((asset) => asset.id);
  const postableAssetWhere = invertedPlanAssetIds.length > 0
    ? { ...activeAssetWhere, id: { notIn: invertedPlanAssetIds } }
    : activeAssetWhere;

  // Montant d'au moins 1 centime (relecture R15, règle des centimes R17) : une
  // dotation de 0 centime ou négative est refusée par la génération
  // (écriture vide) ; elle ne peut pas être exigée. Contrôle en lecture seule :
  // scripts/20261217_controle_dotations_montant_nul.sql.
  const unpostedDepreciations = await db.fixedAssetDepreciationLine.count({
    where: {
      status: "PLANNED",
      amount: { gte: MIN_POSTABLE_DEPRECIATION_AMOUNT },
      fixedAsset: postableAssetWhere,
      ...depreciationPeriodWhere,
    },
  }) ?? 0;

  // Dotations « POSTED » dont l'écriture n'existe plus (A118 : écriture
  // supprimée avant le correctif). La charge manque dans les comptes : la
  // clôture est bloquée tant qu'elles ne sont pas régénérées.
  const orphanDepreciations = await db.fixedAssetDepreciationLine.count({
    where: {
      status: "POSTED",
      journalEntryId: null,
      amount: { gte: MIN_POSTABLE_DEPRECIATION_AMOUNT }, // régénération refusée sinon (relecture R15)
      fixedAsset: postableAssetWhere,
      ...depreciationPeriodWhere,
    },
  }) ?? 0;

  // Comptes que la génération des à-nouveaux refusera (relecture A560) :
  // même lecture (lignes datées dans l'exercice) et même règle
  // (`buildOpeningPlan`) que `generateOpeningEntries`, pour les traiter AVANT
  // la clôture — après, un auxiliaire ne se solde plus dans l'exercice.
  // Avertissement seulement : la clôture reste possible.
  // Soldes agrégés par la base (groupBy, relecture R15), puis fiches des
  // seuls comptes non soldés.
  const reportSums = (await db.journalEntryLine.groupBy({
    by: ["accountId"],
    where: { account: { societyId }, journalEntry: { entryDate: yearRange } },
    _sum: { debit: true, credit: true },
  })) ?? [];
  const nonZeroSums = reportSums
    .map((row) => ({ accountId: row.accountId, balanceCents: toCents(row._sum.debit ?? 0) - toCents(row._sum.credit ?? 0) }))
    .filter((row) => row.balanceCents !== 0);
  const reportAccounts = nonZeroSums.length > 0
    ? (await db.accountingAccount.findMany({
        where: { societyId, id: { in: nonZeroSums.map((row) => row.accountId) } },
        select: { id: true, code: true, label: true, type: true, accountType: true, collectiveAccountCode: true },
      })) ?? []
    : [];
  const accountById = new Map(reportAccounts.map((account) => [account.id, account]));
  const reportBalances: OpeningAccountBalance[] = [];
  for (const row of nonZeroSums) {
    const account = accountById.get(row.accountId);
    if (!account) continue;
    reportBalances.push({
      accountId: account.id,
      code: account.code,
      label: account.label,
      type: account.type,
      accountType: account.accountType ?? null,
      collectiveAccountCode: account.collectiveAccountCode ?? null,
      balanceCents: row.balanceCents,
    });
  }
  const withoutRule = buildOpeningPlan(reportBalances).withoutRule;
  // Classes 8 et 9 non soldées : clôture BLOQUÉE (décision du 17/12/2026,
  // « Avertir avant clôture ») ; les autres (auxiliaires sans collectif) :
  // avertissement.
  const specialAccounts = withoutRule.filter((account) => isSpecialClassAccount(account.code));
  const withoutOpeningRule = withoutRule.filter((account) => !isSpecialClassAccount(account.code));

  // Deux comptages distincts (relecture R14) : dotations prévues, et
  // dotations « POSTED » dont l'écriture n'existe plus.
  const invertedPlanWhere = { societyId, id: { in: invertedPlanAssetIds } };
  // Appels séquentiels (relecture R17) : la liste est relue dans la
  // transaction de clôture, dont le client n'exécute qu'une requête à la fois.
  let invertedPlanPlanned = 0;
  let invertedPlanOrphans = 0;
  if (invertedPlanAssetIds.length > 0) {
    invertedPlanPlanned = await db.fixedAssetDepreciationLine.count({
      where: { status: "PLANNED", fixedAsset: invertedPlanWhere, ...depreciationPeriodWhere },
    }) ?? 0;
    invertedPlanOrphans = await db.fixedAssetDepreciationLine.count({
      where: { status: "POSTED", journalEntryId: null, fixedAsset: invertedPlanWhere, ...depreciationPeriodWhere },
    }) ?? 0;
  }
  const invertedPlanDepreciations = (invertedPlanPlanned ?? 0) + (invertedPlanOrphans ?? 0);
  const invertedPlanParts = [
    (invertedPlanPlanned ?? 0) > 0 ? `${invertedPlanPlanned} dotation(s) prévue(s) non générée(s)` : null,
    (invertedPlanOrphans ?? 0) > 0 ? `${invertedPlanOrphans} dotation(s) marquée(s) comptabilisée(s) sans écriture` : null,
  ].filter(Boolean);

  // Décision du 17/12/2026 « Bloquer la clôture » : dotations CALCULÉES de
  // l'exercice (plans valides, actifs en service) non passées en écriture.
  // Montant en centimes entiers, regroupé par immobilisation pour les liens.
  const unpostedByAsset = new Map<string, { name: string; cents: number }>();
  if (unpostedDepreciations > 0) {
    const unpostedLines = (await db.fixedAssetDepreciationLine.findMany({
      where: { status: "PLANNED", amount: { gte: MIN_POSTABLE_DEPRECIATION_AMOUNT }, fixedAsset: postableAssetWhere, ...depreciationPeriodWhere },
      select: { amount: true, fixedAsset: { select: { id: true, name: true } } },
    })) ?? [];
    for (const line of unpostedLines) {
      const current = unpostedByAsset.get(line.fixedAsset.id) ?? { name: line.fixedAsset.name, cents: 0 };
      current.cents += Math.round(line.amount * 100);
      unpostedByAsset.set(line.fixedAsset.id, current);
    }
  }
  const unpostedCents = [...unpostedByAsset.values()].reduce((sum, asset) => sum + asset.cents, 0);

  // Dotations de l'exercice non passées sur un actif sorti : la génération est
  // refusée, la régularisation se fait avec l'expert-comptable. Avertissement.
  // Une sortie enregistrée par le parcours de sortie (16/12/2026) n'en laisse
  // aucune : la dotation de l'année est ramenée au prorata et comptabilisée,
  // les suivantes sont abandonnées (SKIPPED) — seules restent les sorties
  // antérieures au parcours (statut sans date de sortie).
  const exitedAssetDepreciations = await db.fixedAssetDepreciationLine.count({
    where: {
      fixedAsset: { societyId, status: { in: [...FIXED_ASSET_EXITED_STATUSES] } },
      OR: [{ status: "PLANNED" }, { status: "POSTED", journalEntryId: null }],
      ...depreciationPeriodWhere,
    },
  }) ?? 0;

  // Sorties enregistrées par le parcours de sortie dans l'exercice : dotation
  // jusqu'à la sortie comptabilisée par l'application (information).
  const regularizedDisposals = await db.fixedAsset.count({
    where: { societyId, disposalDate: depreciationPeriodWhere.periodEnd },
  }) ?? 0;

  // Rapprochement registre ↔ journal (A363) : dotations comptabilisées dans
  // l'exercice dont l'écriture ne porte plus le montant ou les comptes du plan
  // (écriture modifiée au journal avant le correctif). Avertissement : une
  // écriture validée ne se corrige que par une écriture de régularisation.
  const postedDepreciations = (await db.fixedAssetDepreciationLine.findMany({
    where: {
      status: "POSTED",
      fixedAsset: { societyId },
      journalEntry: { societyId, fiscalYearId },
    },
    select: {
      amount: true,
      fixedAsset: { select: { name: true, expenseAccountId: true, depreciationAccountId: true } },
      journalEntry: { select: { piece: true, lines: { select: { accountId: true, debit: true, credit: true } } } },
    },
  })) ?? [];
  const mismatchedDepreciations = postedDepreciations.filter((line) =>
    line.journalEntry && line.fixedAsset
      ? depreciationEntryDiffers(
          {
            amount: line.amount,
            expenseAccountId: line.fixedAsset.expenseAccountId,
            depreciationAccountId: line.fixedAsset.depreciationAccountId,
          },
          line.journalEntry.lines ?? []
        )
      : false
  );

  const checks: FiscalYearCloseCheck[] = [
    {
      key: "drafts",
      label: "Écritures validées",
      status: drafts === 0 ? "PASS" : "BLOCKING",
      detail: drafts === 0
        ? "Aucune écriture en brouillon"
        : `${drafts} écriture(s) en brouillon à valider avant la clôture`,
    },
    {
      key: "outOfYear",
      label: "Écritures hors exercice",
      status: outOfYearEntryCount === 0 ? "PASS" : "BLOCKING",
      detail: outOfYearEntryCount === 0
        ? "Toutes les écritures de l'exercice sont datées dans l'exercice"
        : `${outOfYearEntryCount} écriture(s) hors exercice (${datedOutside ?? 0} rattachée(s) à l'exercice mais datée(s) en dehors, ${attachedElsewhere ?? 0} datée(s) dans l'exercice mais rattachée(s) à un autre) : corrigez leur date ou leur exercice avant la clôture`,
    },
    {
      key: "balance",
      label: "Balance équilibrée",
      status: isBalanced ? "PASS" : "BLOCKING",
      detail: isBalanced
        ? `Débit ${totalDebit.toFixed(2)} € = crédit ${totalCredit.toFixed(2)} €`
        : `La balance n'est pas équilibrée (débit ${totalDebit.toFixed(2)} € ≠ crédit ${totalCredit.toFixed(2)} €)`,
    },
    {
      key: "entries",
      label: "Équilibre de chaque écriture",
      status: nonCompliantEntries.length === 0 ? "PASS" : "BLOCKING",
      detail: nonCompliantEntries.length === 0
        ? "Chaque écriture est équilibrée au centime et ses lignes sont conformes"
        : `${nonCompliantEntries.length} écriture(s) non conforme(s) : ${nonCompliantEntries
            .slice(0, NON_COMPLIANT_ENTRIES_SHOWN)
            .map(describeNonCompliantEntry)
            .join(" ; ")}${nonCompliantEntries.length > NON_COMPLIANT_ENTRIES_SHOWN ? " ; …" : ""} — corrigez ces écritures (contre-passation ou écriture rectificative) avant la clôture`,
    },
    {
      key: "reviews",
      label: "Révision des comptes",
      status: issueCount === 0 && unreviewedCount === 0 ? "PASS" : "BLOCKING",
      detail: issueCount > 0
        ? `${issueCount} compte(s) ont encore un point de révision ouvert`
        : staleReviewCount > 0
          ? `${staleReviewCount} compte(s) révisé(s) dont les mouvements ont changé depuis la révision : à revoir avant la clôture`
        : unreviewedCount > 0
          ? `${unreviewedCount} compte(s) mouvementé(s) restent à réviser avant la clôture`
          : accountIds.length === 0
            ? "Aucun compte mouvementé"
            : "Tous les comptes mouvementés sont revus",
    },
    {
      key: "lettering",
      label: "Lettrage des comptes tiers",
      status: unletteredTiersCount === 0 ? "PASS" : "BLOCKING",
      detail: unletteredTiersCount === 0
        ? "Toutes les lignes mouvementées des comptes de classe 4 sont lettrées"
        : `${unletteredTiersCount} ligne(s) de comptes tiers (classe 4) non lettrée(s) sur l'exercice`,
    },
    {
      key: "letteringBalance",
      label: "Équilibre des groupes de lettrage",
      status: unbalancedLetteringGroups.length === 0 ? "PASS" : "BLOCKING",
      detail: unbalancedLetteringGroups.length === 0
        ? "Chaque groupe de lettrage est équilibré (débits = crédits)"
        : `${unbalancedLetteringGroups.length} groupe(s) de lettrage déséquilibré(s) : ${unbalancedLetteringGroups
            .slice(0, 10)
            .map((group) => `${group.accountCode ? `${group.accountCode} ` : ""}${group.letteringCode} (écart ${formatCentsGap(group.gapCents)})`)
            .join(", ")}${unbalancedLetteringGroups.length > 10 ? "…" : ""} — délettrez puis relettrez ces groupes`,
    },
    {
      key: "depreciation",
      label: "Amortissements postés",
      status: orphanDepreciations > 0
        ? "BLOCKING"
        : mismatchedDepreciations.length === 0
            && exitedAssetDepreciations === 0
            && invertedPlanDepreciations === 0
          ? "PASS"
          : "WARNING",
      // Dotations calculées non passées : comptées par le point bloquant
      // « Dotations de l'exercice passées en écriture » (relecture R15 : plus
      // de redite ici).
      detail: (orphanDepreciations > 0
        ? `${orphanDepreciations} dotation(s) marquée(s) comptabilisée(s) sans écriture : régénérez-les via Immobilisations`
        : "Aucune dotation marquée comptabilisée sans écriture (les dotations à passer en écriture sont suivies au point « Dotations de l'exercice passées en écriture »)")
        + (mismatchedDepreciations.length > 0
          ? ` ; ${mismatchedDepreciations.length} écriture(s) de dotation ne correspondent plus au plan d'amortissement (${mismatchedDepreciations
              .slice(0, 10)
              .map((line) => `${line.journalEntry?.piece ?? "sans pièce"} — ${line.fixedAsset?.name ?? "immobilisation"}`)
              .join(", ")}${mismatchedDepreciations.length > 10 ? "…" : ""}) : supprimez le brouillon et régénérez la dotation, ou régularisez avec l'expert-comptable`
          : "")
        + (exitedAssetDepreciations > 0
          ? ` ; ${exitedAssetDepreciations} dotation(s) d'un actif sorti : dotation à régulariser avec l'expert-comptable (sortie enregistrée sans le parcours de sortie de la fiche)`
          : "")
        + (invertedPlanDepreciations > 0
          ? ` ; ${invertedPlanAssets
              .slice(0, 10)
              .map((asset) => asset.name)
              .join(", ")}${invertedPlanAssets.length > 10 ? "…" : ""} : ${invertedPlanParts.join(" et ")} — plan invalide, la date de mise en service précède la date d'acquisition : la dotation n'est pas calculable et la clôture ne peut donc pas l'exiger ; l'application ne génère ni dotation ni sortie pour ce plan. Marche à suivre : ${SERVICE_START_BEFORE_ACQUISITION_PLAN_PROCEDURE}`
          : "")
        + (regularizedDisposals > 0
          ? ` ; ${regularizedDisposals} sortie(s) d'immobilisation enregistrée(s) dans l'application : dotation jusqu'à la sortie comptabilisée`
          : ""),
      links: invertedPlanDepreciations > 0
        ? invertedPlanAssets.map((asset) => ({ href: `/comptabilite/immobilisations/${asset.id}`, label: asset.name }))
        : undefined,
    },
    // Décision du 17/12/2026 « Bloquer la clôture » (point ajouté à part).
    {
      key: "depreciationPosting",
      label: "Dotations de l'exercice passées en écriture",
      status: unpostedDepreciations > 0 ? "BLOCKING" : "PASS",
      detail: (unpostedDepreciations > 0
        ? `${unpostedDepreciations} dotation(s) calculée(s) de l'exercice non passée(s) en écriture (${formatCurrency(unpostedCents / 100)}) : générez-les depuis le registre des immobilisations (bouton « Générer ») avant la clôture`
        : "Toutes les dotations calculées de l'exercice sont passées en écriture")
        + (invertedPlanAssets.length > 0
          ? ` ; ${invertedPlanAssets.length} immobilisation(s) au plan invalide (mise en service antérieure à l'acquisition) signalée(s) à part : leur dotation n'est pas calculable, la clôture ne peut donc pas l'exiger (marche à suivre au point « Amortissements postés » et sur la fiche)`
          : ""),
      links: unpostedByAsset.size > 0
        ? [...unpostedByAsset.entries()].map(([id, asset]) => ({
            href: `/comptabilite/immobilisations/${id}`,
            label: `${asset.name} (${formatCurrency(asset.cents / 100)})`,
          }))
        : undefined,
    },
  ];

  checks.push({
    key: "openingRule",
    label: "Comptes reportables aux à-nouveaux",
    status: withoutOpeningRule.length === 0 ? "PASS" : "WARNING",
    detail: withoutOpeningRule.length === 0
      ? "Chaque compte non soldé a une règle de report aux à-nouveaux"
      : `${withoutOpeningRule.length} compte(s) non soldé(s) sans règle de report : ${listAccountsWithoutOpeningRule(withoutOpeningRule)}. ` +
        "Les à-nouveaux de l'exercice suivant seront refusés tant qu'ils ne sont pas rattachés à un compte collectif (Comptabilité › Plan comptable › « Compte collectif »)",
  });

  checks.push({
    key: "specialAccounts",
    label: "Comptes de classe 8 et 9 soldés",
    status: specialAccounts.length === 0 ? "PASS" : "BLOCKING",
    detail: specialAccounts.length === 0
      ? "Aucun compte de classe 8 ou 9 non soldé"
      : `${specialAccounts.length} compte(s) de classe 8 ou 9 non soldé(s) : ${listAccountsWithoutOpeningRule(specialAccounts)}. ` +
        "Ces comptes spéciaux ne sont pas repris aux à-nouveaux : soldez-les avant la clôture par une écriture de l'exercice (contre-passation de l'écriture qui les a mouvementés, ou écriture entre le compte d'engagement et sa contrepartie, par exemple 801000 et 809000), en accord avec votre expert-comptable",
  });

  const blockingChecks = checks.filter((check) => check.status === "BLOCKING");

  return {
    fiscalYearId: fy.id,
    year: fy.year,
    isClosed: fy.isClosed,
    canClose: !fy.isClosed && blockingChecks.length === 0,
    totalDebit,
    totalCredit,
    draftCount: drafts,
    movedAccountCount: accountIds.length,
    reviewedAccountCount: reviewedCount,
    staleReviewCount,
    issueCount,
    unletteredTiersCount,
    nonCompliantEntries,
    outOfYearEntryCount,
    unbalancedLetteringGroups,
    unpostedDepreciations,
    checks,
  };
}

const NON_COMPLIANT_ENTRIES_SHOWN = 10;

function describeNonCompliantEntry(entry: NonCompliantEntry): string {
  const name = entry.piece?.trim()
    ? `pièce ${entry.piece.trim()}`
    : entry.label?.trim()
      ? `« ${entry.label.trim()} »`
      : `écriture ${entry.entryId}`;
  const date = entry.entryDate ? ` du ${formatAccountingDate(entry.entryDate)}` : "";
  return `${name}${date} (${entry.problems.join(", ")})`;
}

function formatCentsGap(cents: number): string {
  const sign = cents > 0 ? "+" : "−";
  return `${sign}${(Math.abs(cents) / 100).toFixed(2).replace(".", ",")} €`;
}

/**
 * Groupes de lettrage déséquilibrés parmi ceux qui ont au moins une ligne dans
 * l'exercice. Clé du groupe : (compte, code).
 */
export async function findUnbalancedLetteringGroupsForFiscalYear(
  societyId: string,
  fiscalYearId: string,
  db: Prisma.TransactionClient = prisma
): Promise<UnbalancedLetteringGroup[]> {
  const inYear = (await db.journalEntryLine.findMany({
    where: {
      journalEntry: { societyId, fiscalYearId },
      OR: [{ letteringCode: { not: null } }, { lettrage: { not: null } }],
    },
    select: { accountId: true, letteringCode: true, lettrage: true },
  })) ?? [];
  const keys = new Set<string>();
  const codes = new Set<string>();
  for (const line of inYear) {
    const code = line.letteringCode ?? line.lettrage;
    if (!code) continue;
    keys.add(`${line.accountId}\u0000${code}`);
    codes.add(code);
  }
  if (codes.size === 0) return [];

  const groupLines = (await db.journalEntryLine.findMany({
    where: {
      journalEntry: { societyId },
      OR: [{ letteringCode: { in: [...codes] } }, { lettrage: { in: [...codes] } }],
    },
    select: {
      accountId: true,
      letteringCode: true,
      lettrage: true,
      debit: true,
      credit: true,
      account: { select: { code: true } },
    },
  })) ?? [];

  return findUnbalancedLetteringGroups(
    groupLines
      .filter((line) => keys.has(`${line.accountId}\u0000${line.letteringCode ?? line.lettrage}`))
      .map((line) => ({
        accountId: line.accountId,
        accountCode: line.account?.code ?? null,
        letteringCode: line.letteringCode,
        lettrage: line.lettrage,
        debit: line.debit,
        credit: line.credit,
      }))
  );
}
