import type { Prisma } from "@/generated/prisma/client";
import { INVOICE_REMAINING_DUE_SELECT } from "@/lib/invoice-unpaid";
import { portalDisplayedInvoiceStatus, portalInvoiceRemainingDue } from "@/lib/portal-amount-due";
import { signedBalance } from "@/lib/money-cents";

/**
 * Factures et avoirs vus par le locataire sur son portail (A219, 17/12/2026).
 *
 * Tout document qui compte dans le « Montant dû » du tableau de bord (appels de
 * loyer, régularisations de charges, refacturations, dépôts de garantie, avoirs
 * déduits) doit être listé et téléchargeable. Le reste dû de chaque ligne vient
 * de `portalInvoiceRemainingDue`, la règle même du montant dû : la somme des
 * restes dus listés égale le montant affiché (test de cohérence).
 */

/**
 * Documents de facturation visibles par le locataire (A219, A222) : ceux de ses
 * fiches locataire dans la société de la session, jamais un brouillon (non émis).
 * Un document annulé reste visible, avec l'état « Annulée » (il a pu lui être
 * envoyé). Prédicat commun : page Documents, historique des paiements, chronologie,
 * téléchargement du PDF.
 */
export function portalVisibleInvoiceWhere(societyId: string, tenantIds: readonly string[]): Prisma.InvoiceWhereInput {
  if (!societyId) throw new Error("portalVisibleInvoiceWhere : société obligatoire");
  return {
    societyId,
    tenantId: { in: [...tenantIds] },
    status: { not: "BROUILLON" },
  };
}

/**
 * Quittances de l'archive « Télécharger tout » (A28) et de son compteur : quittances
 * visibles du locataire (jamais un brouillon) avec un fichier, hors quittances annulées —
 * une quittance annulée reste consultable une à une avec son badge « Annulée », mais
 * n'entre pas dans un lot de justificatifs de paiement (essai de bout en bout du 16/12/2026 :
 * l'archive contenait le brouillon et la quittance annulée, sans distinction).
 */
export function portalArchivableQuittanceWhere(societyId: string, tenantId: string): Prisma.InvoiceWhereInput {
  return {
    ...portalVisibleInvoiceWhere(societyId, [tenantId]),
    status: { notIn: ["BROUILLON", "ANNULEE"] },
    invoiceType: "QUITTANCE",
    fileUrl: { not: null },
  };
}

/** Libellés des types de documents pour le locataire. */
export const PORTAL_INVOICE_TYPE_LABELS: Record<string, string> = {
  APPEL_LOYER: "Appel de loyer",
  REGULARISATION_CHARGES: "Régularisation de charges",
  REFACTURATION: "Refacturation",
  DEPOT_DE_GARANTIE: "Dépôt de garantie",
  AVOIR: "Avoir",
  QUITTANCE: "Quittance",
};

/** Plafond de l'historique des factures soldées ; les factures dues sont toujours toutes listées. */
export const PORTAL_INVOICE_HISTORY_LIMIT = 100;

export const PORTAL_INVOICE_LIST_SELECT = {
  ...INVOICE_REMAINING_DUE_SELECT,
  id: true,
  invoiceNumber: true,
  invoiceType: true,
  status: true,
  totalHT: true,
  issueDate: true,
  dueDate: true,
  fileUrl: true,
  creditNoteFor: { select: { invoiceNumber: true } },
} satisfies Prisma.InvoiceSelect;

type PortalInvoiceSource = Prisma.InvoiceGetPayload<{ select: typeof PORTAL_INVOICE_LIST_SELECT }>;

export type PortalInvoiceRow = {
  id: string;
  invoiceNumber: string | null;
  invoiceType: string;
  typeLabel: string;
  status: string;
  /**
   * Statut du badge (18/12/2026) : `EN_RETARD` dès l'échéance passée s'il reste dû
   * (`portalDisplayedInvoiceStatus`), sinon `status`.
   */
  displayStatus: string;
  /** Montant TTC du document (négatif pour un avoir). */
  totalTTC: number;
  /** Reste dû compté dans le montant dû (0 pour un avoir, une facture soldée ou en litige). */
  remainingDue: number;
  issueDate: string;
  dueDate: string | null;
  hasFile: boolean;
  /** Avoir : numéro de la facture qu'il réduit. */
  creditNoteForNumber: string | null;
};

/**
 * Fusionne les factures dues (toutes) et l'historique récent (plafonné), sans
 * doublon, du plus récent au plus ancien ; reste dû calculé par la règle du montant dû.
 */
export function buildPortalInvoiceRows(
  unpaid: readonly PortalInvoiceSource[],
  history: readonly PortalInvoiceSource[],
  now: Date = new Date(),
): PortalInvoiceRow[] {
  const byId = new Map<string, PortalInvoiceSource>();
  for (const invoice of [...unpaid, ...history]) {
    if (invoice.invoiceType === "QUITTANCE") continue;
    if (!byId.has(invoice.id)) byId.set(invoice.id, invoice);
  }
  return [...byId.values()]
    .sort((a, b) => new Date(b.issueDate).getTime() - new Date(a.issueDate).getTime())
    .map((invoice) => {
      const remainingDue = portalInvoiceRemainingDue(invoice);
      return {
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        invoiceType: invoice.invoiceType,
        typeLabel: PORTAL_INVOICE_TYPE_LABELS[invoice.invoiceType] ?? invoice.invoiceType,
        status: invoice.status,
        displayStatus: portalDisplayedInvoiceStatus({ status: invoice.status, dueDate: invoice.dueDate, remainingDue }, now),
        totalTTC: invoice.totalTTC,
        remainingDue,
        issueDate: new Date(invoice.issueDate).toISOString(),
        dueDate: invoice.dueDate ? new Date(invoice.dueDate).toISOString() : null,
        hasFile: !!invoice.fileUrl,
        creditNoteForNumber: invoice.creditNoteFor?.invoiceNumber ?? null,
      };
    });
}

/** Somme des restes dus listés (arrondie au centime) : égale au montant dû du tableau de bord. */
export function portalInvoiceRowsTotalDue(rows: readonly Pick<PortalInvoiceRow, "remainingDue">[]): number {
  return signedBalance(rows.map((row) => row.remainingDue));
}
