import { prisma } from "@/lib/prisma";
import { computeTenantBalanceContext } from "@/lib/tenant-balances";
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
 *   - aucun AUTRE locataire ne voit sa part du virement changer (sinon le
 *     crédit désigné passerait à quelqu'un d'autre) ;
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

  return { ...ctx, transactions, shareReconciliations, shareAdjustments, txAdjustments };
}

type TxState = { credited: number; contrib: Map<string, number>; flows: Set<string> };

function txState(data: OverpaymentEffectData, txId: string, excluded: Set<string>): TxState | null {
  const tx = data.transactions.get(txId);
  if (!tx) return null;
  const adjs = (data.shareAdjustments.get(txId) ?? []).filter((a) => !excluded.has(a.id));
  const share = computeBankTransactionShares([tx], data.shareReconciliations.get(txId) ?? [], adjs).get(txId)!;
  const txAdjs = (data.txAdjustments.get(txId) ?? []).filter((a) => !excluded.has(a.id));

  // Locataires dont le solde compte ce virement (même règle que computeTenantBalances).
  const flows = new Set<string>();
  for (const [tenantId, set] of data.reconFlowByTenant) if (set.has(txId)) flows.add(tenantId);
  for (const a of txAdjs) if (a.isReconciled) flows.add(a.tenantId);

  const contrib = new Map<string, number>();
  let credited = 0;
  for (const tenantId of flows) {
    const value = tenantShareOfTransaction(share, tenantId);
    contrib.set(tenantId, value);
    credited += value;
  }
  for (const a of txAdjs) if (a.amount < 0) credited += -a.amount;
  return { credited: round2(credited), contrib, flows };
}

/**
 * Évalue des lignes dans l'ordre, chacune en tenant compte des lignes déjà
 * retenues (`cumulative: true`, contrôle avant suppression) ou isolément
 * (`cumulative: false`, affichage ligne par ligne).
 */
export function evaluateOverpaymentLines(
  data: OverpaymentEffectData,
  lines: OverpaymentLine[],
  options: { cumulative: boolean },
): Map<string, OverpaymentLineEffect> {
  const result = new Map<string, OverpaymentLineEffect>();
  const accepted = new Set<string>();
  const balanceDelta = new Map<string, number>();
  // Virements retirés des flux d'un locataire par les lignes déjà retenues.
  const removedFlows = new Map<string, Set<string>>();

  for (const line of lines) {
    const base = options.cumulative ? accepted : new Set<string>();
    const before0 = data.balances.get(line.tenantId) ?? 0;
    const balanceBefore = round2(before0 + (options.cumulative ? balanceDelta.get(line.tenantId) ?? 0 : 0));
    const refuse = (status: OverpaymentEffectStatus, after = balanceBefore) =>
      result.set(line.id, { status, deletable: false, balanceBefore, balanceAfter: round2(after) });

    const before = line.transactionId ? txState(data, line.transactionId, base) : null;
    if (!line.transactionId || !before) {
      refuse("VIREMENT_INTROUVABLE", balanceBefore - line.amount);
      continue;
    }
    const excluded = new Set(base);
    excluded.add(line.id);
    const after = txState(data, line.transactionId, excluded)!;

    const contribBefore = before.contrib.get(line.tenantId) ?? 0;
    const contribAfter = after.contrib.get(line.tenantId) ?? 0;
    let delta = -line.amount - (contribAfter - contribBefore);

    // Paiement manuel écarté comme écho : réapparaît si le virement quitte les flux.
    let echo = 0;
    if (before.flows.has(line.tenantId) && !after.flows.has(line.tenantId)) {
      const ref = data.transactions.get(line.transactionId)?.reference?.trim();
      if (ref) {
        const removed = options.cumulative ? removedFlows.get(line.tenantId) : undefined;
        const otherSameRef = [...(data.flowByTenant.get(line.tenantId) ?? [])].some(
          (txId) => txId !== line.transactionId && !removed?.has(txId) && data.txById.get(txId)?.reference?.trim() === ref,
        );
        if (!otherSameRef) echo = data.virementPaymentsByTenantRef.get(line.tenantId)?.get(ref) ?? 0;
      }
    }
    delta -= echo;
    const balanceAfter = round2(balanceBefore + delta);

    const tx = data.transactions.get(line.transactionId)!;
    const lost = after.credited < Math.min(tx.amount, before.credited) - EPS;
    let otherChanged = false;
    for (const tenantId of new Set([...before.contrib.keys(), ...after.contrib.keys()])) {
      if (tenantId === line.tenantId) continue;
      if (Math.abs((after.contrib.get(tenantId) ?? 0) - (before.contrib.get(tenantId) ?? 0)) > EPS) otherChanged = true;
    }

    if (lost) refuse("CREDIT_REEL", balanceAfter);
    else if (otherChanged) refuse("AUTRE_LOCATAIRE", balanceAfter);
    else if (Math.abs(echo) > EPS) refuse("PAIEMENT_LIE", balanceAfter);
    else {
      result.set(line.id, {
        status: Math.abs(delta) > EPS ? "DOUBLON" : "SANS_EFFET",
        deletable: true,
        balanceBefore,
        balanceAfter,
      });
      if (options.cumulative) {
        accepted.add(line.id);
        balanceDelta.set(line.tenantId, (balanceDelta.get(line.tenantId) ?? 0) + delta);
        if (before.flows.has(line.tenantId) && !after.flows.has(line.tenantId)) {
          const set = removedFlows.get(line.tenantId) ?? new Set<string>();
          set.add(line.transactionId);
          removedFlows.set(line.tenantId, set);
        }
      }
    }
  }
  return result;
}
