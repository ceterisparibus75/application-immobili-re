import { neutralizeCsvFormula } from "./export-csv";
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
import type { JournalType, Prisma } from "@/generated/prisma/client";
import {
  calendarYearDateRange,
  formatFecDate,
  isDateInFiscalYear,
  startOfAccountingDay,
  startOfNextAccountingDay,
} from "@/lib/accounting-dates";
import { compareFecNumberingKeys, formatFecEcritureNum } from "@/lib/fec-numbering";
import { fromCents, toCents } from "@/lib/money-cents";
import { checkEntryIntegrity } from "@/lib/entry-integrity";

type FecDb = Prisma.TransactionClient;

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
  // Arrete du 29/07/2013 : separateur decimal obligatoire = virgule. Montant
  // arrondi au centime par la regle unique (money-cents, A295) : le fichier
  // affiche exactement les centimes controles.
  return (toCents(n) / 100).toFixed(2).replace(".", ",");
}

function sanitize(s: string): string {
  return neutralizeCsvFormula(s.replace(/[\t\r\n]/g, " ").trim());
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

/**
 * Codes auxiliaires des propriétaires (CompAuxNum), uniques dans la société
 * (audit externe du 16/12/2026, A298). Code habituel : « AUX- » + 8 premiers
 * caractères de l'identifiant, en majuscules. Deux propriétaires de la société
 * dont les identifiants partagent ces 8 caractères recevaient le même code avec
 * deux libellés différents : ils reçoivent alors l'identifiant entier
 * (« AUX- » + CUID complet, unique). Un propriétaire sans collision garde son
 * code court : aucun code existant ne change. `societyProprietaireIds` : tous
 * les propriétaires auxiliaires de la société (pas seulement ceux de l'export),
 * pour qu'un même propriétaire ait le même code dans tous les exports.
 */
export function proprietaireAuxiliaryCodes(societyProprietaireIds: Iterable<string>): Map<string, string> {
  const byPrefix = new Map<string, Set<string>>();
  for (const id of societyProprietaireIds) {
    const prefix = id.slice(0, 8).toUpperCase();
    const group = byPrefix.get(prefix) ?? new Set<string>();
    group.add(id);
    byPrefix.set(prefix, group);
  }
  const codes = new Map<string, string>();
  for (const [prefix, ids] of byPrefix) {
    for (const id of ids) {
      codes.set(id, ids.size > 1 ? `AUX-${id.toUpperCase()}` : `AUX-${prefix}`);
    }
  }
  return codes;
}

/** Ligne FEC figée à la clôture (`JournalEntryLine.fecFrozenRow`, A297). */
function readFrozenRow(line: object): string | null {
  const value = (line as { fecFrozenRow?: unknown }).fecFrozenRow;
  return typeof value === "string" && value.length > 0 ? value : null;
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
  /**
   * Lignes à figer (A297) : lignes d'écritures portant un numéro FEC persisté
   * et pas encore figées, avec la ligne exacte du fichier. Utilisé par la
   * clôture (`freezeFecRowsForFiscalYear`), ignoré par la route d'export.
   */
  frozenRows: Array<{ lineId: string; row: string }>;
}

export async function generateFec(
  societyId: string,
  options: FecOptions = {},
  db: FecDb = prisma
): Promise<FecResult> {
  const society = await db.society.findUnique({
    where: { id: societyId },
    select: { siret: true },
  });
  const rawSiret = society?.siret?.replace(/\s/g, "") ?? "";
  if (!rawSiret) {
    throw new Error(
      "Export FEC impossible : la société n'a pas de SIRET renseigné"
    );
  }
  return buildFec(db, societyId, options, rawSiret.slice(0, 9));
}

/**
 * Lignes FEC d'un exercice à figer à la clôture (A297), calculées avec le
 * client de transaction de la clôture. Ne dépend pas du SIRET (seul le nom du
 * fichier l'utilise) : une société sans SIRET peut clôturer.
 */
export async function computeFecRowsToFreeze(
  db: FecDb,
  societyId: string,
  fiscalYearId: string
): Promise<Array<{ lineId: string; row: string }>> {
  const result = await buildFec(db, societyId, { fiscalYearId }, "");
  return result.frozenRows;
}

async function buildFec(
  db: FecDb,
  societyId: string,
  options: FecOptions,
  siren: string
): Promise<FecResult> {

  // Recuperer l exercice fiscal si fiscalYearId est fourni
  let fiscalYear: { year: number; startDate: Date; endDate: Date } | null = null;
  if (options.fiscalYearId) {
    fiscalYear = await db.fiscalYear.findFirst({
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
        frozenRows: [],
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
  // Exercice : ensemble unique des écritures de l'exercice, par `fiscalYearId`
  // (relecture adverse du 16/12/2026, A3), le même que la clôture, la
  // numérotation et le figement. Une écriture datée hors de son exercice est
  // signalée en erreur ci-dessous.
  if (fiscalYear && options.fiscalYearId) {
    where.fiscalYearId = options.fiscalYearId;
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
  // numerotees, l'ordre est ensuite celui de la future attribution de numeros
  // a la cloture (compareFecNumberingKeys : a-nouveaux puis ordre de validation).
  const fetchedEntries = (await db.journalEntry.findMany({
    where,
    include: {
      lines: {
        // Ordre stable des lignes d'une écriture (A297) : sans tri, PostgreSQL
        // peut les rendre dans un ordre différent d'un export à l'autre.
        orderBy: { id: "asc" },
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
  })) ?? [];
  // Écritures non numérotées (FEC provisoire) : même ordre que la future
  // numérotation (à-nouveaux, puis ordre chronologique de validation, A6).
  const numberedEntries = fetchedEntries.filter((entry) => entry.fecEcritureNum);
  const unnumberedEntries = fetchedEntries
    .filter((entry) => !entry.fecEcritureNum)
    .sort((a, b) => compareFecNumberingKeys(
      { ...a, validatedAt: a.validatedAt ?? null },
      { ...b, validatedAt: b.validatedAt ?? null }
    ));
  const entries = [...numberedEntries, ...unnumberedEntries];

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
      ? db.invoice.findMany({
          where: { societyId, id: { in: [...new Set(invoiceIdByEntry.values())] } },
          select: { id: true, tenantId: true },
        })
      : Promise.resolve([]),
    paymentIdByEntry.size > 0
      ? db.payment.findMany({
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
    ? (await db.tenant.findMany({
        where: { societyId, id: { in: [...new Set(tenantIdByEntry.values())] } },
        select: { id: true, displayName: true, companyName: true, firstName: true, lastName: true },
      })) ?? []
    : [];
  const tenantById = new Map(tenants.map((t) => [t.id, t]));

  // Codes auxiliaires des propriétaires, uniques dans la société (A298).
  const exportProprietaireIds = new Set<string>();
  for (const entry of entries) {
    for (const line of entry.lines) {
      if (line.auxiliaryProprietaire) exportProprietaireIds.add(line.auxiliaryProprietaire.id);
    }
  }
  let proprietaireCodes = new Map<string, string>();
  if (exportProprietaireIds.size > 0) {
    const societyAuxiliaries = (await db.journalEntryLine.findMany({
      where: { journalEntry: { societyId }, auxiliaryProprietaireId: { not: null } },
      select: { auxiliaryProprietaireId: true },
      distinct: ["auxiliaryProprietaireId"],
    })) ?? [];
    const ids = new Set(exportProprietaireIds);
    for (const row of societyAuxiliaries) {
      if (row.auxiliaryProprietaireId) ids.add(row.auxiliaryProprietaireId);
    }
    proprietaireCodes = proprietaireAuxiliaryCodes(ids);
  }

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
  // Totaux en centimes entiers (A295) : aucune tolérance flottante.
  let totalDebitCents = 0;
  let totalCreditCents = 0;
  const frozenRows: Array<{ lineId: string; row: string }> = [];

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

    if (fiscalYear && !isDateInFiscalYear(entry.entryDate, fiscalYear)) {
      anomalies.push({
        entryId: entry.id,
        piece: entry.piece,
        message: `Ecriture ${ecritureNum} datee du ${fmtDate(entry.entryDate)}, hors de l'exercice ${fiscalYear.year}`,
        severity: "error",
      });
    }

    if (entry.lines.length === 0) {
      anomalies.push({
        entryId: entry.id,
        piece: entry.piece,
        message: `Ecriture ${ecritureNum} sans lignes`,
        severity: "error",
      });
      continue;
    }

    // Équilibre de l'écriture au centime, règle unique (entry-integrity, A295) :
    // 10,00 contre 10,01 est une erreur, comme 100,00 contre 100,01.
    const integrity = checkEntryIntegrity(entry.lines);
    if (integrity.debitCents !== integrity.creditCents) {
      anomalies.push({
        entryId: entry.id,
        piece: entry.piece,
        message: `Ecriture ${ecritureNum} desequilibree : debit ${fmtAmount(fromCents(integrity.debitCents))} != credit ${fmtAmount(fromCents(integrity.creditCents))}`,
        severity: "error",
      });
    }

    const hasNegative = entry.lines.some((l) => toCents(l.debit) < 0 || toCents(l.credit) < 0);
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
      const debitCents = toCents(line.debit);
      const creditCents = toCents(line.credit);
      if (debitCents > 0 && creditCents > 0) {
        anomalies.push({
          entryId: entry.id,
          piece: entry.piece,
          message: `Ecriture ${ecritureNum} contient une ligne avec debit et credit renseignes`,
          severity: "error",
        });
      }
      if (debitCents === 0 && creditCents === 0) {
        anomalies.push({
          entryId: entry.id,
          piece: entry.piece,
          message: `Ecriture ${ecritureNum} contient une ligne sans montant`,
          severity: "error",
        });
      }

      totalDebitCents += debitCents;
      totalCreditCents += creditCents;

      // Ligne figée à la clôture (A297) : reprise telle quelle si elle porte le
      // numéro persisté de l'écriture (3e colonne). Une ligne figée qui ne
      // correspond plus (numéro absent ou différent) est une anomalie bloquante
      // (relecture, point 7) : le FEC d'un exercice clos n'est jamais recalculé
      // en silence.
      const frozen = readFrozenRow(line);
      if (frozen) {
        if (entry.fecEcritureNum && frozen.split("\t")[2] === entry.fecEcritureNum) {
          rows.push(frozen);
          continue;
        }
        anomalies.push({
          entryId: entry.id,
          piece: entry.piece,
          message: `Ecriture ${ecritureNum} : ligne figee a la cloture qui ne correspond plus au numero d'ecriture (FEC fige altere)`,
          severity: "error",
        });
      }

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
      // du CUID, en majuscules), identifiant entier en cas de collision (A298).
      // Lignes du collectif 411 : compte auxiliaire du locataire.
      const tenantAux = !line.auxiliaryProprietaire && entryTenant && line.account.code.startsWith("411")
        ? entryTenant
        : null;
      const auxCode = line.auxiliaryProprietaire
        ? proprietaireCodes.get(line.auxiliaryProprietaire.id)
          ?? "AUX-" + line.auxiliaryProprietaire.id.slice(0, 8).toUpperCase()
        : tenantAux
          ? tenantAuxiliaryCode(tenantAux.id)
          : "";
      const auxLib = line.auxiliaryProprietaire
        ? sanitize(line.auxiliaryProprietaire.label)
        : tenantAux
          ? sanitize(tenantAuxiliaryLabel(tenantAux))
          : "";

      const row = [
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
      ].join("\t");
      rows.push(row);
      // Une ligne déjà figée (même altérée, signalée plus haut) n'est jamais
      // proposée au figement : le figement n'écrit que les lignes NULL, et la
      // reprise échouerait sur « Figement FEC incomplet ».
      if (entry.fecEcritureNum && !frozen) frozenRows.push({ lineId: line.id, row });
    }
  }

  const totalDebit = fromCents(totalDebitCents);
  const totalCredit = fromCents(totalCreditCents);
  if (entries.length > 0 && totalDebitCents !== totalCreditCents) {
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
      balanced: totalDebitCents === totalCreditCents,
    },
    filename,
    numberingMode,
    frozenRows,
  };
}
