import { prisma } from "@/lib/prisma";
import { signedBalance } from "@/lib/money-cents";
import { echoReferences, isEchoPayment, isVirementMethod } from "@/lib/payment-echo";
import { getCreditNoteAmount } from "@/actions/tenant-shared";
import { isInvoiceInBalance } from "@/lib/balance-invoice-scope";
import {
  loadBankTransactionShares,
  tenantShareOfTransaction,
  type BankTransactionShare,
} from "@/lib/tenant-bank-share";

/** Composantes du solde d'un locataire, dans l'ordre du calcul. */
export type TenantBalanceComponents = {
  /** Reprises (signe brut). */
  adjustments: Array<{ id: string; amount: number }>;
  /** Factures (TTC) et avoirs (négatifs). */
  invoices: number[];
  /** Virements comptés au crédit (ordre de prise en compte). */
  flows: string[];
  /** Paiements non rapprochés (référence nettoyée). */
  payments: Array<{ amount: number; reference: string | null; virement: boolean }>;
};

/**
 * Solde d'un locataire à partir de ses composantes, calculé en centimes
 * entiers (donc déjà au centime, quel que soit l'ordre des additions) — seule
 * implémentation, utilisée par `computeTenantBalanceContext` et par le calcul
 * d'effet du nettoyage des trop-perçus (`excludedAdjustmentIds`,
 * `removedFlows`, parts recalculées par `shareOf`).
 */
export function tenantBalanceFromComponents(
  c: TenantBalanceComponents,
  opts: {
    tenantId: string;
    shareOf: (txId: string) => number;
    txReference: (txId: string) => string | null;
    excludedAdjustmentIds?: Set<string>;
    removedFlows?: Set<string>;
  },
): number {
  // Règle unique des soldes (`signedBalance`) : chaque montant arrondi au centime
  // avant l'addition, résultat indépendant de l'ordre des additions.
  const amounts: number[] = [];
  // Reprises (signe brut).
  for (const adj of c.adjustments) {
    if (opts.excludedAdjustmentIds?.has(adj.id)) continue;
    amounts.push(adj.amount);
  }
  // Factures : totalTTC en débit, avoirs en crédit (les paiements sont soustraits
  // via les virements et les paiements manuels — évite les Payment echo legacy).
  for (const amount of c.invoices) amounts.push(amount);
  // Virements en crédit (part du locataire uniquement, anomalie A02).
  const flows = opts.removedFlows ? c.flows.filter((txId) => !opts.removedFlows!.has(txId)) : c.flows;
  for (const txId of flows) amounts.push(-opts.shareOf(txId));
  // Paiements manuels non-écho en crédit (règle unique `isEchoPayment`).
  const flowRefs = echoReferences(flows.map((txId) => opts.txReference(txId)));
  for (const p of c.payments) {
    if (isEchoPayment(p, flowRefs)) continue; // écho d'un virement déjà compté
    amounts.push(-p.amount);
  }
  return signedBalance(amounts);
}

/**
 * Calculs de solde locataire SANS contrôle d'accès.
 *
 * Ces fonctions étaient exportées depuis un fichier "use server" (donc
 * appelables comme Server Actions par n'importe quel client, avec un
 * societyId / tenantId arbitraires). Elles vivent désormais dans un module
 * serveur pur : seul le code serveur qui a déjà vérifié l'accès (actions
 * protégées, routes PDF) peut les appeler.
 */

/**
 * Calcule les soldes de plusieurs locataires en une seule requête optimisée.
 */
export async function computeTenantBalances(societyId: string, tenantIds: string[]): Promise<Map<string, number>> {
  return (await computeTenantBalanceContext(societyId, tenantIds)).balances;
}

type BalanceClient = Pick<typeof prisma, "invoice" | "tenantBalanceAdjustment" | "bankReconciliation" | "bankTransaction" | "journalEntry">;

/**
 * Détail du calcul de `computeTenantBalances`, réutilisé pour mesurer l'effet
 * d'une reprise sur un solde sans tout recalculer (nettoyage des trop-perçus,
 * A592) :
 *   - `flowByTenant` : virements comptés au crédit de chaque locataire ;
 *   - `reconFlowByTenant` : ceux qui le sont par un rapprochement de paiement
 *     (et non par une reprise rapprochée) ;
 *   - `txById` : montant et référence de ces virements ;
 *   - `virementPaymentsByTenantRef` : paiements « virement » non rapprochés,
 *     sommés par référence (écartés comme échos quand un virement compté porte
 *     la même référence).
 * `client` : client Prisma de la transaction appelante (lecture sous verrou).
 */
export async function computeTenantBalanceContext(
  societyId: string,
  tenantIds: string[],
  client: BalanceClient = prisma,
): Promise<{
  balances: Map<string, number>;
  rawBalances: Map<string, number>;
  components: Map<string, TenantBalanceComponents>;
  shares: Map<string, BankTransactionShare>;
  flowByTenant: Map<string, Set<string>>;
  reconFlowByTenant: Map<string, Set<string>>;
  txById: Map<string, { id: string; amount: number; reference: string | null }>;
  virementPaymentsByTenantRef: Map<string, Map<string, number>>;
}> {
  if (tenantIds.length === 0) {
    return { balances: new Map(), rawBalances: new Map(), components: new Map(), shares: new Map(), flowByTenant: new Map(), reconFlowByTenant: new Map(), txById: new Map(), virementPaymentsByTenantRef: new Map() };
  }

  // Chargement batch — invoices (avec payments détaillés pour dédup echo) et
  // adjustments (avec info réconciliation).
  const [allInvoices, adjustmentsRaw] = await Promise.all([
    client.invoice.findMany({
      where: {
        societyId,
        tenantId: { in: tenantIds },
        status: { notIn: ["ANNULEE", "BROUILLON"] },
        invoiceType: { not: "QUITTANCE" },
      },
      select: {
        id: true,
        tenantId: true,
        totalTTC: true,
        status: true,
        invoiceType: true,
        creditNoteFor: { select: { status: true } },
        payments: {
          select: { id: true, amount: true, method: true, reference: true },
        },
      },
    }),
    client.tenantBalanceAdjustment.findMany({
      where: { societyId, tenantId: { in: tenantIds } },
      select: {
        id: true,
        tenantId: true,
        amount: true,
        isReconciled: true,
        reconciledBankTransactionId: true,
      },
    }),
  ]);
  const adjustments = adjustmentsRaw ?? [];

  // Règle unique des pièces comptées (`balance-invoice-scope.ts`) : le filtre de la
  // requête n'est qu'une optimisation, la règle s'applique aussi en mémoire.
  const invoices = (allInvoices ?? []).filter(isInvoiceInBalance);

  // BankReconciliation → BankTransaction pour chaque tenant : on retrouve le
  // tenantId via payment.invoiceId → invoice.tenantId.
  const invoiceIdToTenantId = new Map(invoices.map((i) => [i.id, i.tenantId]));
  const invoiceIds = invoices.map((i) => i.id);
  const reconciliations = invoiceIds.length > 0
    ? (await client.bankReconciliation.findMany({
        where: { payment: { invoiceId: { in: invoiceIds } } },
        select: {
          paymentId: true,
          transaction: { select: { id: true, amount: true, reference: true } },
          payment: { select: { invoiceId: true } },
        },
      })) ?? []
    : [];

  // BankTransaction réconciliées uniquement via adjustments (pas via Payment).
  const reconciledAdjustments = adjustments.filter(
    (a): a is typeof a & { reconciledBankTransactionId: string } =>
      Boolean(a.reconciledBankTransactionId) && a.isReconciled !== false,
  );
  const alreadyLoadedTxIds = new Set(reconciliations.map((r) => r.transaction.id));
  const missingTxIds = [...new Set(reconciledAdjustments.map((a) => a.reconciledBankTransactionId))]
    .filter((id) => !alreadyLoadedTxIds.has(id));
  const extraTx = missingTxIds.length > 0
    ? (await client.bankTransaction.findMany({
        where: { id: { in: missingTxIds } },
        select: { id: true, amount: true, reference: true },
      })) ?? []
    : [];

  // Transactions touchant chaque locataire (via ses paiements ou ses reprises).
  const txById = new Map<string, { id: string; amount: number; reference: string | null }>();
  for (const r of reconciliations) txById.set(r.transaction.id, { ...r.transaction, amount: Number(r.transaction.amount) });
  for (const t of extraTx) txById.set(t.id, { ...t, amount: Number(t.amount) });

  const flowByTenant = new Map<string, Set<string>>();
  const reconFlowByTenant = new Map<string, Set<string>>();
  const reconciledPaymentIdsByTenant = new Map<string, Set<string>>();
  const addFlow = (tid: string, txId: string) => {
    if (!txById.has(txId)) return;
    let set = flowByTenant.get(tid);
    if (!set) { set = new Set(); flowByTenant.set(tid, set); }
    set.add(txId);
  };
  const addReconciledPayment = (tid: string, pid: string) => {
    let set = reconciledPaymentIdsByTenant.get(tid);
    if (!set) { set = new Set(); reconciledPaymentIdsByTenant.set(tid, set); }
    set.add(pid);
  };

  for (const r of reconciliations) {
    const tid = r.payment.invoiceId ? invoiceIdToTenantId.get(r.payment.invoiceId) : null;
    if (!tid) continue;
    addFlow(tid, r.transaction.id);
    if (txById.has(r.transaction.id)) {
      let set = reconFlowByTenant.get(tid);
      if (!set) { set = new Set(); reconFlowByTenant.set(tid, set); }
      set.add(r.transaction.id);
    }
    addReconciledPayment(tid, r.paymentId);
  }
  for (const adj of reconciledAdjustments) addFlow(adj.tenantId, adj.reconciledBankTransactionId);

  // Part de chaque virement revenant au locataire (anomalie A02) : jamais le
  // montant total quand le virement est réparti entre plusieurs locataires.
  const shares = await loadBankTransactionShares([...txById.values()], societyId, client);

  // Composantes du solde de chaque locataire, dans l'ordre du calcul : le même
  // calcul (`tenantBalanceFromComponents`) sert au solde et à l'effet d'une
  // reprise (nettoyage des trop-perçus), au flottant près identique.
  const components = new Map<string, TenantBalanceComponents>();
  const comp = (tid: string) => {
    let c = components.get(tid);
    if (!c) { c = { adjustments: [], invoices: [], flows: [], payments: [] }; components.set(tid, c); }
    return c;
  };
  for (const adj of adjustments) comp(adj.tenantId).adjustments.push({ id: adj.id ?? "", amount: Number(adj.amount) });
  for (const inv of invoices) {
    comp(inv.tenantId).invoices.push(inv.invoiceType === "AVOIR" ? -getCreditNoteAmount(inv.totalTTC) : inv.totalTTC);
  }
  for (const [tid, txIds] of flowByTenant) comp(tid).flows.push(...txIds);
  const virementPaymentsByTenantRef = new Map<string, Map<string, number>>();
  for (const inv of invoices) {
    const reconciledSet = reconciledPaymentIdsByTenant.get(inv.tenantId);
    for (const p of inv.payments ?? []) {
      if (reconciledSet?.has(p.id)) continue;
      const pRef = p.reference?.trim() || null;
      const virement = isVirementMethod(p.method);
      comp(inv.tenantId).payments.push({ amount: p.amount, reference: pRef, virement });
      if (pRef && virement) {
        let byRef = virementPaymentsByTenantRef.get(inv.tenantId);
        if (!byRef) { byRef = new Map(); virementPaymentsByTenantRef.set(inv.tenantId, byRef); }
        byRef.set(pRef, (byRef.get(pRef) ?? 0) + p.amount);
      }
    }
  }

  const txReference = (txId: string) => txById.get(txId)?.reference ?? null;
  const rawBalances = new Map<string, number>();
  const balances = new Map<string, number>();
  for (const [tid, c] of components) {
    const raw = tenantBalanceFromComponents(c, {
      tenantId: tid,
      shareOf: (txId) => {
        const share = shares.get(txId);
        return share ? tenantShareOfTransaction(share, tid) : 0;
      },
      txReference,
    });
    rawBalances.set(tid, raw);
    balances.set(tid, Math.round(raw * 100) / 100);
  }

  return { balances, rawBalances, components, shares, flowByTenant, reconFlowByTenant, txById, virementPaymentsByTenantRef };
}

/**
 * Solde du compte locataire à afficher comme « Solde précédent » sur un PDF
 * de facture / quittance. Reproduit exactement la logique du compte locataire
 * (getTenantAccountStatement) : additions des factures non soldées, avoirs
 * en déduction, ajustements de reprise, surplus bancaires non affectés.
 *
 * `excludeInvoiceId` permet d'exclure la facture en cours d'émission afin
 * d'obtenir le solde AVANT cette facture (utile côté /api/invoices/[id]/pdf).
 *
 * Retourne un montant signé : positif = le locataire doit encore ; négatif
 * = le locataire est créditeur (a trop versé).
 */
export async function computeInvoicePreviousBalance(
  societyId: string,
  tenantId: string,
  opts: { excludeInvoiceId?: string } = {},
): Promise<number> {
  // Reproduit la logique de solde de getTenantAccountStatement sans dépendre
  // du contexte auth (cette fonction est appelée depuis les routes PDF qui
  // ont leur propre garde). Les factures et le calcul restent alignés avec
  // l'affichage du compte locataire :
  //   dettes  = factures non-AVOIR + toutes les reprises (au signe brut)
  //   crédits = avoirs + virements bancaires réels + paiements manuels non-écho
  const [invoicesRaw, adjustmentsRaw] = await Promise.all([
    prisma.invoice.findMany({
      where: {
        societyId,
        tenantId,
        status: { notIn: ["ANNULEE", "BROUILLON"] },
        invoiceType: { not: "QUITTANCE" },
      },
      select: {
        id: true,
        totalTTC: true,
        status: true,
        invoiceType: true,
        creditNoteFor: { select: { status: true } },
        payments: {
          select: { id: true, amount: true, method: true, reference: true },
        },
      },
    }),
    prisma.tenantBalanceAdjustment.findMany({
      where: { societyId, tenantId },
      select: {
        amount: true,
        isReconciled: true,
        reconciledBankTransactionId: true,
      },
    }),
  ]);
  const invoices = (invoicesRaw ?? []).filter(isInvoiceInBalance);
  const adjustments = adjustmentsRaw ?? [];

  // Montants signés, additionnés en centimes (règle unique `signedBalance`).
  const amounts: number[] = [];
  // Adjustments comptés au signe brut (débits/crédits nets).
  for (const adj of adjustments) amounts.push(Number(adj.amount));

  // Factures : totalTTC en débit (les paiements sont soustraits ci-dessous
  // via bankFlows/manualPayments, pas via inv.payments directement pour
  // éviter les echos legacy).
  for (const inv of invoices) {
    if (inv.invoiceType === "AVOIR") {
      amounts.push(-getCreditNoteAmount(inv.totalTTC));
    } else {
      amounts.push(inv.totalTTC);
    }
  }

  // Virements bancaires (Payment + reconciledBankTransactionId sur adj).
  const tenantInvoiceIds = invoices.map((inv) => inv.id);
  const reconciledPaymentIdSet = new Set<string>();
  const bankFlowByTx = new Map<string, { id: string; amount: number; reference: string | null }>();

  if (tenantInvoiceIds.length > 0) {
    const paymentReconciliations = (await prisma.bankReconciliation.findMany({
      where: { payment: { invoiceId: { in: tenantInvoiceIds } } },
      select: {
        amount: true,
        paymentId: true,
        transaction: { select: { id: true, amount: true, reference: true } },
      },
    })) ?? [];
    for (const r of paymentReconciliations) {
      reconciledPaymentIdSet.add(r.paymentId);
      const tx = r.transaction;
      if (!bankFlowByTx.has(tx.id)) {
        bankFlowByTx.set(tx.id, { id: tx.id, amount: Number(tx.amount), reference: tx.reference });
      }
    }
  }

  // BankTransaction rapprochées via adjustments uniquement.
  const reconciledTxIds = adjustments
    .filter((a) => a.isReconciled !== false)
    .map((a) => a.reconciledBankTransactionId)
    .filter((id): id is string => Boolean(id));
  const missingTxIds = [...new Set(reconciledTxIds)].filter((id) => !bankFlowByTx.has(id));
  if (missingTxIds.length > 0) {
    const extraTx = (await prisma.bankTransaction.findMany({
      where: { id: { in: missingTxIds } },
      select: { id: true, amount: true, reference: true },
    })) ?? [];
    for (const tx of extraTx) {
      bankFlowByTx.set(tx.id, { id: tx.id, amount: Number(tx.amount), reference: tx.reference });
    }
  }

  // Seule la part du virement affectée à ce locataire est déduite (anomalie A02).
  const shares = await loadBankTransactionShares([...bankFlowByTx.values()], societyId);
  for (const flow of bankFlowByTx.values()) {
    if (flow.amount > 0) {
      const share = shares.get(flow.id);
      amounts.push(-(share ? tenantShareOfTransaction(share, tenantId) : 0));
    }
  }
  // Règle d'écho de la liste (décision du 18/12/2026) : tout virement compté pour ce
  // locataire, quels que soient son sens et sa part.
  const bankFlowRefs = echoReferences([...bankFlowByTx.values()].map((flow) => flow.reference));

  // Paiements manuels non-écho (chèque, espèces, virement sans BankReconciliation
  // et sans référence identique à un virement compté).
  for (const inv of invoices) {
    for (const p of inv.payments ?? []) {
      if (reconciledPaymentIdSet.has(p.id)) continue;
      if (isEchoPayment({ reference: p.reference, virement: isVirementMethod(p.method) }, bankFlowRefs)) continue;
      amounts.push(-p.amount);
    }
  }

  // Déduire la contribution de la facture APRÈS déduplication des flux. Si un
  // virement couvre plusieurs factures, exclure une ligne dès la requête
  // laisserait le virement entier sur les autres, puis le PDF le redéduirait.
  const current = opts.excludeInvoiceId ? invoices.find((inv) => inv.id === opts.excludeInvoiceId) : undefined;
  if (current) {
    const signedTotal = current.invoiceType === "AVOIR" ? -getCreditNoteAmount(current.totalTTC) : current.totalTTC;
    amounts.push(-signedTotal);
    for (const p of current.payments) amounts.push(p.amount);
  }
  return signedBalance(amounts);
}

/**
 * Solde précédent à imprimer sur une facture : le solde figé au premier
 * envoi s'il existe, sinon le solde du compte locataire à l'instant présent
 * (brouillons, factures validées non envoyées, envois antérieurs au figeage).
 */
export async function resolveInvoicePreviousBalance(
  societyId: string,
  invoice: { id: string; tenantId: string; previousBalanceSnapshot: number | null },
): Promise<number> {
  if (invoice.previousBalanceSnapshot !== null) return invoice.previousBalanceSnapshot;
  return computeInvoicePreviousBalance(societyId, invoice.tenantId, { excludeInvoiceId: invoice.id });
}
