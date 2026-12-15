import type { Prisma } from "@/generated/prisma/client";
import { balancedLines } from "@/lib/journal-balance";
import { requireOpenFiscalYearIdForDate } from "@/lib/accounting-period";

type AccountingAccountRef = {
  id: string;
  code: string;
  label: string;
};

type AccountingClient = Pick<
  Prisma.TransactionClient,
  "accountingAccount" | "fiscalYear" | "invoice" | "journalEntry" | "payment"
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
      type: fallback.type,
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

  existing.debit = roundCents(existing.debit + rounded.debit);
  existing.credit = roundCents(existing.credit + rounded.credit);
}

export async function createCustomerInvoiceJournalEntry(
  tx: AccountingClient,
  societyId: string,
  invoiceId: string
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
  const totalTTC = Math.abs(roundCents(invoice.totalTTC));
  const totalVAT = Math.abs(roundCents(invoice.totalVAT));

  const account411 = await ensureAccount(tx, societyId, ["411"], {
    code: "411000",
    label: "Locataires",
    type: "4",
  });
  const accountVat = totalVAT > 0
    ? await ensureAccount(tx, societyId, ["4457"], {
        code: "445710",
        label: "TVA collectee",
        type: "4",
      })
    : null;

  const lines: JournalLineInput[] = [];

  pushGroupedLine(lines, {
    accountId: account411.id,
    debit: isCreditNote ? 0 : totalTTC,
    credit: isCreditNote ? totalTTC : 0,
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
    const amountHT = Math.abs(roundCents(invoiceLine.totalHT));
    pushGroupedLine(lines, {
      accountId: revenueAccount.id,
      debit: isCreditNote ? amountHT : 0,
      credit: isCreditNote ? 0 : amountHT,
      label: invoiceLine.label,
    });
  }

  if (accountVat && totalVAT > 0) {
    pushGroupedLine(lines, {
      accountId: accountVat.id,
      debit: isCreditNote ? totalVAT : 0,
      credit: isCreditNote ? 0 : totalVAT,
      label: "TVA collectee",
    });
  }

  const debit = roundCents(lines.reduce((sum, line) => sum + line.debit, 0));
  const credit = roundCents(lines.reduce((sum, line) => sum + line.credit, 0));
  if (lines.length < 2 || Math.abs(debit - credit) > 0.01) return null;

  const journalType: Prisma.JournalEntryCreateInput["journalType"] = "VT";
  const label = `${isCreditNote ? "Avoir" : "Facture"} ${piece} - ${tenantName}`;
  // throw NoOpenFiscalYearError si aucun exercice ne couvre la date de la
  // facture — l'appelant (validateInvoice, generateAndSendQuittance, …) doit
  // catcher cette erreur et exposer un message clair à l'utilisateur.
  const fiscalYearId = await requireOpenFiscalYearIdForDate(tx, societyId, invoice.issueDate);
  const entry = await tx.journalEntry.create({
    data: {
      societyId,
      fiscalYearId,
      journalType,
      entryDate: invoice.issueDate,
      piece,
      label,
      reference,
      status: "BROUILLON",
      lines: { create: balancedLines(lines) },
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
