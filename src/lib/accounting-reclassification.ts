import type { Prisma } from "@/generated/prisma/client";
import {
  classifyInvoiceLine,
  findNatureAccountCode,
  invoiceLineOrientation,
  type InvoiceLineNature,
} from "@/lib/accounting-automation";
import { isDateInFiscalYear, toAccountingDateKey } from "@/lib/accounting-dates";

/**
 * Reclassement des produits passés à tort en 706100 avant la ventilation par
 * nature du 14/12/2026 (décision de l'utilisateur du 14/12/2026).
 *
 * Module sans contrôle d'accès (jamais « use server ») : l'action
 * `src/actions/accounting-reclassification.ts` contrôle la société et le rôle.
 */

export const RECLASSIFICATION_SOURCE_ACCOUNT = "706100";
export const RECLASSIFICATION_LABEL =
  "Reclassement des produits par nature — factures antérieures au 14/12/2026";

/**
 * Borne annoncée (bouton, aide, CLAUDE.md) : seules les factures datées
 * AVANT le 14/12/2026, en jour civil de Paris, sont reclassées (A141, audit
 * Codex du 15/12/2026). Les factures du 14/12/2026 et après ont été
 * comptabilisées avec la ventilation par nature.
 */
export const RECLASSIFICATION_CUTOFF_DAY = "2026-12-14";

export function isBeforeReclassificationCutoff(issueDate: Date | null | undefined): boolean {
  if (!issueDate) return false;
  return toAccountingDateKey(issueDate) < RECLASSIFICATION_CUTOFF_DAY;
}

export function reclassificationReference(societyId: string): string {
  return `reclassement-produits:2026-12-14:${societyId}`;
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

export type ReclassificationFiscalYear = {
  id: string;
  year: number;
  startDate: Date;
  endDate: Date;
  isClosed: boolean;
};

export type ReclassificationEntryInput = {
  entryId: string;
  fiscalYearId: string | null;
  entryDate: Date;
  status: string;
  invoice: {
    id: string;
    invoiceNumber: string | null;
    /** Date de la facture : la borne du 14/12/2026 s'y applique. */
    issueDate: Date | null;
    invoiceType: string;
    originInvoiceType: string | null;
    totalTTC: number;
    lease: { leaseType: string | null; destination: string | null } | null;
    lines: { label: string; totalHT: number; accountingAccountCode: string | null }[];
  };
  /** Lignes de l'écriture de vente, avec le code du compte mouvementé. */
  lines: { accountCode: string; label: string | null; debit: number; credit: number }[];
};

export type ReclassificationTarget = {
  nature: InvoiceLineNature;
  accountCode: string;
  accountLabel: string;
  /** > 0 : produit à sortir du 706100 (débit 706100 / crédit cible). */
  amount: number;
};

export type ReclassificationPlan = {
  fiscalYear: { id: string; year: number } | null;
  targets: ReclassificationTarget[];
  totalAmount: number;
  invoiceCount: number;
  invoices: { invoiceId: string; invoiceNumber: string | null; amount: number }[];
  /** Écritures écartées : exercice clôturé. */
  skippedClosedCount: number;
  /** Écritures écartées : autre exercice que celui de la date de l'OD. */
  skippedOtherYearCount: number;
  /** Écritures écartées : facture datée du 14/12/2026 ou après (A141). */
  skippedAfterCutoffCount: number;
  /**
   * Factures écartées en tout ou partie : plusieurs lignes de facture portent
   * le même libellé, l'écriture ne permet pas de savoir laquelle est au
   * 706100 (A139). À traiter à la main.
   */
  ambiguousInvoices: { invoiceId: string; invoiceNumber: string | null; labels: string[] }[];
};

function fiscalYearOf(
  entry: ReclassificationEntryInput,
  fiscalYears: ReclassificationFiscalYear[]
): ReclassificationFiscalYear | null {
  if (entry.fiscalYearId) {
    const byId = fiscalYears.find((fy) => fy.id === entry.fiscalYearId);
    if (byId) return byId;
  }
  return (
    fiscalYears.find((fy) => isDateInFiscalYear(entry.entryDate, fy)) ??
    null
  );
}

/**
 * Calcule, sans rien écrire, les montants à sortir du 706100 par compte cible.
 *
 * - Seul l'exercice OUVERT qui contient la date de l'OD est traité : une OD
 *   datée du jour ne peut corriger que le résultat de cet exercice. Les
 *   écritures d'un exercice clôturé (ou au statut CLOTUREE) et celles d'un
 *   autre exercice sont écartées et comptées.
 * - Une ligne de facture dont le compte a été saisi à la main
 *   (`accountingAccountCode`) n'est jamais reclassée.
 * - Le montant reclassé pour un libellé est plafonné à ce que l'écriture porte
 *   réellement au 706100 sous ce libellé (les lignes d'écriture reprennent le
 *   libellé de la ligne de facture) : une écriture déjà ventilée ne donne rien.
 * - Chaque ligne garde son signe, orientée comme à la comptabilisation
 *   (`invoiceLineOrientation`, A577) : une remise réduit le montant reclassé ;
 *   une ligne dont le sens au 706100 contredit ce signe n'est pas déplacée.
 * - Seules les factures datées avant le 14/12/2026 (jour civil de Paris) sont
 *   traitées (A141).
 * - Le rapprochement entre ligne d'écriture et ligne de facture se fait par
 *   libellé, faute d'identifiant de ligne de facture sur l'écriture : si
 *   plusieurs lignes de la facture portent le même libellé (par exemple l'une
 *   automatique, l'autre au compte saisi à la main), ce libellé est écarté et
 *   la facture signalée pour un traitement manuel — jamais de déplacement
 *   d'un montant affecté à la main (A139).
 */
export function computeRevenueReclassification(input: {
  entries: ReclassificationEntryInput[];
  fiscalYears: ReclassificationFiscalYear[];
  odDate: Date;
  targetAccounts: Record<InvoiceLineNature, { code: string; label: string }>;
}): ReclassificationPlan {
  const currentYear =
    input.fiscalYears.find(
      (fy) => !fy.isClosed && isDateInFiscalYear(input.odDate, fy)
    ) ?? null;

  const byAccount = new Map<string, ReclassificationTarget>();
  const invoices: ReclassificationPlan["invoices"] = [];
  let skippedClosedCount = 0;
  let skippedOtherYearCount = 0;
  let skippedAfterCutoffCount = 0;
  const ambiguousInvoices: ReclassificationPlan["ambiguousInvoices"] = [];

  for (const entry of input.entries) {
    const fy = fiscalYearOf(entry, input.fiscalYears);
    if (entry.status === "CLOTUREE" || fy?.isClosed) {
      skippedClosedCount += 1;
      continue;
    }
    if (!currentYear || !fy || fy.id !== currentYear.id) {
      skippedOtherYearCount += 1;
      continue;
    }
    if (!isBeforeReclassificationCutoff(entry.invoice.issueDate)) {
      skippedAfterCutoffCount += 1;
      continue;
    }

    // Montant au 706100 par libellé, en sens « produit » (crédit - débit).
    const availableByLabel = new Map<string, number>();
    for (const line of entry.lines) {
      if (line.accountCode !== RECLASSIFICATION_SOURCE_ACCOUNT) continue;
      const key = line.label ?? "";
      availableByLabel.set(key, roundCents((availableByLabel.get(key) ?? 0) + line.credit - line.debit));
    }
    if (availableByLabel.size === 0) continue;

    // Libellés portés par plusieurs lignes de la facture : rapprochement
    // impossible à coup sûr → écartés et signalés.
    const labelCounts = new Map<string, number>();
    for (const invoiceLine of entry.invoice.lines) {
      labelCounts.set(invoiceLine.label, (labelCounts.get(invoiceLine.label) ?? 0) + 1);
    }
    const ambiguousLabels = [...labelCounts.entries()]
      .filter(([label, count]) => count > 1 && (availableByLabel.get(label) ?? 0) !== 0)
      .map(([label]) => label)
      .sort();
    if (ambiguousLabels.length > 0) {
      ambiguousInvoices.push({
        invoiceId: entry.invoice.id,
        invoiceNumber: entry.invoice.invoiceNumber,
        labels: ambiguousLabels,
      });
    }

    // Même orientation qu'à la comptabilisation (A577, audit du 17/12/2026) :
    // le signe de chaque ligne est conservé. Une remise (ligne négative) est
    // au débit du 706100 ; elle suit le loyer vers le compte cible. Avant, la
    // valeur absolue la faisait écarter au contrôle de signe : 1 000 € étaient
    // reclassés pour 900 € nets et 100 € restaient au débit du 706100.
    const orientation = invoiceLineOrientation(entry.invoice);
    let invoiceAmount = 0;

    for (const invoiceLine of entry.invoice.lines) {
      if (invoiceLine.accountingAccountCode?.trim()) continue;
      if ((labelCounts.get(invoiceLine.label) ?? 0) > 1) continue;
      const nature = classifyInvoiceLine({
        label: invoiceLine.label,
        invoiceType: entry.invoice.invoiceType,
        originInvoiceType: entry.invoice.originInvoiceType,
        lease: entry.invoice.lease,
      });
      const target = input.targetAccounts[nature];
      if (!target || target.code === RECLASSIFICATION_SOURCE_ACCOUNT) continue;

      const available = availableByLabel.get(invoiceLine.label) ?? 0;
      const wanted = roundCents(invoiceLine.totalHT * orientation);
      if (available === 0 || wanted === 0 || Math.sign(available) !== Math.sign(wanted)) continue;
      const moved = Math.sign(wanted) * Math.min(Math.abs(wanted), Math.abs(available));
      availableByLabel.set(invoiceLine.label, roundCents(available - moved));

      const current = byAccount.get(target.code) ?? {
        nature,
        accountCode: target.code,
        accountLabel: target.label,
        amount: 0,
      };
      current.amount = roundCents(current.amount + moved);
      byAccount.set(target.code, current);
      invoiceAmount = roundCents(invoiceAmount + moved);
    }

    if (invoiceAmount !== 0) {
      invoices.push({
        invoiceId: entry.invoice.id,
        invoiceNumber: entry.invoice.invoiceNumber,
        amount: invoiceAmount,
      });
    }
  }

  const targets = [...byAccount.values()]
    .filter((target) => target.amount !== 0)
    .sort((a, b) => a.accountCode.localeCompare(b.accountCode));

  return {
    fiscalYear: currentYear ? { id: currentYear.id, year: currentYear.year } : null,
    targets,
    totalAmount: roundCents(targets.reduce((sum, target) => sum + target.amount, 0)),
    invoiceCount: invoices.length,
    invoices,
    skippedClosedCount,
    skippedOtherYearCount,
    skippedAfterCutoffCount,
    ambiguousInvoices,
  };
}

/**
 * Lignes de l'écriture OD : pour chaque compte cible, débit 706100 / crédit
 * cible (ou l'inverse si le solde reclassé est négatif, avoirs majoritaires).
 * Équilibrée par construction.
 */
export function buildReclassificationLines(
  targets: ReclassificationTarget[],
  sourceAccountId: string,
  targetAccountIds: Record<string, string>
): { accountId: string; debit: number; credit: number; label: string }[] {
  const lines: { accountId: string; debit: number; credit: number; label: string }[] = [];
  for (const target of targets) {
    const amount = roundCents(Math.abs(target.amount));
    if (amount === 0) continue;
    const accountId = targetAccountIds[target.accountCode];
    if (!accountId) throw new Error(`Compte ${target.accountCode} introuvable`);
    const outOf706 = target.amount > 0;
    lines.push({
      accountId: sourceAccountId,
      debit: outOf706 ? amount : 0,
      credit: outOf706 ? 0 : amount,
      label: `Reclassement vers ${target.accountCode}`,
    });
    lines.push({
      accountId,
      debit: outOf706 ? 0 : amount,
      credit: outOf706 ? amount : 0,
      label: `Reclassement depuis ${RECLASSIFICATION_SOURCE_ACCOUNT}`,
    });
  }
  return lines;
}

const NATURES: InvoiceLineNature[] = [
  "LOYER_HABITATION",
  "LOYER_COMMERCIAL",
  "LOYER_PARKING",
  "LOYER_DIVERS",
  "CHARGES",
  "DEPOT_GARANTIE",
];

type ReclassificationClient = Pick<
  Prisma.TransactionClient,
  "accountingAccount" | "fiscalYear" | "journalEntry" | "invoice"
>;

/** Charge les données d'une société (lecture seule) et calcule le plan. */
export async function loadRevenueReclassificationPlan(
  client: ReclassificationClient,
  societyId: string,
  odDate: Date
): Promise<ReclassificationPlan> {
  const [fiscalYears, entries] = await Promise.all([
    client.fiscalYear.findMany({
      where: { societyId },
      select: { id: true, year: true, startDate: true, endDate: true, isClosed: true },
    }),
    client.journalEntry.findMany({
      where: {
        societyId,
        reference: { startsWith: "invoice:", endsWith: ":validation" },
        lines: { some: { account: { code: RECLASSIFICATION_SOURCE_ACCOUNT } } },
      },
      select: {
        id: true,
        reference: true,
        fiscalYearId: true,
        entryDate: true,
        status: true,
        lines: {
          select: { label: true, debit: true, credit: true, account: { select: { code: true } } },
        },
      },
    }),
  ]);

  const invoiceIds = entries
    .map((entry) => entry.reference?.match(/^invoice:(.+):validation$/)?.[1])
    .filter((id): id is string => Boolean(id));

  const invoiceRows = invoiceIds.length
    ? await client.invoice.findMany({
        where: { societyId, id: { in: invoiceIds } },
        select: {
          id: true,
          invoiceNumber: true,
          issueDate: true,
          invoiceType: true,
          totalTTC: true,
          lease: { select: { leaseType: true, destination: true } },
          creditNoteFor: { select: { invoiceType: true } },
          lines: { select: { label: true, totalHT: true, accountingAccountCode: true } },
        },
      })
    : [];
  const invoiceById = new Map(invoiceRows.map((invoice) => [invoice.id, invoice]));

  const inputs: ReclassificationEntryInput[] = [];
  for (const entry of entries) {
    const invoiceId = entry.reference?.match(/^invoice:(.+):validation$/)?.[1];
    const invoice = invoiceId ? invoiceById.get(invoiceId) : undefined;
    if (!invoice) continue;
    inputs.push({
      entryId: entry.id,
      fiscalYearId: entry.fiscalYearId,
      entryDate: entry.entryDate,
      status: entry.status,
      invoice: {
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        issueDate: invoice.issueDate ?? null,
        invoiceType: invoice.invoiceType,
        originInvoiceType: invoice.creditNoteFor?.invoiceType ?? null,
        totalTTC: invoice.totalTTC,
        lease: invoice.lease ?? null,
        lines: invoice.lines,
      },
      lines: entry.lines.map((line) => ({
        accountCode: line.account.code,
        label: line.label,
        debit: line.debit,
        credit: line.credit,
      })),
    });
  }

  const targetAccounts = {} as Record<InvoiceLineNature, { code: string; label: string }>;
  for (const nature of NATURES) {
    const account = await findNatureAccountCode(client, societyId, nature);
    targetAccounts[nature] = { code: account.code, label: account.label };
  }

  return computeRevenueReclassification({ entries: inputs, fiscalYears, odDate, targetAccounts });
}
