import type { Prisma } from "@/generated/prisma/client";
import { balancedLines } from "@/lib/journal-balance";
import { requireOpenFiscalYearIdForDate } from "@/lib/accounting-period";
import { storedAccountType } from "@/lib/accounting-collective";

type AccountingAccountRef = {
  id: string;
  code: string;
  label: string;
};

type AccountingClient = Pick<
  Prisma.TransactionClient,
  "accountingAccount" | "fiscalYear" | "invoice" | "journalEntry" | "payment" | "$queryRaw"
>;

type JournalLineInput = {
  accountId: string;
  debit: number;
  credit: number;
  label: string;
};

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

function formatEurosFr(value: number): string {
  return `${value.toFixed(2).replace(".", ",")} €`;
}

type AccountFallbackDefinition = { code: string; label: string; type: string };

/**
 * Retrouve le compte de la société par préfixes, dans l'ordre de priorité
 * donné (le premier préfixe qui trouve un compte actif l'emporte), sinon crée
 * le compte de repli.
 */
async function ensureAccount(
  tx: AccountingClient,
  societyId: string,
  candidates: string[],
  fallback: AccountFallbackDefinition
): Promise<AccountingAccountRef> {
  for (const code of candidates) {
    const existing = await tx.accountingAccount.findFirst({
      where: { societyId, isActive: true, code: { startsWith: code } },
      select: { id: true, code: true, label: true },
      orderBy: { code: "asc" },
    });
    if (existing) return existing;
  }

  return tx.accountingAccount.upsert({
    where: { societyId_code: { societyId, code: fallback.code } },
    update: { isActive: true },
    create: {
      societyId,
      code: fallback.code,
      label: fallback.label,
      // Classe = premier chiffre du numéro (décision du 17/12/2026).
      type: storedAccountType(fallback.code, fallback.type).type,
      isActive: true,
    },
    select: { id: true, code: true, label: true },
  });
}

/** Nature comptable d'une ligne de facture client. */
export type InvoiceLineNature =
  | "LOYER_HABITATION"
  | "LOYER_COMMERCIAL"
  | "LOYER_PARKING"
  | "LOYER_DIVERS"
  | "CHARGES"
  | "DEPOT_GARANTIE";

/**
 * Comptes par nature de ligne. Les codes suivent le plan comptable immobilier
 * par défaut (`initDefaultChartOfAccounts`, src/actions/accounting-import.ts) :
 * 706100 / 706200 / 706300 / 706400 pour les loyers, 165000 pour les dépôts
 * de garantie (dette envers le locataire, jamais un produit).
 *
 * Provisions et régularisations de charges : produit 708100 « Charges
 * locatives refacturées » (même compte que le rapprochement bancaire par
 * catégorie, accounting-category-mapping.ts) ; une société qui a gardé le
 * 706500 « Refacturation de charges locatives » du plan par défaut l'utilise.
 * Le plan de l'application n'a pas de compte 419 de provisions reçues : la
 * régularisation annuelle est facturée (ou remboursée par avoir) et passe par
 * ce même compte de produit.
 */
export const INVOICE_LINE_ACCOUNTS: Record<
  InvoiceLineNature,
  { prefixes: string[]; fallback: AccountFallbackDefinition }
> = {
  LOYER_HABITATION: {
    prefixes: ["7061"],
    fallback: { code: "706100", label: "Loyers - Locaux d'habitation", type: "7" },
  },
  LOYER_COMMERCIAL: {
    prefixes: ["7062"],
    fallback: { code: "706200", label: "Loyers - Locaux commerciaux et professionnels", type: "7" },
  },
  LOYER_PARKING: {
    prefixes: ["7063"],
    fallback: { code: "706300", label: "Loyers - Parkings et garages", type: "7" },
  },
  LOYER_DIVERS: {
    prefixes: ["7064"],
    fallback: { code: "706400", label: "Loyers - Terrains et locaux divers", type: "7" },
  },
  CHARGES: {
    prefixes: ["7081", "706500"],
    fallback: { code: "708100", label: "Charges locatives refacturees", type: "7" },
  },
  DEPOT_GARANTIE: {
    prefixes: ["165"],
    fallback: { code: "165000", label: "Depots et cautionnements recus", type: "1" },
  },
};

/**
 * Compte de la société pour une nature de ligne, en LECTURE seule : premier
 * compte actif trouvé par préfixe (même ordre que `ensureAccount`), sinon le
 * code de repli qui serait créé. Sert aux aperçus qui ne doivent rien écrire.
 */
export async function findNatureAccountCode(
  tx: Pick<Prisma.TransactionClient, "accountingAccount">,
  societyId: string,
  nature: InvoiceLineNature
): Promise<{ code: string; label: string; exists: boolean }> {
  const target = INVOICE_LINE_ACCOUNTS[nature];
  for (const prefix of target.prefixes) {
    const existing = await tx.accountingAccount.findFirst({
      where: { societyId, isActive: true, code: { startsWith: prefix } },
      select: { code: true, label: true },
      orderBy: { code: "asc" },
    });
    if (existing) return { ...existing, exists: true };
  }
  return { code: target.fallback.code, label: target.fallback.label, exists: false };
}

/** Compte de la société pour une nature de ligne, créé s'il manque. */
export async function ensureNatureAccount(
  tx: Pick<Prisma.TransactionClient, "accountingAccount">,
  societyId: string,
  nature: InvoiceLineNature
): Promise<AccountingAccountRef> {
  const target = INVOICE_LINE_ACCOUNTS[nature];
  return ensureAccount(tx as AccountingClient, societyId, target.prefixes, target.fallback);
}

const COMMERCIAL_LEASE_TYPES = new Set([
  "COMMERCIAL_369",
  "DEROGATOIRE",
  "PRECAIRE",
  "BAIL_PROFESSIONNEL",
]);
const COMMERCIAL_DESTINATIONS = new Set([
  "BUREAU",
  "COMMERCE",
  "ACTIVITE",
  "ENTREPOT",
  "INDUSTRIEL",
  "PROFESSIONNEL",
  "HOTELLERIE",
  "EQUIPEMENT",
]);
const LAND_DESTINATIONS = new Set(["TERRAIN", "AGRICOLE"]);

type LeaseNatureInput = { leaseType: string | null; destination: string | null } | null;

/** Nature du loyer selon le bail : type de bail d'abord, destination ensuite. */
export function rentNatureForLease(lease: LeaseNatureInput): InvoiceLineNature {
  if (!lease) return "LOYER_HABITATION";
  if (lease.leaseType && COMMERCIAL_LEASE_TYPES.has(lease.leaseType)) return "LOYER_COMMERCIAL";
  if (lease.leaseType === "RURAL") return "LOYER_DIVERS";
  if (lease.destination === "PARKING") return "LOYER_PARKING";
  if (lease.destination && LAND_DESTINATIONS.has(lease.destination)) return "LOYER_DIVERS";
  if (lease.destination && COMMERCIAL_DESTINATIONS.has(lease.destination)) return "LOYER_COMMERCIAL";
  return "LOYER_HABITATION";
}

function normalizeLabel(label: string): string {
  return label
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

const DEPOSIT_LABEL = /\b(depot de garantie|depot garantie|cautionnement)\b/;
const RENT_LABEL = /^(avoir\s*:\s*)?loyers?\b/;
const CHARGES_LABEL =
  /\b(charges?|provisions?|regularisation|teom|ordures menageres|eau|chauffage|ascenseur|gardiennage)\b/;

/**
 * Nature d'une ligne de facture : le type de la facture (ou de la facture
 * d'origine pour un avoir) prime, puis le libellé de la ligne. Les lignes de
 * loyer sont générées avec un libellé « Loyer … », les provisions avec le
 * libellé de la provision du bail (« Provision sur charges … »).
 */
export function classifyInvoiceLine(input: {
  label: string;
  invoiceType: string;
  originInvoiceType?: string | null;
  lease: LeaseNatureInput;
}): InvoiceLineNature {
  const effectiveType =
    input.invoiceType === "AVOIR" && input.originInvoiceType
      ? input.originInvoiceType
      : input.invoiceType;
  const label = normalizeLabel(input.label);

  if (effectiveType === "DEPOT_DE_GARANTIE" || DEPOSIT_LABEL.test(label)) return "DEPOT_GARANTIE";
  if (effectiveType === "REGULARISATION_CHARGES") return "CHARGES";
  if (RENT_LABEL.test(label)) return rentNatureForLease(input.lease);
  if (CHARGES_LABEL.test(label)) return "CHARGES";
  if (effectiveType === "REFACTURATION") return "CHARGES";
  return rentNatureForLease(input.lease);
}

async function resolveLineAccount(
  tx: AccountingClient,
  societyId: string,
  accountingAccountCode: string | null,
  nature: InvoiceLineNature
): Promise<AccountingAccountRef> {
  // Un compte saisi sur la ligne prime toujours ; s'il n'existe pas encore
  // dans le plan de la société, il est créé (code numérique uniquement).
  const forcedCode = accountingAccountCode?.trim();
  if (forcedCode && /^\d{3,}$/.test(forcedCode)) {
    const account = await tx.accountingAccount.findUnique({
      where: { societyId_code: { societyId, code: forcedCode } },
      select: { id: true, code: true, label: true },
    });
    if (account) return account;
    return ensureAccount(tx, societyId, [], {
      code: forcedCode,
      label: `Compte ${forcedCode}`,
      type: forcedCode.charAt(0),
    });
  }

  const target = INVOICE_LINE_ACCOUNTS[nature];
  return ensureAccount(tx, societyId, target.prefixes, target.fallback);
}

function pushGroupedLine(lines: JournalLineInput[], next: JournalLineInput): void {
  const rounded = {
    ...next,
    debit: roundCents(next.debit),
    credit: roundCents(next.credit),
  };
  if (rounded.debit === 0 && rounded.credit === 0) return;

  const existing = lines.find(
    (line) => line.accountId === rounded.accountId && line.label === rounded.label
  );
  if (!existing) {
    lines.push(rounded);
    return;
  }

  // Compensation sur une même ligne (même compte, même libellé) : un débit et
  // un crédit simultanés n'ont pas de sens, seul le solde est porté.
  const net = roundCents(existing.debit + rounded.debit - existing.credit - rounded.credit);
  existing.debit = net > 0 ? net : 0;
  existing.credit = net < 0 ? -net : 0;
}

/**
 * Montant signé porté au sens « naturel » d'une vente : positif = sens
 * habituel (411 au débit, produits et TVA au crédit), négatif = sens inverse.
 */
function pushSignedLine(
  lines: JournalLineInput[],
  input: { accountId: string; label: string; amount: number; naturalSide: "debit" | "credit" }
): void {
  const amount = roundCents(input.amount);
  if (amount === 0) return;
  const onNaturalSide = amount > 0;
  const value = Math.abs(amount);
  const isDebit = input.naturalSide === "debit" ? onNaturalSide : !onNaturalSide;
  pushGroupedLine(lines, {
    accountId: input.accountId,
    label: input.label,
    debit: isDebit ? value : 0,
    credit: isDebit ? 0 : value,
  });
}

/**
 * Écriture de vente requise mais impossible à constituer (lignes dont la
 * somme ne rejoint pas le total TTC de la facture). La validation qui
 * l'appelle doit être annulée (audit A274, 18/12/2026) : une facture VALIDEE
 * sans écriture de vente n'est pas acceptable.
 */
export class InvoiceJournalEntryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvoiceJournalEntryError";
  }
}

/**
 * Orientation des lignes d'une facture dans son écriture de vente (règle
 * unique, aussi lue par le reclassement des produits — audit A577).
 *
 * Signe des lignes conservé (audit A274, 18/12/2026) : une remise (ligne
 * négative) d'une facture passe au débit du produit au lieu d'être ajoutée
 * au crédit. Un avoir historique saisi en montants positifs est retourné
 * en bloc (orientation −1) ; un avoir négatif l'est par ses propres signes.
 */
export function invoiceLineOrientation(invoice: { invoiceType: string; totalTTC: number }): 1 | -1 {
  return invoice.invoiceType === "AVOIR" && invoice.totalTTC > 0 ? -1 : 1;
}

export async function createCustomerInvoiceJournalEntry(
  tx: AccountingClient,
  societyId: string,
  invoiceId: string,
  /**
   * Date comptable imposée (facture d'un compte rendu d'agence confirmé après
   * sa période : facture datée du jour, vente datée du début de la période).
   * Par défaut, date d'émission de la facture.
   */
  options: { entryDate?: Date } = {},
): Promise<string | null> {
  const reference = `invoice:${invoiceId}:validation`;
  const existing = await tx.journalEntry.findFirst({
    where: { societyId, reference },
    select: { id: true },
  });
  if (existing) return existing.id;

  const invoice = await tx.invoice.findFirst({
    where: { id: invoiceId, societyId },
    select: {
      id: true,
      invoiceNumber: true,
      invoiceType: true,
      issueDate: true,
      totalTTC: true,
      totalVAT: true,
      lease: { select: { leaseType: true, destination: true } },
      creditNoteFor: { select: { invoiceType: true } },
      tenant: {
        select: {
          firstName: true,
          lastName: true,
          companyName: true,
          entityType: true,
        },
      },
      lines: {
        select: {
          label: true,
          totalHT: true,
          totalVAT: true,
          accountingAccountCode: true,
        },
      },
    },
  });
  if (!invoice || !invoice.invoiceNumber) return null;
  // Une quittance est un reçu, pas une facture : le produit a déjà été constaté
  // à la validation de l'appel de loyer et l'encaissement par l'écriture de
  // paiement. Lui passer une écriture de vente doublait le chiffre d'affaires
  // (anomalie B1, audit fonctionnel du 14/12/2026).
  if (invoice.invoiceType === "QUITTANCE") return null;

  const tenantName =
    invoice.tenant.entityType === "PERSONNE_MORALE"
      ? invoice.tenant.companyName ?? "Locataire"
      : `${invoice.tenant.firstName ?? ""} ${invoice.tenant.lastName ?? ""}`.trim() || "Locataire";
  const piece = invoice.invoiceNumber;
  const isCreditNote = invoice.invoiceType === "AVOIR" || invoice.totalTTC < 0;
  const orientation = invoiceLineOrientation(invoice);
  const totalTTC = roundCents(invoice.totalTTC) * orientation;
  const totalVAT = roundCents(invoice.totalVAT) * orientation;

  const account411 = await ensureAccount(tx, societyId, ["411"], {
    code: "411000",
    label: "Locataires",
    type: "4",
  });
  const accountVat = totalVAT !== 0
    ? await ensureAccount(tx, societyId, ["4457"], {
        code: "445710",
        label: "TVA collectee",
        type: "4",
      })
    : null;

  const lines: JournalLineInput[] = [];

  pushSignedLine(lines, {
    accountId: account411.id,
    amount: totalTTC,
    naturalSide: "debit",
    label: tenantName,
  });

  for (const invoiceLine of invoice.lines) {
    // Ventilation par nature (anomalie B3, audit du 14/12/2026) : loyer
    // d'habitation / commercial, charges refacturées, dépôt de garantie en
    // dette 165 — tout partait auparavant en 706100.
    const nature = classifyInvoiceLine({
      label: invoiceLine.label,
      invoiceType: invoice.invoiceType,
      originInvoiceType: invoice.creditNoteFor?.invoiceType ?? null,
      lease: invoice.lease ?? null,
    });
    const revenueAccount = await resolveLineAccount(
      tx,
      societyId,
      invoiceLine.accountingAccountCode,
      nature
    );
    pushSignedLine(lines, {
      accountId: revenueAccount.id,
      amount: roundCents(invoiceLine.totalHT) * orientation,
      naturalSide: "credit",
      label: invoiceLine.label,
    });
  }

  if (accountVat) {
    pushSignedLine(lines, {
      accountId: accountVat.id,
      amount: totalVAT,
      naturalSide: "credit",
      label: "TVA collectee",
    });
  }

  const significantLines = lines.filter((line) => line.debit !== 0 || line.credit !== 0);
  // Facture à zéro (aucune ligne chiffrée) : aucune écriture n'est requise.
  if (significantLines.length === 0) return null;
  const debit = roundCents(significantLines.reduce((sum, line) => sum + line.debit, 0));
  const credit = roundCents(significantLines.reduce((sum, line) => sum + line.credit, 0));
  if (significantLines.length < 2 || Math.abs(debit - credit) > 0.01) {
    throw new InvoiceJournalEntryError(
      `Écriture de vente impossible pour ${isCreditNote ? "l'avoir" : "la facture"} ${piece} : ` +
        `l'écriture serait déséquilibrée (débit ${formatEurosFr(debit)}, crédit ${formatEurosFr(credit)}) — ` +
        `les lignes ne rejoignent pas le total TTC. Corrigez les lignes du brouillon avant de valider.`
    );
  }

  const journalType: Prisma.JournalEntryCreateInput["journalType"] = "VT";
  const label = `${isCreditNote ? "Avoir" : "Facture"} ${piece} - ${tenantName}`;
  // throw NoOpenFiscalYearError si aucun exercice ne couvre la date de la
  // facture — l'appelant (validateInvoice, generateAndSendQuittance, …) doit
  // catcher cette erreur et exposer un message clair à l'utilisateur.
  const entryDate = options.entryDate ?? invoice.issueDate;
  const fiscalYearId = await requireOpenFiscalYearIdForDate(tx, societyId, entryDate);
  const entry = await tx.journalEntry.create({
    data: {
      societyId,
      fiscalYearId,
      journalType,
      entryDate,
      piece,
      label,
      reference,
      status: "BROUILLON",
      lines: { create: balancedLines(significantLines) },
    },
    select: { id: true },
  });

  return entry.id;
}

export async function createCustomerPaymentJournalEntry(
  tx: AccountingClient,
  societyId: string,
  paymentId: string
): Promise<string | null> {
  const reference = `payment:${paymentId}`;
  const existing = await tx.journalEntry.findFirst({
    where: { societyId, reference },
    select: { id: true },
  });
  if (existing) return existing.id;

  const payment = await tx.payment.findFirst({
    where: { id: paymentId, invoice: { societyId } },
    select: {
      id: true,
      collectedByAgency: true,
      amount: true,
      paidAt: true,
      method: true,
      reference: true,
      invoice: {
        select: {
          invoiceNumber: true,
          tenant: {
            select: {
              firstName: true,
              lastName: true,
              companyName: true,
              entityType: true,
            },
          },
        },
      },
    },
  });
  if (!payment) return null;
  // Part retenue par une agence (compte rendu de gestion) : aucune somme
  // n'arrive en banque, pas d'écriture 512 (`agency-payment.ts`).
  if (payment.collectedByAgency) return null;

  // Le retour SEPA conserve le règlement et inverse les deux mouvements bancaires.
  const reversal = payment.amount < 0 && payment.reference?.startsWith("GC-REV:");
  const amount = roundCents(reversal ? -payment.amount : payment.amount);
  if (amount <= 0) return null;

  const tenantName =
    payment.invoice.tenant.entityType === "PERSONNE_MORALE"
      ? payment.invoice.tenant.companyName ?? "Locataire"
      : `${payment.invoice.tenant.firstName ?? ""} ${payment.invoice.tenant.lastName ?? ""}`.trim() || "Locataire";
  const account411 = await ensureAccount(tx, societyId, ["411"], {
    code: "411000",
    label: "Locataires",
    type: "4",
  });
  const account512 = await ensureAccount(tx, societyId, ["512"], {
    code: "512000",
    label: "Banques",
    type: "5",
  });

  const piece = payment.reference ?? payment.invoice.invoiceNumber ?? undefined;
  const method = payment.method ? ` (${payment.method})` : "";
  // throw NoOpenFiscalYearError si aucun exercice n'est ouvert à la date du
  // règlement — géré par l'appelant qui catche l'erreur.
  const fiscalYearId = await requireOpenFiscalYearIdForDate(tx, societyId, payment.paidAt);
  const entry = await tx.journalEntry.create({
    data: {
      societyId,
      fiscalYearId,
      journalType: "BQUE",
      entryDate: payment.paidAt,
      piece,
      label: `${reversal ? "Rejet SEPA" : "Reglement"} ${payment.invoice.invoiceNumber ?? ""} - ${tenantName}${method}`.trim(),
      reference,
      status: "BROUILLON",
      lines: {
        create: balancedLines([
          { accountId: account512.id, debit: reversal ? 0 : amount, credit: reversal ? amount : 0, label: tenantName },
          { accountId: account411.id, debit: reversal ? amount : 0, credit: reversal ? 0 : amount, label: tenantName },
        ]),
      },
    },
    select: { id: true },
  });

  return entry.id;
}

/**
 * Compte de tiers de l'agence de gestion (mandataire qui encaisse les loyers).
 * Un seul compte par société : le premier compte actif dont le numéro commence
 * par 4671 (ordre des numéros), créé sinon sous le numéro 467100 « Agence de
 * gestion (mandataire) ». Pour suivre plusieurs agences, la société ouvre ses
 * propres comptes 4671xx dans le plan comptable : le premier est retenu.
 */
/** Compte locataire : premier 411 actif du plan, sinon 411000 (même règle que la vente). */
export async function ensureTenantAccount(
  tx: Pick<Prisma.TransactionClient, "accountingAccount">,
  societyId: string,
): Promise<AccountingAccountRef> {
  return ensureAccount(tx as AccountingClient, societyId, ["411"], { code: "411000", label: "Locataires", type: "4" });
}

/** Honoraires de l'agence : premier 622 actif du plan, sinon 622. */
export async function ensureFeesAccount(
  tx: Pick<Prisma.TransactionClient, "accountingAccount">,
  societyId: string,
): Promise<AccountingAccountRef> {
  return ensureAccount(tx as AccountingClient, societyId, ["622"], {
    code: "622",
    label: "Remunerations d'intermediaires et honoraires",
    type: "6",
  });
}

/** TVA déductible sur les honoraires : premier 44566 actif du plan, sinon 445660. */
export async function ensureDeductibleVatAccount(
  tx: Pick<Prisma.TransactionClient, "accountingAccount">,
  societyId: string,
): Promise<AccountingAccountRef> {
  return ensureAccount(tx as AccountingClient, societyId, ["44566"], {
    code: "445660",
    label: "TVA déductible sur autres biens et services",
    type: "4",
  });
}

/**
 * Lignes de débit des honoraires de l'agence : société assujettie à la TVA
 * (`vatRegime` TVA, même règle que les factures fournisseurs) → 622 au HT et
 * 44566 pour la TVA des honoraires ; en franchise ou sans TVA connue → 622 au
 * TTC (TVA non déductible). Montants en euros, TVA bornée au TTC.
 */
export async function agencyFeeDebitLines(
  tx: Pick<Prisma.TransactionClient, "accountingAccount">,
  societyId: string,
  input: { feeTTC: number; feeVAT: number; vatRecoverable: boolean; label?: string },
): Promise<JournalLineInput[]> {
  const ttcCents = Math.round(input.feeTTC * 100);
  if (ttcCents <= 0) return [];
  const vatCents = input.vatRecoverable ? Math.min(Math.max(Math.round(input.feeVAT * 100), 0), ttcCents) : 0;
  const account622 = await ensureFeesAccount(tx, societyId);
  const lines: JournalLineInput[] = [];
  if (ttcCents - vatCents > 0) {
    lines.push({ accountId: account622.id, debit: (ttcCents - vatCents) / 100, credit: 0, label: input.label ?? "Honoraires de gestion" });
  }
  if (vatCents > 0) {
    const account44566 = await ensureDeductibleVatAccount(tx, societyId);
    lines.push({ accountId: account44566.id, debit: vatCents / 100, credit: 0, label: "TVA sur honoraires de gestion" });
  }
  return lines;
}

/** Vrai si la société déduit la TVA (assujettie, hors franchise en base). */
export async function societyRecoversVat(
  tx: Pick<Prisma.TransactionClient, "society">,
  societyId: string,
): Promise<boolean> {
  const society = await tx.society.findUnique({ where: { id: societyId }, select: { vatRegime: true } });
  return society?.vatRegime === "TVA";
}

export const AGENCY_ACCOUNT_PREFIX = "4671";
export const AGENCY_ACCOUNT_FALLBACK = { code: "467100", label: "Agence de gestion (mandataire)", type: "4" } as const;

export async function ensureAgencyAccount(
  tx: Pick<Prisma.TransactionClient, "accountingAccount">,
  societyId: string,
): Promise<AccountingAccountRef> {
  return ensureAccount(tx as AccountingClient, societyId, [AGENCY_ACCOUNT_PREFIX], AGENCY_ACCOUNT_FALLBACK);
}

/** Référence de l'écriture « encaissement par l'agence » d'une facture de compte rendu. */
export function agencyCollectionReference(invoiceId: string): string {
  return `invoice:${invoiceId}:agence`;
}

/**
 * Écriture « encaissement par l'agence » d'une facture de compte rendu de
 * gestion confirmé (journal OD, brouillon), après l'écriture de vente, dans la
 * transaction qui crée la part de l'agence (règlement agence) :
 *   - 467 agence débit / 411 locataire crédit du TTC : l'agence a encaissé le
 *     loyer pour le compte du propriétaire, le compte du locataire est soldé ;
 *   - honoraires (décision de l'utilisateur « Honoraires à la fin », 18/12/2026) :
 *     622 (et 44566 si la TVA est récupérable) débit / 467 agence crédit des
 *     honoraires TTC, quel que soit le net. Un net négatif laisse au 467 la
 *     somme due à l'agence (crédit).
 * Le virement du net solde le reste du 467 (512 / 467, sans honoraires :
 * `createBankJournalEntryForTransaction`).
 * Idempotent (référence `invoice:<id>:agence`). Lève NoOpenFiscalYearError
 * sans exercice ouvert à la date.
 */
export async function createAgencyCollectionJournalEntry(
  tx: AccountingClient & Pick<Prisma.TransactionClient, "society">,
  societyId: string,
  invoiceId: string,
  input: { entryDate: Date; netTransfer: number; feeAmountTTC: number },
): Promise<string | null> {
  const reference = agencyCollectionReference(invoiceId);
  const existing = await tx.journalEntry.findFirst({ where: { societyId, reference }, select: { id: true } });
  if (existing) return existing.id;

  const invoice = await tx.invoice.findFirst({
    where: { id: invoiceId, societyId },
    select: {
      invoiceNumber: true,
      totalTTC: true,
      managementFeeVAT: true,
      tenant: { select: { firstName: true, lastName: true, companyName: true, entityType: true } },
    },
  });
  if (!invoice) return null;
  const totalTTC = roundCents(invoice.totalTTC);
  const fees = roundCents(input.feeAmountTTC);
  if (totalTTC <= 0 && fees <= 0) return null;

  const tenantName =
    invoice.tenant.entityType === "PERSONNE_MORALE"
      ? invoice.tenant.companyName ?? "Locataire"
      : `${invoice.tenant.firstName ?? ""} ${invoice.tenant.lastName ?? ""}`.trim() || "Locataire";
  const account411 = await ensureTenantAccount(tx, societyId);
  const account467 = await ensureAgencyAccount(tx, societyId);
  const lines: JournalLineInput[] = [];
  if (totalTTC > 0) {
    lines.push({ accountId: account467.id, debit: totalTTC, credit: 0, label: "Loyer encaissé par l'agence" });
    lines.push({ accountId: account411.id, debit: 0, credit: totalTTC, label: tenantName });
  }
  if (fees > 0) {
    // Mêmes comptes que l'écriture du virement de l'agence (622, 44566).
    lines.push(...(await agencyFeeDebitLines(tx, societyId, {
      feeTTC: fees,
      feeVAT: invoice.managementFeeVAT ?? 0,
      vatRecoverable: await societyRecoversVat(tx, societyId),
    })));
    lines.push({ accountId: account467.id, debit: 0, credit: fees, label: "Honoraires retenus par l'agence" });
  }

  // Exercice verrouillé (FOR SHARE) avant l'écriture et ses lignes.
  const fiscalYearId = await requireOpenFiscalYearIdForDate(tx, societyId, input.entryDate);
  const entry = await tx.journalEntry.create({
    data: {
      societyId,
      fiscalYearId,
      journalType: "OD",
      entryDate: input.entryDate,
      piece: invoice.invoiceNumber ?? undefined,
      label: `Encaissement par l'agence ${invoice.invoiceNumber ?? ""} - ${tenantName}`.trim(),
      reference,
      status: "BROUILLON",
      lines: { create: balancedLines(lines) },
    },
    select: { id: true },
  });
  return entry.id;
}

/**
 * Compatibilité (données d'avant la décision « Honoraires à la fin ») :
 * écriture de banque d'un virement rapproché avec un règlement du net
 * (hors part de l'agence) de la facture qui porte déjà ses honoraires (ligne
 * 622) — ancienne règle, où le virement passait les honoraires. Renvoie la
 * transaction bancaire concernée (hors `excludeBankTransactionId`), ou null.
 * Depuis la décision, aucune écriture de banque d'une facture ne porte de 622.
 */
export async function legacyBankEntryWithFees(
  tx: Pick<Prisma.TransactionClient, "journalEntry">,
  societyId: string,
  invoiceId: string,
  options: { excludeBankTransactionId?: string } = {},
): Promise<{ transactionId: string; transactionDate: Date } | null> {
  const otherTransaction = options.excludeBankTransactionId ? { id: { not: options.excludeBankTransactionId } } : {};
  const found = await tx.journalEntry.findFirst({
    where: {
      societyId,
      journalType: "BQUE",
      lines: { some: { account: { code: { startsWith: "622" } } } },
      bankTransaction: { ...otherTransaction, reconciliations: { some: { payment: { invoiceId, collectedByAgency: false } } } },
    },
    select: { bankTransaction: { select: { id: true, transactionDate: true } } },
  });
  return found?.bankTransaction ? { transactionId: found.bankTransaction.id, transactionDate: found.bankTransaction.transactionDate } : null;
}

/**
 * Écriture des honoraires d'une facture en gestion de tiers soldée par le net
 * (décision de l'utilisateur « Honoraires à la fin », 18/12/2026) : créée avec
 * la part gardée par l'agence (`settleAgencyShare`), quel que soit le chemin
 * qui solde la facture (rapprochement d'un virement, ventilation, relevé de
 * gestion, saisie manuelle), et retirée avec elle (`unreconcile`). Honoraires
 * 622 (et 44566 si la TVA est récupérable) au débit, 411 locataire au crédit,
 * à la date du règlement agence (journal OD, brouillon, référence
 * `payment:<id>`). Les écritures de banque ne portent jamais les honoraires.
 * Idempotente. La TVA des honoraires n'est séparée que si la part gardée égale
 * les honoraires de la facture au centime près. Compatibilité : rien si une
 * écriture de banque de l'ancienne règle porte déjà les honoraires de la
 * facture (`legacyBankEntryWithFees`).
 */
export async function createAgencyShareJournalEntry(
  tx: AccountingClient & Pick<Prisma.TransactionClient, "society">,
  societyId: string,
  agencyPaymentId: string,
): Promise<string | null> {
  const reference = `payment:${agencyPaymentId}`;
  const existing = await tx.journalEntry.findFirst({ where: { societyId, reference }, select: { id: true } });
  if (existing) return existing.id;
  const payment = await tx.payment.findFirst({
    where: { id: agencyPaymentId, collectedByAgency: true, invoice: { societyId } },
    select: {
      amount: true,
      paidAt: true,
      invoiceId: true,
      invoice: {
        select: {
          invoiceNumber: true,
          managementFeeTTC: true,
          managementFeeVAT: true,
          tenant: { select: { firstName: true, lastName: true, companyName: true, entityType: true } },
        },
      },
    },
  });
  if (!payment || payment.amount <= 0) return null;
  // Compatibilité : honoraires déjà passés par une écriture de banque de
  // l'ancienne règle. Appelée sous le verrou de la facture (`settleAgencyShare`).
  if (await legacyBankEntryWithFees(tx, societyId, payment.invoiceId)) return null;
  const { invoice } = payment;
  const tenantName =
    invoice.tenant.entityType === "PERSONNE_MORALE"
      ? invoice.tenant.companyName ?? "Locataire"
      : `${invoice.tenant.firstName ?? ""} ${invoice.tenant.lastName ?? ""}`.trim() || "Locataire";
  const sameAsFees =
    typeof invoice.managementFeeTTC === "number" &&
    Math.abs(Math.round(invoice.managementFeeTTC * 100) - Math.round(payment.amount * 100)) <= 1;
  const lines: JournalLineInput[] = [
    ...(await agencyFeeDebitLines(tx, societyId, {
      feeTTC: payment.amount,
      feeVAT: sameAsFees ? invoice.managementFeeVAT ?? 0 : 0,
      vatRecoverable: sameAsFees && (await societyRecoversVat(tx, societyId)),
    })),
  ];
  const account411 = await ensureTenantAccount(tx, societyId);
  lines.push({ accountId: account411.id, debit: 0, credit: roundCents(payment.amount), label: tenantName });
  const fiscalYearId = await requireOpenFiscalYearIdForDate(tx, societyId, payment.paidAt);
  const entry = await tx.journalEntry.create({
    data: {
      societyId,
      fiscalYearId,
      journalType: "OD",
      entryDate: payment.paidAt,
      piece: invoice.invoiceNumber ?? undefined,
      label: `Part gardée par l'agence ${invoice.invoiceNumber ?? ""} - ${tenantName}`.trim(),
      reference,
      status: "BROUILLON",
      lines: { create: balancedLines(lines) },
    },
    select: { id: true },
  });
  return entry.id;
}
