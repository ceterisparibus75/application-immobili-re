import { prisma } from "@/lib/prisma";
import { getCreditNoteAmount } from "@/actions/tenant-shared";
import { isNeutralizedCreditNote } from "@/lib/credit-note-neutralized";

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
  if (tenantIds.length === 0) return new Map();

  // Chargement batch — invoices (avec payments détaillés pour dédup echo) et
  // adjustments (avec info réconciliation).
  const [allInvoices, adjustments] = await Promise.all([
    prisma.invoice.findMany({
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
        invoiceType: true,
        creditNoteFor: { select: { status: true } },
        payments: {
          select: { id: true, amount: true, method: true, reference: true },
        },
      },
    }),
    prisma.tenantBalanceAdjustment.findMany({
      where: { societyId, tenantId: { in: tenantIds } },
      select: {
        tenantId: true,
        amount: true,
        reconciledBankTransactionId: true,
      },
    }),
  ]);

  const invoices = (allInvoices ?? []).filter((inv) => !isNeutralizedCreditNote(inv));

  // BankReconciliation → BankTransaction pour chaque tenant : on retrouve le
  // tenantId via payment.invoiceId → invoice.tenantId.
  const invoiceIdToTenantId = new Map(invoices.map((i) => [i.id, i.tenantId]));
  const invoiceIds = invoices.map((i) => i.id);
  const reconciliations = invoiceIds.length > 0
    ? (await prisma.bankReconciliation.findMany({
        where: { payment: { invoiceId: { in: invoiceIds } } },
        select: {
          paymentId: true,
          transaction: { select: { id: true, amount: true, reference: true } },
          payment: { select: { invoiceId: true } },
        },
      })) ?? []
    : [];

  // BankTransaction réconciliées uniquement via adjustments (pas via Payment).
  const adjTxIds = adjustments
    .map((a) => a.reconciledBankTransactionId)
    .filter((id): id is string => Boolean(id));
  const alreadyLoadedTxIds = new Set(reconciliations.map((r) => r.transaction.id));
  const missingTxIds = adjTxIds.filter((id) => !alreadyLoadedTxIds.has(id));
  const extraTx = missingTxIds.length > 0
    ? (await prisma.bankTransaction.findMany({
        where: { id: { in: missingTxIds } },
        select: { id: true, amount: true, reference: true },
      })) ?? []
    : [];

  // Regrouper les transactions par tenant.
  // - Via Payment : tenantId = invoice.tenantId
  // - Via adjustment : tenantId = adjustment.tenantId
  const flowByTenant = new Map<string, Map<string, { amount: number; reference: string | null }>>();
  const reconciledPaymentIdsByTenant = new Map<string, Set<string>>();

  const addFlow = (tid: string, txId: string, amount: number, reference: string | null) => {
    let map = flowByTenant.get(tid);
    if (!map) { map = new Map(); flowByTenant.set(tid, map); }
    if (!map.has(txId)) map.set(txId, { amount, reference });
  };
  const addReconciledPayment = (tid: string, pid: string) => {
    let set = reconciledPaymentIdsByTenant.get(tid);
    if (!set) { set = new Set(); reconciledPaymentIdsByTenant.set(tid, set); }
    set.add(pid);
  };

  for (const r of reconciliations) {
    const tid = r.payment.invoiceId ? invoiceIdToTenantId.get(r.payment.invoiceId) : null;
    if (!tid) continue;
    addFlow(tid, r.transaction.id, Number(r.transaction.amount), r.transaction.reference);
    addReconciledPayment(tid, r.paymentId);
  }
  const extraTxById = new Map(extraTx.map((t) => [t.id, t]));
  for (const adj of adjustments) {
    if (!adj.reconciledBankTransactionId) continue;
    const tx = extraTxById.get(adj.reconciledBankTransactionId);
    if (tx) {
      addFlow(adj.tenantId, tx.id, Number(tx.amount), tx.reference);
    } else {
      // La tx a déjà été chargée via une reconciliation Payment de ce tenant :
      // rien à faire de plus (montant déjà pris en compte).
    }
  }

  // Calcul du solde par tenant.
  const balances = new Map<string, number>();

  // Adjustments (signe brut).
  for (const adj of adjustments) {
    balances.set(adj.tenantId, (balances.get(adj.tenantId) ?? 0) + Number(adj.amount));
  }

  // Factures : totalTTC en débit (les crédits sont soustraits via bankFlows/
  // manualPayments plus bas — évite les Payment echo legacy).
  for (const inv of invoices) {
    const cur = balances.get(inv.tenantId) ?? 0;
    if (inv.invoiceType === "AVOIR") {
      balances.set(inv.tenantId, cur - getCreditNoteAmount(inv.totalTTC));
    } else {
      balances.set(inv.tenantId, cur + inv.totalTTC);
    }
  }

  // BankFlows en crédit.
  for (const [tid, flows] of flowByTenant) {
    let total = 0;
    for (const f of flows.values()) {
      if (f.amount > 0) total += f.amount;
    }
    balances.set(tid, (balances.get(tid) ?? 0) - total);
  }

  // ManualPayments non-écho en crédit.
  for (const inv of invoices) {
    const reconciledSet = reconciledPaymentIdsByTenant.get(inv.tenantId);
    const tenantFlowRefs = new Set(
      [...(flowByTenant.get(inv.tenantId)?.values() ?? [])]
        .map((f) => f.reference?.trim())
        .filter((r): r is string => Boolean(r && r.length > 0)),
    );
    for (const p of inv.payments ?? []) {
      if (reconciledSet?.has(p.id)) continue;
      const pRef = p.reference?.trim();
      if (
        pRef
        && p.method?.toLowerCase().includes("virement")
        && tenantFlowRefs.has(pRef)
      ) {
        continue; // écho legacy d'un virement déjà comptabilisé
      }
      balances.set(inv.tenantId, (balances.get(inv.tenantId) ?? 0) - p.amount);
    }
  }

  // Arrondir
  for (const [id, val] of balances) {
    balances.set(id, Math.round(val * 100) / 100);
  }

  return balances;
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
  const invoices = (invoicesRaw ?? []).filter((inv) => !isNeutralizedCreditNote(inv));
  const adjustments = adjustmentsRaw ?? [];

  // Adjustments comptés au signe brut (débits/crédits nets).
  let balance = adjustments.reduce((sum, adj) => sum + Number(adj.amount), 0);

  // Factures : totalTTC en débit (les paiements sont soustraits ci-dessous
  // via bankFlows/manualPayments, pas via inv.payments directement pour
  // éviter les echos legacy).
  for (const inv of invoices) {
    if (inv.invoiceType === "AVOIR") {
      balance -= getCreditNoteAmount(inv.totalTTC);
    } else {
      balance += inv.totalTTC;
    }
  }

  // Virements bancaires (Payment + reconciledBankTransactionId sur adj).
  const tenantInvoiceIds = invoices.map((inv) => inv.id);
  const reconciledPaymentIdSet = new Set<string>();
  const bankFlowRefs = new Set<string>();
  const bankFlowByTx = new Map<string, { transactionAmount: number; reference: string | null }>();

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
        bankFlowByTx.set(tx.id, {
          transactionAmount: Number(tx.amount),
          reference: tx.reference,
        });
      }
    }
  }

  // BankTransaction rapprochées via adjustments uniquement.
  const reconciledTxIds = adjustments
    .map((a) => a.reconciledBankTransactionId)
    .filter((id): id is string => Boolean(id));
  const missingTxIds = reconciledTxIds.filter((id) => !bankFlowByTx.has(id));
  if (missingTxIds.length > 0) {
    const extraTx = (await prisma.bankTransaction.findMany({
      where: { id: { in: missingTxIds } },
      select: { id: true, amount: true, reference: true },
    })) ?? [];
    for (const tx of extraTx) {
      bankFlowByTx.set(tx.id, {
        transactionAmount: Number(tx.amount),
        reference: tx.reference,
      });
    }
  }

  for (const flow of bankFlowByTx.values()) {
    if (flow.transactionAmount > 0) {
      balance -= flow.transactionAmount;
      if (flow.reference) bankFlowRefs.add(flow.reference.trim());
    }
  }

  // Paiements manuels non-écho (chèque, espèces, virement sans BankReconciliation
  // et sans référence identique à un bankFlow déjà comptabilisé).
  for (const inv of invoices) {
    for (const p of inv.payments ?? []) {
      if (reconciledPaymentIdSet.has(p.id)) continue;
      const pRef = p.reference?.trim();
      if (
        pRef
        && p.method?.toLowerCase().includes("virement")
        && bankFlowRefs.has(pRef)
      ) {
        continue;
      }
      balance -= p.amount;
    }
  }

  // Déduire la contribution de la facture APRÈS déduplication des flux. Si un
  // virement couvre plusieurs factures, exclure une ligne dès la requête
  // laisserait le virement entier sur les autres, puis le PDF le redéduirait.
  const current = opts.excludeInvoiceId ? invoices.find((inv) => inv.id === opts.excludeInvoiceId) : undefined;
  if (current) {
    const signedTotal = current.invoiceType === "AVOIR" ? -getCreditNoteAmount(current.totalTTC) : current.totalTTC;
    balance -= signedTotal - current.payments.reduce((sum, p) => sum + p.amount, 0);
  }
  return Math.round(balance * 100) / 100;
}
