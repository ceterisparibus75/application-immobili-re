import { prisma } from "@/lib/prisma";
import { computeTenantBalanceContext, tenantBalanceFromComponents } from "@/lib/tenant-balances";
import {
  computeBankTransactionShares,
  loadBankTransactionShareInputs,
  tenantShareOfTransaction,
  type ShareAdjustment,
  type ShareReconciliation,
} from "@/lib/tenant-bank-share";
import type { OverpaymentEffectStatus } from "@/lib/labels/overpayment-effect";

export type { OverpaymentEffectStatus } from "@/lib/labels/overpayment-effect";

/**
 * Effet, sur le solde du locataire, de la suppression d'une ancienne reprise
 * « Avoir — trop-perçu sur virement » (nettoyage des trop-perçus, A592 ;
 * décision du 17/12/2026 « Effet affiché par ligne »).
 *
 * Depuis la règle A02/A08 (`tenant-bank-share.ts`), une reprise créditrice
 * n'est pas toujours un doublon : rapprochée, elle consomme sa part du
 * virement et porte seule le crédit ; sur un virement partagé, le reste non
 * affecté n'est compté chez personne. Une ligne n'est supprimable que si elle
 * ne fait perdre aucun crédit réel :
 *   - le total crédité au titre du virement (parts des locataires + reprises
 *     créditrices rattachées) ne descend pas sous min(montant du virement,
 *     total avant suppression) ;
 *   - aucun AUTRE locataire ne porte de part ni de reprise sur ce virement
 *     (crédit désigné : la suppression pourrait le reporter sur un autre
 *     locataire, relecture R17) ;
 *   - le virement existe, et la suppression ne fait pas réapparaître un
 *     paiement manuel jusque-là écarté comme écho du virement.
 *
 * Calcul par virement et par locataire concerné, à partir d'un seul
 * chargement groupé (`loadOverpaymentEffectData`) : jamais un recalcul complet
 * du solde par ligne.
 */

export type OverpaymentLine = { id: string; tenantId: string; transactionId: string | null; amount: number };

export type OverpaymentLineEffect = {
  status: OverpaymentEffectStatus;
  deletable: boolean;
  balanceBefore: number;
  balanceAfter: number;
};

type TxAdjustment = { id: string; tenantId: string; amount: number; isReconciled: boolean };

export type OverpaymentEffectData = {
  balances: Map<string, number>;
  /** Soldes avant l'arrondi final de computeTenantBalances. */
  rawBalances: Map<string, number>;
  /** Composantes du solde (même calcul que computeTenantBalances). */
  components: Awaited<ReturnType<typeof computeTenantBalanceContext>>["components"];
  shares: Awaited<ReturnType<typeof computeTenantBalanceContext>>["shares"];
  flowByTenant: Map<string, Set<string>>;
  reconFlowByTenant: Map<string, Set<string>>;
  txById: Map<string, { id: string; amount: number; reference: string | null }>;
  virementPaymentsByTenantRef: Map<string, Map<string, number>>;
  /** Virements visés (montant, référence). */
  transactions: Map<string, { id: string; amount: number; reference: string | null }>;
  /** Entrées de `computeBankTransactionShares`, par virement. */
  shareReconciliations: Map<string, ShareReconciliation[]>;
  shareAdjustments: Map<string, Array<ShareAdjustment & { id: string }>>;
  /** Toutes les reprises de la société rattachées au virement. */
  txAdjustments: Map<string, TxAdjustment[]>;
  /** Locataires comptant le virement par un rapprochement de paiement (index inverse). */
  reconTenantsByTx: Map<string, string[]>;
};

const EPS = 0.005;
const round2 = (v: number) => Math.round(v * 100) / 100;

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

type BalanceClient = Parameters<typeof computeTenantBalanceContext>[2] &
  Pick<typeof prisma, "bankTransaction" | "bankReconciliation" | "tenantBalanceAdjustment">;

/** Chargement groupé (une série de requêtes pour toutes les lignes). */
export async function loadOverpaymentEffectData(
  societyId: string,
  lines: OverpaymentLine[],
  client: BalanceClient = prisma,
): Promise<OverpaymentEffectData> {
  const txIds = [...new Set(lines.map((l) => l.transactionId).filter((id): id is string => Boolean(id)))];
  const [txs, inputs, adjs] = txIds.length > 0
    ? await Promise.all([
        client.bankTransaction.findMany({
          where: { id: { in: txIds } },
          select: { id: true, amount: true, reference: true },
        }),
        loadBankTransactionShareInputs(txIds, client),
        client.tenantBalanceAdjustment.findMany({
          where: { societyId, reconciledBankTransactionId: { in: txIds } },
          select: { id: true, tenantId: true, amount: true, isReconciled: true, reconciledBankTransactionId: true },
        }),
      ])
    : [[], { reconciliations: [], adjustments: [] }, []];

  const transactions = new Map((txs ?? []).map((t) => [t.id, { id: t.id, amount: Number(t.amount), reference: t.reference }]));
  const shareReconciliations = new Map<string, ShareReconciliation[]>();
  for (const r of inputs.reconciliations) push(shareReconciliations, r.transactionId, r);
  const shareAdjustments = new Map<string, Array<ShareAdjustment & { id: string }>>();
  for (const a of inputs.adjustments) push(shareAdjustments, a.transactionId, a);
  const txAdjustments = new Map<string, TxAdjustment[]>();
  for (const a of adjs ?? []) {
    if (!a.reconciledBankTransactionId) continue;
    push(txAdjustments, a.reconciledBankTransactionId, {
      id: a.id,
      tenantId: a.tenantId,
      amount: Number(a.amount),
      isReconciled: a.isReconciled !== false,
    });
  }

  const tenantIds = new Set(lines.map((l) => l.tenantId));
  for (const r of inputs.reconciliations) if (r.tenantId) tenantIds.add(r.tenantId);
  for (const a of adjs ?? []) tenantIds.add(a.tenantId);
  const ctx = await computeTenantBalanceContext(societyId, [...tenantIds], client);

  const reconTenantsByTx = new Map<string, string[]>();
  for (const [tenantId, set] of ctx.reconFlowByTenant) {
    for (const txId of set) if (transactions.has(txId)) push(reconTenantsByTx, txId, tenantId);
  }
  return { ...ctx, transactions, shareReconciliations, shareAdjustments, txAdjustments, reconTenantsByTx };
}

type TxState = {
  credited: number;
  contrib: Map<string, number>;
  flows: Set<string>;
  /** Locataires qui portent une part ou une reprise sur ce virement. */
  involved: Set<string>;
};

function txState(data: OverpaymentEffectData, txId: string, excluded: Set<string>): TxState | null {
  const tx = data.transactions.get(txId);
  if (!tx) return null;
  const adjs = (data.shareAdjustments.get(txId) ?? []).filter((a) => !excluded.has(a.id));
  const share = computeBankTransactionShares([tx], data.shareReconciliations.get(txId) ?? [], adjs).get(txId)!;
  const txAdjs = (data.txAdjustments.get(txId) ?? []).filter((a) => !excluded.has(a.id));

  // Locataires dont le solde compte ce virement (même règle que computeTenantBalances).
  const flows = new Set<string>();
  for (const tenantId of data.reconTenantsByTx.get(txId) ?? []) flows.add(tenantId);
  for (const a of txAdjs) if (a.isReconciled) flows.add(a.tenantId);

  const contrib = new Map<string, number>();
  let credited = 0;
  for (const tenantId of flows) {
    const value = tenantShareOfTransaction(share, tenantId);
    contrib.set(tenantId, value);
    credited += value;
  }
  for (const a of txAdjs) if (a.amount < 0) credited += -a.amount;

  const involved = new Set<string>([...flows, ...share.byTenant.keys()]);
  for (const r of data.shareReconciliations.get(txId) ?? []) if (r.tenantId) involved.add(r.tenantId);
  for (const a of txAdjs) involved.add(a.tenantId);
  return { credited: round2(credited), contrib, flows, involved };
}

/**
 * Évalue des lignes dans l'ordre, chacune en tenant compte des lignes déjà
 * retenues (`cumulative: true`, contrôle avant suppression) ou isolément
 * (`cumulative: false`, affichage ligne par ligne).
 */
export function evaluateOverpaymentLines(
  data: OverpaymentEffectData,
  lines: OverpaymentLine[],
  options: {
    cumulative: boolean;
    /**
     * Statuts retenus en mode cumulé (défaut : DOUBLON et SANS_EFFET). La
     * confirmation spécifique passe le seul motif confirmé.
     */
    accept?: (status: OverpaymentEffectStatus) => boolean;
  },
): Map<string, OverpaymentLineEffect> {
  const accept = options.accept ?? ((status: OverpaymentEffectStatus) => status === "DOUBLON" || status === "SANS_EFFET");
  const result = new Map<string, OverpaymentLineEffect>();
  const accepted = new Set<string>();

  /** Part du virement revenant au locataire, recalculée si une reprise du virement est exclue. */
  const shareValue = (txId: string, tenantId: string, excluded: Set<string>) => {
    const tx = data.transactions.get(txId);
    const adjs = data.shareAdjustments.get(txId);
    if (tx && adjs?.some((a) => excluded.has(a.id))) {
      const share = computeBankTransactionShares(
        [tx],
        data.shareReconciliations.get(txId) ?? [],
        adjs.filter((a) => !excluded.has(a.id)),
      ).get(txId)!;
      return tenantShareOfTransaction(share, tenantId);
    }
    const share = data.shares.get(txId);
    return share ? tenantShareOfTransaction(share, tenantId) : 0;
  };

  /**
   * Solde NON arrondi du locataire sans les reprises exclues : même calcul que
   * computeTenantBalances (`tenantBalanceFromComponents`), donc au centime près
   * identique au solde réel après suppression (relecture R17).
   */
  const balanceWithout = (tenantId: string, excluded: Set<string>) => {
    const c = data.components.get(tenantId);
    if (!c) return { raw: 0, removedFlows: new Set<string>() };
    const removedFlows = new Set<string>();
    for (const txId of c.flows) {
      if (!data.transactions.has(txId)) continue; // virement non visé par le nettoyage : inchangé
      if (data.reconFlowByTenant.get(tenantId)?.has(txId)) continue;
      const keeps = (data.txAdjustments.get(txId) ?? []).some(
        (a) => a.tenantId === tenantId && a.isReconciled && !excluded.has(a.id),
      );
      if (!keeps) removedFlows.add(txId);
    }
    const raw = tenantBalanceFromComponents(c, {
      tenantId,
      shareOf: (txId) => shareValue(txId, tenantId, excluded),
      txReference: (txId) => data.txById.get(txId)?.reference ?? null,
      excludedAdjustmentIds: excluded,
      removedFlows,
    });
    return { raw, removedFlows };
  };

  /** Références des virements comptés : un paiement « virement » de même référence est écarté (écho). */
  const flowRefs = (tenantId: string, removedFlows: Set<string>) =>
    new Set(
      (data.components.get(tenantId)?.flows ?? [])
        .filter((txId) => !removedFlows.has(txId))
        .map((txId) => data.txById.get(txId)?.reference?.trim())
        .filter((r): r is string => Boolean(r)),
    );

  const none = new Set<string>();
  for (const line of lines) {
    // Ensemble mutable (pas de copie par ligne) : la ligne y est ajoutée pour le calcul
    // « après », puis retirée si elle est refusée.
    const base = options.cumulative ? accepted : none;
    const beforeCalc = balanceWithout(line.tenantId, base);
    const before = line.transactionId ? txState(data, line.transactionId, base) : null;
    const excluded = options.cumulative ? accepted : new Set([line.id]);
    excluded.add(line.id);
    const afterCalc = balanceWithout(line.tenantId, excluded);
    const after = before && line.transactionId ? txState(data, line.transactionId, excluded) : null;
    if (options.cumulative) accepted.delete(line.id);
    const rawBefore = beforeCalc.raw;
    const rawAfter = afterCalc.raw;
    const balanceBefore = round2(rawBefore);
    const balanceAfter = round2(rawAfter);
    const refuse = (status: OverpaymentEffectStatus) => {
      result.set(line.id, { status, deletable: false, balanceBefore, balanceAfter });
      if (options.cumulative && accept(status)) accepted.add(line.id);
    };

    if (!line.transactionId || !before || !after) {
      refuse("VIREMENT_INTROUVABLE");
      continue;
    }

    // Paiement manuel écarté comme écho : réapparaît si sa référence quitte les virements comptés.
    let echo = 0;
    const refsAfter = flowRefs(line.tenantId, afterCalc.removedFlows);
    for (const ref of flowRefs(line.tenantId, beforeCalc.removedFlows)) {
      if (!refsAfter.has(ref)) echo += data.virementPaymentsByTenantRef.get(line.tenantId)?.get(ref) ?? 0;
    }

    const tx = data.transactions.get(line.transactionId)!;
    const lost = after.credited < Math.min(tx.amount, before.credited) - EPS;
    // Crédit désigné (relecture R17, cas S1 et S8) : dès qu'un autre locataire porte une
    // part ou une reprise sur ce virement, le locataire de la ligne n'en est pas l'unique
    // bénéficiaire et la suppression pourrait reporter le crédit : jamais de report silencieux.
    let otherChanged = [...before.involved].some((tenantId) => tenantId !== line.tenantId);
    for (const tenantId of new Set([...before.contrib.keys(), ...after.contrib.keys()])) {
      if (tenantId === line.tenantId) continue;
      if (Math.abs((after.contrib.get(tenantId) ?? 0) - (before.contrib.get(tenantId) ?? 0)) > EPS) otherChanged = true;
    }

    if (lost) refuse("CREDIT_REEL");
    else if (otherChanged) refuse("AUTRE_LOCATAIRE");
    else if (Math.abs(echo) > EPS) refuse("PAIEMENT_LIE");
    else {
      const status = Math.abs(rawAfter - rawBefore) > EPS ? "DOUBLON" : "SANS_EFFET";
      result.set(line.id, { status, deletable: true, balanceBefore, balanceAfter });
      if (options.cumulative && accept(status)) accepted.add(line.id);
    }
  }
  return result;
}
