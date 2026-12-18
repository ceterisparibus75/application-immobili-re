import { prisma } from "@/lib/prisma";
import { toCents } from "@/lib/money-cents";
import { isInvoiceInBalance } from "@/lib/balance-invoice-scope";
import { agencyCollectionReference } from "@/lib/accounting-automation";

/**
 * Part d'un virement bancaire revenant à chaque locataire (règle du 17/12/2026,
 * anomalie A02 de l'audit paiements).
 *
 * Un compte locataire ne retient d'une transaction bancaire que ce qui lui a
 * été affecté, jamais le montant total du virement :
 *   - les rapprochements (`BankReconciliation.amount`) des paiements de ses factures ;
 *   - les reprises de solde débitrices (montant positif) de ce locataire soldées
 *     par ce virement (`TenantBalanceAdjustment.reconciledBankTransactionId`) ;
 *   - le reste non affecté (trop-perçu implicite) seulement si ce locataire est
 *     le SEUL bénéficiaire de la transaction. Dès que deux locataires partagent un
 *     virement, le surplus doit être attribué explicitement (reprise créditrice
 *     créée par `closeTransactionWithSurplusCredit`), sinon il n'est compté chez
 *     personne.
 *
 * Une reprise créditrice (montant négatif) rattachée au virement consomme son
 * montant sur la transaction mais n'entre pas dans la part bancaire : le crédit
 * est déjà porté par la reprise elle-même (comptée au signe brut dans le solde).
 *
 * Rapprochement vers une pièce hors solde (quittance, facture annulée ou en
 * brouillon, avoir d'une facture annulée — `balance-invoice-scope.ts`) :
 * décision du 18/12/2026 « Les ignorer » (relecture R25, D2). Il n'entre dans la
 * part d'AUCUN locataire (un virement de 400 € rapproché d'une facture et de sa
 * quittance ne compte jamais 800 €), mais il continue d'occuper son montant sur
 * le virement : il ne crée aucun reste non affecté, donc aucune affectation
 * automatique au seul bénéficiaire. Le locataire de cette pièce reste compté
 * comme bénéficiaire du virement, avec une part nulle (décision du 18/12/2026
 * « B reste bénéficiaire ») : virement de 1 500 €, 300 € rapprochés d'une facture
 * de A, 200 € d'une facture annulée de B, 1 000 € non rapprochés → A 300 €, B 0 €,
 * les 1 000 € ne vont à personne. Plus largement (décision du 18/12/2026
 * « Personne d'office ») : un virement qui porte au moins un rapprochement ignoré
 * ne donne de reste d'office à personne, même à un seul bénéficiaire ; ses
 * reprises et rapprochements comptés gardent leur montant. La somme ignorée est
 * signalée à régulariser sur la fiche du locataire ; rien n'est supprimé ni
 * réaffecté en base.
 */

export type ShareTransaction = { id: string; amount: number };
export type ShareReconciliation = {
  transactionId: string;
  amount: number | null;
  tenantId: string | null | undefined;
  /** Faux si le paiement rapproché appartient à une pièce hors solde (décision D2) : montant occupé, part de personne. */
  counted?: boolean;
};
export type ShareAdjustment = {
  transactionId: string;
  tenantId: string;
  amount: number;
};

export type BankTransactionShare = {
  transactionId: string;
  amount: number;
  /** Total affecté (rapprochements + reprises, tous locataires confondus). */
  consumed: number;
  /** Part affectée explicitement à chaque locataire. */
  byTenant: Map<string, number>;
  /**
   * Vrai si le virement porte au moins un rapprochement ignoré (pièce hors solde) :
   * son reste non affecté n'est alors attribué d'office à personne, même à un seul
   * bénéficiaire (décision du 18/12/2026 « Personne d'office »).
   */
  hasIgnored?: boolean;
  /**
   * Virement d'agence pour des comptes rendus uniquement : un reste d'un
   * centime au plus est l'écart d'arrondi passé en 658 / 758 par l'écriture de
   * banque (net ajusté « Sur le net »), jamais un trop-perçu du locataire.
   */
  reportRounding?: boolean;
};

// Calcul en centimes entiers (règle unique des soldes, `money-cents.ts`) : chaque
// montant est arrondi au centime avant d'être additionné.
export { toCents };

export function computeBankTransactionShares(
  transactions: ShareTransaction[],
  reconciliations: ShareReconciliation[],
  adjustments: ShareAdjustment[],
  reportTransactionIds: Set<string> = new Set(),
): Map<string, BankTransactionShare> {
  const cents = new Map<string, { amount: number; consumed: number; byTenant: Map<string, number>; hasIgnored: boolean; reportRounding: boolean }>();
  for (const tx of transactions) {
    if (cents.has(tx.id)) continue;
    cents.set(tx.id, {
      amount: Number(tx.amount),
      consumed: 0,
      byTenant: new Map(),
      hasIgnored: false,
      reportRounding: reportTransactionIds.has(tx.id),
    });
  }
  for (const r of reconciliations) {
    const share = cents.get(r.transactionId);
    if (!share) continue;
    const amount = toCents(Number(r.amount ?? 0));
    share.consumed += amount;
    if (r.counted === false) {
      // Pièce hors solde : occupe le virement, part de personne. Le locataire reste
      // bénéficiaire du virement avec une part nulle (décision « B reste
      // bénéficiaire ») : le retrait d'un rapprochement invalide ne rend jamais un
      // autre locataire « seul bénéficiaire » du reste non affecté.
      if (r.tenantId && !share.byTenant.has(r.tenantId)) share.byTenant.set(r.tenantId, 0);
      share.hasIgnored = true;
      continue;
    }
    if (r.tenantId) share.byTenant.set(r.tenantId, (share.byTenant.get(r.tenantId) ?? 0) + amount);
  }
  for (const adj of adjustments) {
    const share = cents.get(adj.transactionId);
    if (!share) continue;
    const amount = toCents(Number(adj.amount));
    share.consumed += Math.abs(amount);
    const prev = share.byTenant.get(adj.tenantId) ?? 0;
    share.byTenant.set(adj.tenantId, prev + (amount > 0 ? amount : 0));
  }
  const shares = new Map<string, BankTransactionShare>();
  for (const [id, c] of cents) {
    shares.set(id, {
      transactionId: id,
      amount: c.amount,
      consumed: c.consumed / 100,
      byTenant: new Map([...c.byTenant].map(([tenantId, value]) => [tenantId, value / 100])),
      hasIgnored: c.hasIgnored,
      reportRounding: c.reportRounding,
    });
  }
  return shares;
}

/** Reste non affecté d'un virement (jamais négatif), au centime. */
export function unallocatedAmount(share: BankTransactionShare): number {
  const restCents = Math.max(0, toCents(share.amount) - toCents(share.consumed));
  // Virement de comptes rendus seulement : un centime au plus est l'écart d'arrondi
  // (658 / 758), jamais un reste. Comparaison en centimes entiers.
  return share.reportRounding && restCents <= 1 ? 0 : restCents / 100;
}

/** Part du virement à porter au crédit du compte de ce locataire, au centime. */
export function tenantShareOfTransaction(share: BankTransactionShare, tenantId: string): number {
  if (share.amount <= 0) return 0;
  const allocated = toCents(share.byTenant.get(tenantId) ?? 0);
  // Reste d'office au seul bénéficiaire, sauf si le virement porte un rapprochement
  // ignoré (décision « Personne d'office ») : ce reste n'est alors attribué à personne.
  const soleBeneficiary = !share.hasIgnored && share.byTenant.size === 1 && share.byTenant.has(tenantId);
  return (allocated + (soleBeneficiary ? toCents(unallocatedAmount(share)) : 0)) / 100;
}

type ShareClient = Pick<typeof prisma, "bankReconciliation" | "tenantBalanceAdjustment" | "journalEntry">;

/**
 * Charge les données brutes des parts de virement (rapprochements et reprises
 * rapprochées, tous locataires). Exposé pour recalculer une part sans une
 * reprise donnée (nettoyage des trop-perçus, A592).
 */
export async function loadBankTransactionShareInputs(
  transactionIds: string[],
  societyId: string,
  client: ShareClient = prisma,
): Promise<{
  reconciliations: ShareReconciliation[];
  adjustments: Array<ShareAdjustment & { id: string }>;
  /** Virements de comptes rendus seulement (`reportTransactionIdsOf`), à passer à `computeBankTransactionShares`. */
  reportTransactionIds: Set<string>;
}> {
  const ids = [...new Set(transactionIds)];
  if (ids.length === 0) return { reconciliations: [], adjustments: [], reportTransactionIds: new Set() };
  const [reconciliations, adjustments] = await Promise.all([
    client.bankReconciliation.findMany({
      where: { transactionId: { in: ids } },
      select: {
        transactionId: true,
        amount: true,
        payment: {
          select: {
            invoice: {
              select: { id: true, tenantId: true, status: true, invoiceType: true, creditNoteFor: { select: { status: true } } },
            },
          },
        },
      },
    }),
    client.tenantBalanceAdjustment.findMany({
      where: { reconciledBankTransactionId: { in: ids }, isReconciled: true },
      select: { id: true, reconciledBankTransactionId: true, tenantId: true, amount: true },
    }),
  ]);
  // Lecture faite avec le client de l'appelant (dans la transaction verrouillée du
  // nettoyage des trop-perçus quand il en a une).
  const reportTransactionIds = await reportTransactionIdsOf(
    client,
    societyId,
    (reconciliations ?? []).map((r) => ({ transactionId: r.transactionId, invoiceId: r.payment?.invoice?.id })),
  );
  return {
    reportTransactionIds,
    reconciliations: (reconciliations ?? []).map((r) => ({
      transactionId: r.transactionId,
      amount: r.amount,
      tenantId: r.payment?.invoice?.tenantId,
      counted: r.payment?.invoice ? isInvoiceInBalance(r.payment.invoice) : true,
    })),
    adjustments: (adjustments ?? [])
      .filter((a): a is typeof a & { reconciledBankTransactionId: string } => Boolean(a.reconciledBankTransactionId))
      .map((a) => ({ id: a.id, transactionId: a.reconciledBankTransactionId, tenantId: a.tenantId, amount: Number(a.amount) })),
  };
}

/**
 * Virements d'agence de comptes rendus seulement (`BankTransactionShare.reportRounding`) :
 * transactions dont TOUS les rapprochements visent une facture encaissée par
 * l'agence (écriture `invoice:<id>:agence` de la société). Leur reste d'un
 * centime au plus est l'écart d'arrondi passé en 658 / 758 par l'écriture de
 * banque, jamais un trop-perçu du locataire.
 *
 * Fonction isolée pour être reprise telle quelle par le chargeur des entrées
 * du calcul des parts (lot trop-perçus : `loadBankTransactionShareInputs`),
 * qui doit passer son résultat à chaque appel de `computeBankTransactionShares`.
 * Le client est un paramètre : la lecture se fait dans la transaction de
 * l'appelant quand il en a une.
 */
export async function reportTransactionIdsOf(
  client: { journalEntry: { findMany: typeof prisma.journalEntry.findMany } },
  societyId: string,
  reconciliations: Array<{ transactionId: string; invoiceId: string | null | undefined }>,
): Promise<Set<string>> {
  const invoiceIds = [...new Set(reconciliations.map((r) => r.invoiceId).filter((id): id is string => Boolean(id)))];
  if (invoiceIds.length === 0) return new Set();
  const reportEntries = (await client.journalEntry.findMany({
    where: { societyId, reference: { in: invoiceIds.map(agencyCollectionReference) } },
    select: { reference: true },
  })) ?? [];
  const reportRefs = new Set(reportEntries.map((e) => e.reference));
  const allReport = new Map<string, boolean>();
  for (const r of reconciliations) {
    const isReport = Boolean(r.invoiceId && reportRefs.has(agencyCollectionReference(r.invoiceId)));
    allReport.set(r.transactionId, (allReport.get(r.transactionId) ?? true) && isReport);
  }
  return new Set([...allReport].filter(([, all]) => all).map(([id]) => id));
}

/** Charge rapprochements et reprises de toutes les transactions données (tous locataires). */
export async function loadBankTransactionShares(
  transactions: ShareTransaction[],
  societyId: string,
  client: ShareClient = prisma,
): Promise<Map<string, BankTransactionShare>> {
  const ids = [...new Set(transactions.map((t) => t.id))];
  if (ids.length === 0) return new Map();
  const inputs = await loadBankTransactionShareInputs(ids, societyId, client);
  return computeBankTransactionShares(transactions, inputs.reconciliations, inputs.adjustments, inputs.reportTransactionIds);
}
