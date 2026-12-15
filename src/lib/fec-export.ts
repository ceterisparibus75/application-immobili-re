/**
 * Generateur FEC -- Fichier des Ecritures Comptables
 * Format DGFiP (article A.47 A-1 du Livre des Procedures Fiscales)
 * Separateur : tabulation, encodage UTF-8, CRLF
 */

import { prisma } from "@/lib/prisma";
import {
  ACCOUNTING_JOURNAL_LABELS,
  type CanonicalAccountingJournalType,
  getAccountingJournalTypeAliases,
  isAccountingJournalType,
  normalizeAccountingJournalType,
} from "@/lib/accounting-journals";
import type { JournalType } from "@/generated/prisma/client";
import {
  calendarYearDateRange,
  fiscalYearDateRange,
  formatFecDate,
  startOfAccountingDay,
  startOfNextAccountingDay,
} from "@/lib/accounting-dates";
import { formatFecEcritureNum } from "@/lib/fec-numbering";

const FEC_JOURNAL_CODES: Record<CanonicalAccountingJournalType, string> = {
  AN: "AN",
  AC: "AC",
  VT: "VT",
  BQUE: "BQ",
  OD: "OD",
  INV: "IN",
};

const FEC_HEADER = [
  "JournalCode", "JournalLib", "EcritureNum", "EcritureDate",
  "CompteNum", "CompteLib", "CompAuxNum", "CompAuxLib",
  "PieceRef", "PieceDate", "EcritureLib",
  "Debit", "Credit", "EcritureLet", "DateLet",
  "ValidDate", "Montantdevise", "Idevise",
].join("\t");

// Jour comptable Europe/Paris (AAAAMMJJ), identique au grand livre : les
// getters locaux d'un serveur UTC lisaient une écriture du 01/04 à 00:00 Paris
// « 20260331 » (A19, audit du 17/12/2026).
function fmtDate(d: Date): string {
  return formatFecDate(d);
}

function fmtAmount(n: number): string {
  // Arrete du 29/07/2013 : separateur decimal obligatoire = virgule
  return n.toFixed(2).replace(".", ",");
}

function sanitize(s: string): string {
  return s.replace(/[\t\r\n]/g, " ").trim();
}

/**
 * Code auxiliaire stable d'un locataire (CompAuxNum) : « LOC » + identifiant
 * du locataire en majuscules. L'identifiant est immuable et unique : le code ne
 * change jamais d'un export à l'autre et permet le lettrage par locataire du
 * compte collectif 411 (anomalie B12, audit du 14/12/2026).
 */
export function tenantAuxiliaryCode(tenantId: string): string {
  return `LOC${tenantId.toUpperCase()}`;
}

function tenantAuxiliaryLabel(tenant: {
  displayName: string | null;
  companyName: string | null;
  firstName: string | null;
  lastName: string | null;
}): string {
  return (
    tenant.displayName?.trim() ||
    tenant.companyName?.trim() ||
    `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim() ||
    "Locataire"
  );
}

const INVOICE_REFERENCE = /^invoice:([^:]+):validation$/;
const PAYMENT_REFERENCE = /^payment:(.+)$/;
export interface FecOptions {
  fiscalYearId?: string;
  year?: number;
  journalType?: JournalType;
  dateFrom?: Date;
  dateTo?: Date;
  validatedOnly?: boolean;
}

export interface FecAnomaly {
  entryId: string;
  piece: string | null;
  message: string;
  severity: "error" | "warning";
}

export interface FecStats {
  totalEntries: number;
  totalLines: number;
  totalDebit: number;
  totalCredit: number;
  balanced: boolean;
}

/**
 * Statut de la numerotation FEC (EcritureNum) de l'export :
 * - "definitive" : toutes les ecritures ont un fecEcritureNum persiste
 *   (exercice clos ou numerotation deja attribuee). Deux exports successifs
 *   produiront STRICTEMENT le meme fichier (CGI art. 54).
 * - "provisional" : au moins une ecriture n'a pas de fecEcritureNum ; les
 *   numeros sont alors calcules a la volee et l'ordre peut varier d'un
 *   export a l'autre si de nouvelles ecritures sont ajoutees.
 */
export type FecNumberingMode = "definitive" | "provisional";

export interface FecResult {
  content: string;
  lineCount: number;
  anomalies: FecAnomaly[];
  stats: FecStats;
  filename: string;
  numberingMode: FecNumberingMode;
}

export async function generateFec(
  societyId: string,
  options: FecOptions = {}
): Promise<FecResult> {
  const society = await prisma.society.findUnique({
    where: { id: societyId },
    select: { siret: true },
  });
  const rawSiret = society?.siret?.replace(/\s/g, "") ?? "";
  if (!rawSiret) {
    throw new Error(
      "Export FEC impossible : la société n'a pas de SIRET renseigné"
    );
  }
  const siren = rawSiret.slice(0, 9);

  // Recuperer l exercice fiscal si fiscalYearId est fourni
  let fiscalYear: { year: number; startDate: Date; endDate: Date } | null = null;
  if (options.fiscalYearId) {
    fiscalYear = await prisma.fiscalYear.findFirst({
      where: { id: options.fiscalYearId, societyId },
      select: { year: true, startDate: true, endDate: true },
    });
    if (!fiscalYear) {
      return {
        content: FEC_HEADER,
        lineCount: 0,
        anomalies: [
          {
            entryId: options.fiscalYearId,
            piece: null,
            message: "Exercice fiscal introuvable pour cette société",
            severity: "error",
          },
        ],
        stats: {
          totalEntries: 0,
          totalLines: 0,
          totalDebit: 0,
          totalCredit: 0,
          balanced: true,
        },
        filename: `${siren}FEC${fmtDate(new Date())}.txt`,
        numberingMode: "provisional",
      };
    }
  }

  const where: Record<string, unknown> = { societyId };

  if (options.validatedOnly) {
    where.isValidated = true;
  }

  // Bornes en jours comptables entiers (Europe/Paris), fin exclusive au
  // lendemain 00:00 : la journée de clôture est incluse en entier, même si la
  // date de fin d'exercice est stockée à minuit (A17, audit du 17/12/2026).
  if (fiscalYear) {
    where.entryDate = fiscalYearDateRange(fiscalYear);
  } else if (options.year) {
    where.entryDate = calendarYearDateRange(options.year);
  } else if (options.dateFrom || options.dateTo) {
    where.entryDate = {
      ...(options.dateFrom ? { gte: startOfAccountingDay(options.dateFrom) } : {}),
      ...(options.dateTo ? { lt: startOfNextAccountingDay(options.dateTo) } : {}),
    };
  }

  if (options.journalType) {
    where.journalType = isAccountingJournalType(options.journalType)
      ? { in: getAccountingJournalTypeAliases(options.journalType) }
      : options.journalType;
  }
  // Ordre : fecEcritureNum ASC en premier (nulls en dernier) pour respecter
  // l'ordre persiste quand les numeros sont attribues. Pour les ecritures non
  // numerotees, on retombe sur l'ordre naturel (entryDate puis createdAt), qui
  // est aussi l'ordre utilise par assignFecNumbersToFiscalYear — garantie que
  // l'ordre d'export reste coherent avec la future attribution de numeros.
  const entries = await prisma.journalEntry.findMany({
    where,
    include: {
      lines: {
        include: {
          account: { select: { code: true, label: true } },
          auxiliaryProprietaire: { select: { id: true, label: true } },
        },
      },
      bankTransaction: {
        select: {
          reconciliations: {
            select: { payment: { select: { invoice: { select: { tenantId: true } } } } },
          },
        },
      },
    },
    orderBy: [
      { fecEcritureNum: { sort: "asc", nulls: "last" } },
      { entryDate: "asc" },
      { createdAt: "asc" },
    ],
  });

  // Locataire de chaque écriture, pour les comptes auxiliaires des lignes 411 :
  // écriture de vente (invoice:<id>:validation), d'encaissement (payment:<id>)
  // ou de banque rapprochée d'un paiement.
  const invoiceIdByEntry = new Map<string, string>();
  const paymentIdByEntry = new Map<string, string>();
  const tenantIdByEntry = new Map<string, string>();
  for (const entry of entries) {
    const invoiceMatch = entry.reference?.match(INVOICE_REFERENCE);
    const paymentMatch = entry.reference?.match(PAYMENT_REFERENCE);
    if (invoiceMatch) invoiceIdByEntry.set(entry.id, invoiceMatch[1]);
    else if (paymentMatch) paymentIdByEntry.set(entry.id, paymentMatch[1]);
    else {
      const tenantIds = new Set(
        (entry.bankTransaction?.reconciliations ?? [])
          .map((r) => r.payment?.invoice?.tenantId)
          .filter((id): id is string => Boolean(id))
      );
      if (tenantIds.size === 1) tenantIdByEntry.set(entry.id, [...tenantIds][0]);
    }
  }
  const [referencedInvoices, referencedPayments] = await Promise.all([
    invoiceIdByEntry.size > 0
      ? prisma.invoice.findMany({
          where: { societyId, id: { in: [...new Set(invoiceIdByEntry.values())] } },
          select: { id: true, tenantId: true },
        })
      : Promise.resolve([]),
    paymentIdByEntry.size > 0
      ? prisma.payment.findMany({
          where: { id: { in: [...new Set(paymentIdByEntry.values())] }, invoice: { societyId } },
          select: { id: true, invoice: { select: { tenantId: true } } },
        })
      : Promise.resolve([]),
  ]);
  const tenantByInvoice = new Map((referencedInvoices ?? []).map((i) => [i.id, i.tenantId]));
  const tenantByPayment = new Map((referencedPayments ?? []).map((p) => [p.id, p.invoice.tenantId]));
  for (const [entryId, invoiceId] of invoiceIdByEntry) {
    const tenantId = tenantByInvoice.get(invoiceId);
    if (tenantId) tenantIdByEntry.set(entryId, tenantId);
  }
  for (const [entryId, paymentId] of paymentIdByEntry) {
    const tenantId = tenantByPayment.get(paymentId);
    if (tenantId) tenantIdByEntry.set(entryId, tenantId);
  }
  const tenants = tenantIdByEntry.size > 0
    ? (await prisma.tenant.findMany({
        where: { societyId, id: { in: [...new Set(tenantIdByEntry.values())] } },
        select: { id: true, displayName: true, companyName: true, firstName: true, lastName: true },
      })) ?? []
    : [];
  const tenantById = new Map(tenants.map((t) => [t.id, t]));

  const rows: string[] = [FEC_HEADER];
  const anomalies: FecAnomaly[] = [];
  // Compteur de fallback : utilise uniquement pour les ecritures sans
  // fecEcritureNum persiste (exercice non clos ou ligne historique anterieure
  // a l'introduction du champ). Si au moins une entry utilise ce fallback, le
  // mode global passe en "provisional".
  // Il part APRES le plus grand numero persiste de l'export et saute tout
  // numero deja pris : avant, il repartait a 1 et produisait des doublons
  // (00000001 deux fois) dans un export mixte (A18, audit du 17/12/2026).
  const usedEcritureNums = new Set<string>();
  let provisionalCounter = 0;
  for (const entry of entries) {
    if (!entry.fecEcritureNum) continue;
    usedEcritureNums.add(entry.fecEcritureNum);
    if (/^\d+$/.test(entry.fecEcritureNum)) {
      provisionalCounter = Math.max(provisionalCounter, Number(entry.fecEcritureNum));
    }
  }
  // Controle d'unicite : chaque EcritureNum n'apparait qu'une fois.
  const seenEcritureNums = new Set<string>();
  let hasProvisional = false;
  let totalDebit = 0;
  let totalCredit = 0;

  for (const entry of entries) {
    const canonicalJournalType = isAccountingJournalType(entry.journalType)
      ? normalizeAccountingJournalType(entry.journalType)
      : null;
    const journalCode = canonicalJournalType
      ? FEC_JOURNAL_CODES[canonicalJournalType]
      : entry.journalType.slice(0, 3);
    const journalLib = canonicalJournalType
      ? "Journal - " + ACCOUNTING_JOURNAL_LABELS[canonicalJournalType]
      : entry.journalType;

    // Priorite au numero persiste (CGI art. 54 — inalterabilite d'un exercice
    // clos). Fallback : compteur sequentiel calcule a la volee, marque la
    // numerotation comme provisoire.
    let ecritureNum: string;
    if (entry.fecEcritureNum) {
      ecritureNum = entry.fecEcritureNum;
    } else {
      do {
        provisionalCounter += 1;
        ecritureNum = formatFecEcritureNum(provisionalCounter);
      } while (usedEcritureNums.has(ecritureNum));
      usedEcritureNums.add(ecritureNum);
      hasProvisional = true;
    }

    if (seenEcritureNums.has(ecritureNum)) {
      anomalies.push({
        entryId: entry.id,
        piece: entry.piece,
        message: `Numero d'ecriture ${ecritureNum} attribue a plusieurs ecritures : exportez un seul exercice a la fois ou corrigez la numerotation`,
        severity: "error",
      });
    }
    seenEcritureNums.add(ecritureNum);

    if (entry.lines.length === 0) {
      anomalies.push({
        entryId: entry.id,
        piece: entry.piece,
        message: `Ecriture ${ecritureNum} sans lignes`,
        severity: "error",
      });
      continue;
    }

    const eDebit = entry.lines.reduce((s, l) => s + l.debit, 0);
    const eCredit = entry.lines.reduce((s, l) => s + l.credit, 0);
    if (Math.abs(eDebit - eCredit) > 0.01) {
      anomalies.push({
        entryId: entry.id,
        piece: entry.piece,
        message: `Ecriture ${ecritureNum} desequilibree : debit ${fmtAmount(eDebit)} != credit ${fmtAmount(eCredit)}`,
        severity: "error",
      });
    }

    const hasNegative = entry.lines.some((l) => l.debit < 0 || l.credit < 0);
    if (hasNegative) {
      anomalies.push({
        entryId: entry.id,
        piece: entry.piece,
        message: `Ecriture ${ecritureNum} contient des montants negatifs`,
        severity: "error",
      });
    }

    if (!entry.piece) {
      anomalies.push({
        entryId: entry.id,
        piece: entry.piece,
        message: `Ecriture ${ecritureNum} sans reference de piece`,
        severity: "warning",
      });
    }

    if (!entry.isValidated) {
      anomalies.push({
        entryId: entry.id,
        piece: entry.piece,
        message: `Ecriture ${ecritureNum} non validee`,
        severity: "warning",
      });
    }

    // ValidDate = date de validation effective de l'écriture (DGFiP A.47 A-1),
    // pas sa date comptable. Repli sur la date d'écriture pour les écritures
    // validées avant l'introduction de validatedAt.
    const validDate = entry.isValidated ? fmtDate(entry.validatedAt ?? entry.entryDate) : "";
    const entryTenantId = tenantIdByEntry.get(entry.id);
    const entryTenant = entryTenantId ? tenantById.get(entryTenantId) : undefined;
    const pieceRef = entry.piece ? sanitize(entry.piece) : "";
    const pieceDate = fmtDate(entry.entryDate);
    for (const line of entry.lines) {
      if (line.debit > 0 && line.credit > 0) {
        anomalies.push({
          entryId: entry.id,
          piece: entry.piece,
          message: `Ecriture ${ecritureNum} contient une ligne avec debit et credit renseignes`,
          severity: "error",
        });
      }
      if (line.debit === 0 && line.credit === 0) {
        anomalies.push({
          entryId: entry.id,
          piece: entry.piece,
          message: `Ecriture ${ecritureNum} contient une ligne sans montant`,
          severity: "error",
        });
      }

      totalDebit += line.debit;
      totalCredit += line.credit;

      const lineLabel = sanitize(line.label ?? entry.label);

      // EcritureLet : utiliser letteringCode en priorite, sinon lettrage
      const ecritureLet = line.letteringCode
        ? sanitize(line.letteringCode)
        : line.lettrage
          ? sanitize(line.lettrage)
          : "";
      // DateLet : date du lettrage si disponible
      const dateLet = line.letteredAt ? fmtDate(line.letteredAt) : "";

      // Tier auxiliaire (DGFiP CompAuxNum / CompAuxLib) : renseigné si la ligne
      // est rattachée à un Proprietaire (usufruitier / nu-propriétaire en
      // démembrement par exemple). Format AUX-XXXXXXXX (8 premiers caractères
      // du CUID, en majuscules).
      // Lignes du collectif 411 : compte auxiliaire du locataire.
      const tenantAux = !line.auxiliaryProprietaire && entryTenant && line.account.code.startsWith("411")
        ? entryTenant
        : null;
      const auxCode = line.auxiliaryProprietaire
        ? "AUX-" + line.auxiliaryProprietaire.id.slice(0, 8).toUpperCase()
        : tenantAux
          ? tenantAuxiliaryCode(tenantAux.id)
          : "";
      const auxLib = line.auxiliaryProprietaire
        ? sanitize(line.auxiliaryProprietaire.label)
        : tenantAux
          ? sanitize(tenantAuxiliaryLabel(tenantAux))
          : "";

      rows.push([
        journalCode,
        sanitize(journalLib),
        ecritureNum,
        fmtDate(entry.entryDate),
        sanitize(line.account.code),
        sanitize(line.account.label),
        auxCode,
        auxLib,
        pieceRef,
        pieceDate,
        lineLabel,
        fmtAmount(line.debit),
        fmtAmount(line.credit),
        ecritureLet,
        dateLet,
        validDate,
        "", // Montantdevise
        "", // Idevise
      ].join("\t"));
    }
  }

  if (entries.length > 0 && Math.abs(totalDebit - totalCredit) > 0.01) {
    anomalies.push({
      entryId: "global",
      piece: null,
      message: `Desequilibre global : total debit ${fmtAmount(totalDebit)} != total credit ${fmtAmount(totalCredit)}`,
      severity: "warning",
    });
  }

  const lineCount = rows.length - 1;

  // Nom du fichier : {SIREN}FEC{YYYYMMDD}.txt
  // YYYYMMDD = date de cloture de l exercice fiscal
  let closingDate: string;
  if (fiscalYear) {
    closingDate = fmtDate(fiscalYear.endDate);
  } else if (options.year) {
    closingDate = `${options.year}1231`;
  } else {
    closingDate = fmtDate(new Date());
  }
  const filename = `${siren}FEC${closingDate}.txt`;

  // Numerotation "definitive" uniquement si TOUTES les entries ont un
  // fecEcritureNum persiste. Un seul fallback suffit a rendre l'export
  // provisoire. Un export vide est considere provisoire par defaut (aucune
  // garantie d'inalterabilite n'a de sens sans ecritures).
  const numberingMode: FecNumberingMode =
    entries.length > 0 && !hasProvisional ? "definitive" : "provisional";

  return {
    content: rows.join("\r\n"),
    lineCount,
    anomalies,
    stats: {
      totalEntries: entries.length,
      totalLines: lineCount,
      totalDebit,
      totalCredit,
      balanced: Math.abs(totalDebit - totalCredit) <= 0.01,
    },
    filename,
    numberingMode,
  };
}
